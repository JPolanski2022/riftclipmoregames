//! What each player did with a lead (or a deficit) over their lane
//! opponent, from the game's timeline: the gold gap minute by minute, where
//! it stood at 10 and 14 minutes and at the end, its peak and low, and what
//! followed: whether the lead was pressed, held or given back, how involved
//! the player was in the team's kills after laning, how often they died
//! while well ahead, and how much damage they got out of their gold.

use crate::db::{MatchTimeline, PlayerRow};
use serde::Serialize;

/// Laning is taken to end here (seconds).
pub const LANE_END: f64 = 14.0 * 60.0;
/// A lead (or deficit) this big counts as one (gold).
pub const BIG: i32 = 1200;
/// Deaths with at least this much lead count as "while ahead" (gold).
pub const AHEAD: i32 = 1000;

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Lead {
    /// The lane opponent's champion.
    pub opponent: String,
    /// The gold gap (mine minus theirs) at each timeline frame, a minute apart.
    pub series: Vec<i32>,
    /// The gap at 10 minutes, at the end of laning (14 minutes, or the end
    /// of a shorter game) and at the end.
    pub at10: Option<i32>,
    pub at14: i32,
    pub end: i32,
    /// The largest lead and deficit after the first few minutes, and when
    /// (seconds); 0 when never ahead / never behind.
    pub peak: i32,
    pub peak_t: f64,
    pub low: i32,
    pub low_t: f64,
    /// "pressed", "held", "gave_back", "came_back", "stayed_behind", "even".
    pub verdict: &'static str,
    /// Kill participation from the end of laning on (0-1), when the team got
    /// kills then.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub kp_after: Option<f64>,
    /// Deaths while at least `AHEAD` gold up on the lane opponent.
    pub deaths_ahead: i32,
    /// My share of my team's damage to champions divided by my share of its
    /// gold (1 = damage in line with gold), when the record has been read.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub used: Option<f64>,
}

/// A short line for a verdict.
pub fn verdict_text(v: &str) -> &'static str {
    match v {
        "pressed" => "Pressed the lead",
        "held" => "Held on to some of the lead",
        "gave_back" => "Gave the lead back",
        "came_back" => "Came back from behind",
        "stayed_behind" => "Stayed behind",
        _ => "An even game",
    }
}

/// Each player's lead story (in the order of `players`); `None` for players
/// without a lane opponent, or for every player when the timeline is too
/// short (under 15 minutes) or doesn't say who is who.
pub fn leads(players: &[PlayerRow], t: &MatchTimeline) -> Vec<Option<Lead>> {
    let tl = &t.timeline;
    let mut out = vec![None; players.len()];
    if tl.frames.len() < 16 || tl.step <= 0.0 {
        return out;
    }
    // Participant id (1-10) of each stored player.
    let pid_of = |i: usize| t.players.iter().position(|&x| x == i as i64).map(|p| p + 1);
    let frame_at = |secs: f64| ((secs / tl.step).round() as usize).min(tl.frames.len() - 1);
    let gold = |frame: usize, pid: usize| tl.frames[frame].get(pid - 1).map_or(0, |s| s.gold);
    let team_gold = |i: usize| -> i64 { players.iter().filter(|q| q.team == players[i].team).filter_map(|q| q.build.as_ref()).map(|b| b.gold).sum() };
    let team_damage = |i: usize| -> i64 { players.iter().filter(|q| q.team == players[i].team).filter_map(|q| q.build.as_ref()).map(|b| b.damage).sum() };
    for (i, me) in players.iter().enumerate() {
        if me.position.is_empty() {
            continue;
        }
        let Some(opp) = players.iter().position(|p| p.team != me.team && p.position == me.position) else { continue };
        let (Some(a), Some(b)) = (pid_of(i), pid_of(opp)) else { continue };
        let series: Vec<i32> = (0..tl.frames.len()).map(|f| gold(f, a) - gold(f, b)).collect();
        let end = *series.last().unwrap_or(&0);
        let at10 = (tl.frames.len() > frame_at(600.0)).then(|| series[frame_at(600.0)]);
        let at14 = series[frame_at(LANE_END)];
        // Peak and low after the first few minutes (starting gold is equal).
        let from = frame_at(240.0);
        let (mut peak, mut peak_f, mut low, mut low_f) = (0, from, 0, from);
        for (f, &v) in series.iter().enumerate().skip(from) {
            if v > peak {
                (peak, peak_f) = (v, f);
            }
            if v < low {
                (low, low_f) = (v, f);
            }
        }
        let (ahead, behind) = (peak >= BIG, low <= -BIG);
        let verdict = if behind && end >= 0 && (!ahead || low_f > peak_f || end >= peak * 2 / 5) {
            // Well behind at some point, level or ahead at the end (and not
            // by letting go of a lead won since).
            "came_back"
        } else if ahead {
            // What became of the biggest lead; one that turned into a
            // deficit was given back too, however far behind it ended.
            if end >= peak * 4 / 5 {
                "pressed"
            } else if end >= peak * 2 / 5 {
                "held"
            } else {
                "gave_back"
            }
        } else if behind {
            "stayed_behind"
        } else {
            "even"
        };
        // After laning: kills my team took part in, and my deaths while ahead.
        let lane_end_t = LANE_END.min(tl.frames.len() as f64 * tl.step);
        let my_pids: Vec<i32> = players
            .iter()
            .enumerate()
            .filter(|(_, p)| p.team == me.team)
            .filter_map(|(j, _)| pid_of(j).map(|p| p as i32))
            .collect();
        let team_kills_after = tl.kills.iter().filter(|k| k.t >= lane_end_t && my_pids.contains(&k.killer)).count();
        let mine_after = tl
            .kills
            .iter()
            .filter(|k| k.t >= lane_end_t && my_pids.contains(&k.killer) && (k.killer == a as i32 || k.assisters.contains(&(a as i32))))
            .count();
        let kp_after = (team_kills_after > 0).then(|| mine_after as f64 / team_kills_after as f64);
        let deaths_ahead = tl
            .kills
            .iter()
            .filter(|k| k.victim == a as i32)
            .filter(|k| {
                // The gap at the last frame before the death.
                let f = ((k.t / tl.step).floor() as usize).min(series.len() - 1);
                series[f] >= AHEAD
            })
            .count() as i32;
        let used = match (me.build.as_ref(), team_gold(i), team_damage(i)) {
            (Some(bd), g, d) if g > 0 && d > 0 && bd.gold > 0 => Some(((bd.damage as f64 / d as f64) / (bd.gold as f64 / g as f64) * 100.0).round() / 100.0),
            _ => None,
        };
        out[i] = Some(Lead {
            opponent: players[opp].champion.clone(),
            series,
            at10,
            at14,
            end,
            peak,
            peak_t: peak_f as f64 * tl.step,
            low,
            low_t: low_f as f64 * tl.step,
            verdict,
            kp_after,
            deaths_ahead,
            used,
        });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use league::lcu::PlayerBuild;
    use league::timeline::{Kill, Snapshot, Timeline};

    fn players() -> Vec<PlayerRow> {
        let p = |team: &str, pos: &str, champ: &str, damage, gold| PlayerRow {
            team: team.into(),
            position: pos.into(),
            champion: champ.into(),
            build: Some(PlayerBuild { damage, gold, ..Default::default() }),
            ..Default::default()
        };
        vec![p("ORDER", "MIDDLE", "Ahri", 30000, 12000), p("ORDER", "TOP", "Darius", 10000, 12000), p("CHAOS", "MIDDLE", "Zed", 15000, 12000), p("CHAOS", "TOP", "Garen", 15000, 12000)]
    }

    /// A timeline of `mins` minutes where the mid gap is `gap(minute)`.
    fn timeline(mins: usize, gap: impl Fn(usize) -> i32, kills: Vec<Kill>) -> MatchTimeline {
        let frames = (0..=mins)
            .map(|m| {
                let base = 500 + 400 * m as i32;
                vec![
                    Snapshot { gold: base + gap(m), ..Default::default() },
                    Snapshot { gold: base, ..Default::default() },
                    Snapshot { gold: base, ..Default::default() },
                    Snapshot { gold: base, ..Default::default() },
                ]
            })
            .collect();
        MatchTimeline { timeline: Timeline { step: 60.0, frames, kills, ..Default::default() }, players: vec![0, 1, 2, 3] }
    }

    fn kill(t: f64, killer: i32, victim: i32, assisters: Vec<i32>) -> Kill {
        Kill { t, killer, victim, assisters, ..Default::default() }
    }

    #[test]
    fn a_lead_pressed_held_or_given_back() {
        let ps = players();
        // Ahead 2000 by 14 and 4000 at the end.
        let l = leads(&ps, &timeline(28, |m| (m as i32 * 150).min(4000), vec![]))[0].clone().unwrap();
        assert_eq!((l.opponent.as_str(), l.at14, l.end, l.verdict), ("Zed", 2100, 4000, "pressed"));
        assert_eq!(l.at10, Some(1500));
        // Up 3000 at 15, back to 1500 by the end: held some.
        let up_then_down = |m: usize| if m <= 15 { m as i32 * 200 } else { 3000 - (m as i32 - 15) * 150 };
        assert_eq!(leads(&ps, &timeline(25, up_then_down, vec![]))[0].as_ref().unwrap().verdict, "held");
        // Up 3000 at 15, behind at the end.
        let thrown = |m: usize| if m <= 15 { m as i32 * 200 } else { 3000 - (m as i32 - 15) * 400 };
        let l = leads(&ps, &timeline(25, thrown, vec![]))[0].clone().unwrap();
        assert_eq!((l.verdict, l.peak, l.peak_t), ("gave_back", 3000, 900.0));
        // Thrown so far that it ended as a big deficit: still a lead given back.
        let l = leads(&ps, &timeline(30, |m| if m <= 15 { m as i32 * 250 } else { 3750 - (m as i32 - 15) * 350 }, vec![]))[0].clone().unwrap();
        assert_eq!((l.end, l.verdict), (-1500, "gave_back"));
        // A dip early on doesn't turn a big lead let go later into a comeback.
        let dip = |m: usize| if m == 5 { -1250 } else if m <= 20 { m as i32 * 250 } else { 5000 - (m as i32 - 20) * 490 };
        assert_eq!(leads(&ps, &timeline(30, dip, vec![]))[0].as_ref().unwrap().verdict, "gave_back");
        // The opponent's story is the mirror.
        assert_eq!(leads(&ps, &timeline(28, |m| (m as i32 * 150).min(4000), vec![]))[2].as_ref().unwrap().verdict, "stayed_behind");
    }

    #[test]
    fn behind_then_back_and_even_games() {
        let ps = players();
        let comeback = |m: usize| if m <= 14 { -(m as i32) * 150 } else { -2100 + (m as i32 - 14) * 300 };
        assert_eq!(leads(&ps, &timeline(25, comeback, vec![]))[0].as_ref().unwrap().verdict, "came_back");
        assert_eq!(leads(&ps, &timeline(25, |m| if m % 2 == 0 { 300 } else { -300 }, vec![]))[0].as_ref().unwrap().verdict, "even");
        assert!(leads(&ps, &timeline(12, |_| 0, vec![])).iter().all(Option::is_none), "too short");
    }

    #[test]
    fn follow_through_after_laning() {
        let ps = players();
        let kills = vec![
            kill(300.0, 1, 3, vec![]),        // during laning: not counted
            kill(900.0, 1, 3, vec![]),        // mine
            kill(1000.0, 2, 4, vec![1]),      // assisted
            kill(1100.0, 2, 4, vec![]),       // without me
            kill(1200.0, 3, 1, vec![]),       // I die, 2400 ahead
            kill(1250.0, 4, 2, vec![]),       // a teammate dies
        ];
        let l = leads(&ps, &timeline(25, |m| m as i32 * 120, kills))[0].clone().unwrap();
        assert_eq!(l.kp_after, Some(2.0 / 3.0));
        assert_eq!(l.deaths_ahead, 1);
        // 30k of 40k team damage (75%) on half the team's gold: 1.5.
        assert_eq!(l.used, Some(1.5));
        assert!(leads(&ps, &timeline(25, |_| 0, vec![]))[1].as_ref().unwrap().used.unwrap() < 1.0);
    }
}
