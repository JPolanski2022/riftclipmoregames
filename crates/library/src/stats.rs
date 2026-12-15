//! Per-match numbers for the library's performance panel: KDA ratio, CS per
//! minute, kill share, the gold lead over the game, and how they compare with
//! earlier matches.

use crate::{Library, Result};
use serde::Serialize;

/// One point of the gold lead: seconds into the recording and the lead.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct GoldPoint {
    pub t: f64,
    pub diff: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Default)]
pub struct MatchStats {
    pub kills: i64,
    pub deaths: i64,
    pub assists: i64,
    pub cs: i64,
    /// (kills + assists) / deaths, with deaths counted as at least 1.
    pub kda_ratio: f64,
    /// Minutes of game time the numbers cover.
    pub game_minutes: f64,
    pub cs_per_min: Option<f64>,
    /// Share of my team's kills I took part in, 0–1.
    pub kill_share: Option<f64>,
    /// Gold lead over the game (empty when it was not recorded, e.g. older
    /// matches or games without opponents).
    pub gold: Vec<GoldPoint>,
    pub gold_final: Option<i64>,
    pub gold_peak: Option<i64>,
    pub gold_low: Option<i64>,
}

/// The few numbers kept per earlier match, for the trend lines.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct HistoryPoint {
    pub match_id: i64,
    pub kda_ratio: f64,
    pub cs_per_min: Option<f64>,
    pub kill_share: Option<f64>,
    pub deaths: i64,
    pub kills: i64,
    pub assists: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct StatsReport {
    pub stats: MatchStats,
    /// Earlier matches, oldest first (up to the limit asked for).
    pub history: Vec<HistoryPoint>,
}

pub fn for_match(lib: &Library, match_id: i64) -> Result<MatchStats> {
    let m = lib.get_match(match_id)?;
    let players = lib.players(match_id)?;
    let events = lib.events(match_id)?;
    let samples = lib.gold_samples(match_id)?;

    let mut s = MatchStats::default();
    if let Some(me) = players.iter().find(|p| p.is_me) {
        s.kills = me.kills;
        s.deaths = me.deaths;
        s.assists = me.assists;
        s.cs = me.cs;
        let team_kills: i64 = players.iter().filter(|p| p.team == me.team).map(|p| p.kills).sum();
        if team_kills > 0 {
            s.kill_share = Some(((me.kills + me.assists) as f64 / team_kills as f64).min(1.0));
        }
    }
    s.kda_ratio = (s.kills + s.assists) as f64 / s.deaths.max(1) as f64;

    // Game length: the latest game clock seen, else the recording length.
    let last_game_time = samples
        .iter()
        .map(|x| x.1)
        .chain(events.iter().map(|e| e.game_time))
        .fold(0.0_f64, f64::max);
    let seconds = if last_game_time > 60.0 { last_game_time } else { m.duration };
    s.game_minutes = seconds / 60.0;
    if s.game_minutes >= 1.0 && s.cs > 0 {
        s.cs_per_min = Some(s.cs as f64 / s.game_minutes);
    }

    s.gold = samples.iter().map(|&(t, _, diff)| GoldPoint { t, diff }).collect();
    s.gold_final = s.gold.last().map(|p| p.diff);
    s.gold_peak = s.gold.iter().map(|p| p.diff).max();
    s.gold_low = s.gold.iter().map(|p| p.diff).min();
    Ok(s)
}

/// Stats for a match plus up to `history` earlier matches for comparison.
pub fn report(lib: &Library, match_id: i64, history: u32) -> Result<StatsReport> {
    let stats = for_match(lib, match_id)?;
    let mut points = Vec::new();
    for id in lib.earlier_match_ids(match_id, history)? {
        let s = for_match(lib, id)?;
        // Matches without my scoreboard line (e.g. recorded before stats existed) say nothing.
        if s.kills + s.deaths + s.assists + s.cs == 0 {
            continue;
        }
        points.push(HistoryPoint { match_id: id, kda_ratio: s.kda_ratio, cs_per_min: s.cs_per_min, kill_share: s.kill_share, deaths: s.deaths, kills: s.kills, assists: s.assists });
    }
    points.reverse();
    Ok(StatsReport { stats, history: points })
}
