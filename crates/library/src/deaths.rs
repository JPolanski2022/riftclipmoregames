//! Looking back at a finished game: how each of my deaths happened and a few
//! habits, from the League client's timeline (read after the game only).
//!
//! Kinds of death:
//! - "gank": the enemy jungler took part, while laning (before 14:00);
//! - "roam": another enemy laner came over, while laning;
//! - "lane": only my lane opponent(s);
//! - "collapse": three or more enemies at once, at any time;
//! - "pick": one or two enemies, after laning;
//! - "executed": a tower, minion or monster, with no enemy champion helping.

use crate::db::{EventRow, MatchTimeline, PlayerRow};
use crate::macroplay::{self, Fight};
use league::timeline::Kill;
use serde::{Deserialize, Serialize};

/// Laning ends here (seconds).
pub const LANING_END: f64 = 14.0 * 60.0;
/// A death this soon after my own kill counts as staying too long.
const OVERSTAY_SECS: f64 = 20.0;
/// The map's size: blue's base is at (0, 0), red's at the far corner.
const MAP: i32 = 14_870;

pub const KINDS: [&str; 6] = ["gank", "roam", "lane", "collapse", "pick", "executed"];

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct Death {
    /// Seconds into the game.
    pub t: f64,
    pub x: i32,
    pub y: i32,
    pub kind: String,
    /// Where: "top", "mid", "bot", "river", "jungle", "base".
    pub zone: String,
    /// On the enemy's half of the map.
    pub deep: bool,
    /// The enemies who took part, killer first (champions).
    pub by: Vec<String>,
    /// Within a few seconds of a kill of my own.
    pub overstayed: bool,
    /// What the enemy took while I was dead, and what my team took
    /// ("dragon", "turret", …), in order.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub lost: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub got: Vec<String>,
    /// How many players fewer my team had when the fight began (never below 0).
    #[serde(default, skip_serializing_if = "is_zero")]
    pub down: i32,
    /// How many levels the highest of them had on me (never below 0).
    #[serde(default, skip_serializing_if = "is_zero")]
    pub levels: i32,
}

fn is_zero(n: &i32) -> bool {
    *n == 0
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct Habits {
    /// My CS, and my lead in CS and gold over my lane opponent, at 10 and 15
    /// minutes (when there is one).
    pub cs10: Option<i32>,
    pub cs_diff10: Option<i32>,
    pub gold_diff10: Option<i32>,
    pub gold_diff15: Option<i32>,
    /// Unknown (None) when neither the timeline nor the game record has them.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wards_placed: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wards_killed: Option<i32>,
    /// Minutes between 3:00 and 14:00 spent away from my lane (laners only).
    pub roam_minutes: i32,
    /// When I and my lane opponent first went back to buy (seconds).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub back: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub back_opp: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct Report {
    pub deaths: Vec<Death>,
    pub habits: Habits,
    /// Fights after laning that my team won with me in them.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub fights: Vec<Fight>,
    /// Whether objectives and towers were recorded, so that nothing in
    /// `lost` or `took` means nothing was taken.
    #[serde(default)]
    pub objectives: bool,
}

/// A match's report, from its stored players and timeline.
pub fn for_match(lib: &crate::Library, match_id: i64) -> crate::Result<Option<Report>> {
    let Some(t) = lib.timeline(match_id)? else { return Ok(None) };
    Ok(report(&lib.players(match_id)?, &t, &lib.events(match_id)?))
}

/// Where on Summoner's Rift a spot is.
pub fn zone(x: i32, y: i32) -> &'static str {
    if (x < 3600 && y < 3600) || (x > MAP - 3600 && y > MAP - 3600) {
        "base"
    } else if (x < 2300 && y > 3600) || (y > MAP - 2300 && x < MAP - 3600) {
        "top"
    } else if (y < 2300 && x > 3600) || (x > MAP - 2300 && y < MAP - 3600) {
        "bot"
    } else if (x - y).abs() < 1400 {
        "mid"
    } else if (x + y - MAP).abs() < 1200 {
        "river"
    } else {
        "jungle"
    }
}

/// The lane zone a position plays in.
fn lane_of(position: &str) -> Option<&'static str> {
    match position {
        "TOP" => Some("top"),
        "MIDDLE" | "MID" => Some("mid"),
        "BOTTOM" | "UTILITY" | "ADC" | "SUPPORT" => Some("bot"),
        _ => None,
    }
}

/// Look back at my deaths and habits in a match. `None` without a timeline
/// or without knowing which player I am in it.
pub fn report(players: &[PlayerRow], t: &MatchTimeline, events: &[EventRow]) -> Option<Report> {
    let me_idx = players.iter().position(|p| p.is_me)? as i64;
    let me_pid = t.players.iter().position(|&i| i == me_idx)? as i32 + 1;
    let me = &players[me_idx as usize];
    let player = |pid: i32| -> Option<&PlayerRow> {
        let i = *t.players.get((pid - 1).max(0) as usize)?;
        (pid >= 1 && i >= 0).then(|| players.get(i as usize)).flatten()
    };
    let enemy = |pid: i32| player(pid).is_some_and(|p| p.team != me.team);
    // A participant's side: from the stored player, else the timeline's own order.
    let mine = |pid: i32| match player(pid) {
        Some(p) if !p.team.is_empty() => p.team == me.team,
        _ => (pid <= 5) == (me_pid <= 5),
    };
    let my_lane = lane_of(&me.position);
    let is_lane_opp = |p: &PlayerRow| match my_lane {
        Some("bot") => lane_of(&p.position) == Some("bot"),
        Some(_) => p.position == me.position,
        None => false,
    };
    let tl = &t.timeline;
    let my_kills: Vec<f64> = tl.kills.iter().filter(|k| k.killer == me_pid).map(|k| k.t).collect();

    let mut deaths = Vec::new();
    for k in tl.kills.iter().filter(|k| k.victim == me_pid) {
        let mut d = classify(k, &|pid| enemy(pid), &|pid| player(pid), &is_lane_opp, my_lane.is_some(), &me.team, &my_kills);
        (d.lost, d.got) = macroplay::while_dead(tl, events, k);
        d.down = macroplay::players_down(tl, k, &mine).max(0);
        let theirs = std::iter::once(k.killer).chain(k.assisters.iter().copied()).filter(|&p| enemy(p)).filter_map(|p| macroplay::level_at(tl, p, k.t)).max();
        if let (Some(m), Some(o)) = (macroplay::level_at(tl, me_pid, k.t), theirs) {
            d.levels = (o - m).max(0);
        }
        deaths.push(d);
    }

    // Habits.
    // The client's timeline usually carries no ward events; then wards placed
    // come from the game record and wards killed stay unknown.
    let has_ward_events = tl.wards_placed.iter().chain(&tl.wards_killed).any(|&n| n > 0);
    let mut h = if has_ward_events {
        Habits {
            wards_placed: Some(*tl.wards_placed.get(me_pid as usize - 1).unwrap_or(&0)),
            wards_killed: Some(*tl.wards_killed.get(me_pid as usize - 1).unwrap_or(&0)),
            ..Default::default()
        }
    } else {
        let build = me.build.as_ref();
        Habits {
            wards_placed: build.map(|b| b.wards as i32),
            // Only in records read with the fuller end-of-game numbers.
            wards_killed: build.filter(|b| b.stats_v >= 2).map(|b| b.wards_killed as i32),
            ..Default::default()
        }
    };
    let opp_pid = (1..=10).find(|&pid| enemy(pid) && player(pid).is_some_and(|p| !me.position.is_empty() && p.position == me.position));
    let at = |pid: i32, min: f64| if tl.frames.len() as f64 > min * 60.0 / tl.step.max(1.0) { tl.at(pid, min * 60.0) } else { None };
    if let Some(mine) = at(me_pid, 10.0) {
        h.cs10 = Some(mine.cs);
        if let Some(o) = opp_pid.and_then(|o| at(o, 10.0)) {
            h.cs_diff10 = Some(mine.cs - o.cs);
            h.gold_diff10 = Some(mine.gold - o.gold);
        }
    }
    if let (Some(mine), Some(o)) = (at(me_pid, 15.0), opp_pid.and_then(|o| at(o, 15.0))) {
        h.gold_diff15 = Some(mine.gold - o.gold);
    }
    if let Some(lane) = my_lane.filter(|_| me.position != "JUNGLE") {
        for min in 3..14 {
            if let Some(s) = at(me_pid, min as f64) {
                let z = zone(s.x, s.y);
                if z != lane && z != "base" {
                    h.roam_minutes += 1;
                }
            }
        }
    }
    h.back = macroplay::first_back(tl, me_pid);
    h.back_opp = opp_pid.and_then(|o| macroplay::first_back(tl, o));
    let fights = macroplay::won_fights(tl, events, me_pid, &mine, LANING_END);
    Some(Report { deaths, habits: h, fights, objectives: macroplay::objectives_known(events) })
}

fn classify<'a>(
    k: &Kill,
    enemy: &dyn Fn(i32) -> bool,
    player: &dyn Fn(i32) -> Option<&'a PlayerRow>,
    is_lane_opp: &dyn Fn(&PlayerRow) -> bool,
    laner: bool,
    my_team: &str,
    my_kills: &[f64],
) -> Death {
    let mut involved: Vec<i32> = std::iter::once(k.killer).chain(k.assisters.iter().copied()).filter(|&pid| enemy(pid)).collect();
    involved.dedup();
    let people: Vec<&PlayerRow> = involved.iter().filter_map(|&pid| player(pid)).collect();
    let jungler = people.iter().any(|p| p.position == "JUNGLE");
    let all_lane = !people.is_empty() && people.iter().all(|p| is_lane_opp(p));
    let kind = if people.is_empty() {
        "executed"
    } else if people.len() >= 3 {
        "collapse"
    } else if k.t < LANING_END && laner && jungler {
        "gank"
    } else if k.t < LANING_END && laner && all_lane {
        "lane"
    } else if k.t < LANING_END && laner {
        "roam"
    } else {
        "pick"
    };
    // Blue (ORDER) plays from the bottom-left corner.
    let deep = if my_team == "CHAOS" { k.x + k.y < MAP } else { k.x + k.y > MAP };
    Death {
        t: k.t,
        x: k.x,
        y: k.y,
        kind: kind.into(),
        zone: zone(k.x, k.y).into(),
        deep: deep && zone(k.x, k.y) != "river",
        by: people.iter().map(|p| p.champion.clone()).collect(),
        overstayed: my_kills.iter().any(|&m| m <= k.t && k.t - m <= OVERSTAY_SECS),
        ..Default::default()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use league::timeline::{Snapshot, Timeline};

    fn p(team: &str, me: bool, champ: &str, pos: &str) -> PlayerRow {
        PlayerRow { team: team.into(), is_me: me, champion: champ.into(), position: pos.into(), ..Default::default() }
    }

    fn game() -> (Vec<PlayerRow>, MatchTimeline) {
        let players = vec![
            p("ORDER", true, "Ahri", "MIDDLE"),
            p("ORDER", false, "Vi", "JUNGLE"),
            p("CHAOS", false, "Zed", "MIDDLE"),
            p("CHAOS", false, "Lee Sin", "JUNGLE"),
            p("CHAOS", false, "Darius", "TOP"),
            p("CHAOS", false, "Thresh", "UTILITY"),
        ];
        let kill = |t: f64, x: i32, y: i32, killer: i32, victim: i32, assisters: Vec<i32>| Kill { t, x, y, killer, victim, assisters };
        let mut frames = Vec::new();
        for min in 0..16 {
            let mut s = vec![Snapshot::default(); 10];
            s[0] = Snapshot { x: if min == 6 { 3000 } else { 7400 }, y: if min == 6 { 9000 } else { 7400 }, gold: 500 + min * 400, cs: min * 8, ..Default::default() };
            s[2] = Snapshot { x: 7500, y: 7500, gold: 500 + min * 350, cs: min * 7, ..Default::default() };
            frames.push(s);
        }
        let timeline = Timeline {
            step: 60.0,
            frames,
            kills: vec![
                kill(200.0, 7600, 7700, 3, 1, vec![]),          // Zed alone, mid: lane
                kill(300.0, 7000, 7100, 1, 3, vec![]),          // my kill
                kill(312.0, 7800, 7900, 4, 1, vec![3]),         // Lee Sin + Zed, right after my kill: gank
                kill(500.0, 2000, 12000, 5, 1, vec![]),         // Darius came mid-game top: roam
                kill(1200.0, 9000, 9500, 3, 1, vec![4, 5]),     // three: collapse
                kill(1300.0, 10000, 8000, 6, 1, vec![]),        // one, late, their side: pick
                kill(1400.0, 1000, 1000, 0, 1, vec![]),         // tower: executed
            ],
            wards_placed: vec![7, 0, 0, 0, 0, 0, 0, 0, 0, 0],
            wards_killed: vec![2, 0, 0, 0, 0, 0, 0, 0, 0, 0],
            ..Default::default()
        };
        // Participant ids 1-6 are players 0-5.
        (players, MatchTimeline { timeline, players: vec![0, 1, 2, 3, 4, 5, -1, -1, -1, -1] })
    }

    #[test]
    fn deaths_are_told_apart() {
        let (players, t) = game();
        let r = report(&players, &t, &[]).unwrap();
        let kinds: Vec<&str> = r.deaths.iter().map(|d| d.kind.as_str()).collect();
        assert_eq!(kinds, vec!["lane", "gank", "roam", "collapse", "pick", "executed"]);
        assert_eq!(r.deaths[1].by, vec!["Lee Sin", "Zed"], "killer first");
        assert!(r.deaths[1].overstayed, "12 s after my own kill");
        assert!(!r.deaths[0].overstayed);
        assert_eq!(r.deaths[2].zone, "top");
        assert!(r.deaths[4].deep, "on their half");
        assert_eq!(r.deaths[5].zone, "base");
    }

    #[test]
    fn deaths_know_what_they_cost() {
        let (players, mut t) = game();
        for (min, f) in t.timeline.frames.iter_mut().enumerate() {
            for (i, s) in f.iter_mut().enumerate() {
                s.level = min as i32 / 2 + if i == 2 { 3 } else { 1 }; // Zed two ahead
            }
        }
        t.timeline.kills.insert(0, Kill { t: 185.0, killer: 3, victim: 2, ..Default::default() }); // Vi, 15 s before me
        let ev = |t: f64, ty| EventRow { id: 0, match_id: 1, game_event_id: None, ty, involvement: league::events::Involvement::Enemy, rec_time: t, game_time: t, detail: String::new() };
        let r = report(&players, &t, &[ev(330.0, league::events::EventType::Dragon), ev(700.0, league::events::EventType::Turret)]).unwrap();
        assert_eq!((r.deaths[0].down, r.deaths[0].levels), (0, 2), "Vi was back after 10 s");
        assert_eq!(r.deaths[1].lost, ["dragon"]);
        assert!(r.deaths[2].lost.is_empty() && r.objectives);
        assert!(!report(&players, &t, &[]).unwrap().objectives, "not recorded: no claim either way");
        // Reports stored online by older versions still read.
        let old: Report = serde_json::from_str(r#"{"deaths":[],"habits":{"cs10":null,"cs_diff10":null,"gold_diff10":null,"gold_diff15":null,"roam_minutes":0}}"#).unwrap();
        assert!(!old.objectives);
    }

    #[test]
    fn habits_against_the_lane_opponent() {
        let (players, t) = game();
        let h = report(&players, &t, &[]).unwrap().habits;
        assert_eq!(h.cs10, Some(80));
        assert_eq!(h.cs_diff10, Some(10));
        assert_eq!(h.gold_diff10, Some(500));
        assert_eq!(h.gold_diff15, Some(750));
        assert_eq!((h.wards_placed, h.wards_killed), (Some(7), Some(2)));
        assert_eq!(h.roam_minutes, 1, "minute 6 away from mid");
    }

    #[test]
    fn wards_fall_back_to_the_game_record() {
        let (mut players, mut t) = game();
        t.timeline.wards_placed = vec![0; 10];
        t.timeline.wards_killed = vec![0; 10];
        let h = report(&players, &t, &[]).unwrap().habits;
        assert_eq!((h.wards_placed, h.wards_killed), (None, None), "unknown, not zero");
        players[0].build = Some(league::lcu::PlayerBuild { wards: 9, ..Default::default() });
        let h = report(&players, &t, &[]).unwrap().habits;
        assert_eq!((h.wards_placed, h.wards_killed), (Some(9), None));
    }

    #[test]
    fn zones() {
        assert_eq!(zone(500, 500), "base");
        assert_eq!(zone(1500, 9000), "top");
        assert_eq!(zone(9000, 1500), "bot");
        assert_eq!(zone(7400, 7400), "mid");
        assert_eq!(zone(4500, 10300), "river");
        assert_eq!(zone(4000, 7000), "jungle");
    }
}
