//! Filling in matches that were recorded without the game's details
//! (imported from Outplayed) from the League client's match history.

use league::ddragon::ChampionNames;
use league::lcu::{history_queue, parse_game, parse_teams, GamePlayer, HistoryGame, PlayerBuild};
use library::{Library, PlayerRow};

/// A history game counts as the same game when the match started while it
/// was played, or within this long before it started or after it ended.
/// (Insights stamps its highlights near the end of the game, not the start.)
const WINDOW_SECS: i64 = 8 * 60;

/// Insights sometimes makes a highlight well after the game ended (over an
/// hour later): a recording on the game's own champion may be that far after.
const LATE_SECS: i64 = 90 * 60;

/// How far the match's start `t` is from game `g` (0 while it was played);
/// None when too far to be the same game.
fn gap_within(g: &HistoryGame, t: i64, after: i64) -> Option<(i64, i64)> {
    let end = g.created + g.duration.max(0.0) as i64;
    let (d, ok) = if t < g.created { (g.created - t, g.created - t <= WINDOW_SECS) } else if t > end { (t - end, t - end <= after) } else { (0, true) };
    ok.then_some((d, (g.created - t).abs()))
}

/// How far match `m` is from game `g`, allowing a late highlight when the
/// match's champion is known (only games on that champion are compared then).
fn gap_for(m: &library::MatchRow, g: &HistoryGame) -> Option<(i64, i64)> {
    gap_within(g, m.started_at, if m.champion.is_empty() { WINDOW_SECS } else { LATE_SECS })
}

/// League matches that miss their champion, or have no K/D/A at all
/// (Riftclip's own, imported from Outplayed or from Insights Capture).
pub fn needing_history(lib: &Library) -> library::Result<Vec<library::MatchRow>> {
    let mut out = Vec::new();
    for m in lib.list_matches()? {
        if m.row.game != "league" || m.row.kda_manual {
            continue;
        }
        let no_kda = m.kills == 0 && m.deaths == 0 && m.assists == 0;
        // Insights often leaves out who won.
        let no_result = m.row.result.is_empty() && m.row.source.starts_with("insights:");
        if m.row.champion.is_empty() || no_kda || no_result {
            out.push(m.row);
        }
    }
    out.sort_by_key(|m| m.started_at);
    Ok(out)
}

/// League matches whose mode is not known: no queue (or only Insights'
/// placeholder), and no mode of the game's own either.
pub fn needing_queue(lib: &Library) -> library::Result<Vec<library::MatchRow>> {
    let mut out: Vec<library::MatchRow> = lib
        .list_matches()?
        .into_iter()
        .map(|m| m.row)
        .filter(|m| m.game == "league" || m.game.is_empty())
        // "Other": a queue older versions of Riftclip had no name for.
        .filter(|m| m.queue.trim().is_empty() || m.queue.starts_with("Insights") || m.queue == "Other" || m.queue == "Other Game Modes")
        .filter(|m| m.queue.starts_with("Other") || !m.source.is_empty() || m.game_mode.trim().is_empty() || m.game_mode == crate::import::MODE)
        .collect();
    out.sort_by_key(|m| m.started_at);
    Ok(out)
}

/// Fill in League matches from the match history: each gets the champion,
/// result, queue and my K/D/A and CS of the history game that started
/// closest to it (each game used once). A match whose champion is known only
/// takes a game on that champion. Returns how many were filled in.
pub fn fill_from_history(lib: &mut Library, games: &[HistoryGame], champs: &ChampionNames) -> library::Result<usize> {
    let mut used = vec![false; games.len()];
    let mut filled = 0;
    let mut done = std::collections::HashSet::new();
    for m in needing_history(lib)? {
        let best = games
            .iter()
            .enumerate()
            // A game whose champion is known can serve several recordings of it
            // (Insights keeps a full game, a highlight and clips of one game).
            .filter(|(i, g)| (!used[*i] || !m.champion.is_empty()) && gap_for(&m, g).is_some())
            .filter(|(_, g)| m.champion.is_empty() || champs.get(g.champion_id).is_some_and(|c| c.eq_ignore_ascii_case(&m.champion)))
            .min_by_key(|(_, g)| gap_for(&m, g));
        let Some((i, g)) = best else { continue };
        let Some(champion) = champs.get(g.champion_id) else { continue };
        used[i] = true;
        if m.champion.is_empty() {
            lib.set_match_champion(m.id, champion)?;
        }
        // Imported Outplayed matches keep no result (not known reliably for them).
        let result = if m.game_mode == crate::import::MODE { None } else { g.win.map(|w| if w { "win" } else { "loss" }) };
        if let (Some(r), true) = (result, m.result.is_empty()) {
            lib.set_match_result(m.id, r)?;
        }
        if m.queue.is_empty() || m.queue.starts_with("Insights") || m.queue == "Other" || m.queue == "Other Game Modes" {
            lib.set_match_queue(m.id, &history_queue(g))?;
        }
        // The length is the video's: only an import without one takes the game's.
        if m.source.is_empty() && m.recording_path.is_none() && g.duration > m.duration {
            lib.finish_match(m.id, g.duration, result.unwrap_or(&m.result))?;
        }
        let mut players = lib.players(m.id)?;
        let me = PlayerRow { is_me: true, name: "You".into(), champion: champion.to_string(), kills: g.kills, deaths: g.deaths, assists: g.assists, cs: g.cs, ..Default::default() };
        match players.iter_mut().find(|p| p.is_me) {
            Some(p) => {
                p.kills = g.kills;
                p.deaths = g.deaths;
                p.assists = g.assists;
                p.cs = g.cs;
                if p.champion.is_empty() {
                    p.champion = champion.to_string();
                }
            }
            None => players.push(me),
        }
        lib.set_players(m.id, &players)?;
        add_details(lib, &m, g, champs)?;
        done.insert(m.id);
        filled += 1;
    }
    // Matches that only miss their mode: the queue of the game closest in time.
    for m in needing_queue(lib)? {
        if done.contains(&m.id) {
            continue;
        }
        let best = games
            .iter()
            .enumerate()
            // A game whose champion is known can serve several recordings of it
            // (Insights keeps a full game, a highlight and clips of one game).
            .filter(|(i, g)| (!used[*i] || !m.champion.is_empty()) && gap_for(&m, g).is_some())
            .filter(|(_, g)| m.champion.is_empty() || champs.get(g.champion_id).is_some_and(|c| c.eq_ignore_ascii_case(&m.champion)))
            .min_by_key(|(_, g)| gap_for(&m, g));
        let Some((i, g)) = best else { continue };
        let queue = history_queue(g);
        if queue.is_empty() || queue == m.queue {
            continue;
        }
        used[i] = true;
        lib.set_match_queue(m.id, &queue)?;
        add_details(lib, &m, g, champs)?;
        done.insert(m.id);
        filled += 1;
    }
    // Matches complete otherwise that miss the game's length or the other
    // players (for CS per minute and the people played with). Only by
    // champion: a guess without one could name the wrong people.
    for m in needing_details(lib)? {
        if done.contains(&m.id) || m.champion.is_empty() {
            continue;
        }
        let best = games
            .iter()
            .filter(|g| gap_for(&m, g).is_some())
            .filter(|g| champs.get(g.champion_id).is_some_and(|c| c.eq_ignore_ascii_case(&m.champion)))
            .min_by_key(|g| gap_for(&m, g));
        if let Some(g) = best {
            if add_details(lib, &m, g, champs)? {
                filled += 1;
            }
        }
    }
    Ok(filled)
}

/// League matches without the game's length, or without the other players.
pub fn needing_details(lib: &Library) -> library::Result<Vec<library::MatchRow>> {
    let mut out = Vec::new();
    for m in lib.list_matches()? {
        if !(m.row.game == "league" || m.row.game.is_empty()) {
            continue;
        }
        if m.game_secs <= 0.0 || lib.players(m.row.id)?.len() < 2 {
            out.push(m.row);
        }
    }
    out.sort_by_key(|m| m.started_at);
    Ok(out)
}

/// Save the game's length, and everyone in it when only I am known.
/// Returns whether anything changed.
fn add_details(lib: &mut Library, m: &library::MatchRow, g: &HistoryGame, champs: &ChampionNames) -> library::Result<bool> {
    let mut changed = false;
    if g.duration > 0.0 && lib.game_secs(m.id)? <= 0.0 {
        lib.set_game_secs(m.id, g.duration)?;
        changed = true;
    }
    let players = lib.players(m.id)?;
    if players.len() < 2 && g.players.len() >= 2 {
        let old_me = players.into_iter().find(|p| p.is_me);
        let rows: Vec<PlayerRow> = g
            .players
            .iter()
            .map(|p| {
                let champion = champs.get(p.champion_id).unwrap_or_default().to_string();
                let mut row = PlayerRow {
                    team: p.team.clone(),
                    riot_id: p.riot_id.clone(),
                    is_me: p.is_me,
                    name: p.riot_id.split('#').next().unwrap_or_default().to_string(),
                    champion,
                    position: p.position.clone(),
                    kills: p.kills,
                    deaths: p.deaths,
                    assists: p.assists,
                    cs: p.cs,
                    ..Default::default()
                };
                // My row keeps what was known: the account it was put on, my rank.
                if let (true, Some(old)) = (p.is_me, old_me.as_ref()) {
                    if !old.riot_id.is_empty() {
                        row.riot_id = old.riot_id.clone();
                        row.name = old.name.clone();
                    }
                    if row.champion.is_empty() {
                        row.champion = old.champion.clone();
                    }
                    (row.rank_tier, row.rank_division, row.rank_lp, row.wins, row.losses) = (old.rank_tier.clone(), old.rank_division.clone(), old.rank_lp, old.wins, old.losses);
                }
                row
            })
            .collect();
        if rows.iter().any(|p| p.is_me) {
            lib.set_players(m.id, &rows)?;
            changed = true;
        }
    }
    Ok(changed)
}

/// Read my match history back to `oldest` (Unix seconds), a page at a time.
pub fn fetch_history(client: &league::client::LcuClient, puuid: &str, oldest: i64) -> Vec<HistoryGame> {
    const PAGE: usize = 20;
    let mut all: Vec<HistoryGame> = Vec::new();
    for page in 0..250 {
        let Ok(v) = client.match_history(page * PAGE, (page + 1) * PAGE) else { break };
        let games = league::lcu::parse_match_history(&v, puuid);
        let new: Vec<_> = games.into_iter().filter(|g| !all.iter().any(|a| a.game_id == g.game_id)).collect();
        if new.is_empty() {
            break;
        }
        let reached = new.iter().any(|g| g.created < oldest - 86_400);
        all.extend(new);
        if reached {
            break;
        }
    }
    // The client's names for queues Riftclip has no name for (Ranked 5s, ...).
    if let Ok(v) = client.queues() {
        let names = league::lcu::parse_queue_names(&v);
        for g in &mut all {
            if let Some(n) = names.get(&g.queue_id) {
                g.queue = n.clone();
            }
        }
    }
    all
}

/// Which of the game record's players each stored player is: by Riot ID,
/// else by team and champion. Players not found get `None`.
pub fn assign_builds(players: &[PlayerRow], game: &[GamePlayer], champs: &ChampionNames) -> Vec<Option<PlayerBuild>> {
    assign_players(players, game, champs).into_iter().map(|j| j.map(|j| game[j].build.clone())).collect()
}

/// For each stored player, which of the game record's players it is (by
/// Riot ID, else by team and champion).
pub fn assign_players(players: &[PlayerRow], game: &[GamePlayer], champs: &ChampionNames) -> Vec<Option<usize>> {
    let mut used = vec![false; game.len()];
    let mut out = vec![None; players.len()];
    let by_id = |p: &PlayerRow, g: &GamePlayer| !p.riot_id.is_empty() && p.riot_id.eq_ignore_ascii_case(&g.riot_id);
    let by_champ = |p: &PlayerRow, g: &GamePlayer| {
        !p.champion.is_empty() && champs.get(g.champion_id).is_some_and(|c| c.eq_ignore_ascii_case(&p.champion)) && (p.team.is_empty() || p.team == g.team)
    };
    for pass in 0..2 {
        for (i, p) in players.iter().enumerate() {
            if out[i].is_some() {
                continue;
            }
            let hit = game.iter().enumerate().find(|(j, g)| !used[*j] && if pass == 0 { by_id(p, g) } else { by_champ(p, g) });
            if let Some((j, _)) = hit {
                used[j] = true;
                out[i] = Some(j);
            }
        }
    }
    out
}

/// Practice Tool games are never in the client's match history.
const PRACTICE_MODE: &str = "PRACTICETOOL";

/// How far back builds are looked for: the client's history rarely keeps more.
const BUILD_DAYS: i64 = 60;
/// Matches looked at per run, newest first.
const BUILD_BATCH: usize = 40;
// Renamed from "builds_missing" and "timelines_missing", whose lists could
// hold games the client simply hadn't finished yet: those get another look.
const NO_BUILD_KEY: &str = "builds_missing_v2";
const TIMELINE_TRIES_KEY: &str = "timeline_tries";
/// A game whose record has no timeline is asked again for this long after
/// the first miss (the client can be slow to have it right after the game).
const TIMELINE_PATIENCE: i64 = 6 * 3600;
const TIMELINE_MIN_TRIES: u32 = 3;

/// Games whose timeline the client didn't give: (match id, first miss, tries).
fn timeline_tries(lib: &Library) -> library::Result<Vec<(i64, i64, u32)>> {
    Ok(lib.value(TIMELINE_TRIES_KEY)?.and_then(|v| serde_json::from_str(&v).ok()).unwrap_or_default())
}

fn gave_up_on_timeline(tries: &[(i64, i64, u32)], match_id: i64, now: i64) -> bool {
    tries.iter().any(|&(id, first, n)| id == match_id && n >= TIMELINE_MIN_TRIES && now - first >= TIMELINE_PATIENCE)
}

/// Whether a match's items, runes and timeline can no longer be read from
/// the League client: too old, too few players known, or looked for and not
/// kept by the client (practice tool, custom games).
pub fn details_unavailable(lib: &Library, match_id: i64, now: i64) -> library::Result<bool> {
    let list = |key: &str| -> library::Result<Vec<i64>> { Ok(lib.value(key)?.and_then(|v| serde_json::from_str(&v).ok()).unwrap_or_default()) };
    let m = lib.get_match(match_id)?;
    Ok(now - m.started_at > BUILD_DAYS * 86_400
        || m.game_mode == PRACTICE_MODE
        || lib.players(match_id)?.len() < 2
        || list(NO_BUILD_KEY)?.contains(&match_id)
        || gave_up_on_timeline(&timeline_tries(lib)?, match_id, now))
}

/// Fill in items, runes and damage for recent matches that have players but
/// no builds yet, from the League client's match history. A match whose game
/// the history passed over without having it (practice tool, custom games)
/// is noted and not looked for again. Returns how many matches were filled.
pub fn fill_builds(
    lib: &mut Library,
    history: impl FnOnce(i64) -> Vec<HistoryGame>,
    game: impl Fn(i64) -> Option<serde_json::Value>,
    timeline: impl Fn(i64) -> Option<serde_json::Value>,
    champs: &ChampionNames,
    now: i64,
) -> library::Result<usize> {
    let have_timeline = lib.timeline_ids()?;
    // Matches whose record was read before it kept the teams and the fuller
    // end-of-game numbers are read again (while the client still has them).
    let have_teams = lib.match_teams_ids()?;
    // Games the client has no timeline for: not asked for one again.
    let mut tries = timeline_tries(lib)?;
    let mut skip: Vec<i64> = lib.value(NO_BUILD_KEY)?.and_then(|v| serde_json::from_str(&v).ok()).unwrap_or_default();
    let mut wanted = Vec::new();
    for m in lib.list_matches()? {
        let m = m.row;
        if now - m.started_at > BUILD_DAYS * 86_400 || skip.contains(&m.id) {
            continue;
        }
        if m.game_mode == PRACTICE_MODE {
            // Earlier versions could give one the record of a real game
            // played within minutes of it: take that back.
            if have_teams.contains(&m.id) || have_timeline.contains(&m.id) {
                lib.clear_game_details(m.id)?;
            }
            continue;
        }
        let players = lib.players(m.id)?;
        let needs_timeline = !have_timeline.contains(&m.id) && !gave_up_on_timeline(&tries, m.id, now);
        let needs_record = players.iter().all(|p| p.build.is_none()) || !have_teams.contains(&m.id);
        // The game's end never reached the live feed: the history knows who won.
        let needs_result = m.result.is_empty() && m.game_mode != crate::import::MODE;
        if players.len() >= 2 && (needs_record || needs_timeline || needs_result) {
            wanted.push((m, players));
        }
        if wanted.len() >= BUILD_BATCH {
            break;
        }
    }
    let Some(oldest) = wanted.iter().map(|(m, _)| m.started_at).min() else { return Ok(0) };
    let games = history(oldest);
    let newest = games.iter().map(|g| g.created).max().unwrap_or(0);
    let mut filled = 0;
    for (m, players) in wanted {
        // The game started closest to it, on the champion I played.
        let same_champion = |g: &HistoryGame| m.champion.is_empty() || champs.get(g.champion_id).is_none_or(|c| c.eq_ignore_ascii_case(&m.champion));
        let best = games.iter().filter(|g| (g.created - m.started_at).abs() <= WINDOW_SECS && same_champion(g)).min_by_key(|g| (g.created - m.started_at).abs());
        match best {
            Some(g) => {
                if m.result.is_empty() && m.game_mode != crate::import::MODE {
                    if let Some(win) = g.win {
                        lib.set_match_result(m.id, if win { "win" } else { "loss" })?;
                        filled += 1;
                    }
                }
                let needs_record = players.iter().all(|p| p.build.is_none()) || !have_teams.contains(&m.id);
                let needs_timeline = !have_timeline.contains(&m.id) && !gave_up_on_timeline(&tries, m.id, now);
                if !needs_record && !needs_timeline {
                    continue;
                }
                let Some(v) = game(g.game_id) else { continue };
                let record = parse_game(&v);
                let slots = assign_players(&players, &record, champs);
                if slots.iter().any(Option::is_some) {
                    let mut changed = false;
                    if players.iter().all(|p| p.build.is_none()) || !have_teams.contains(&m.id) {
                        let builds: Vec<_> = slots.iter().map(|j| j.map(|j| record[j].build.clone())).collect();
                        lib.set_player_builds(m.id, &builds)?;
                        let mut teams = parse_teams(&v);
                        for t in &mut teams {
                            t.ban_names = t.bans.iter().filter_map(|&id| champs.get(id).map(str::to_string)).collect();
                        }
                        lib.set_match_teams(m.id, &teams)?;
                        changed = true;
                    }
                    let t = timeline(g.game_id);
                    if t.is_none() {
                        match tries.iter_mut().find(|e| e.0 == m.id) {
                            Some(e) => e.2 += 1,
                            None => tries.push((m.id, now, 1)),
                        }
                    }
                    if let Some(t) = t {
                        // Participant id -> the stored player it is.
                        let mut map = vec![-1i64; 10];
                        for (i, j) in slots.iter().enumerate() {
                            if let Some(j) = j {
                                let pid = record[*j].participant_id;
                                if (1..=10).contains(&pid) {
                                    map[pid as usize - 1] = i as i64;
                                }
                            }
                        }
                        lib.set_timeline(m.id, &library::MatchTimeline { timeline: league::timeline::parse_timeline(&t), players: map })?;
                        changed = true;
                    }
                    filled += changed as usize;
                }
            }
            // The history has games from after this one but not this one.
            None if newest > m.started_at + 3600 => skip.push(m.id),
            None => {}
        }
    }
    skip.sort_unstable();
    skip.dedup();
    lib.store_value(NO_BUILD_KEY, Some(&serde_json::to_string(&skip).unwrap_or_default()))?;
    // Forget games that got their timeline or are out of reach.
    tries.retain(|e| !have_timeline.contains(&e.0) && now - e.1 < BUILD_DAYS * 86_400);
    lib.store_value(TIMELINE_TRIES_KEY, Some(&serde_json::to_string(&tries).unwrap_or_default()))?;
    Ok(filled)
}

#[cfg(test)]
mod tests {
    use super::*;
    use library::NewMatch;

    fn champs() -> ChampionNames {
        ChampionNames::from_json(r#"{"data":{"Ahri":{"id":"Ahri","key":"103","name":"Ahri"},"Zed":{"id":"Zed","key":"238","name":"Zed"}}}"#).unwrap()
    }

    fn game(id: i64, created: i64, champion_id: i64, win: bool) -> HistoryGame {
        HistoryGame { game_id: id, created, duration: 1800.0, queue_id: 420, champion_id, win: Some(win), kills: 5, deaths: 3, assists: 7, cs: 160, queue: String::new(), players: Vec::new() }
    }

    #[test]
    fn imported_matches_get_their_champion() {
        let mut lib = Library::open_in_memory().unwrap();
        let add = |lib: &Library, at: i64, champion: &str| {
            let id = lib.insert_match(&NewMatch { started_at: at, champion: champion.into(), game_mode: "OUTPLAYED".into(), recording_path: None }).unwrap();
            lib.finish_match(id, 1500.0, "").unwrap();
            id
        };
        let a = add(&lib, 10_000, "");
        let b = add(&lib, 20_000, "");
        let far = add(&lib, 90_000, "");
        let known = add(&lib, 30_000, "Garen");
        let games = [game(1, 10_090, 103, true), game(2, 19_950, 238, false), game(3, 30_010, 103, true), game(4, 50_000, 103, true)];
        assert_eq!(fill_from_history(&mut lib, &games, &champs()).unwrap(), 2);

        let ma = lib.get_match(a).unwrap();
        assert_eq!((ma.champion.as_str(), ma.result.as_str(), ma.queue.as_str(), ma.duration), ("Ahri", "", "Ranked Solo/Duo", 1800.0), "imported: no result");
        assert_eq!(lib.get_match(b).unwrap().champion, "Zed");
        assert_eq!(lib.get_match(far).unwrap().champion, "", "no game near it");
        assert_eq!(lib.get_match(known).unwrap().champion, "Garen", "matches that have one are left alone");
        let me = &lib.players(a).unwrap()[0];
        assert!(me.is_me && (me.kills, me.deaths, me.assists) == (5, 3, 7));
        let listed = lib.list_matches().unwrap().into_iter().find(|m| m.row.id == a).unwrap();
        assert_eq!((listed.kills, listed.deaths, listed.assists), (5, 3, 7), "the list shows the score");
        // Running again changes nothing.
        assert_eq!(fill_from_history(&mut lib, &games, &champs()).unwrap(), 0);
    }

    #[test]
    fn insights_league_matches_get_their_score() {
        let mut lib = Library::open_in_memory().unwrap();
        let id = lib.insert_match(&NewMatch { started_at: 100_000, champion: "Ahri".into(), game_mode: "INSIGHTS".into(), recording_path: Some("x.mp4".into()) }).unwrap();
        lib.set_match_source(id, "insights:abc").unwrap();
        lib.set_match_queue(id, "Insights").unwrap();
        lib.finish_match(id, 58.0, "").unwrap();
        lib.set_players(id, &[PlayerRow { is_me: true, name: "You".into(), champion: "Ahri".into(), ..Default::default() }]).unwrap();
        // A Valorant match at the same time is never touched.
        let val = lib.insert_match(&NewMatch { started_at: 100_000, champion: String::new(), game_mode: "INSIGHTS".into(), recording_path: None }).unwrap();
        lib.set_match_game(val, "valorant").unwrap();
        let games = [game(1, 100_060, 103, true)];
        assert_eq!(fill_from_history(&mut lib, &games, &champs()).unwrap(), 1);
        let m = lib.list_matches().unwrap().into_iter().find(|m| m.row.id == id).unwrap();
        assert_eq!((m.kills, m.deaths, m.assists, m.row.result.as_str(), m.row.queue.as_str(), m.row.duration), (5, 3, 7, "win", "Ranked Solo/Duo", 58.0));
        assert_eq!(lib.get_match(val).unwrap().champion, "");
        assert!(needing_history(&lib).unwrap().is_empty());
    }

    #[test]
    fn matches_without_a_mode_get_their_queue() {
        let mut lib = Library::open_in_memory().unwrap();
        let id = lib.insert_match(&NewMatch { started_at: 200_000, champion: "Zed".into(), game_mode: String::new(), recording_path: Some("x.mp4".into()) }).unwrap();
        lib.finish_match(id, 1700.0, "win").unwrap();
        lib.set_players(id, &[PlayerRow { is_me: true, name: "You".into(), champion: "Zed".into(), kills: 9, deaths: 2, assists: 4, ..Default::default() }]).unwrap();
        // A mode already known stays.
        let named = lib.insert_match(&NewMatch { started_at: 300_000, champion: "Ahri".into(), game_mode: "CLASSIC".into(), recording_path: None }).unwrap();
        lib.set_players(named, &[PlayerRow { is_me: true, name: "You".into(), champion: "Ahri".into(), kills: 1, ..Default::default() }]).unwrap();
        assert_eq!(needing_queue(&lib).unwrap().iter().map(|m| m.id).collect::<Vec<_>>(), vec![id]);
        let games = [HistoryGame { queue_id: 450, ..game(1, 200_030, 238, true) }, game(2, 300_010, 103, true)];
        // The other match only takes the game's length.
        assert_eq!(fill_from_history(&mut lib, &games, &champs()).unwrap(), 2);
        assert_eq!(lib.game_secs(named).unwrap(), 1800.0);
        let m = lib.get_match(id).unwrap();
        assert!(!m.queue.is_empty(), "queue filled in");
        assert_eq!(lib.get_match(named).unwrap().queue, "");
        let me = &lib.players(id).unwrap()[0];
        assert_eq!((me.kills, me.deaths, me.assists), (9, 2, 4), "the score is left alone");
        assert!(needing_queue(&lib).unwrap().is_empty());
    }

    #[test]
    fn highlights_stamped_late_in_the_game_still_match() {
        let mut lib = Library::open_in_memory().unwrap();
        // Insights made the highlight 25 minutes into a 30 minute game.
        let id = lib.insert_match(&NewMatch { started_at: 500_000 + 25 * 60, champion: "Zed".into(), game_mode: "INSIGHTS".into(), recording_path: Some("x.mp4".into()) }).unwrap();
        lib.set_match_source(id, "insights:late").unwrap();
        lib.set_match_queue(id, "Other").unwrap();
        lib.finish_match(id, 120.0, "").unwrap();
        // The game before it and the one after it are not it.
        let games = [game(1, 500_000 - 40 * 60, 238, false), game(2, 500_000, 238, true), game(3, 500_000 + 31 * 60, 238, false)];
        assert_eq!(fill_from_history(&mut lib, &games, &champs()).unwrap(), 1);
        let m = lib.get_match(id).unwrap();
        assert_eq!((m.result.as_str(), m.queue.as_str()), ("win", "Ranked Solo/Duo"));
    }

    #[test]
    fn insights_games_without_a_winner_get_one() {
        let mut lib = Library::open_in_memory().unwrap();
        let id = lib.insert_match(&NewMatch { started_at: 600_000, champion: "Ahri".into(), game_mode: "INSIGHTS".into(), recording_path: Some("x.mp4".into()) }).unwrap();
        lib.set_match_source(id, "insights:nowin").unwrap();
        lib.set_match_queue(id, "Other Game Modes").unwrap();
        lib.set_players(id, &[PlayerRow { is_me: true, name: "You".into(), champion: "Ahri".into(), kills: 4, deaths: 1, assists: 9, ..Default::default() }]).unwrap();
        assert_eq!(needing_history(&lib).unwrap().len(), 1);
        let games = [HistoryGame { queue_id: 9999, queue: "Ranked 5s".into(), ..game(1, 600_030, 103, false) }];
        assert_eq!(fill_from_history(&mut lib, &games, &champs()).unwrap(), 1);
        let m = lib.get_match(id).unwrap();
        assert_eq!((m.result.as_str(), m.queue.as_str()), ("loss", "Ranked 5s"));
        assert!(needing_history(&lib).unwrap().is_empty() && needing_queue(&lib).unwrap().is_empty());
    }

    #[test]
    fn several_recordings_of_one_game_all_get_it() {
        let mut lib = Library::open_in_memory().unwrap();
        let mut ids = Vec::new();
        for (i, at) in [700_000, 700_000 + 20 * 60, 700_000 + 22 * 60].into_iter().enumerate() {
            let id = lib.insert_match(&NewMatch { started_at: at, champion: "Zed".into(), game_mode: "INSIGHTS".into(), recording_path: Some("x.mp4".into()) }).unwrap();
            lib.set_match_source(id, &format!("insights:rec{i}")).unwrap();
            lib.set_match_queue(id, "Insights").unwrap();
            ids.push(id);
        }
        assert_eq!(fill_from_history(&mut lib, &[game(1, 700_000, 238, true)], &champs()).unwrap(), 3);
        for id in ids {
            assert_eq!(lib.get_match(id).unwrap().result, "win");
        }
    }

    #[test]
    fn a_highlight_made_an_hour_after_the_game_finds_it() {
        let mut lib = Library::open_in_memory().unwrap();
        // The game ran 31 minutes; Insights made the highlight 42 minutes after it ended.
        let id = lib.insert_match(&NewMatch { started_at: 800_000 + 73 * 60, champion: "Zed".into(), game_mode: "INSIGHTS".into(), recording_path: Some("x.mp4".into()) }).unwrap();
        lib.set_match_source(id, "insights:late2").unwrap();
        let other = lib.insert_match(&NewMatch { started_at: 800_000 + 73 * 60, champion: String::new(), game_mode: "OUTPLAYED".into(), recording_path: None }).unwrap();
        let games = [HistoryGame { duration: 31.0 * 60.0, ..game(1, 800_000, 238, true) }];
        assert_eq!(fill_from_history(&mut lib, &games, &champs()).unwrap(), 1);
        assert_eq!(lib.get_match(id).unwrap().result, "win");
        assert_eq!(lib.get_match(other).unwrap().champion, "", "without a champion to check, not that far");
    }

    #[test]
    fn everyone_in_the_game_and_its_length_are_saved() {
        use league::lcu::HistoryPlayer;
        let mut lib = Library::open_in_memory().unwrap();
        let id = lib.insert_match(&NewMatch { started_at: 900_000, champion: "Ahri".into(), game_mode: "CLASSIC".into(), recording_path: Some("x.mp4".into()) }).unwrap();
        lib.finish_match(id, 1700.0, "win").unwrap();
        lib.set_players(id, &[PlayerRow { is_me: true, riot_id: "Me#NA1".into(), name: "Me".into(), champion: "Ahri".into(), kills: 1, ..Default::default() }]).unwrap();
        let hp = |id: &str, champ: i64, team: &str, me: bool| HistoryPlayer { riot_id: id.into(), champion_id: champ, team: team.into(), is_me: me, kills: 2, ..Default::default() };
        let g = HistoryGame { players: vec![hp("", 103, "ORDER", true), hp("Duo#NA1", 238, "ORDER", false), hp("Foe#NA1", 238, "CHAOS", false)], ..game(1, 900_010, 103, true) };
        assert_eq!(needing_details(&lib).unwrap().len(), 1);
        assert_eq!(fill_from_history(&mut lib, &[g], &champs()).unwrap(), 1);
        let players = lib.players(id).unwrap();
        assert_eq!(players.len(), 3);
        let me = players.iter().find(|p| p.is_me).unwrap();
        assert_eq!((me.riot_id.as_str(), me.champion.as_str()), ("Me#NA1", "Ahri"), "my account stays");
        assert_eq!(lib.game_secs(id).unwrap(), 1800.0);
        assert!(needing_details(&lib).unwrap().is_empty());
    }

    #[test]
    fn new_queues_take_the_clients_name() {
        let mut lib = Library::open_in_memory().unwrap();
        let id = lib.insert_match(&NewMatch { started_at: 400_000, champion: "Ahri".into(), game_mode: String::new(), recording_path: None }).unwrap();
        lib.set_match_queue(id, "Other").unwrap();
        lib.set_players(id, &[PlayerRow { is_me: true, name: "You".into(), champion: "Ahri".into(), kills: 3, ..Default::default() }]).unwrap();
        let games = [HistoryGame { queue_id: 9999, queue: "Ranked 5s".into(), ..game(1, 400_020, 103, true) }];
        assert_eq!(fill_from_history(&mut lib, &games, &champs()).unwrap(), 1);
        assert_eq!(lib.get_match(id).unwrap().queue, "Ranked 5s");
        // A queue Riftclip knows keeps Riftclip's name.
        assert_eq!(history_queue(&HistoryGame { queue_id: 420, queue: "5v5 Ranked Solo games".into(), ..game(2, 0, 103, true) }), "Ranked Solo/Duo");
        let names = league::lcu::parse_queue_names(&serde_json::json!([{"id": 9999, "name": "", "description": "Ranked 5s"}, {"id": 420, "name": "Ranked Solo/Duo"}]));
        assert_eq!(names.get(&9999).map(String::as_str), Some("Ranked 5s"));
    }

    #[test]
    fn builds_come_from_the_history_game() {
        let mut lib = Library::open_in_memory().unwrap();
        let now = 1_000_000;
        let add = |lib: &mut Library, at: i64| {
            let id = lib.insert_match(&NewMatch { started_at: at, champion: "Ahri".into(), game_mode: "CLASSIC".into(), recording_path: None }).unwrap();
            lib.finish_match(id, 1500.0, "win").unwrap();
            lib.set_players(id, &[
                PlayerRow { team: "ORDER".into(), riot_id: "Me#NA1".into(), is_me: true, champion: "Ahri".into(), ..Default::default() },
                PlayerRow { team: "CHAOS".into(), riot_id: String::new(), champion: "Zed".into(), ..Default::default() },
            ]).unwrap();
            id
        };
        let found = add(&mut lib, now - 5000);
        let practice = add(&mut lib, now - 20_000);
        let record = serde_json::json!({
            "participantIdentities": [{"participantId": 1, "player": {"gameName": "me", "tagLine": "na1"}}, {"participantId": 2, "player": {"gameName": "Other", "tagLine": "X"}}],
            "participants": [
                {"participantId": 2, "teamId": 200, "championId": 238, "stats": {"totalDamageDealtToChampions": 9000}},
                {"participantId": 1, "teamId": 100, "championId": 103, "stats": {"totalDamageDealtToChampions": 21000, "item0": 3089}}
            ]
        });
        let history = |_| vec![game(9, now - 4950, 103, true)];
        let tl = serde_json::json!({"frameInterval": 60000, "frames": [{"timestamp": 0, "participantFrames": {}, "events": [
            {"type": "CHAMPION_KILL", "timestamp": 200000, "position": {"x": 1000, "y": 1000}, "killerId": 2, "victimId": 1, "assistingParticipantIds": []}]}]});
        let n = fill_builds(&mut lib, history, |id| (id == 9).then(|| record.clone()), |id| (id == 9).then(|| tl.clone()), &champs(), now).unwrap();
        assert_eq!(n, 1);
        let p = lib.players(found).unwrap();
        assert_eq!(p[0].build.as_ref().unwrap().damage, 21000, "me, by Riot ID ignoring case");
        assert_eq!(p[0].build.as_ref().unwrap().items[0], 3089);
        assert_eq!(p[1].build.as_ref().unwrap().damage, 9000, "the other, by team and champion");
        assert!(lib.players(practice).unwrap().iter().all(|p| p.build.is_none()));
        // The practice game is not in a history that reaches past it: not asked for again.
        let t = lib.timeline(found).unwrap().expect("timeline stored");
        assert_eq!(t.timeline.kills.len(), 1);
        assert_eq!((t.players[0], t.players[1]), (0, 1), "participant 1 is me (player 0), 2 the other");
        let n = fill_builds(&mut lib, |_| panic!("nothing left to look for"), |_| None, |_| None, &champs(), now).unwrap();
        assert_eq!(n, 0);
    }

    #[test]
    fn a_practice_game_never_takes_the_record_of_the_real_one_after_it() {
        let mut lib = Library::open_in_memory().unwrap();
        let now = 1_000_000;
        let add = |lib: &mut Library, at: i64, champion: &str, mode: &str| {
            let id = lib.insert_match(&NewMatch { started_at: at, champion: champion.into(), game_mode: mode.into(), recording_path: None }).unwrap();
            lib.finish_match(id, 200.0, "").unwrap();
            lib.set_players(id, &[
                PlayerRow { team: "ORDER".into(), riot_id: "Me#NA1".into(), is_me: true, champion: champion.into(), ..Default::default() },
                PlayerRow { team: "CHAOS".into(), champion: "Zed".into(), ..Default::default() },
            ]).unwrap();
            id
        };
        let practice = add(&mut lib, now - 3000, "Ahri", "PRACTICETOOL");
        let custom = add(&mut lib, now - 2850, "Zed", "CLASSIC");
        let real = add(&mut lib, now - 2700, "Ahri", "CLASSIC");
        // As an earlier version could have left it.
        lib.set_match_result(practice, "win").unwrap();
        lib.set_match_teams(practice, &[]).unwrap();
        let record = serde_json::json!({
            "participantIdentities": [{"participantId": 1, "player": {"gameName": "Me", "tagLine": "NA1"}}],
            "participants": [{"participantId": 1, "teamId": 100, "championId": 103, "stats": {"totalDamageDealtToChampions": 21000}}]
        });
        fill_builds(&mut lib, |_| vec![game(9, now - 2760, 103, true)], |_| Some(record.clone()), |_| None, &champs(), now).unwrap();
        assert_eq!(lib.get_match(real).unwrap().result, "win");
        for id in [practice, custom] {
            assert_eq!(lib.get_match(id).unwrap().result, "", "no result of another game's");
            assert!(lib.players(id).unwrap().iter().all(|p| p.build.is_none()));
        }
        assert!(details_unavailable(&lib, practice, now).unwrap(), "nothing to wait for");
    }

    #[test]
    fn a_missing_timeline_is_asked_for_again_for_a_while() {
        let mut lib = Library::open_in_memory().unwrap();
        let now = 1_000_000;
        let id = lib.insert_match(&NewMatch { started_at: now - 3000, champion: "Ahri".into(), game_mode: "CLASSIC".into(), recording_path: None }).unwrap();
        lib.finish_match(id, 1500.0, "win").unwrap();
        lib.set_players(id, &[
            PlayerRow { team: "ORDER".into(), riot_id: "Me#NA1".into(), is_me: true, champion: "Ahri".into(), ..Default::default() },
            PlayerRow { team: "CHAOS".into(), champion: "Zed".into(), ..Default::default() },
        ]).unwrap();
        let record = serde_json::json!({
            "participantIdentities": [{"participantId": 1, "player": {"gameName": "Me", "tagLine": "NA1"}}],
            "participants": [{"participantId": 1, "teamId": 100, "championId": 103, "stats": {}}]
        });
        let tl = serde_json::json!({"frames": [{"timestamp": 0, "participantFrames": {}, "events": []}]});
        let run = |lib: &mut Library, at: i64, has_tl: bool| {
            fill_builds(lib, |_| vec![game(9, now - 2950, 103, true)], |_| Some(record.clone()), |_| has_tl.then(|| tl.clone()), &champs(), at).unwrap()
        };
        // Just after the game: a record but no timeline yet.
        assert_eq!(run(&mut lib, now, false), 1, "builds stored");
        assert_eq!(run(&mut lib, now + 60, false), 0);
        assert!(!details_unavailable(&lib, id, now + 60).unwrap(), "still waiting for it");
        assert_eq!(run(&mut lib, now + 120, true), 1, "the timeline came later");
        assert!(lib.timeline(id).unwrap().is_some());

        // A game whose timeline never comes is given up on after a while.
        lib.delete_match(id).unwrap();
        let id = lib.insert_match(&NewMatch { started_at: now - 3000, champion: "Ahri".into(), game_mode: "CLASSIC".into(), recording_path: None }).unwrap();
        lib.finish_match(id, 1500.0, "win").unwrap();
        lib.set_players(id, &[
            PlayerRow { team: "ORDER".into(), riot_id: "Me#NA1".into(), is_me: true, champion: "Ahri".into(), ..Default::default() },
            PlayerRow { team: "CHAOS".into(), champion: "Zed".into(), ..Default::default() },
        ]).unwrap();
        for i in 0..3 {
            run(&mut lib, now + i * 60, false);
        }
        assert!(!details_unavailable(&lib, id, now + 200).unwrap(), "three misses within minutes: keep asking");
        assert!(details_unavailable(&lib, id, now + TIMELINE_PATIENCE).unwrap(), "hours later: given up");
    }

    #[test]
    fn a_game_whose_end_was_missed_gets_its_result_from_the_history() {
        let mut lib = Library::open_in_memory().unwrap();
        let now = 1_000_000;
        let id = lib.insert_match(&NewMatch { started_at: now - 3000, champion: "Ahri".into(), game_mode: "CLASSIC".into(), recording_path: None }).unwrap();
        lib.finish_match(id, 1500.0, "").unwrap();
        lib.set_players(id, &[
            PlayerRow { team: "ORDER".into(), riot_id: "Me#NA1".into(), is_me: true, champion: "Ahri".into(), ..Default::default() },
            PlayerRow { team: "CHAOS".into(), champion: "Zed".into(), ..Default::default() },
        ]).unwrap();
        let record = serde_json::json!({
            "participantIdentities": [{"participantId": 1, "player": {"gameName": "Me", "tagLine": "NA1"}}],
            "participants": [{"participantId": 1, "teamId": 100, "championId": 103, "stats": {}}],
            "teams": [{"teamId": 100, "win": "Win"}]
        });
        let tl = serde_json::json!({"frames": [{"timestamp": 0, "participantFrames": {}, "events": []}]});
        // Details already read before: only the result is missing.
        fill_builds(&mut lib, |_| vec![game(9, now - 2950, 103, true)], |_| Some(record.clone()), |_| Some(tl.clone()), &champs(), now).unwrap();
        lib.set_match_result(id, "").unwrap();
        let n = fill_builds(&mut lib, |_| vec![game(9, now - 2950, 103, true)], |_| panic!("record not read again"), |_| panic!("timeline not read again"), &champs(), now + 60).unwrap();
        assert_eq!(n, 1);
        assert_eq!(lib.list_matches().unwrap()[0].row.result, "win");
        let n = fill_builds(&mut lib, |_| panic!("nothing left to look for"), |_| None, |_| None, &champs(), now + 120).unwrap();
        assert_eq!(n, 0);
    }
}
