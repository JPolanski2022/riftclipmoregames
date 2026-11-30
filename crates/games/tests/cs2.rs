//! A scripted CS2 match through the GSI tracker.

use games::cs2::{map_title, Session, State};
use games::{EventType, GameKind, Involvement, Kda, Moment, Outcome, Signal};
use serde_json::json;

fn state(v: serde_json::Value) -> State {
    serde_json::from_value(v).unwrap()
}

/// A state with me on T, my match stats and round info.
fn me(phase: &str, round: i64, (k, d, a): (i64, i64, i64), (rk, rhs): (i64, i64), round_phase: &str, bomb: &str, win: &str, (ct, t): (i64, i64)) -> State {
    state(json!({
        "provider": {"steamid": "765"},
        "map": {"name": "de_mirage", "mode": "competitive", "phase": phase, "round": round, "team_ct": {"score": ct}, "team_t": {"score": t}},
        "round": {"phase": round_phase, "bomb": bomb, "win_team": win},
        "player": {"steamid": "765", "name": "Justin", "team": "T",
                   "state": {"health": 100, "round_kills": rk, "round_killhs": rhs},
                   "match_stats": {"kills": k, "deaths": d, "assists": a}}
    }))
}

fn moments(sigs: &[Signal]) -> Vec<(EventType, Involvement, String)> {
    sigs.iter()
        .filter_map(|s| match s {
            Signal::Moment(Moment { ty, involvement, detail, .. }) => Some((*ty, *involvement, detail.clone())),
            _ => None,
        })
        .collect()
}

#[test]
fn whole_match() {
    let mut s = Session::new();
    let mut all = Vec::new();
    // Menu first: nothing.
    assert!(s.update(&state(json!({"provider": {"steamid": "765"}}))).is_empty());
    all.extend(s.update(&me("warmup", 0, (0, 0, 0), (0, 0), "freezetime", "", "", (0, 0))));
    assert_eq!(all[0], Signal::MatchStart { game: GameKind::Cs2, title: "Mirage".into(), mode: "Competitive".into() });
    all.extend(s.update(&me("live", 0, (0, 0, 0), (0, 0), "live", "", "", (0, 0))));
    // A headshot kill, then two more kills in the round.
    all.extend(s.update(&me("live", 0, (1, 0, 0), (1, 1), "live", "", "", (0, 0))));
    all.extend(s.update(&me("live", 0, (3, 0, 0), (3, 1), "live", "planted", "", (0, 0))));
    all.extend(s.update(&me("live", 0, (3, 0, 0), (3, 1), "over", "exploded", "T", (0, 1))));
    // Next round: an assist, then I die while spectating someone else afterwards.
    all.extend(s.update(&me("live", 1, (3, 0, 1), (0, 0), "live", "", "", (0, 1))));
    all.extend(s.update(&me("live", 1, (3, 1, 1), (0, 0), "live", "", "", (0, 1))));
    let spectating = state(json!({
        "provider": {"steamid": "765"},
        "map": {"name": "de_mirage", "mode": "competitive", "phase": "live", "round": 1, "team_ct": {"score": 0}, "team_t": {"score": 1}},
        "round": {"phase": "live"},
        "player": {"steamid": "999", "team": "T", "state": {"round_kills": 2, "round_killhs": 2}, "match_stats": {"kills": 20, "deaths": 0, "assists": 0}}
    }));
    all.extend(s.update(&spectating));
    all.extend(s.update(&me("gameover", 24, (3, 1, 1), (0, 0), "over", "defused", "CT", (11, 13))));
    // The scoreboard keeps posting; ignored.
    assert!(s.update(&me("gameover", 24, (3, 1, 1), (0, 0), "over", "defused", "CT", (11, 13))).is_empty());

    let m = moments(&all);
    use EventType::*;
    use Involvement::*;
    let expected = vec![
        (ChampionKill, Killer, "You got a headshot kill".to_string()),
        (ChampionKill, Killer, "You got a kill".into()),
        (ChampionKill, Killer, "You got a kill".into()),
        (Multikill, Killer, "3K this round".into()),
        (BombPlant, Team, "Bomb planted".into()),
        (RoundEnd, Team, "Round won (1-0)".into()),
        (ChampionKill, Assist, "You got an assist".into()),
        (ChampionKill, Victim, "You died".into()),
        (BombDefuse, Enemy, "Bomb defused".into()),
        (RoundEnd, Enemy, "Round lost (13-11)".into()),
        (GameEnd, None, "Match over (13-11)".into()),
    ];
    assert_eq!(m, expected);
    assert!(all.contains(&Signal::Score(Kda { kills: 3, deaths: 1, assists: 1 })));
    assert_eq!(all.last(), Some(&Signal::MatchEnd { outcome: Some(Outcome::Win) }));

    // Back to the menu, then a new match on another map starts fresh.
    assert!(s.update(&state(json!({"provider": {"steamid": "765"}}))).is_empty());
    let next = s.update(&state(json!({"provider": {"steamid": "765"}, "map": {"name": "de_nuke", "mode": "premier", "phase": "warmup"}})));
    assert_eq!(next, vec![Signal::MatchStart { game: GameKind::Cs2, title: "Nuke".into(), mode: "Premier".into() }]);
}

#[test]
fn leaving_early_ends_the_match() {
    let mut s = Session::new();
    s.update(&me("live", 3, (2, 2, 0), (0, 0), "live", "", "", (1, 2)));
    let out = s.update(&state(json!({"provider": {"steamid": "765"}})));
    assert_eq!(out, vec![Signal::MatchEnd { outcome: None }]);
}

#[test]
fn map_titles() {
    assert_eq!(map_title("de_dust2"), "Dust2");
    assert_eq!(map_title("cs_office"), "Office");
    assert_eq!(map_title("ar_shoots"), "Shoots");
}
