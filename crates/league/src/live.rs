//! Serde models for the Live Client Data API (`https://127.0.0.1:2999/liveclientdata/`).
//! Every field defaults, because Riot adds and removes fields between patches.

use serde::Deserialize;

/// Numbers that Riot sometimes sends as integers, sometimes as floats, and
/// occasionally as null or strings. Anything unreadable becomes 0 instead of
/// failing the whole response.
mod lenient {
    use serde::{Deserialize, Deserializer};
    use serde_json::Value;

    fn number(v: &Value) -> Option<f64> {
        match v {
            Value::Number(n) => n.as_f64(),
            Value::String(s) => s.trim().parse().ok(),
            Value::Bool(b) => Some(if *b { 1.0 } else { 0.0 }),
            _ => None,
        }
    }

    pub fn f64<'de, D: Deserializer<'de>>(d: D) -> Result<f64, D::Error> {
        Ok(number(&Value::deserialize(d)?).filter(|n| n.is_finite()).unwrap_or(0.0))
    }

    /// Any value; if it has an unexpected shape (null, wrong type) the
    /// field's default is used instead of failing the whole response.
    pub fn any<'de, D: Deserializer<'de>, T: serde::de::DeserializeOwned + Default>(d: D) -> Result<T, D::Error> {
        Ok(T::deserialize(Value::deserialize(d)?).unwrap_or_default())
    }

    /// A list whose unreadable entries are skipped; null or a non-list is empty.
    pub fn list<'de, D: Deserializer<'de>, T: serde::de::DeserializeOwned>(d: D) -> Result<Vec<T>, D::Error> {
        Ok(match Value::deserialize(d)? {
            Value::Array(items) => items.into_iter().filter_map(|v| T::deserialize(v).ok()).collect(),
            _ => Vec::new(),
        })
    }

    pub fn u32<'de, D: Deserializer<'de>>(d: D) -> Result<u32, D::Error> {
        Ok(number(&Value::deserialize(d)?).filter(|n| n.is_finite()).map_or(0, |n| n.round().clamp(0.0, u32::MAX as f64) as u32))
    }
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AllGameData {
    #[serde(deserialize_with = "lenient::any")]
    pub active_player: ActivePlayer,
    #[serde(deserialize_with = "lenient::list")]
    pub all_players: Vec<Player>,
    #[serde(deserialize_with = "lenient::any")]
    pub events: EventList,
    #[serde(deserialize_with = "lenient::any")]
    pub game_data: GameData,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ActivePlayer {
    #[serde(deserialize_with = "lenient::any")]
    pub summoner_name: String,
    #[serde(deserialize_with = "lenient::any")]
    pub riot_id: String,
    #[serde(deserialize_with = "lenient::any")]
    pub riot_id_game_name: String,
    #[serde(deserialize_with = "lenient::any")]
    pub riot_id_tag_line: String,
    #[serde(deserialize_with = "lenient::f64")]
    pub current_gold: f64,
    #[serde(deserialize_with = "lenient::u32")]
    pub level: u32,
    /// My abilities' levels (Q, W, E, R).
    #[serde(deserialize_with = "lenient::any")]
    pub abilities: Abilities,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
pub struct Abilities {
    #[serde(rename = "Q", deserialize_with = "lenient::any")]
    pub q: AbilityLevel,
    #[serde(rename = "W", deserialize_with = "lenient::any")]
    pub w: AbilityLevel,
    #[serde(rename = "E", deserialize_with = "lenient::any")]
    pub e: AbilityLevel,
    #[serde(rename = "R", deserialize_with = "lenient::any")]
    pub r: AbilityLevel,
}

impl Abilities {
    pub fn levels(&self) -> [u32; 4] {
        [self.q.ability_level, self.w.ability_level, self.e.ability_level, self.r.ability_level]
    }
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AbilityLevel {
    #[serde(deserialize_with = "lenient::u32")]
    pub ability_level: u32,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Player {
    #[serde(deserialize_with = "lenient::any")]
    pub champion_name: String,
    #[serde(deserialize_with = "lenient::any")]
    pub raw_champion_name: String,
    #[serde(deserialize_with = "lenient::any")]
    pub summoner_name: String,
    #[serde(deserialize_with = "lenient::any")]
    pub riot_id: String,
    #[serde(deserialize_with = "lenient::any")]
    pub riot_id_game_name: String,
    #[serde(deserialize_with = "lenient::any")]
    pub riot_id_tag_line: String,
    /// "ORDER" (blue side) or "CHAOS" (red side).
    #[serde(deserialize_with = "lenient::any")]
    pub team: String,
    /// "TOP", "JUNGLE", "MIDDLE", "BOTTOM", "UTILITY", or empty outside Summoner's Rift.
    #[serde(deserialize_with = "lenient::any")]
    pub position: String,
    #[serde(deserialize_with = "lenient::u32")]
    pub level: u32,
    #[serde(deserialize_with = "lenient::any")]
    pub is_dead: bool,
    #[serde(deserialize_with = "lenient::any")]
    pub is_bot: bool,
    #[serde(deserialize_with = "lenient::list")]
    pub items: Vec<Item>,
    #[serde(deserialize_with = "lenient::any")]
    pub scores: Scores,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Item {
    #[serde(deserialize_with = "lenient::u32")]
    #[serde(rename = "itemID")]
    pub item_id: u32,
    #[serde(deserialize_with = "lenient::u32")]
    pub count: u32,
    #[serde(deserialize_with = "lenient::u32")]
    pub price: u32,
    #[serde(deserialize_with = "lenient::any")]
    pub display_name: String,
    #[serde(deserialize_with = "lenient::u32")]
    pub slot: u32,
    #[serde(deserialize_with = "lenient::any")]
    pub consumable: bool,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Scores {
    #[serde(deserialize_with = "lenient::u32")]
    pub kills: u32,
    #[serde(deserialize_with = "lenient::u32")]
    pub deaths: u32,
    #[serde(deserialize_with = "lenient::u32")]
    pub assists: u32,
    #[serde(deserialize_with = "lenient::u32")]
    pub creep_score: u32,
    #[serde(deserialize_with = "lenient::f64")]
    pub ward_score: f64,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
pub struct EventList {
    #[serde(rename = "Events")]
    #[serde(deserialize_with = "lenient::list")]
    pub events: Vec<RawEvent>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "PascalCase", default)]
pub struct RawEvent {
    #[serde(deserialize_with = "lenient::u32")]
    #[serde(rename = "EventID")]
    pub event_id: u32,
    #[serde(deserialize_with = "lenient::any")]
    pub event_name: String,
    /// Seconds on the game clock.
    #[serde(deserialize_with = "lenient::f64")]
    pub event_time: f64,
    #[serde(deserialize_with = "lenient::any")]
    pub killer_name: String,
    #[serde(deserialize_with = "lenient::any")]
    pub victim_name: String,
    #[serde(deserialize_with = "lenient::list")]
    pub assisters: Vec<String>,
    #[serde(deserialize_with = "lenient::u32")]
    pub kill_streak: u32,
    #[serde(deserialize_with = "lenient::any")]
    pub acer: String,
    #[serde(deserialize_with = "lenient::any")]
    pub acing_team: String,
    #[serde(deserialize_with = "lenient::any")]
    pub recipient: String,
    #[serde(deserialize_with = "lenient::any")]
    pub dragon_type: String,
    #[serde(deserialize_with = "lenient::any")]
    pub stolen: String,
    #[serde(deserialize_with = "lenient::any")]
    pub turret_killed: String,
    #[serde(deserialize_with = "lenient::any")]
    pub inhib_killed: String,
    #[serde(deserialize_with = "lenient::any")]
    pub result: String,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct GameData {
    #[serde(deserialize_with = "lenient::any")]
    pub game_mode: String,
    #[serde(deserialize_with = "lenient::f64")]
    pub game_time: f64,
    #[serde(deserialize_with = "lenient::any")]
    pub map_name: String,
    #[serde(deserialize_with = "lenient::u32")]
    pub map_number: u32,
}

/// The set of names one player can appear under in event payloads. The API has
/// used the summoner name, the Riot ID game name and the full `Name#TAG` form
/// at different times, so all are accepted (case-insensitive).
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Names(Vec<String>);

impl Names {
    pub fn new<'a>(candidates: impl IntoIterator<Item = &'a str>) -> Self {
        let mut v: Vec<String> = Vec::new();
        for c in candidates {
            let c = c.trim().to_lowercase();
            if !c.is_empty() && !v.contains(&c) {
                v.push(c);
            }
        }
        Names(v)
    }

    pub fn matches(&self, name: &str) -> bool {
        let n = name.trim().to_lowercase();
        !n.is_empty() && self.0.contains(&n)
    }

    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }
}

impl ActivePlayer {
    pub fn names(&self) -> Names {
        let full = join_riot_id(&self.riot_id_game_name, &self.riot_id_tag_line);
        Names::new([
            self.riot_id_game_name.as_str(),
            self.summoner_name.as_str(),
            self.riot_id.as_str(),
            full.as_str(),
        ])
    }
}

impl Player {
    pub fn names(&self) -> Names {
        let full = join_riot_id(&self.riot_id_game_name, &self.riot_id_tag_line);
        Names::new([
            self.riot_id_game_name.as_str(),
            self.summoner_name.as_str(),
            self.riot_id.as_str(),
            full.as_str(),
        ])
    }

    /// Best name to show in the UI.
    pub fn display_name(&self) -> &str {
        if !self.riot_id_game_name.is_empty() {
            &self.riot_id_game_name
        } else if !self.summoner_name.is_empty() {
            &self.summoner_name
        } else {
            &self.riot_id
        }
    }
}

fn join_riot_id(name: &str, tag: &str) -> String {
    if name.is_empty() || tag.is_empty() {
        String::new()
    } else {
        format!("{name}#{tag}")
    }
}

impl AllGameData {
    pub fn parse(json: &str) -> serde_json::Result<Self> {
        serde_json::from_str(json)
    }

    /// The entry in `all_players` for the local player.
    pub fn me(&self) -> Option<&Player> {
        let mine = self.active_player.names();
        self.all_players.iter().find(|p| {
            [&p.riot_id_game_name, &p.summoner_name, &p.riot_id]
                .into_iter()
                .any(|n| mine.matches(n))
        })
    }
}
