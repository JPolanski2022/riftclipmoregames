//! The bigger picture around my deaths and fights, from the League client's
//! timeline and the events recorded during the game (after the game only):
//! what the enemy took while I was dead, whether my team was already a
//! player down, and what we took after winning a fight.

use crate::db::EventRow;
use league::events::{EventType, Involvement};
use league::timeline::{Kill, Timeline};
use serde::{Deserialize, Serialize};

/// Someone who died this long before me was dead before my fight began,
/// rather than lost in it.
const EARLIER_SECS: f64 = 12.0;
/// Getting back to the map after respawning.
const WALK_SECS: f64 = 10.0;
/// Kills this close in time and place are one fight.
const FIGHT_SECS: f64 = 15.0;
const FIGHT_DIST: f64 = 5_000.0;
/// What is taken this soon after a won fight came from winning it.
const CASH_IN_SECS: f64 = 60.0;

/// A fight my team won clearly (two kills or more ahead), with me in it.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct Fight {
    /// First and last kill, seconds into the game.
    pub t: f64,
    pub end: f64,
    pub ours: i32,
    pub theirs: i32,
    /// What we took during it or in the minute after ("dragon", "turret", …;
    /// "win" when it ended the game). Empty: nothing.
    pub took: Vec<String>,
}

/// Seconds a player stays dead on Summoner's Rift: a base by level, up to
/// half as much again as the game goes on. Close, not exact (it has changed
/// over the years, and some runes and items shorten it).
pub fn respawn_secs(level: i32, t: f64) -> f64 {
    let base = match level {
        ..=2 => 10.0,
        3 | 4 => 12.0,
        5 => 14.0,
        6 => 16.0,
        _ => level as f64 * 2.5 + 7.5,
    };
    let min = t / 60.0;
    let halves = |from: f64| (2.0 * (min - from)).ceil();
    let more = if min < 15.0 {
        0.0
    } else if min < 30.0 {
        halves(15.0) * 0.00425
    } else if min < 45.0 {
        0.1275 + halves(30.0) * 0.003
    } else {
        0.2175 + halves(45.0) * 0.0145
    };
    base * (1.0 + more.min(0.5))
}

/// A player's level at `t`: from the last snapshot before it.
pub fn level_at(tl: &Timeline, pid: i32, t: f64) -> Option<i32> {
    let i = ((t / tl.step.max(1.0)) as usize).min(tl.frames.len().checked_sub(1)?);
    tl.frames[i].get((pid - 1).max(0) as usize).map(|s| s.level).filter(|&l| l > 0)
}

/// How long the player who died in `k` was out.
pub fn out_for(tl: &Timeline, k: &Kill) -> f64 {
    respawn_secs(level_at(tl, k.victim, k.t).unwrap_or(1), k.t)
}

/// How many players fewer my team had when the fight I died in began: my
/// dead teammates minus their dead. Negative when we were ahead.
pub fn players_down(tl: &Timeline, death: &Kill, mine: &dyn Fn(i32) -> bool) -> i32 {
    let mut gone = std::collections::BTreeSet::new();
    for k in tl.kills.iter().filter(|k| k.victim != death.victim) {
        if k.t <= death.t - EARLIER_SECS && k.t + out_for(tl, k) > death.t {
            gone.insert(k.victim);
        }
    }
    gone.into_iter().map(|pid| if mine(pid) { 1 } else { -1 }).sum()
}

/// Whether the match's events hold objectives at all. A finished game always
/// has a tower or more, so none means they weren't recorded (imports).
pub fn objectives_known(events: &[EventRow]) -> bool {
    events.iter().any(|e| e.ty.is_objective())
}

/// The objectives and towers one side took between two game times, in order.
/// Voidgrubs come in threes and count once.
fn taken(events: &[EventRow], from: f64, to: f64, by_enemy: bool) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut hits: Vec<&EventRow> = events.iter().filter(|e| e.ty.is_objective() && e.involvement != Involvement::None && e.game_time >= from && e.game_time <= to).collect();
    hits.sort_by(|a, b| a.game_time.total_cmp(&b.game_time));
    for e in hits {
        let name = e.ty.as_str();
        if (e.involvement == Involvement::Enemy) == by_enemy && !(e.ty == EventType::Voidgrubs && out.iter().any(|x| x == name)) {
            out.push(name.to_string());
        }
    }
    out
}

/// What each side took while I was dead: (theirs, ours).
pub fn while_dead(tl: &Timeline, events: &[EventRow], death: &Kill) -> (Vec<String>, Vec<String>) {
    let back = death.t + out_for(tl, death) + WALK_SECS;
    (taken(events, death.t, back, true), taken(events, death.t, back, false))
}

/// The fights after `from` that my team won with me in them.
pub fn won_fights(tl: &Timeline, events: &[EventRow], me: i32, mine: &dyn Fn(i32) -> bool, from: f64) -> Vec<Fight> {
    let mut kills: Vec<&Kill> = tl.kills.iter().filter(|k| k.victim > 0).collect();
    kills.sort_by(|a, b| a.t.total_cmp(&b.t));
    let near = |a: &Kill, b: &Kill| ((a.x - b.x) as f64).hypot((a.y - b.y) as f64) <= FIGHT_DIST;
    let mut fights: Vec<Vec<&Kill>> = Vec::new();
    for k in kills {
        let same = fights.iter_mut().rev().find(|f| f.last().is_some_and(|l| k.t - l.t <= FIGHT_SECS) && f.iter().any(|o| near(o, k)));
        match same {
            Some(f) => f.push(k),
            None => fights.push(vec![k]),
        }
    }
    let ended = events.iter().find(|e| e.ty == EventType::GameEnd && e.detail == "Victory").map(|e| e.game_time);
    let mut out = Vec::new();
    for f in fights {
        let (t, end) = (f[0].t, f[f.len() - 1].t);
        let theirs = f.iter().filter(|k| mine(k.victim)).count() as i32;
        let ours = f.len() as i32 - theirs;
        if t < from || ours - theirs < 2 || !f.iter().any(|k| k.killer == me || k.victim == me || k.assisters.contains(&me)) {
            continue;
        }
        let mut took = taken(events, t, end + CASH_IN_SECS, false);
        if ended.is_some_and(|w| w >= t && w <= end + CASH_IN_SECS) {
            took.push("win".into());
        }
        out.push(Fight { t, end, ours, theirs, took });
    }
    out
}

/// When a player first went back to buy, unless a death took them there.
/// `None` too when the timeline has no purchases (read by older versions).
pub fn first_back(tl: &Timeline, pid: i32) -> Option<f64> {
    let t = tl.buys.iter().filter(|b| b.pid == pid && b.t > 90.0).map(|b| b.t).min_by(f64::total_cmp)?;
    (!tl.kills.iter().any(|k| k.victim == pid && k.t < t)).then_some(t)
}

#[cfg(test)]
mod tests {
    use super::*;
    use league::timeline::{Buy, Snapshot};

    fn kill(t: f64, x: i32, killer: i32, victim: i32, assisters: Vec<i32>) -> Kill {
        Kill { t, x, y: 5000, killer, victim, assisters }
    }
    fn event(t: f64, ty: EventType, inv: Involvement) -> EventRow {
        EventRow { id: 0, match_id: 1, game_event_id: None, ty, involvement: inv, rec_time: t + 100.0, game_time: t, detail: if ty == EventType::GameEnd { "Victory".into() } else { String::new() } }
    }
    /// Everyone at `level` the whole game; 1-5 are my team, and I am 1.
    fn game(level: i32, kills: Vec<Kill>) -> Timeline {
        Timeline { step: 60.0, frames: vec![vec![Snapshot { level, ..Default::default() }; 10]; 40], kills, ..Default::default() }
    }
    const MINE: fn(i32) -> bool = |pid| pid <= 5;

    #[test]
    fn respawn_grows_with_level_and_time() {
        assert_eq!(respawn_secs(1, 100.0), 10.0);
        assert_eq!(respawn_secs(6, 600.0), 16.0);
        assert_eq!(respawn_secs(18, 600.0), 52.5);
        assert!((respawn_secs(18, 30.0 * 60.0) - 52.5 * 1.1275).abs() < 0.01);
        assert!((respawn_secs(18, 60.0 * 60.0) - 78.75).abs() < 0.01, "half as much again at most");
    }

    #[test]
    fn what_fell_while_i_was_dead() {
        // Level 11 at 20:00: 35 s and 4.25%, and 10 s to walk: until about 1246.5.
        let tl = game(11, vec![kill(1200.0, 0, 6, 1, vec![])]);
        let ev = [
            event(1195.0, EventType::Turret, Involvement::Enemy), // before I died
            event(1240.0, EventType::Baron, Involvement::Enemy),
            event(1210.0, EventType::Turret, Involvement::Enemy),
            event(1220.0, EventType::Dragon, Involvement::Team),
            event(1230.0, EventType::Voidgrubs, Involvement::Enemy),
            event(1231.0, EventType::Voidgrubs, Involvement::Enemy),
            event(1260.0, EventType::Inhibitor, Involvement::Enemy), // back by then
            event(1215.0, EventType::ChampionKill, Involvement::Enemy),
        ];
        let (lost, got) = while_dead(&tl, &ev, &tl.kills[0]);
        assert_eq!(lost, ["turret", "voidgrubs", "baron"], "in the order they fell, grubs once");
        assert_eq!(got, ["dragon"]);
        assert!(objectives_known(&ev));
        assert!(!objectives_known(&ev[7..]));
    }

    #[test]
    fn only_players_lost_before_the_fight_count_as_missing() {
        let tl = game(11, vec![
            kill(1100.0, 0, 6, 2, vec![]),  // long back
            kill(1180.0, 0, 6, 3, vec![]),  // still dead
            kill(1195.0, 0, 6, 4, vec![]),  // fell in the same fight as me
            kill(1200.0, 0, 6, 1, vec![]),
        ]);
        assert_eq!(players_down(&tl, &tl.kills[3], &MINE), 1);
        let even = game(11, vec![kill(1180.0, 0, 6, 3, vec![]), kill(1181.0, 0, 3, 7, vec![]), kill(1200.0, 0, 6, 1, vec![])]);
        assert_eq!(players_down(&even, &even.kills[2], &MINE), 0, "one each");
    }

    #[test]
    fn won_fights_and_what_came_of_them() {
        let tl = game(11, vec![
            kill(1000.0, 0, 1, 6, vec![]), kill(1010.0, 500, 2, 7, vec![1]), kill(1012.0, 500, 8, 3, vec![]), kill(1020.0, 900, 2, 8, vec![]), // 3 for 1
            kill(1012.0, 14000, 4, 9, vec![]),                                       // far away: its own
            kill(1300.0, 0, 2, 6, vec![1]), kill(1305.0, 0, 2, 7, vec![]),           // 2 for 0, nothing after
            kill(1500.0, 0, 2, 6, vec![]), kill(1505.0, 0, 2, 7, vec![]),            // not mine
            kill(1700.0, 0, 1, 6, vec![]), kill(1705.0, 0, 7, 1, vec![]),            // even
            kill(2000.0, 0, 1, 6, vec![]), kill(2001.0, 0, 1, 7, vec![]),            // ends it
            kill(300.0, 0, 1, 6, vec![]), kill(305.0, 0, 1, 7, vec![]),              // laning
        ]);
        let ev = [event(1050.0, EventType::Dragon, Involvement::Assist), event(1060.0, EventType::Turret, Involvement::Enemy), event(1400.0, EventType::Turret, Involvement::Team), event(2030.0, EventType::GameEnd, Involvement::None)];
        let f = won_fights(&tl, &ev, 1, &MINE, 840.0);
        assert_eq!(f.iter().map(|f| (f.t, f.end, f.ours, f.theirs)).collect::<Vec<_>>(), [(1000.0, 1020.0, 3, 1), (1300.0, 1305.0, 2, 0), (2000.0, 2001.0, 2, 0)]);
        assert_eq!(f[0].took, ["dragon"]);
        assert!(f[1].took.is_empty());
        assert_eq!(f[2].took, ["win"]);
    }

    #[test]
    fn the_first_trip_back() {
        let mut tl = game(3, vec![kill(280.0, 0, 6, 2, vec![])]);
        tl.buys = [(5.0, 1), (250.0, 1), (251.0, 1), (290.0, 2)].map(|(t, pid)| Buy { t, pid, item: 1 }).to_vec();
        assert_eq!(first_back(&tl, 1), Some(250.0));
        assert_eq!(first_back(&tl, 2), None, "a death sent them");
        assert_eq!(first_back(&tl, 3), None);
    }
}
