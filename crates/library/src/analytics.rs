//! A few facts per match for the analytics pages (matchups, teammates,
//! trends, rank). Kept small, with short names: the website loads them for
//! every match at once. The analysis itself happens in the window
//! (`insights.js`), so the website and the desktop agree and times of day
//! are in the viewer's own time zone.

use crate::db::{MatchSummary, PlayerRow};
use crate::{Library, Result};
use serde::Serialize;

#[derive(Debug, Clone, PartialEq, Default, Serialize)]
pub struct Facts {
    /// My position ("TOP", "JUNGLE", "MIDDLE", "BOTTOM", "UTILITY"); empty
    /// when unknown or not Summoner's Rift.
    pub pos: String,
    /// The enemy champion in my position.
    pub opp: String,
    pub cs: i64,
    /// My ranked tier, division and LP at the time ("" when unranked).
    pub rk: (String, String, i64),
    /// Teammates and opponents: (Riot ID or name, champion).
    pub al: Vec<(String, String)>,
    pub en: Vec<(String, String)>,
    /// My lane's gold lead and my team's at 10 and 15 minutes, and the
    /// team's at the end (when recorded).
    pub l10: Option<i64>,
    pub l15: Option<i64>,
    pub g10: Option<i64>,
    pub g15: Option<i64>,
    pub ge: Option<i64>,
    /// From the game's timeline, when read (see `deaths`): my deaths by
    /// kind (gank, roam, lane, collapse, pick, executed).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dk: Option<[i32; 6]>,
    /// Ganks and roams on me while laning: (minute, zone).
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub dg: Vec<(i32, String)>,
    /// Deaths soon after a kill of my own, deaths on the enemy's half.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ov: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dp: Option<i32>,
    /// Deaths during which the enemy took a tower or objective, the same
    /// without towers, and deaths with my team already a player down; then
    /// fights won after laning, and those we took something from. Only when
    /// objectives were recorded.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dc: Option<[i32; 3]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub wf: Option<[i32; 2]>,
    /// Wards placed, CS lead at 10, minutes roaming while laning.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub wp: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub c10: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rm: Option<i32>,
    /// LP gained or lost in this ranked game, and my rank after it as one
    /// number (see `lp::lp_value`), when recorded.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lp: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lpv: Option<i64>,
    /// My end-of-game numbers against my team's and my lane opponent's,
    /// once the game's record has been read.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pf: Option<Perf>,
    /// My score (0-10, see `score`), my place in the lobby by it, and "MVP"
    /// or "ACE" when I was the best on my side.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sc: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sp: Option<usize>,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub sb: String,
    /// What became of my lead or deficit on my lane opponent (see
    /// `lead::Lead::verdict`), and my damage share for my gold share.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub lv: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lu: Option<f64>,
}

/// End-of-game numbers for the analytics: mine, my team's totals, and my
/// lane opponent's (0 when not known).
#[derive(Debug, Clone, PartialEq, Default, Serialize)]
pub struct Perf {
    /// Damage to champions, gold earned, damage taken (plus blocked, when
    /// read), vision score.
    pub dm: i64,
    pub gd: i64,
    pub tk: i64,
    pub vs: i64,
    /// My team's damage to champions, damage taken (as `tk`), and kills.
    pub tdm: i64,
    pub ttk: i64,
    pub tkl: i64,
    /// My lane opponent's damage to champions and gold.
    pub odm: i64,
    pub ogd: i64,
}

/// The value at `minute`: the last sample at or before it, if one is close
/// enough (the game may have ended, or samples may be missing).
fn at_minute(samples: &[(f64, i64)], minute: f64) -> Option<i64> {
    let t = minute * 60.0;
    samples.iter().rev().find(|(time, _)| *time <= t).filter(|(time, _)| t - time <= 45.0).map(|(_, v)| *v)
}

pub fn facts(lib: &Library, summary: &MatchSummary, players: &[PlayerRow]) -> Result<Facts> {
    let id = summary.row.id;
    let mut f = Facts::default();
    let who = |p: &PlayerRow| if p.riot_id.is_empty() { p.name.clone() } else { p.riot_id.clone() };
    if let Some(me) = players.iter().find(|p| p.is_me) {
        f.pos = me.position.clone();
        f.cs = me.cs;
        f.rk = (me.rank_tier.clone(), me.rank_division.clone(), me.rank_lp);
        for p in players.iter().filter(|p| !p.is_me) {
            let entry = (who(p), p.champion.clone());
            if p.team == me.team {
                f.al.push(entry);
            } else {
                if !me.position.is_empty() && p.position == me.position {
                    f.opp = p.champion.clone();
                }
                f.en.push(entry);
            }
        }
    }
    let timeline = lib.timeline(id)?;
    // Gold leads: gold actually earned, from the game's timeline when it has
    // been read; else the value of items, sampled during the game.
    if let Some(g) = timeline.as_ref().and_then(|t| crate::goldline::build(players, t)) {
        let lane: Vec<(f64, i64)> = g.points.iter().filter_map(|p| p.gold.map(|v| (p.t, v as i64))).collect();
        let team: Vec<(f64, i64)> = g.points.iter().map(|p| (p.t, p.team as i64)).collect();
        f.l10 = at_minute(&lane, 10.0);
        f.l15 = at_minute(&lane, 15.0);
        f.g10 = at_minute(&team, 10.0);
        f.g15 = at_minute(&team, 15.0);
        f.ge = team.last().map(|(_, v)| *v);
    } else {
        let lane = lib.lane_samples(id)?;
        let team: Vec<(f64, i64)> = lib.gold_samples(id)?.into_iter().map(|(_, game_time, diff)| (game_time, diff)).collect();
        f.l10 = at_minute(&lane, 10.0);
        f.l15 = at_minute(&lane, 15.0);
        f.g10 = at_minute(&team, 10.0);
        f.g15 = at_minute(&team, 15.0);
        f.ge = team.last().map(|(_, v)| *v);
    }
    let report = match &timeline {
        Some(t) => crate::deaths::report(players, t, &lib.events(id)?),
        None => None,
    };
    if let Some(r) = report {
        let mut dk = [0; 6];
        for d in &r.deaths {
            if let Some(i) = crate::deaths::KINDS.iter().position(|k| *k == d.kind) {
                dk[i] += 1;
            }
            if d.kind == "gank" || d.kind == "roam" {
                f.dg.push(((d.t / 60.0) as i32, d.zone.clone()));
            }
        }
        f.dk = Some(dk);
        f.ov = Some(r.deaths.iter().filter(|d| d.overstayed).count() as i32);
        f.dp = Some(r.deaths.iter().filter(|d| d.deep).count() as i32);
        if r.objectives {
            let n = |f: &dyn Fn(&crate::deaths::Death) -> bool| r.deaths.iter().filter(|d| f(d)).count() as i32;
            f.dc = Some([n(&|d| !d.lost.is_empty()), n(&|d| d.lost.iter().any(|x| x != "turret")), n(&|d| d.down > 0)]);
            f.wf = Some([r.fights.len() as i32, r.fights.iter().filter(|x| !x.took.is_empty()).count() as i32]);
        }
        f.wp = r.habits.wards_placed;
        f.c10 = r.habits.cs_diff10;
        f.rm = Some(r.habits.roam_minutes);
    }
    if let Some(me) = players.iter().find(|p| p.is_me) {
        if let Some(b) = me.build.as_ref().filter(|b| b.gold > 0 || b.damage > 0) {
            let taken = |b: &league::lcu::PlayerBuild| b.taken + b.mitigated;
            let team: Vec<&PlayerRow> = players.iter().filter(|p| p.team == me.team).collect();
            let opp = players.iter().find(|p| p.team != me.team && !me.position.is_empty() && p.position == me.position).and_then(|p| p.build.as_ref());
            f.pf = Some(Perf {
                dm: b.damage,
                gd: b.gold,
                tk: taken(b),
                vs: b.vision,
                tdm: team.iter().filter_map(|p| p.build.as_ref()).map(|b| b.damage).sum(),
                ttk: team.iter().filter_map(|p| p.build.as_ref()).map(taken).sum(),
                tkl: team.iter().map(|p| p.kills).sum(),
                odm: opp.map_or(0, |o| o.damage),
                ogd: opp.map_or(0, |o| o.gold),
            });
        }
    }
    if let Some(i) = players.iter().position(|p| p.is_me) {
        if let Some(s) = crate::score::for_match(&summary.row, players, timeline.as_ref()).swap_remove(i) {
            f.sc = Some(s.score);
            f.sp = Some(s.place);
            f.sb = s.badge;
        }
    }
    if let (Some(t), Some(i)) = (timeline.as_ref(), players.iter().position(|p| p.is_me)) {
        if let Some(l) = crate::lead::leads(players, t).swap_remove(i) {
            f.lv = l.verdict.to_string();
            f.lu = l.used;
        }
    }
    if let Some(c) = lib.lp_change(id)? {
        f.lp = Some(c.delta);
        f.lpv = crate::lp::lp_value(&c.after);
    }
    Ok(f)
}

/// A match as the analytics pages read it: the list's fields plus its facts.
/// The names match what the website loads, so one script reads both.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct InsightMatch {
    pub id: i64,
    pub started_at: i64,
    pub c: String,
    pub q: String,
    pub gm: String,
    pub r: String,
    pub k: i64,
    pub d: i64,
    pub a: i64,
    pub dur: f64,
    pub acct: String,
    pub f: Facts,
}

/// Every match with its facts, newest first.
pub fn all(lib: &Library) -> Result<Vec<InsightMatch>> {
    let summaries = lib.list_matches()?;
    let mut out = Vec::with_capacity(summaries.len());
    for s in summaries {
        let players = lib.players(s.row.id)?;
        let f = facts(lib, &s, &players)?;
        out.push(InsightMatch {
            id: s.row.id,
            started_at: s.row.started_at,
            c: s.row.champion,
            q: s.row.queue,
            gm: s.row.game_mode,
            r: s.row.result,
            k: s.kills,
            d: s.deaths,
            a: s.assists,
            // The game's own length when known: a highlight's video is much shorter.
            dur: if s.game_secs > 0.0 { s.game_secs } else { s.row.duration },
            acct: s.account,
            f,
        });
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::NewMatch;

    #[test]
    fn values_at_a_minute() {
        let s = [(0.0, 0), (300.0, 100), (595.0, 400), (620.0, 500), (900.0, -200)];
        assert_eq!(at_minute(&s, 10.0), Some(400));
        assert_eq!(at_minute(&s, 15.0), Some(-200));
        assert_eq!(at_minute(&s, 20.0), None, "the game had ended");
        assert_eq!(at_minute(&[], 10.0), None);
    }

    #[test]
    fn facts_of_a_match() {
        let mut lib = Library::open_in_memory().unwrap();
        let id = lib.insert_match(&NewMatch { started_at: 1, champion: "Ahri".into(), game_mode: "CLASSIC".into(), recording_path: None }).unwrap();
        let p = |team: &str, me: bool, riot: &str, champ: &str, pos: &str| PlayerRow {
            team: team.into(), is_me: me, riot_id: riot.into(), name: riot.split('#').next().unwrap().into(), champion: champ.into(), position: pos.into(),
            rank_tier: if me { "GOLD".into() } else { String::new() }, rank_division: if me { "II".into() } else { String::new() }, rank_lp: 40, cs: if me { 180 } else { 0 },
            ..Default::default()
        };
        lib.set_players(id, &[
            p("ORDER", true, "Me#EUW", "Ahri", "MIDDLE"),
            p("ORDER", false, "Duo#EUW", "Lee Sin", "JUNGLE"),
            p("CHAOS", false, "Them#EUW", "Zed", "MIDDLE"),
            p("CHAOS", false, "", "Vi", "JUNGLE"),
        ]).unwrap();
        for (t, diff, lane) in [(300.0, 100, Some(50)), (598.0, 900, Some(300)), (899.0, 1500, Some(-100)), (1500.0, 4000, None)] {
            lib.insert_gold_sample_with_lane(id, t, t, diff, lane).unwrap();
        }
        let m = all(&lib).unwrap().remove(0);
        assert_eq!((m.c.as_str(), m.f.pos.as_str(), m.f.opp.as_str(), m.f.cs), ("Ahri", "MIDDLE", "Zed", 180));
        assert_eq!(m.f.rk, ("GOLD".into(), "II".into(), 40));
        assert_eq!(m.f.al, [("Duo#EUW".to_string(), "Lee Sin".to_string())]);
        assert_eq!(m.f.en.len(), 2);
        assert_eq!(m.f.en[1].0, "", "a hidden name stays empty");
        assert_eq!((m.f.l10, m.f.l15, m.f.g10, m.f.g15, m.f.ge), (Some(300), Some(-100), Some(900), Some(1500), Some(4000)));        assert_eq!(m.f.pf, None, "no record read yet");

        let build = |damage, gold, taken| Some(league::lcu::PlayerBuild { damage, gold, taken, mitigated: 1000, vision: 30, ..Default::default() });
        lib.set_player_builds(id, &[build(20000, 12000, 15000), build(10000, 9000, 25000), build(18000, 11000, 14000), build(9000, 8000, 20000)]).unwrap();
        let mut rows = lib.players(id).unwrap();
        rows[0].kills = 6;
        rows[1].kills = 4;
        lib.set_players(id, &rows).unwrap();
        let m = all(&lib).unwrap().remove(0);
        assert_eq!(m.f.pf, Some(Perf { dm: 20000, gd: 12000, tk: 16000, vs: 30, tdm: 30000, ttk: 42000, tkl: 10, odm: 18000, ogd: 11000 }));
    }
}
