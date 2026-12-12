//! The game's gold, XP and CS over time from the League client's timeline
//! (read after the game): what each player had actually earned, minute by
//! minute, rather than the value of the items they held. Gives the team's
//! gold lead and my lead over my lane opponent.

use crate::db::{MatchTimeline, PlayerRow};
use serde::Serialize;

#[derive(Debug, Clone, PartialEq, Default, Serialize)]
pub struct Point {
    /// Seconds into the game.
    pub t: f64,
    /// My team's total gold earned minus the enemy team's.
    pub team: i32,
    /// My gold, XP and CS minus my lane opponent's (when there is one).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub gold: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub xp: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cs: Option<i32>,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize)]
pub struct GoldLine {
    /// One point per timeline frame (a minute apart), from the start.
    pub points: Vec<Point>,
    /// My champion and my lane opponent's, when known.
    pub me: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub opponent: Option<String>,
}

/// A match's gold line, from its stored players and timeline.
pub fn for_match(lib: &crate::Library, match_id: i64) -> crate::Result<Option<GoldLine>> {
    let Some(t) = lib.timeline(match_id)? else { return Ok(None) };
    Ok(build(&lib.players(match_id)?, &t))
}

/// `None` without frames or without knowing which player I am.
pub fn build(players: &[PlayerRow], t: &MatchTimeline) -> Option<GoldLine> {
    let tl = &t.timeline;
    if tl.frames.len() < 2 {
        return None;
    }
    let me_idx = players.iter().position(|p| p.is_me)?;
    let me = &players[me_idx];
    let me_pid = t.players.iter().position(|&i| i == me_idx as i64)? + 1;
    let player = |pid: usize| t.players.get(pid - 1).filter(|&&i| i >= 0).and_then(|&i| players.get(i as usize));
    // Which team each participant is on: from the stored player, else the
    // timeline's own order (1-5 blue, 6-10 red).
    let mine = |pid: usize| match player(pid) {
        Some(p) if !p.team.is_empty() => p.team == me.team,
        _ => (pid <= 5) == (me_pid <= 5),
    };
    let opp_pid = (1..=10).find(|&pid| !mine(pid) && !me.position.is_empty() && player(pid).is_some_and(|p| p.position == me.position));

    let points = tl
        .frames
        .iter()
        .enumerate()
        .map(|(i, frame)| {
            let at = |pid: usize| frame.get(pid - 1).copied().unwrap_or_default();
            let team = (1..=frame.len().min(10)).map(|pid| if mine(pid) { at(pid).gold } else { -at(pid).gold }).sum();
            let (gold, xp, cs) = match opp_pid {
                Some(o) => {
                    let (a, b) = (at(me_pid), at(o));
                    (Some(a.gold - b.gold), Some(a.xp - b.xp), Some(a.cs - b.cs))
                }
                None => (None, None, None),
            };
            Point { t: i as f64 * tl.step, team, gold, xp, cs }
        })
        .collect();
    Some(GoldLine { points, me: me.champion.clone(), opponent: opp_pid.and_then(player).map(|p| p.champion.clone()) })
}

#[cfg(test)]
mod tests {
    use super::*;
    use league::timeline::{Snapshot, Timeline};

    fn p(team: &str, me: bool, champ: &str, pos: &str) -> PlayerRow {
        PlayerRow { team: team.into(), is_me: me, champion: champ.into(), position: pos.into(), ..Default::default() }
    }

    #[test]
    fn earned_gold_xp_and_cs_against_team_and_lane() {
        let players = vec![p("CHAOS", true, "Darius", "TOP"), p("ORDER", false, "Garen", "TOP"), p("CHAOS", false, "Vi", "JUNGLE")];
        let snap = |gold: i32, xp: i32, cs: i32| Snapshot { gold, xp, cs, ..Default::default() };
        // Participant 1 is Garen (blue), 6 is me (red), 7 Vi (red); the rest unknown.
        let mut f0 = vec![snap(500, 0, 0); 10];
        let mut f1 = vec![snap(1500, 900, 10); 10];
        f1[0] = snap(1200, 800, 8); // Garen
        f1[5] = snap(1800, 1000, 12); // me
        f1[6] = snap(1700, 950, 9); // Vi
        f0[5] = snap(500, 0, 0);
        let mut map = vec![-1; 10];
        map[0] = 1;
        map[5] = 0;
        map[6] = 2;
        let t = MatchTimeline { timeline: Timeline { step: 60.0, frames: vec![f0, f1], ..Default::default() }, players: map };
        let g = build(&players, &t).unwrap();
        assert_eq!(g.points.len(), 2);
        assert_eq!(g.points[0].team, 0, "everyone starts even");
        // Red (6-10): 1800 + 1700 + 3 * 1500 = 8000; blue: 1200 + 4 * 1500 = 7200.
        assert_eq!((g.points[1].t, g.points[1].team), (60.0, 800));
        assert_eq!((g.points[1].gold, g.points[1].xp, g.points[1].cs), (Some(600), Some(200), Some(4)));
        assert_eq!(g.opponent.as_deref(), Some("Garen"));
    }

    #[test]
    fn without_a_lane_opponent_only_the_team() {
        let players = vec![p("ORDER", true, "Lux", "")];
        let frames = vec![vec![Snapshot::default(); 10], vec![Snapshot { gold: 900, ..Default::default() }; 10]];
        let mut map = vec![-1; 10];
        map[0] = 0;
        let t = MatchTimeline { timeline: Timeline { step: 60.0, frames, ..Default::default() }, players: map };
        let g = build(&players, &t).unwrap();
        assert_eq!((g.points[1].team, g.points[1].gold, g.opponent), (0, None, None));
    }
}
