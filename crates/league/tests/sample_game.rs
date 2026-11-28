//! End-to-end checks of parsing, event classification and the gold model
//! against the hand-written sample game.

use league::gold::{item_gold, PriceTable};
use league::{classify, gold_report, AllGameData, EventTracker, EventType, GameEvent, Involvement, Roster};

fn sample() -> AllGameData {
    AllGameData::parse(include_str!("fixtures/allgamedata_sample.json")).unwrap()
}

fn events(data: &AllGameData) -> Vec<GameEvent> {
    let roster = Roster::from_game(data);
    data.events.events.iter().filter_map(|e| classify(e, &roster)).collect()
}

#[test]
fn finds_local_player() {
    let data = sample();
    let me = data.me().expect("local player present");
    assert_eq!(me.champion_name, "Ahri");
    assert_eq!(me.team, "ORDER");
    assert_eq!(Roster::from_game(&data).my_team(), "ORDER");
}

#[test]
fn classifies_every_tracked_event() {
    use EventType::*;
    use Involvement::*;
    let data = sample();
    let got: Vec<(EventType, Involvement)> = events(&data).iter().map(|e| (e.ty, e.involvement)).collect();
    let want = vec![
        (GameStart, None),
        (ChampionKill, Killer),  // I kill Zed
        (FirstBlood, Killer),
        (ChampionKill, Victim),  // Lee Sin kills me
        (Dragon, Assist),        // ally jungler, I assist
        (ChampionKill, Assist),  // ally ADC kills, I assist
        (ChampionKill, Killer),
        (ChampionKill, Killer),
        (Multikill, Killer),
        (Herald, Enemy),
        (Turret, Assist),        // minion takes enemy turret, I assist
        (ChampionKill, Enemy),   // enemy turret kills my top laner
        (ChampionKill, Enemy),
        (Turret, Enemy),         // enemy takes our turret
        (Baron, Killer),
        (Inhibitor, Team),
        (Ace, Team),
        (GameEnd, None),
    ];
    assert_eq!(got, want);
}

#[test]
fn details_use_champion_names() {
    let data = sample();
    let ev = events(&data);
    assert_eq!(ev[1].detail, "Ahri killed Zed");
    assert_eq!(ev[4].detail, "Fire dragon taken by Vi");
    assert_eq!(ev[8].detail, "Double kill by Ahri");
    assert_eq!(ev[14].detail, "Baron taken by Ahri (stolen)");
    assert_eq!(ev.last().unwrap().detail, "Victory");
    assert_eq!(ev[1].game_time, 185.2);
}

#[test]
fn minion_turret_without_my_assist_goes_to_the_right_team() {
    let mut data = sample();
    for e in &mut data.events.events {
        e.assisters.clear();
    }
    let ev = events(&data);
    let turret = ev.iter().find(|e| e.ty == EventType::Turret).unwrap();
    // Turret_T2 is a CHAOS turret, so ORDER (my team) destroyed it.
    assert_eq!(turret.involvement, Involvement::Team);
}

#[test]
fn name_matching_accepts_summoner_name_and_ignores_case() {
    let mut data = sample();
    // Older payloads: kills reported by summoner name, Riot ID fields absent.
    data.active_player.riot_id_game_name.clear();
    data.active_player.riot_id.clear();
    data.active_player.summoner_name = "MID ME".into();
    for p in &mut data.all_players {
        if p.riot_id_game_name == "Mid Me" {
            p.summoner_name = "Mid Me".into();
            p.riot_id_game_name.clear();
            p.riot_id.clear();
        }
    }
    let ev = events(&data);
    assert_eq!(ev[1].involvement, Involvement::Killer);
    assert_eq!(ev[3].involvement, Involvement::Victim);
}

#[test]
fn tracker_yields_each_event_once() {
    let data = sample();
    let all = &data.events.events;
    let mut t = EventTracker::new();
    assert_eq!(t.take_new(&all[..5]).len(), 5);
    assert_eq!(t.take_new(&all[..5]).len(), 0);
    let fresh = t.take_new(&all[..8]);
    assert_eq!(fresh.iter().map(|e| e.event_id).collect::<Vec<_>>(), vec![5, 6, 7]);
    assert_eq!(t.take_new(all).len(), all.len() - 8);
}

#[test]
fn gold_per_lane_and_total() {
    let data = sample();
    let r = gold_report(&data, Option::None).unwrap();
    let lanes: Vec<(&str, u32, u32, i64)> =
        r.lanes.iter().map(|l| (l.position.as_str(), l.ally_gold, l.enemy_gold, l.diff)).collect();
    assert_eq!(
        lanes,
        vec![
            ("TOP", 3633, 3300, 333),
            ("JUNGLE", 3000, 3350, -350),
            ("MIDDLE", 4050, 2800, 1250), // 2850 + 1100 + 2x50 + ward 0
            ("BOTTOM", 3450, 3900, -450),
            ("UTILITY", 2200, 2200, 0),
        ]
    );
    assert_eq!((r.ally_total, r.enemy_total, r.diff), (16333, 15550, 783));
    assert_eq!(r.lanes[2].ally_champion, "Ahri");
    assert_eq!(r.lanes[2].enemy_champion, "Zed");
}

#[test]
fn gold_pairs_scoreboard_rows_even_without_roles() {
    let mut data = sample();
    for p in &mut data.all_players {
        p.position.clear();
    }
    let r = gold_report(&data, Option::None).unwrap();
    let rows: Vec<(u32, &str, &str, i64)> =
        r.lanes.iter().map(|l| (l.row, l.ally_champion.as_str(), l.enemy_champion.as_str(), l.diff)).collect();
    assert_eq!(
        rows,
        vec![(0, "Garen", "Darius", 333), (1, "Vi", "Lee Sin", -350), (2, "Ahri", "Zed", 1250), (3, "Jinx", "Caitlyn", -450), (4, "Lulu", "Thresh", 0)]
    );
    assert_eq!(r.diff, 783);
}

#[test]
fn gold_with_no_opponents_has_only_the_total() {
    // Practice Tool: just me, nobody on the other team.
    let mut data = sample();
    data.all_players.retain(|p| p.team == "ORDER");
    let r = gold_report(&data, Option::None).unwrap();
    assert!(r.lanes.is_empty());
    assert_eq!(r.diff, 16333);
}

#[test]
fn price_table_overrides_api_price() {
    let table = PriceTable::from_ddragon_json(include_str!("fixtures/ddragon_item_sample.json")).unwrap();
    assert_eq!(table.len(), 2);
    assert_eq!(table.get(3078), Some(3333));
    let mut data = sample();
    let top = &mut data.all_players[0];
    top.items[0].price = 1; // wrong price from the API; the table wins
    assert_eq!(item_gold(top, Some(&table)), 3333 + 300);
    assert_eq!(item_gold(top, Option::None), 1 + 300);
}

#[test]
fn tolerates_unknown_and_missing_fields() {
    let data = AllGameData::parse(r#"{"allPlayers":[{"championName":"Ahri","newField":1}],"somethingNew":{}}"#).unwrap();
    assert_eq!(data.all_players.len(), 1);
    assert!(data.me().is_none());
    assert!(gold_report(&data, Option::None).is_none());
}

#[test]
fn tolerates_odd_number_formats() {
    let json = r#"{"allPlayers":[{"championName":"Ahri","level":11.0,"isDead":true,
        "scores":{"kills":"3","deaths":null,"creepScore":152.0,"wardScore":"x"},
        "items":[{"itemID":3020.0,"price":1100,"count":-1}]}],
        "events":{"Events":[{"EventID":7.0,"EventName":"ChampionKill","EventTime":"12.5","KillStreak":null}]},
        "gameData":{"gameTime":61,"mapNumber":"11"}}"#;
    let d = AllGameData::parse(json).unwrap();
    let p = &d.all_players[0];
    assert_eq!((p.level, p.scores.kills, p.scores.deaths, p.scores.creep_score), (11, 3, 0, 152));
    assert_eq!(p.scores.ward_score, 0.0);
    assert!(p.is_dead);
    assert_eq!((p.items[0].item_id, p.items[0].price, p.items[0].count), (3020, 1100, 0));
    let e = &d.events.events[0];
    assert_eq!((e.event_id, e.event_time, e.kill_streak), (7, 12.5, 0));
    assert_eq!((d.game_data.game_time, d.game_data.map_number), (61.0, 11));
}

#[test]
fn tolerates_nulls_and_wrong_types_anywhere() {
    let json = r#"{"activePlayer":{"riotIdGameName":"Me","summonerName":null,"riotId":12},
        "allPlayers":[{"championName":"Ahri","riotIdGameName":"Me","isDead":"yes","team":"ORDER","position":null,
                       "items":null,"scores":null},
                      {"championName":"Zed","riotIdGameName":"Foe","team":"CHAOS","items":[{"itemID":1001},"junk"],"isBot":null},
                      "not a player"],
        "events":{"Events":[{"EventID":3,"EventName":"ChampionKill","EventTime":9.5,"KillerName":"Foe","VictimName":"Me","Assisters":null,"Stolen":false},
                            7]},
        "gameData":null}"#;
    let d = AllGameData::parse(json).unwrap();
    assert_eq!(d.all_players.len(), 2);
    assert_eq!(d.me().unwrap().champion_name, "Ahri");
    assert!(!d.all_players[0].is_dead); // "yes" is not a bool: default
    assert!(d.all_players[0].items.is_empty());
    assert_eq!(d.all_players[1].items.len(), 1);
    assert_eq!(d.events.events.len(), 1);
    let e = &d.events.events[0];
    assert_eq!((e.victim_name.as_str(), e.assisters.len(), e.stolen.as_str()), ("Me", 0, ""));
    let roster = Roster::from_game(&d);
    assert_eq!(classify(e, &roster).unwrap().involvement, Involvement::Victim);
}

#[test]
fn structures_and_minions_get_readable_names_and_the_right_team() {
    use league::RawEvent;
    let data = sample();
    let roster = Roster::from_game(&data); // I am on ORDER
    let ev = |name: &str, f: &dyn Fn(&mut RawEvent)| {
        let mut e = RawEvent { event_id: 1, event_name: name.into(), event_time: 5.0, ..Default::default() };
        f(&mut e);
        classify(&e, &roster).unwrap()
    };
    let k = ev("ChampionKill", &|e| {
        e.killer_name = "Turret_TChaos_L1_P0_1017949901_0".into();
        e.victim_name = "Mid Me".into();
    });
    assert_eq!((k.detail.as_str(), k.involvement), ("Enemy turret killed Ahri", Involvement::Victim));
    let k = ev("ChampionKill", &|e| {
        e.killer_name = "Turret_TOrder_L1_P0_688256741_0".into();
        e.victim_name = "MidFoe".into();
    });
    assert_eq!((k.detail.as_str(), k.involvement), ("Allied turret killed Zed", Involvement::Team));
    // Minions take an enemy turret: my team, not "none".
    let t = ev("TurretKilled", &|e| {
        e.killer_name = "Minion_T100L1S31N0084".into();
        e.turret_killed = "Turret_TChaos_R_03_A".into();
    });
    assert_eq!((t.detail.as_str(), t.involvement), ("Enemy turret destroyed by allied minions", Involvement::Team));
    let t = ev("TurretKilled", &|e| {
        e.killer_name = "Minion_T200L1S53N0221".into();
        e.turret_killed = "Turret_TOrder_L1_P0_1_0".into();
    });
    assert_eq!((t.detail.as_str(), t.involvement), ("Allied turret destroyed by enemy minions", Involvement::Enemy));
    let i = ev("InhibKilled", &|e| {
        e.killer_name = "MidFoe".into();
        e.inhib_killed = "Barracks_TOrder_L1".into();
    });
    assert_eq!((i.detail.as_str(), i.involvement), ("Allied inhibitor destroyed by Zed", Involvement::Enemy));
}
