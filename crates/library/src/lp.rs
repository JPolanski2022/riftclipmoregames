//! LP gained or lost in each ranked game. After every game (while the League
//! client is open) my solo and flex ranks are read and compared with those
//! seen after the game before; a queue whose game count went up by exactly
//! one, with exactly one recorded ranked game of it since, gives that game its
//! change. Games that cannot be told apart (several since the last look, or
//! played elsewhere) are left without one rather than guessed.

use crate::Library;
use league::lcu::Rank;
use serde::{Deserialize, Serialize};

const SNAPSHOT_KEY: &str = "rank_snapshot";

/// A ranked game's change: the rank before and after, and the LP between them
/// (across divisions and tiers).
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct LpChange {
    /// "solo" or "flex".
    pub queue: String,
    pub before: Rank,
    pub after: Rank,
    pub delta: i64,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(default)]
struct Snapshot {
    solo: Rank,
    flex: Rank,
    /// Unix seconds when these were read.
    at: i64,
}

const TIERS: [&str; 10] = ["IRON", "BRONZE", "SILVER", "GOLD", "PLATINUM", "EMERALD", "DIAMOND", "MASTER", "GRANDMASTER", "CHALLENGER"];

/// A rank as one number of LP from the bottom of Iron: 100 per division,
/// 400 per tier; Master and above share one ladder from 2800.
pub fn lp_value(r: &Rank) -> Option<i64> {
    let tier = TIERS.iter().position(|t| t.eq_ignore_ascii_case(&r.tier))? as i64;
    if tier >= 7 {
        return Some(2800 + r.lp);
    }
    let div = match r.division.as_str() {
        "IV" => 0,
        "III" => 1,
        "II" => 2,
        "I" => 3,
        _ => return None,
    };
    Some(tier * 400 + div * 100 + r.lp)
}

/// "solo", "flex" or "" for a match's queue name.
pub fn queue_of(queue: &str) -> &'static str {
    let q = queue.to_ascii_lowercase();
    if !q.contains("ranked") {
        ""
    } else if q.contains("flex") {
        "flex"
    } else if q.contains("solo") {
        "solo"
    } else {
        ""
    }
}

/// Look at my ranks now (`solo`, `flex`) and give the ranked game played
/// since the last look its LP change. Returns the matches given one.
pub fn record(lib: &Library, solo: &Rank, flex: &Rank, now: i64) -> crate::Result<Vec<i64>> {
    let prev: Option<Snapshot> = lib.value(SNAPSHOT_KEY)?.and_then(|v| serde_json::from_str(&v).ok());
    let mut next = Snapshot { solo: solo.clone(), flex: flex.clone(), at: now };
    let mut recorded = Vec::new();
    if let Some(prev) = prev {
        for (queue, before, after) in [("solo", &prev.solo, solo), ("flex", &prev.flex, flex)] {
            let played = (after.wins + after.losses) - (before.wins + before.losses);
            if played == 0 {
                continue;
            }
            if played == 1 {
                let since: Vec<i64> = lib
                    .list_matches()?
                    .into_iter()
                    .map(|m| m.row)
                    .filter(|m| m.started_at >= prev.at && queue_of(&m.queue) == queue && m.duration > 0.0)
                    .map(|m| m.id)
                    .collect();
                if let ([id], Some(a), Some(b)) = (since.as_slice(), lp_value(before), lp_value(after)) {
                    if lib.lp_change(*id)?.is_none() {
                        let change = LpChange { queue: queue.into(), before: before.clone(), after: after.clone(), delta: b - a };
                        lib.set_lp_change(*id, &change)?;
                        recorded.push(*id);
                    }
                }
            }
        }
        // A queue whose game count has not moved keeps its earlier look's time
        // window open, so a slow update after a game is still caught.
        let unchanged = |a: &Rank, b: &Rank| a.wins + a.losses == b.wins + b.losses;
        if unchanged(&prev.solo, solo) && unchanged(&prev.flex, flex) {
            next.at = prev.at;
        }
    }
    lib.store_value(SNAPSHOT_KEY, Some(&serde_json::to_string(&next).unwrap_or_default()))?;
    Ok(recorded)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::NewMatch;

    fn rank(tier: &str, division: &str, lp: i64, wins: i64, losses: i64) -> Rank {
        Rank { tier: tier.into(), division: division.into(), lp, wins, losses }
    }

    fn ranked_game(lib: &Library, at: i64, queue: &str) -> i64 {
        let id = lib.insert_match(&NewMatch { started_at: at, champion: "Ahri".into(), game_mode: "CLASSIC".into(), recording_path: None }).unwrap();
        lib.finish_match(id, 1800.0, "win").unwrap();
        lib.set_match_queue(id, queue).unwrap();
        id
    }

    #[test]
    fn values_across_divisions_and_tiers() {
        assert_eq!(lp_value(&rank("IRON", "IV", 0, 0, 0)), Some(0));
        assert_eq!(lp_value(&rank("GOLD", "II", 90, 0, 0)), Some(1490));
        assert_eq!(lp_value(&rank("GOLD", "I", 10, 0, 0)), Some(1510));
        assert_eq!(lp_value(&rank("MASTER", "", 120, 0, 0)), Some(2920));
        assert_eq!(lp_value(&rank("", "", 0, 0, 0)), None);
        assert_eq!((queue_of("Ranked Solo/Duo"), queue_of("Ranked Flex"), queue_of("ARAM")), ("solo", "flex", ""));
    }

    #[test]
    fn a_ranked_game_gets_its_change_including_a_promotion() {
        let lib = Library::open_in_memory().unwrap();
        let flex = rank("", "", 0, 0, 0);
        // First look: nothing to compare with.
        assert!(record(&lib, &rank("GOLD", "II", 90, 10, 10), &flex, 1000).unwrap().is_empty());
        let id = ranked_game(&lib, 1100, "Ranked Solo/Duo");
        // Right after the game the client has not counted it yet: nothing.
        assert!(record(&lib, &rank("GOLD", "II", 90, 10, 10), &flex, 3000).unwrap().is_empty());
        // Then it has: promoted with +20.
        assert_eq!(record(&lib, &rank("GOLD", "I", 10, 11, 10), &flex, 3100).unwrap(), vec![id]);
        let c = lib.lp_change(id).unwrap().unwrap();
        assert_eq!((c.queue.as_str(), c.delta, c.after.division.as_str()), ("solo", 20, "I"));
        // Looking again changes nothing.
        assert!(record(&lib, &rank("GOLD", "I", 10, 11, 10), &flex, 3200).unwrap().is_empty());
    }

    #[test]
    fn games_that_cannot_be_told_apart_get_nothing() {
        let lib = Library::open_in_memory().unwrap();
        let flex = rank("", "", 0, 0, 0);
        record(&lib, &rank("GOLD", "II", 50, 10, 10), &flex, 1000).unwrap();
        let a = ranked_game(&lib, 1100, "Ranked Solo/Duo");
        let b = ranked_game(&lib, 3000, "Ranked Solo/Duo");
        // Two games since the last look: which got what is unknown.
        assert!(record(&lib, &rank("GOLD", "II", 90, 12, 10), &flex, 5000).unwrap().is_empty());
        assert!(lib.lp_change(a).unwrap().is_none() && lib.lp_change(b).unwrap().is_none());
        // A normal game since: the solo count did not move, nothing recorded.
        ranked_game(&lib, 6000, "Normal Draft");
        assert!(record(&lib, &rank("GOLD", "II", 90, 12, 10), &flex, 7000).unwrap().is_empty());
    }
}
