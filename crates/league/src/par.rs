//! "Par" from Summoner Select (summonerselect.com/par): for each champion in
//! each role, the lane gold lead at which it wins half its games, minute by
//! minute from 5:00 to 25:00, with the rest of the team even, and how much a
//! lead is worth around it. Their data is `/data/par.json`; this reads it and
//! answers the same way their page does.

use serde::Deserialize;
use std::collections::HashMap;

pub const SOURCE_URL: &str = "https://summonerselect.com/par";
pub const DATA_URL: &str = "https://summonerselect.com/data/par.json";

#[derive(Debug, Clone, Deserialize)]
struct Raw {
    #[serde(default)]
    patch: String,
    #[serde(default)]
    games: u64,
    #[serde(default)]
    minutes: Vec<f64>,
    #[serde(default)]
    c: Vec<RawEntry>,
}

#[derive(Debug, Clone, Deserialize)]
struct RawEntry {
    k: String,
    #[serde(default)]
    n: String,
    r: usize,
    #[serde(default)]
    g: u64,
    #[serde(default)]
    p: Vec<Option<f64>>,
    #[serde(default)]
    b: Vec<Option<f64>>,
    #[serde(default)]
    u: Vec<Option<f64>>,
    #[serde(default)]
    lo: Vec<Option<f64>>,
    #[serde(default)]
    hi: Vec<Option<f64>>,
}

/// One champion in one role.
#[derive(Debug, Clone, PartialEq)]
pub struct Par {
    /// Display name, e.g. "Dr. Mundo".
    pub name: String,
    /// Games it is based on.
    pub games: u64,
    /// Per minute from the first minute: par, the lead's worth (per million
    /// gold, in log-odds), where its games usually stand, and the range half
    /// of them stand in.
    pub par: Vec<f64>,
    pub worth: Vec<f64>,
    pub usual: Vec<f64>,
    pub low: Vec<f64>,
    pub high: Vec<f64>,
}

#[derive(Debug, Clone, Default)]
pub struct ParTable {
    pub patch: String,
    pub games: u64,
    /// First minute the per-minute lists start at (5).
    pub first_minute: f64,
    /// (Data Dragon id in lower case, role 0..5) -> entry.
    entries: HashMap<(String, usize), Par>,
}

/// Fill gaps the way the site does: from the nearest minute that has a value.
fn filled(v: &[Option<f64>]) -> Vec<f64> {
    (0..v.len())
        .map(|i| {
            v[i].or_else(|| (1..v.len()).find_map(|d| i.checked_sub(d).and_then(|j| v[j]).or_else(|| v.get(i + d).copied().flatten())))
                .unwrap_or(0.0)
        })
        .collect()
}

/// Role index for a position as the game or client names it.
pub fn role_index(position: &str) -> Option<usize> {
    match position.trim().to_ascii_uppercase().as_str() {
        "TOP" => Some(0),
        "JUNGLE" => Some(1),
        "MIDDLE" | "MID" => Some(2),
        "BOTTOM" | "BOT" | "ADC" => Some(3),
        "UTILITY" | "SUPPORT" => Some(4),
        _ => None,
    }
}

impl ParTable {
    pub fn from_json(json: &str) -> serde_json::Result<Self> {
        let raw: Raw = serde_json::from_str(json)?;
        let entries = raw
            .c
            .into_iter()
            .map(|e| {
                let par = Par { name: e.n, games: e.g, par: filled(&e.p), worth: filled(&e.b), usual: filled(&e.u), low: filled(&e.lo), high: filled(&e.hi) };
                ((e.k.to_lowercase(), e.r), par)
            })
            .collect();
        Ok(ParTable { patch: raw.patch, games: raw.games, first_minute: raw.minutes.first().copied().unwrap_or(5.0), entries })
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    /// The entry for a champion (Data Dragon id, any case) in a role.
    pub fn get(&self, dd_id: &str, role: usize) -> Option<&Par> {
        self.entries.get(&(dd_id.to_lowercase(), role))
    }
}

impl Par {
    /// A per-minute list at `minute` (clamped to the range it covers),
    /// straight-line between whole minutes.
    fn at(list: &[f64], first: f64, minute: f64) -> f64 {
        if list.is_empty() {
            return 0.0;
        }
        let x = (minute.clamp(first, first + (list.len() - 1) as f64)) - first;
        let i = x.floor() as usize;
        let f = x - i as f64;
        let a = list[i];
        let b = list[(i + 1).min(list.len() - 1)];
        a + (b - a) * f
    }

    /// Par (gold) at `minute`.
    pub fn par_at(&self, first: f64, minute: f64) -> f64 {
        Par::at(&self.par, first, minute)
    }

    pub fn usual_at(&self, first: f64, minute: f64) -> f64 {
        Par::at(&self.usual, first, minute)
    }

    /// Win chance (0..1) with lane lead `lead` at `minute`, the rest of the
    /// team even: 50% at par.
    pub fn win_chance(&self, first: f64, minute: f64, lead: f64) -> f64 {
        let worth = Par::at(&self.worth, first, minute) / 1e6;
        1.0 / (1.0 + (-worth * (lead - self.par_at(first, minute))).exp())
    }
}

/// Load par: from `cache_dir/par.json` if fetched within a day, else
/// downloaded again (once a day at most, to go easy on their server), else
/// whatever is cached. `None` with neither.
#[cfg(feature = "client")]
pub fn load(cache_dir: &std::path::Path) -> Option<ParTable> {
    use std::time::{Duration, SystemTime};
    let file = cache_dir.join("par.json");
    let fresh = std::fs::metadata(&file)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| SystemTime::now().duration_since(t).ok())
        .is_some_and(|age| age < Duration::from_secs(24 * 3600));
    if !fresh {
        let got = reqwest::blocking::Client::builder()
            .timeout(Duration::from_secs(20))
            .user_agent("riftclip (personal match recorder)")
            .build()
            .ok()
            .and_then(|c| c.get(DATA_URL).send().ok())
            .filter(|r| r.status().is_success())
            .and_then(|r| r.text().ok())
            .filter(|t| ParTable::from_json(t).is_ok_and(|p| !p.is_empty()));
        if let Some(text) = got {
            let _ = std::fs::create_dir_all(cache_dir);
            let tmp = file.with_extension("part");
            if std::fs::write(&tmp, &text).is_ok() {
                let _ = std::fs::rename(&tmp, &file);
            }
            return ParTable::from_json(&text).ok();
        }
    }
    ParTable::from_json(&std::fs::read_to_string(&file).ok()?).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn table() -> ParTable {
        ParTable::from_json(include_str!("../tests/fixtures/par_sample.json")).unwrap()
    }

    #[test]
    fn matches_the_sites_own_example() {
        let t = table();
        let d = t.get("draven", 3).unwrap();
        assert_eq!(d.par_at(t.first_minute, 15.0), 883.0);
        // "At even gold 40.5%"
        assert!((d.win_chance(t.first_minute, 15.0, 0.0) - 0.405).abs() < 0.001);
        assert!((d.win_chance(t.first_minute, 15.0, 883.0) - 0.5).abs() < 1e-9);
        // Between minutes: straight line; outside 5..25: the ends.
        let mid = d.par_at(t.first_minute, 15.5);
        assert!(mid > 883.0 && mid < d.par_at(t.first_minute, 16.0));
        assert_eq!(d.par_at(t.first_minute, 2.0), d.par_at(t.first_minute, 5.0));
        assert_eq!(d.par_at(t.first_minute, 40.0), d.par_at(t.first_minute, 25.0));
    }

    #[test]
    fn finds_champions_by_id_and_role() {
        let t = table();
        assert!(t.get("Viktor", role_index("MIDDLE").unwrap()).is_some());
        assert!(t.get("MonkeyKing", role_index("JUNGLE").unwrap()).is_some());
        assert!(t.get("Viktor", role_index("TOP").unwrap()).is_none(), "not in this sample");
        assert_eq!(role_index("utility"), Some(4));
        assert_eq!(role_index(""), None);
    }

    #[test]
    fn gaps_are_filled_from_the_nearest_minute() {
        assert_eq!(filled(&[None, Some(1.0), None, None, Some(4.0), None]), vec![1.0, 1.0, 1.0, 4.0, 4.0, 4.0]);
    }
}
