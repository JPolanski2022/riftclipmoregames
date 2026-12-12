//! Prints what the League client answers on the endpoints Riftclip uses, so
//! wrong assumptions can be fixed from one paste. Run with the client open,
//! ideally while in a game (loading screen or later):
//!
//!   cargo run -p league --example lcu_probe
//!
//! The connection token is never printed.

use league::client::LcuClient;
use league::process::ProcessWatcher;

fn show(client: &LcuClient, path: &str, limit: usize) -> Option<serde_json::Value> {
    println!("\n== GET {path}");
    match client.get(path) {
        Ok(v) => {
            let text = v.to_string();
            let cut: String = text.chars().take(limit).collect();
            println!("{cut}{}", if text.len() > cut.len() { " …(truncated)" } else { "" });
            Some(v)
        }
        Err(e) => {
            println!("FAILED: {e}");
            None
        }
    }
}

fn main() {
    let mut watcher = ProcessWatcher::new();
    println!("Game process running: {}", watcher.game_pid().is_some());
    let Some(creds) = watcher.client_credentials() else {
        println!("League client not found (is it open? If it runs as administrator, run this the same way).");
        std::process::exit(1);
    };
    println!("League client found on port {}", creds.port);
    let client = LcuClient::new(&creds);

    show(&client, "/lol-gameflow/v1/gameflow-phase", 200);
    // During champ select: who is visible, picks and positions.
    if let Some(cs) = show(&client, "/lol-champ-select/v1/session", 300) {
        for key in ["myTeam", "theirTeam"] {
            println!("\n== champ select {key}");
            for seat in cs.get(key).and_then(|l| l.as_array()).into_iter().flatten() {
                let text: String = seat.to_string().chars().take(600).collect();
                println!("  {text}");
            }
        }
    }
    let me = show(&client, "/lol-summoner/v1/current-summoner", 400);
    let session = show(&client, "/lol-gameflow/v1/session", 300);

    // The team lists and champion picks in full: this is what decides who is
    // really in the game and on which side.
    for key in ["playerChampionSelections", "teamOne", "teamTwo"] {
        let list = session.as_ref().and_then(|s| s.pointer(&format!("/gameData/{key}"))).and_then(|l| l.as_array());
        println!("\n== session.gameData.{key}: {} entries", list.map_or(0, |l| l.len()));
        for entry in list.into_iter().flatten() {
            let text: String = entry.to_string().chars().take(700).collect();
            println!("  {text}");
        }
    }

    let my_puuid = me.as_ref().and_then(|v| v.get("puuid")).and_then(|p| p.as_str()).unwrap_or("").to_string();
    if !my_puuid.is_empty() {
        show(&client, &format!("/lol-ranked/v1/ranked-stats/{my_puuid}"), 600);
    }

    // Someone else in the game, to see whether their name and rank are readable.
    let other = session
        .as_ref()
        .map(league::lcu::parse_gameflow_session)
        .and_then(|s| s.players.into_iter().find(|p| p.puuid != my_puuid));
    match other {
        Some(p) => {
            show(&client, &format!("/lol-summoner/v2/summoners/puuid/{}", p.puuid), 400);
            show(&client, &format!("/lol-ranked/v1/ranked-stats/{}", p.puuid), 600);
        }
        None => println!("\nNo other players in the current session (not in a game with other people)."),
    }

    println!("\n== Parsed result");
    match client.game_players() {
        Ok((s, players)) => {
            println!("phase={} queue={} ({}) players={}", s.phase, s.queue_id, s.queue_description, players.len());
            for p in players {
                println!("  team {} champion {:>4}  {:<20} {}  ({} wins, {} losses)", p.team, p.champion_id, p.game_name, p.rank.label(), p.rank.wins, p.rank.losses);
            }
        }
        Err(e) => println!("FAILED: {e}"),
    }

    println!("\n== Champion mastery (for the rank panel and Players)");
    for path in [format!("/lol-champion-mastery/v1/{my_puuid}/champion-mastery"), "/lol-champion-mastery/v1/local-player/champion-mastery".to_string()] {
        match client.get(&path) {
            Ok(v) => {
                let m = league::lcu::parse_mastery(&v);
                let top = m.iter().max_by_key(|(_, x)| x.points);
                println!("  {path}: {} champions, top {:?}", m.len(), top);
            }
            Err(e) => println!("  {path}: FAILED {e}"),
        }
    }
    println!("  as used: {} champions", client.mastery(&my_puuid, true).len());

    println!("\n== Match history (for filling in imported matches)");
    for (beg, end) in [(0usize, 20usize), (20, 40), (200, 220)] {
        match client.match_history(beg, end) {
            Ok(v) => {
                let games = league::lcu::parse_match_history(&v, &my_puuid);
                let oldest = games.iter().map(|g| g.created).min();
                println!("  games {beg}-{end}: {} read, oldest created {:?}", games.len(), oldest);
                if beg == 0 {
                    if let Some(g) = games.first() {
                        println!("  newest: {g:?}");
                    }
                }
            }
            Err(e) => println!("  games {beg}-{end}: FAILED {e}"),
        }
    }

    println!("\n== Newest game's record and timeline (for items, runes, damage and the deaths review)");
    match client.match_history(0, 1).map(|v| league::lcu::parse_match_history(&v, &my_puuid)) {
        Ok(games) if !games.is_empty() => {
            let id = games[0].game_id;
            match client.game(id) {
                Ok(v) => {
                    let players = league::lcu::parse_game(&v);
                    println!("  game {id}: {} players; participant ids {:?}", players.len(), players.iter().map(|p| p.participant_id).collect::<Vec<_>>());
                    // Which end-of-game numbers and team fields the record has.
                    let keys = |x: Option<&serde_json::Value>| -> Vec<String> { x.and_then(|x| x.as_object()).map(|o| o.keys().cloned().collect()).unwrap_or_default() };
                    println!("  player stats keys: {:?}", keys(v.pointer("/participants/0/stats")));
                    println!("  team keys: {:?}", keys(v.pointer("/teams/0")));
                    println!("  teams: {:?}", league::lcu::parse_teams(&v));
                }
                Err(e) => println!("  game {id}: FAILED {e}"),
            }
            match client.game_timeline(id) {
                Ok(v) => {
                    let keys: Vec<&String> = v.as_object().map(|o| o.keys().collect()).unwrap_or_default();
                    let t = league::timeline::parse_timeline(&v);
                    println!("  timeline: top-level keys {keys:?}");
                    let mut kinds: std::collections::BTreeMap<String, usize> = Default::default();
                    for f in v["frames"].as_array().into_iter().flatten() {
                        for e in f["events"].as_array().into_iter().flatten() {
                            *kinds.entry(e["type"].as_str().unwrap_or("?").to_string()).or_default() += 1;
                        }
                    }
                    println!("  event types: {kinds:?}");
                    println!("  {} frames every {} s, {} kills, wards placed {:?}", t.frames.len(), t.step, t.kills.len(), t.wards_placed);
                    if let Some(k) = t.kills.first() {
                        println!("  first kill: {k:?}");
                    }
                    if let Some(f) = t.frames.get(10) {
                        println!("  minute 10, player 1: {:?}", f.first());
                    }
                    if t.frames.is_empty() {
                        let raw = v.to_string();
                        println!("  raw (start): {}", &raw[..raw.len().min(600)]);
                    }
                }
                Err(e) => println!("  timeline {id}: FAILED {e}"),
            }
        }
        Ok(_) => println!("  no games in the history"),
        Err(e) => println!("  history: FAILED {e}"),
    }
}
