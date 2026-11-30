//! Filling in matches that were recorded without the game's details
//! (imported from Outplayed) from the League client's match history.

use league::ddragon::ChampionNames;
use league::lcu::{queue_name, HistoryGame};
use library::{Library, PlayerRow};

/// A history game counts as the same game when it was created within this
/// long of the match's start.
const WINDOW_SECS: i64 = 8 * 60;

/// Matches with no champion get the champion, result, queue and my score of
/// the history game that started closest to them (each game used once).
/// Returns how many were filled in.
pub fn fill_from_history(lib: &mut Library, games: &[HistoryGame], champs: &ChampionNames) -> library::Result<usize> {
    let mut used = vec![false; games.len()];
    let mut filled = 0;
    let mut matches: Vec<_> = lib.list_matches()?.into_iter().map(|m| m.row).filter(|m| m.champion.is_empty()).collect();
    matches.sort_by_key(|m| m.started_at);
    for m in matches {
        let best = games
            .iter()
            .enumerate()
            .filter(|(i, g)| !used[*i] && (g.created - m.started_at).abs() <= WINDOW_SECS)
            .min_by_key(|(_, g)| (g.created - m.started_at).abs());
        let Some((i, g)) = best else { continue };
        let Some(champion) = champs.get(g.champion_id) else { continue };
        used[i] = true;
        lib.set_match_champion(m.id, champion)?;
        // Imported matches keep no result (not known reliably for them).
        let result = if m.game_mode == crate::import::MODE { None } else { g.win.map(|w| if w { "win" } else { "loss" }) };
        if let Some(r) = result {
            lib.set_match_result(m.id, r)?;
        }
        lib.set_match_queue(m.id, queue_name(g.queue_id))?;
        if g.duration > m.duration {
            lib.finish_match(m.id, g.duration, result.unwrap_or(&m.result))?;
        }
        if lib.players(m.id)?.is_empty() {
            let me = PlayerRow { is_me: true, champion: champion.to_string(), kills: g.kills, deaths: g.deaths, assists: g.assists, cs: g.cs, ..Default::default() };
            lib.set_players(m.id, &[me])?;
        }
        filled += 1;
    }
    Ok(filled)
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
    all
}

#[cfg(test)]
mod tests {
    use super::*;
    use library::NewMatch;

    fn champs() -> ChampionNames {
        ChampionNames::from_json(r#"{"data":{"Ahri":{"id":"Ahri","key":"103","name":"Ahri"},"Zed":{"id":"Zed","key":"238","name":"Zed"}}}"#).unwrap()
    }

    fn game(id: i64, created: i64, champion_id: i64, win: bool) -> HistoryGame {
        HistoryGame { game_id: id, created, duration: 1800.0, queue_id: 420, champion_id, win: Some(win), kills: 5, deaths: 3, assists: 7, cs: 160 }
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
}
