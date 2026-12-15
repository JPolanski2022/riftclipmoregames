//! A 0-10 score for each player's game, from the end-of-game numbers.
//!
//! Every player is measured against the other nine: for each of a handful of
//! numbers (KDA, kill participation, damage, gold, CS, vision, what they
//! soaked up, objectives, crowd control and healing), how far above or below
//! the lobby's average they were, in standard deviations. Those are weighed
//! by role (a support is not judged on CS, a top laner is judged more on
//! what they soak up), averaged, and put on a 0-10 scale around 5.5, with a
//! little for winning or losing. The best on the winning side is the MVP, the
//! best on the losing side the ACE.

use crate::db::PlayerRow;
use crate::lead::Lead;
use serde::Serialize;

/// One player's score, with what went into it.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Score {
    /// 0.0 to 10.0, one decimal.
    pub score: f64,
    /// Place in the lobby by score (1 = best).
    pub place: usize,
    /// "MVP", "ACE" or "".
    pub badge: String,
    /// Each number that counted: its name, its weight (shares summing to 1),
    /// and how far from the lobby's average the player was (standard
    /// deviations, -2.5 to 2.5).
    pub parts: Vec<Part>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Part {
    pub key: &'static str,
    pub label: &'static str,
    pub weight: f64,
    pub z: f64,
}

const METRICS: [(&str, &str); 13] = [
    ("kda", "KDA"),
    ("kp", "Kill participation"),
    ("damage", "Damage to champions"),
    ("gold", "Gold"),
    ("cs", "CS"),
    ("vision", "Vision"),
    ("tank", "Damage soaked up"),
    ("objectives", "Objective damage"),
    ("cc", "Crowd control"),
    ("heal", "Healing and shields"),
    // From the game's timeline (see `lead`), against the lane opponent.
    ("lane", "Lane lead at 14 min"),
    ("pressed", "Lead change after laning"),
    ("used", "Damage for your gold"),
];

/// Weights by role, in the order of `METRICS`.
/// (Shares of the numbers known for a game: when the timeline hasn't been
/// read, the last three drop out and the rest are scaled up to make 1.)
fn weights(position: &str) -> [f64; 13] {
    match position.to_ascii_uppercase().as_str() {
        //            kda   kp   dmg  gold   cs  vis  tank  obj   cc  heal  lane press used
        "TOP" => [0.20, 0.10, 0.18, 0.10, 0.12, 0.04, 0.14, 0.08, 0.04, 0.00, 0.08, 0.06, 0.06],
        "JUNGLE" => [0.20, 0.20, 0.10, 0.08, 0.05, 0.10, 0.08, 0.15, 0.04, 0.00, 0.06, 0.06, 0.04],
        "MIDDLE" => [0.20, 0.14, 0.24, 0.10, 0.14, 0.05, 0.03, 0.07, 0.03, 0.00, 0.08, 0.06, 0.08],
        "BOTTOM" => [0.20, 0.14, 0.26, 0.12, 0.16, 0.04, 0.00, 0.08, 0.00, 0.00, 0.08, 0.06, 0.08],
        "UTILITY" => [0.20, 0.25, 0.08, 0.00, 0.00, 0.15, 0.08, 0.00, 0.12, 0.12, 0.04, 0.04, 0.00],
        _ => [0.20, 0.15, 0.20, 0.10, 0.10, 0.08, 0.07, 0.05, 0.03, 0.02, 0.06, 0.05, 0.05],
    }
}

/// Scores for `players` (in the same order), or all `None` when the game
/// can't be scored: not two teams of equal size, or end-of-game numbers
/// missing for some. `winner` is the winning team ("ORDER"/"CHAOS") when
/// known; `minutes` the game's length; `leads` each player's lead story
/// (from the timeline, when read).
pub fn score(players: &[PlayerRow], minutes: f64, winner: Option<&str>, leads: &[Option<Lead>]) -> Vec<Option<Score>> {
    let none = vec![None; players.len()];
    let teams: Vec<&str> = {
        let mut t: Vec<&str> = players.iter().map(|p| p.team.as_str()).collect();
        t.sort_unstable();
        t.dedup();
        t
    };
    let size = |t: &str| players.iter().filter(|p| p.team == t).count();
    if teams.len() != 2 || size(teams[0]) != size(teams[1]) || size(teams[0]) < 3 || minutes < 5.0 {
        return none;
    }
    if players.iter().any(|p| p.build.as_ref().is_none_or(|b| b.gold == 0 && b.damage == 0)) {
        return none;
    }
    let full = players.iter().all(|p| p.build.as_ref().is_some_and(|b| b.stats_v >= 2));
    let team_kills = |t: &str| players.iter().filter(|p| p.team == t).map(|p| p.kills).sum::<i64>().max(1) as f64;
    // Each player's raw numbers, in the order of METRICS (None: not known).
    let raw: Vec<[Option<f64>; 13]> = players
        .iter()
        .enumerate()
        .map(|(i, p)| {
            let lead = leads.get(i).and_then(Option::as_ref);
            let b = p.build.as_ref().expect("checked above");
            let per_min = |v: i64| v as f64 / minutes;
            let kda = (p.kills + p.assists) as f64 / p.deaths.max(1) as f64;
            [
                // Spread out the very high ones (a deathless game).
                Some((1.0 + kda).ln()),
                Some((p.kills + p.assists) as f64 / team_kills(&p.team)),
                Some(per_min(b.damage)),
                Some(per_min(b.gold)),
                Some(per_min(p.cs)),
                Some(per_min(b.vision)),
                Some(per_min(b.taken + if full { b.mitigated } else { 0 })),
                full.then(|| per_min(b.objectives)),
                full.then(|| per_min(b.cc)),
                full.then(|| per_min(b.healing + b.shielding)),
                lead.map(|l| l.at14 as f64),
                lead.map(|l| (l.end - l.at14) as f64),
                lead.and_then(|l| l.used),
            ]
        })
        .collect();
    // How far from the lobby's average, per number.
    let mut z = vec![[None::<f64>; 13]; players.len()];
    for m in 0..METRICS.len() {
        let vals: Vec<f64> = raw.iter().filter_map(|r| r[m]).collect();
        if vals.len() != players.len() {
            continue;
        }
        let mean = vals.iter().sum::<f64>() / vals.len() as f64;
        let sd = (vals.iter().map(|v| (v - mean).powi(2)).sum::<f64>() / vals.len() as f64).sqrt();
        for (i, v) in vals.iter().enumerate() {
            z[i][m] = Some(if sd > 1e-9 { ((v - mean) / sd).clamp(-2.5, 2.5) } else { 0.0 });
        }
    }
    let mut scores: Vec<(f64, Vec<Part>)> = players
        .iter()
        .zip(&z)
        .map(|(p, zs)| {
            let w = weights(&p.position);
            let total: f64 = (0..METRICS.len()).filter(|&m| zs[m].is_some()).map(|m| w[m]).sum();
            let parts: Vec<Part> = (0..METRICS.len())
                .filter_map(|m| {
                    let z = zs[m]?;
                    (w[m] > 0.0).then(|| Part { key: METRICS[m].0, label: METRICS[m].1, weight: w[m] / total, z: (z * 100.0).round() / 100.0 })
                })
                .collect();
            let s: f64 = parts.iter().map(|x| x.weight * x.z).sum();
            let won = winner.map(|t| if t == p.team { 0.6 } else { -0.6 }).unwrap_or(0.0);
            (((5.5 + 1.8 * s + won).clamp(0.0, 10.0) * 10.0).round() / 10.0, parts)
        })
        .collect();
    // Places, and the best on each side.
    let mut order: Vec<usize> = (0..players.len()).collect();
    order.sort_by(|&a, &b| scores[b].0.total_cmp(&scores[a].0));
    let best = |pred: &dyn Fn(&PlayerRow) -> bool| order.iter().copied().find(|&i| pred(&players[i]));
    let (mvp, ace) = match winner {
        Some(w) => (best(&|p| p.team == w), best(&|p| p.team != w)),
        None => (None, None),
    };
    let mut out = none;
    for (place, &i) in order.iter().enumerate() {
        let (score, parts) = std::mem::take(&mut scores[i]);
        let badge = if Some(i) == mvp { "MVP" } else if Some(i) == ace { "ACE" } else { "" };
        out[i] = Some(Score { score, place: place + 1, badge: badge.into(), parts });
    }
    out
}

/// The winning team of a match: from my result and my team.
pub fn winner<'a>(players: &'a [PlayerRow], result: &str) -> Option<&'a str> {
    let me = players.iter().find(|p| p.is_me)?;
    match result {
        "win" => Some(me.team.as_str()),
        "loss" => players.iter().find(|p| p.team != me.team).map(|p| p.team.as_str()),
        _ => None,
    }
}

/// Scores for a stored match, with its timeline when it has been read.
pub fn for_match(row: &crate::db::MatchRow, players: &[PlayerRow], timeline: Option<&crate::db::MatchTimeline>) -> Vec<Option<Score>> {
    let leads = timeline.map(|t| crate::lead::leads(players, t)).unwrap_or_default();
    score(players, row.duration / 60.0, winner(players, &row.result), &leads)
}

#[cfg(test)]
mod tests {
    use super::*;
    use league::lcu::PlayerBuild;

    fn player(team: &str, pos: &str, k: i64, d: i64, a: i64, damage: i64, gold: i64, cs: i64, vision: i64) -> PlayerRow {
        PlayerRow {
            team: team.into(),
            position: pos.into(),
            kills: k,
            deaths: d,
            assists: a,
            cs,
            build: Some(PlayerBuild { damage, gold, vision, taken: 20000, stats_v: 2, mitigated: 10000, ..Default::default() }),
            ..Default::default()
        }
    }

    fn lobby() -> Vec<PlayerRow> {
        let roles = ["TOP", "JUNGLE", "MIDDLE", "BOTTOM", "UTILITY"];
        let mut v = Vec::new();
        for (t, team) in ["ORDER", "CHAOS"].iter().enumerate() {
            for (i, r) in roles.iter().enumerate() {
                let support = *r == "UTILITY";
                v.push(player(team, r, 4 + t as i64, 4, 6, if support { 8000 } else { 20000 }, if support { 8000 } else { 11000 }, if support { 30 } else { 200 }, if support { 70 } else { 20 + i as i64 }));
            }
        }
        v
    }

    #[test]
    fn an_even_lobby_scores_around_the_middle_and_winning_lifts_it() {
        let players = lobby();
        let s = score(&players, 30.0, Some("ORDER"), &[]);
        let s: Vec<Score> = s.into_iter().map(Option::unwrap).collect();
        for (p, x) in players.iter().zip(&s) {
            assert!((3.5..=7.5).contains(&x.score), "{} {}: {}", p.team, p.position, x.score);
            assert!((x.parts.iter().map(|p| p.weight).sum::<f64>() - 1.0).abs() < 1e-9);
        }
        let avg = |t: &str| players.iter().zip(&s).filter(|(p, _)| p.team == t).map(|(_, x)| x.score).sum::<f64>() / 5.0;
        assert!(avg("ORDER") > avg("CHAOS") + 0.5, "the winners are ahead");
        assert_eq!(s.iter().filter(|x| x.badge == "MVP").count(), 1);
        assert_eq!(s.iter().filter(|x| x.badge == "ACE").count(), 1);
        let mut places: Vec<usize> = s.iter().map(|x| x.place).collect();
        places.sort_unstable();
        assert_eq!(places, (1..=10).collect::<Vec<_>>());
    }

    #[test]
    fn a_standout_game_scores_high_and_a_poor_one_low() {
        let mut players = lobby();
        // Mid: 12/1/8, twice the damage, more gold and CS.
        players[2] = player("ORDER", "MIDDLE", 12, 1, 8, 45000, 16000, 280, 30);
        // Enemy bot: 0/9/1, little damage.
        players[8] = player("CHAOS", "BOTTOM", 0, 9, 1, 6000, 7000, 120, 10);
        let s = score(&players, 30.0, Some("ORDER"), &[]);
        let mid = s[2].as_ref().unwrap();
        let bot = s[8].as_ref().unwrap();
        assert!(mid.score >= 8.5, "{}", mid.score);
        assert_eq!((mid.place, mid.badge.as_str()), (1, "MVP"));
        assert!(bot.score <= 3.0, "{}", bot.score);
        assert_eq!(bot.place, 10);
    }

    #[test]
    fn supports_are_judged_on_their_job() {
        let mut players = lobby();
        // A support with lots of vision and assists but little damage, gold or CS.
        players[4] = player("ORDER", "UTILITY", 1, 3, 20, 7000, 7500, 25, 110);
        let s = score(&players, 30.0, None, &[]);
        assert!(s[4].as_ref().unwrap().score >= 6.5, "{}", s[4].as_ref().unwrap().score);
        assert!(s[4].as_ref().unwrap().parts.iter().all(|p| p.key != "cs" && p.key != "gold"));
    }

    #[test]
    fn what_was_done_with_a_lead_counts_once_the_timeline_is_read() {
        let players = lobby();
        let lead = |at14, end, used| crate::lead::Lead {
            opponent: String::new(), series: vec![], at10: None, at14, end, peak: 0, peak_t: 0.0, low: 0, low_t: 0.0,
            verdict: "even", kp_after: None, deaths_ahead: 0, used: Some(used),
        };
        // Order's mid built 2000 by 14 and grew it to 5000, with more damage
        // than gold; the enemy mid is the mirror.
        let mut leads: Vec<Option<crate::lead::Lead>> = (0..10).map(|_| Some(lead(0, 0, 1.0))).collect();
        leads[2] = Some(lead(2000, 5000, 1.4));
        leads[7] = Some(lead(-2000, -5000, 0.7));
        let without = score(&players, 30.0, None, &[]);
        let with = score(&players, 30.0, None, &leads);
        assert!(with[2].as_ref().unwrap().score > without[2].as_ref().unwrap().score + 0.5);
        assert!(with[7].as_ref().unwrap().score < without[7].as_ref().unwrap().score - 0.5);
        assert!(with[2].as_ref().unwrap().parts.iter().any(|p| p.key == "pressed" && p.z > 1.0));
        assert!(without[2].as_ref().unwrap().parts.iter().all(|p| p.key != "lane"), "not without a timeline");
    }

    #[test]
    fn games_that_cannot_be_scored() {
        let mut players = lobby();
        players[3].build = None;
        assert!(score(&players, 30.0, None, &[]).iter().all(Option::is_none), "numbers missing");
        assert!(score(&lobby()[..7], 30.0, None, &[]).iter().all(Option::is_none), "uneven teams");
        assert!(score(&lobby(), 3.0, None, &[]).iter().all(Option::is_none), "a remake");
    }
}
