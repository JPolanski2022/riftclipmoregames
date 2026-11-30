//! Valorant: what the Riot client's local API and a match's details say,
//! turned into signals. The HTTP side is in `valorant_client`.
//!
//! Valorant has no live event feed outside Overwolf. The client's presence
//! tells when a match starts and ends; once it ends, the match details list
//! every kill with its time, which become the timeline.

use crate::{EventType, Involvement, Kda, Moment, Outcome, Signal, When};
use serde::Deserialize;
use serde_json::Value;

/// `Riot Client:<pid>:<port>:<password>:https` from the client's lockfile.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Lockfile {
    pub port: u16,
    pub password: String,
}

impl Lockfile {
    pub fn parse(text: &str) -> Option<Lockfile> {
        let parts: Vec<&str> = text.trim().split(':').collect();
        if parts.len() < 5 {
            return None;
        }
        Some(Lockfile { port: parts[2].parse().ok()?, password: parts[3].to_string() })
    }
}

/// Where the local player is: "MENUS", "PREGAME" (agent select) or "INGAME".
/// Older clients put `sessionLoopState` at the top of the private presence,
/// newer ones inside `matchPresenceData`; this finds it either way.
pub fn loop_state(private_presence: &Value) -> Option<String> {
    find_str(private_presence, "sessionLoopState")
}

/// The first string under `key` anywhere in the presence (fields move
/// between nested blocks across client versions).
pub fn find_str(v: &Value, key: &str) -> Option<String> {
    match v {
        Value::Object(map) => match map.get(key) {
            Some(Value::String(s)) => Some(s.clone()),
            _ => map.values().find_map(|c| find_str(c, key)),
        },
        _ => None,
    }
}

/// The map's codename from presence (`/Game/Maps/Ascent/Ascent` or `Ascent`)
/// turned into its display name.
pub fn map_name(path: &str) -> String {
    let code = path.rsplit('/').find(|s| !s.is_empty()).unwrap_or(path);
    let name = match code {
        "Triad" => "Haven",
        "Duality" => "Bind",
        "Bonsai" => "Split",
        "Port" => "Icebox",
        "Foxtrot" => "Breeze",
        "Canyon" => "Fracture",
        "Pitt" => "Pearl",
        "Jam" => "Lotus",
        "Juliett" => "Sunset",
        "Infinity" => "Abyss",
        "Range" => "The Range",
        other => other,
    };
    name.to_string()
}

pub fn queue_name(queue: &str) -> String {
    match queue.to_ascii_lowercase().as_str() {
        "competitive" => "Competitive".into(),
        "unrated" => "Unrated".into(),
        "swiftplay" => "Swiftplay".into(),
        "spikerush" => "Spike Rush".into(),
        "deathmatch" => "Deathmatch".into(),
        "hurm" => "Team Deathmatch".into(),
        "ggteam" => "Escalation".into(),
        "premier" => "Premier".into(),
        "" => "Custom".into(),
        other => other.to_string(),
    }
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MatchDetails {
    #[serde(default)]
    pub match_info: MatchInfo,
    #[serde(default)]
    pub players: Vec<Player>,
    #[serde(default)]
    pub teams: Vec<Team>,
    #[serde(default)]
    pub round_results: Vec<RoundResult>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MatchInfo {
    #[serde(default)]
    pub match_id: String,
    #[serde(default)]
    pub map_id: String,
    #[serde(default)]
    pub game_start_millis: i64,
    #[serde(default, rename = "queueID")]
    pub queue_id: String,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Player {
    #[serde(default)]
    pub subject: String,
    #[serde(default)]
    pub game_name: String,
    #[serde(default)]
    pub team_id: String,
    #[serde(default)]
    pub character_id: String,
    #[serde(default)]
    pub stats: Option<PlayerStats>,
}

#[derive(Debug, Clone, Copy, Default, Deserialize)]
pub struct PlayerStats {
    #[serde(default)]
    pub kills: i64,
    #[serde(default)]
    pub deaths: i64,
    #[serde(default)]
    pub assists: i64,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Team {
    #[serde(default)]
    pub team_id: String,
    #[serde(default)]
    pub won: bool,
    #[serde(default)]
    pub rounds_won: i64,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoundResult {
    #[serde(default)]
    pub round_num: i64,
    #[serde(default)]
    pub winning_team: String,
    #[serde(default)]
    pub bomb_planter: Option<String>,
    #[serde(default)]
    pub bomb_defuser: Option<String>,
    /// Milliseconds into the round.
    #[serde(default)]
    pub plant_round_time: i64,
    #[serde(default)]
    pub defuse_round_time: i64,
    #[serde(default)]
    pub player_stats: Vec<RoundPlayer>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoundPlayer {
    #[serde(default)]
    pub subject: String,
    #[serde(default)]
    pub kills: Vec<Kill>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Kill {
    /// Milliseconds since the match started.
    #[serde(default)]
    pub game_time: i64,
    /// Milliseconds since the round started.
    #[serde(default)]
    pub round_time: i64,
    #[serde(default)]
    pub killer: String,
    #[serde(default)]
    pub victim: String,
    #[serde(default)]
    pub assistants: Vec<String>,
}

impl MatchDetails {
    pub fn parse(json: &str) -> Result<MatchDetails, serde_json::Error> {
        serde_json::from_str(json)
    }

    fn player(&self, puuid: &str) -> Option<&Player> {
        self.players.iter().find(|p| p.subject == puuid)
    }

    fn name(&self, puuid: &str) -> String {
        self.player(puuid).map(|p| p.game_name.clone()).filter(|n| !n.is_empty()).unwrap_or_else(|| "someone".into())
    }

    /// The timeline, final K/D/A and result for the player `me`.
    /// `agent_name` turns a character id into a name (empty when unknown).
    pub fn signals(&self, me: &str, agent_name: &dyn Fn(&str) -> String) -> Vec<Signal> {
        let mut out = Vec::new();
        let Some(my) = self.player(me) else {
            out.push(Signal::MatchEnd { outcome: None });
            return out;
        };
        let start = self.match_info.game_start_millis;
        let agent = agent_name(&my.character_id);
        out.push(Signal::Details {
            title: (!agent.is_empty()).then_some(agent),
            mode: Some(queue_name(&self.match_info.queue_id)),
        });

        let mut key = 0i64;
        let mut push = |out: &mut Vec<Signal>, ty, involvement, ms: i64, detail: String| {
            key += 1;
            out.push(Signal::Moment(Moment { key, ty, involvement, when: When::UnixMs(start + ms), game_time: ms as f64 / 1000.0, detail }));
        };
        let mut round_kills = std::collections::HashMap::<i64, i64>::new();
        for round in &self.round_results {
            let round_start = round.player_stats.iter().flat_map(|p| p.kills.iter()).map(|k| k.game_time - k.round_time).min();
            let mut mine: Vec<&Kill> = round.player_stats.iter().flat_map(|p| p.kills.iter()).collect();
            mine.sort_by_key(|k| k.game_time);
            for k in mine {
                if k.killer == me {
                    let n = round_kills.entry(round.round_num).or_default();
                    *n += 1;
                    push(&mut out, EventType::ChampionKill, Involvement::Killer, k.game_time, format!("You killed {}", self.name(&k.victim)));
                    if *n >= 3 {
                        let label = match *n {
                            3 => "3K",
                            4 => "4K",
                            _ => "ACE",
                        };
                        push(&mut out, EventType::Multikill, Involvement::Killer, k.game_time, format!("{label} in round {}", round.round_num + 1));
                    }
                } else if k.victim == me {
                    push(&mut out, EventType::ChampionKill, Involvement::Victim, k.game_time, format!("{} killed you", self.name(&k.killer)));
                } else if k.assistants.iter().any(|a| a == me) {
                    push(&mut out, EventType::ChampionKill, Involvement::Assist, k.game_time, format!("You helped kill {}", self.name(&k.victim)));
                }
            }
            if let (Some(rs), Some(planter)) = (round_start, round.bomb_planter.as_deref()) {
                let who = if planter == me { Involvement::Killer } else if self.player(planter).map(|p| &p.team_id) == Some(&my.team_id) { Involvement::Team } else { Involvement::Enemy };
                push(&mut out, EventType::BombPlant, who, rs + round.plant_round_time, "Spike planted".into());
            }
            if let (Some(rs), Some(defuser)) = (round_start, round.bomb_defuser.as_deref()) {
                let who = if defuser == me { Involvement::Killer } else if self.player(defuser).map(|p| &p.team_id) == Some(&my.team_id) { Involvement::Team } else { Involvement::Enemy };
                push(&mut out, EventType::BombDefuse, who, rs + round.defuse_round_time, "Spike defused".into());
            }
        }

        if let Some(s) = my.stats {
            out.push(Signal::Score(Kda { kills: s.kills, deaths: s.deaths, assists: s.assists }));
        }
        let mine = self.teams.iter().find(|t| t.team_id == my.team_id);
        let theirs = self.teams.iter().find(|t| t.team_id != my.team_id);
        let outcome = match (mine, theirs) {
            (Some(m), _) if m.won => Some(Outcome::Win),
            (Some(m), Some(t)) if t.won && !m.won => Some(Outcome::Loss),
            _ => None,
        };
        out.push(Signal::MatchEnd { outcome });
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn lockfile() {
        assert_eq!(Lockfile::parse("Riot Client:1234:55123:abcDEF:https"), Some(Lockfile { port: 55123, password: "abcDEF".into() }));
        assert_eq!(Lockfile::parse("nonsense"), None);
    }

    #[test]
    fn loop_state_old_and_new() {
        assert_eq!(loop_state(&json!({"sessionLoopState": "INGAME"})).as_deref(), Some("INGAME"));
        assert_eq!(loop_state(&json!({"matchPresenceData": {"sessionLoopState": "MENUS"}})).as_deref(), Some("MENUS"));
        assert_eq!(loop_state(&json!({"other": 1})), None);
    }

    #[test]
    fn maps() {
        assert_eq!(map_name("/Game/Maps/Triad/Triad"), "Haven");
        assert_eq!(map_name("Ascent"), "Ascent");
    }

    #[test]
    fn match_details_timeline() {
        let d = MatchDetails::parse(include_str!("../tests/fixtures/valorant_match.json")).unwrap();
        let sigs = d.signals("me", &|id| if id == "jett-id" { "Jett".into() } else { String::new() });
        assert_eq!(sigs[0], Signal::Details { title: Some("Jett".into()), mode: Some("Competitive".into()) });
        let moments: Vec<&Moment> = sigs.iter().filter_map(|s| if let Signal::Moment(m) = s { Some(m) } else { None }).collect();
        let kinds: Vec<(EventType, Involvement, i64)> =
            moments.iter().map(|m| (m.ty, m.involvement, match m.when { When::UnixMs(t) => t - 1_700_000_000_000, When::Now => -1 })).collect();
        assert_eq!(
            kinds,
            vec![
                (EventType::ChampionKill, Involvement::Killer, 40_000),
                (EventType::ChampionKill, Involvement::Assist, 45_000),
                (EventType::BombPlant, Involvement::Team, 30_000 + 50_000),
                (EventType::ChampionKill, Involvement::Victim, 150_000),
            ]
        );
        assert_eq!(moments[0].detail, "You killed Foe");
        assert!(sigs.contains(&Signal::Score(Kda { kills: 1, deaths: 1, assists: 1 })));
        assert_eq!(sigs.last(), Some(&Signal::MatchEnd { outcome: Some(Outcome::Win) }));
    }
}
