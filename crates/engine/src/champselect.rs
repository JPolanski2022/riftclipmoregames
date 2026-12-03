//! What the champ select view shows: both teams' picks, the players the
//! League client reveals (with rank and op.gg links), and build/matchup links
//! for my champion. Identities the client hides are never looked up.

use league::ddragon::ChampionNames;
use league::lcu::{ChampSelect, ChampSelectSeat, Rank};
use league::opgg;
use serde::Serialize;
use std::collections::HashMap;

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct SeatView {
    pub is_me: bool,
    /// Champion display name, or empty while nothing is picked.
    pub champion: String,
    /// Riot's id for the champion ("MonkeyKing" for Wukong), for links.
    pub champion_key: String,
    pub locked: bool,
    /// "top", "jungle", "middle", "bottom", "utility" or empty.
    pub position: String,
    /// "Name#TAG", or empty when hidden.
    pub name: String,
    pub hidden: bool,
    /// e.g. "Gold II 45 LP"; empty when unknown.
    pub rank: String,
    pub tier: String,
    pub wins: i64,
    pub losses: i64,
    pub opgg: Option<String>,
    /// Enemies only: my champion against this one.
    pub matchup: Option<String>,
    pub build: Option<String>,
    pub onetricks: Option<String>,
    /// Enemies only: plays my position.
    pub lane_opponent: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ChampSelectView {
    pub phase: String,
    pub my_champion: String,
    /// Riot's id for my champion ("Kaisa", "MonkeyKing"), for links.
    pub my_champion_key: String,
    pub my_position: String,
    pub my_build: Option<String>,
    pub my_onetricks: Option<String>,
    pub allies: Vec<SeatView>,
    pub enemies: Vec<SeatView>,
    /// op.gg multi-search for the players each team shows.
    pub allies_opgg: Option<String>,
    pub enemies_opgg: Option<String>,
    /// The League client's region, for links to stats sites.
    pub region: String,
}

/// Players the client reveals: (game name, tag line) by puuid, for seats
/// that only carry a puuid.
pub type KnownNames = HashMap<String, (String, String)>;

fn riot_id(seat: &ChampSelectSeat, names: &KnownNames) -> String {
    if seat.hidden {
        return String::new();
    }
    let (n, t) = if !seat.game_name.is_empty() {
        (seat.game_name.clone(), seat.tag_line.clone())
    } else {
        names.get(&seat.puuid).cloned().unwrap_or_default()
    };
    if n.is_empty() || t.is_empty() { String::new() } else { format!("{n}#{t}") }
}

pub fn build_view(cs: &ChampSelect, champs: &ChampionNames, ranks: &HashMap<String, Rank>, names: &KnownNames, region: &str) -> ChampSelectView {
    let me = cs.me();
    let my_position = me.map(|m| m.position.clone()).unwrap_or_default();
    let my_dd = me.and_then(|m| champs.dd_id(m.champion_id)).unwrap_or("").to_string();
    let my_name = me.and_then(|m| champs.get(m.champion_id)).unwrap_or("").to_string();

    let seat_view = |s: &ChampSelectSeat, ally: bool| {
        let dd = champs.dd_id(s.champion_id).unwrap_or("");
        let id = riot_id(s, names);
        let rank = if s.hidden { None } else { ranks.get(&s.puuid) };
        let lane_opponent = !ally && !s.position.is_empty() && s.position == my_position;
        SeatView {
            is_me: ally && s.cell_id == cs.local_cell,
            champion: champs.get(s.champion_id).unwrap_or("").to_string(),
            champion_key: dd.to_string(),
            locked: s.locked,
            position: s.position.clone(),
            hidden: s.hidden,
            rank: rank.map(|r| r.label()).unwrap_or_default(),
            tier: rank.map(|r| r.tier.clone()).unwrap_or_default(),
            wins: rank.map_or(0, |r| r.wins),
            losses: rank.map_or(0, |r| r.losses),
            opgg: opgg::profile_url(region, &id),
            name: id,
            matchup: if ally { None } else { opgg::matchup_url(&my_dd, dd, &my_position) },
            build: opgg::build_url(dd, &s.position),
            // Allies: their champion in their role. Enemies: my champion,
            // in my role, against this one.
            onetricks: if ally {
                opgg::onetricks_url(dd, None, &s.position)
            } else if dd.is_empty() {
                None
            } else {
                opgg::onetricks_url(&my_dd, Some(dd), &my_position)
            },
            lane_opponent,
        }
    };
    let allies: Vec<SeatView> = cs.my_team.iter().map(|s| seat_view(s, true)).collect();
    let enemies: Vec<SeatView> = cs.their_team.iter().map(|s| seat_view(s, false)).collect();
    let multi = |team: &[SeatView], skip_me: bool| {
        let ids: Vec<&str> = team.iter().filter(|s| !(skip_me && s.is_me)).map(|s| s.name.as_str()).collect();
        opgg::multisearch_url(region, &ids)
    };
    ChampSelectView {
        phase: cs.phase.clone(),
        my_build: opgg::build_url(&my_dd, &my_position),
        my_onetricks: opgg::onetricks_url(&my_dd, None, &my_position),
        my_champion: my_name,
        my_champion_key: my_dd.clone(),
        my_position,
        allies_opgg: multi(&allies, true),
        enemies_opgg: multi(&enemies, false),
        allies,
        enemies,
        region: region.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use league::lcu::parse_champ_select;
    use serde_json::json;

    fn champs() -> ChampionNames {
        ChampionNames::from_json(r#"{"data":{
            "Ahri":{"id":"Ahri","key":"103","name":"Ahri"},"Zed":{"id":"Zed","key":"238","name":"Zed"},
            "MonkeyKing":{"id":"MonkeyKing","key":"62","name":"Wukong"},"Kindred":{"id":"Kindred","key":"203","name":"Kindred"}}}"#).unwrap()
    }

    #[test]
    fn ranked_select_shows_only_what_the_client_shows() {
        let cs = parse_champ_select(&json!({
            "localPlayerCellId": 1, "timer": {"phase": "BAN_PICK"},
            "myTeam": [
                {"cellId": 0, "championPickIntent": 62, "assignedPosition": "jungle", "puuid": "", "nameVisibilityType": "HIDDEN"},
                {"cellId": 1, "championId": 103, "assignedPosition": "middle", "puuid": "me", "gameName": "Mid Me", "tagLine": "EUW"},
                {"cellId": 2, "championId": 0, "assignedPosition": "top", "puuid": "friend", "nameVisibilityType": "VISIBLE"}
            ],
            "theirTeam": [
                {"cellId": 5, "championId": 238, "assignedPosition": "middle", "puuid": ""},
                {"cellId": 6, "championId": 203, "puuid": "", "gameName": ""}
            ]
        }));
        let ranks = HashMap::from([
            ("me".to_string(), Rank { tier: "PLATINUM".into(), division: "II".into(), lp: 42, wins: 105, losses: 101 }),
            ("friend".to_string(), Rank { tier: "GOLD".into(), division: "I".into(), lp: 3, wins: 50, losses: 0 }),
        ]);
        let names = KnownNames::from([("friend".to_string(), ("Duo".to_string(), "NA1".to_string()))]);
        let v = build_view(&cs, &champs(), &ranks, &names, "NA");

        assert_eq!((v.my_champion.as_str(), v.my_position.as_str()), ("Ahri", "middle"));
        assert_eq!(v.my_build.as_deref(), Some("https://op.gg/lol/champions/ahri/build/mid"));
        let jungle = &v.allies[0];
        assert!(jungle.hidden && jungle.name.is_empty() && jungle.opgg.is_none() && jungle.rank.is_empty());
        assert_eq!((jungle.champion.as_str(), jungle.locked), ("Wukong", false)); // hovering
        assert_eq!(jungle.build.as_deref(), Some("https://op.gg/lol/champions/monkeyking/build/jungle"));
        assert!(v.allies[1].is_me && v.allies[1].rank == "Platinum II 42 LP");
        let duo = &v.allies[2];
        assert_eq!((duo.name.as_str(), duo.rank.as_str()), ("Duo#NA1", "Gold I 3 LP"));
        assert_eq!(duo.opgg.as_deref(), Some("https://www.op.gg/summoners/na/Duo-NA1"));
        assert_eq!(v.allies_opgg.as_deref(), Some("https://www.op.gg/multisearch/na?summoners=Duo%23NA1")); // not me

        let zed = &v.enemies[0];
        assert!(zed.hidden && zed.opgg.is_none() && zed.lane_opponent);
        assert_eq!(zed.matchup.as_deref(), Some("https://op.gg/lol/champions/ahri/counters/mid?target_champion=zed"));
        assert_eq!(zed.onetricks.as_deref(), Some("https://www.onetricks.gg/champions/builds/Ahri?matchup=Zed&role=mid"));
        assert_eq!(v.my_onetricks.as_deref(), Some("https://www.onetricks.gg/champions/builds/Ahri?role=mid"));
        assert_eq!(v.allies[0].onetricks.as_deref(), Some("https://www.onetricks.gg/champions/builds/MonkeyKing?role=jungle"));
        assert!(!v.enemies[1].lane_opponent);
        assert_eq!(v.enemies_opgg, None);
        assert!(v.allies.iter().all(|s| s.matchup.is_none()));
    }

    #[test]
    fn enemies_shown_by_the_client_get_links() {
        let cs = parse_champ_select(&json!({
            "localPlayerCellId": 0,
            "myTeam": [{"cellId": 0, "championId": 0, "assignedPosition": "", "puuid": "me", "gameName": "Me", "tagLine": "NA1"}],
            "theirTeam": [{"cellId": 5, "championId": 238, "puuid": "foe", "gameName": "Foe", "tagLine": "KR1", "nameVisibilityType": "VISIBLE"}]
        }));
        let v = build_view(&cs, &champs(), &HashMap::new(), &KnownNames::new(), "KR");
        let foe = &v.enemies[0];
        assert_eq!(foe.opgg.as_deref(), Some("https://www.op.gg/summoners/kr/Foe-KR1"));
        assert_eq!(v.enemies_opgg.as_deref(), Some("https://www.op.gg/multisearch/kr?summoners=Foe%23KR1"));
        // No champion of mine yet: no matchup link, but the enemy's own build page.
        assert!(foe.matchup.is_none() && v.my_build.is_none());
        assert_eq!(foe.build.as_deref(), Some("https://op.gg/lol/champions/zed/build"));
    }
}
