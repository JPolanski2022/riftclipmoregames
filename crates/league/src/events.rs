//! Turns raw Live Client events into typed events tagged with how the local
//! player was involved.

use crate::live::{AllGameData, Names, RawEvent};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EventType {
    GameStart,
    ChampionKill,
    Multikill,
    FirstBlood,
    Ace,
    Dragon,
    Baron,
    Herald,
    Voidgrubs,
    Atakhan,
    Turret,
    Inhibitor,
    GameEnd,
    /// Added by the manual-mark hotkey, never by the game.
    Manual,
    /// A round ended (round-based shooters: CS2, Valorant, Rainbow Six Siege).
    RoundEnd,
    /// The bomb or spike was planted.
    BombPlant,
    /// The bomb or spike was defused.
    BombDefuse,
}

impl EventType {
    pub const ALL: [EventType; 17] = [
        EventType::GameStart,
        EventType::ChampionKill,
        EventType::Multikill,
        EventType::FirstBlood,
        EventType::Ace,
        EventType::Dragon,
        EventType::Baron,
        EventType::Herald,
        EventType::Voidgrubs,
        EventType::Atakhan,
        EventType::Turret,
        EventType::Inhibitor,
        EventType::GameEnd,
        EventType::Manual,
        EventType::RoundEnd,
        EventType::BombPlant,
        EventType::BombDefuse,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            EventType::GameStart => "game_start",
            EventType::ChampionKill => "champion_kill",
            EventType::Multikill => "multikill",
            EventType::FirstBlood => "first_blood",
            EventType::Ace => "ace",
            EventType::Dragon => "dragon",
            EventType::Baron => "baron",
            EventType::Herald => "herald",
            EventType::Voidgrubs => "voidgrubs",
            EventType::Atakhan => "atakhan",
            EventType::Turret => "turret",
            EventType::Inhibitor => "inhibitor",
            EventType::GameEnd => "game_end",
            EventType::Manual => "manual",
            EventType::RoundEnd => "round_end",
            EventType::BombPlant => "bomb_plant",
            EventType::BombDefuse => "bomb_defuse",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|t| t.as_str() == s)
    }

    pub fn is_objective(self) -> bool {
        matches!(
            self,
            EventType::Dragon
                | EventType::Baron
                | EventType::Herald
                | EventType::Voidgrubs
                | EventType::Atakhan
                | EventType::Turret
                | EventType::Inhibitor
                | EventType::BombPlant
                | EventType::BombDefuse
        )
    }
}

/// How the local player relates to an event.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Involvement {
    /// I got the kill / took the objective / got the multikill.
    Killer,
    /// I died.
    Victim,
    /// I assisted.
    Assist,
    /// My team did it without me.
    Team,
    /// The enemy team did it (and I was not the victim).
    Enemy,
    /// Not attributable (game start, game end, manual marks).
    None,
}

impl Involvement {
    pub const ALL: [Involvement; 6] = [
        Involvement::Killer,
        Involvement::Victim,
        Involvement::Assist,
        Involvement::Team,
        Involvement::Enemy,
        Involvement::None,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            Involvement::Killer => "killer",
            Involvement::Victim => "victim",
            Involvement::Assist => "assist",
            Involvement::Team => "team",
            Involvement::Enemy => "enemy",
            Involvement::None => "none",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|t| t.as_str() == s)
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct GameEvent {
    /// The game's own event id (monotonic within a match).
    pub id: u32,
    pub ty: EventType,
    /// Seconds on the game clock.
    pub game_time: f64,
    pub involvement: Involvement,
    /// Short human-readable description, e.g. "Ahri killed Zed".
    pub detail: String,
}

#[derive(Debug, Clone)]
struct RosterEntry {
    names: Names,
    team: String,
    champion: String,
}

/// Who is in the game, used to attribute events to teams and champions.
#[derive(Debug, Clone, Default)]
pub struct Roster {
    me: Names,
    my_team: String,
    players: Vec<RosterEntry>,
}

impl Roster {
    pub fn from_game(data: &AllGameData) -> Self {
        let my_team = data.me().map(|p| p.team.clone()).unwrap_or_default();
        Roster {
            me: data.active_player.names(),
            my_team,
            players: data
                .all_players
                .iter()
                .map(|p| RosterEntry {
                    names: p.names(),
                    team: p.team.clone(),
                    champion: p.champion_name.clone(),
                })
                .collect(),
        }
    }

    pub fn my_team(&self) -> &str {
        &self.my_team
    }

    fn find(&self, name: &str) -> Option<&RosterEntry> {
        self.players.iter().find(|p| p.names.matches(name))
    }

    fn is_me(&self, name: &str) -> bool {
        self.me.matches(name)
    }

    /// Champion name for a player, or the raw name for non-players (turrets, minions).
    /// Champion name for a player, a readable name for a turret, minion or
    /// monster, or the raw name. `start` is true at the start of a sentence.
    fn label_at(&self, name: &str, start: bool) -> String {
        match self.find(name) {
            Some(p) if !p.champion.is_empty() => p.champion.clone(),
            _ if name.is_empty() => if start { "Unknown" } else { "unknown" }.to_string(),
            _ => match unit_name(name, &self.my_team) {
                Some(n) if start => n,
                Some(n) => mid_sentence(n),
                None => name.to_string(),
            },
        }
    }

    fn label(&self, name: &str) -> String {
        self.label_at(name, false)
    }

    fn side_of_team(&self, team: &str) -> Involvement {
        if team.is_empty() || self.my_team.is_empty() {
            Involvement::None
        } else if team.eq_ignore_ascii_case(&self.my_team) {
            Involvement::Team
        } else {
            Involvement::Enemy
        }
    }

    /// Involvement for something done by `actor` with `assisters`.
    /// `fallback_team` is used when the actor is not a player.
    fn actor_involvement(&self, actor: &str, assisters: &[String], fallback_team: &str) -> Involvement {
        if self.is_me(actor) {
            return Involvement::Killer;
        }
        if assisters.iter().any(|a| self.is_me(a)) {
            return Involvement::Assist;
        }
        match self.find(actor) {
            Some(p) => self.side_of_team(&p.team),
            // A turret or minion: its own team; otherwise the caller's guess.
            None => self.side_of_team(unit_team(actor).unwrap_or(fallback_team)),
        }
    }
}

/// The team a turret, inhibitor or minion belongs to, from its game name:
/// `Turret_TOrder_…` / `Turret_T1_…` and `Minion_T100…` are ORDER (blue),
/// `…_TChaos_…` / `…_T2_…` and `Minion_T200…` are CHAOS (red).
pub fn unit_team(name: &str) -> Option<&'static str> {
    let n = name.to_ascii_lowercase();
    if n.starts_with("minion_t100") {
        Some("ORDER")
    } else if n.starts_with("minion_t200") {
        Some("CHAOS")
    } else if n.contains("_torder") || n.contains("_t1_") {
        Some("ORDER")
    } else if n.contains("_tchaos") || n.contains("_t2_") {
        Some("CHAOS")
    } else {
        None
    }
}

/// A readable name for something that is not a champion (turret, inhibitor,
/// minion, monster), relative to `my_team` when known: "Enemy turret",
/// "Allied minions", "Baron". `None` for names that are not game units.
pub fn unit_name(name: &str, my_team: &str) -> Option<String> {
    let n = name.to_ascii_lowercase();
    let kind = if n.starts_with("turret_") {
        "turret"
    } else if n.starts_with("barracks_") {
        "inhibitor"
    } else if n.starts_with("minion_") {
        "minions"
    } else if n.starts_with("sru_") {
        let monster = if n.contains("baron") {
            "Baron"
        } else if n.contains("dragon") {
            "Dragon"
        } else if n.contains("riftherald") {
            "Rift Herald"
        } else if n.contains("horde") {
            "Voidgrubs"
        } else if n.contains("atakhan") {
            "Atakhan"
        } else {
            "A jungle monster"
        };
        return Some(monster.to_string());
    } else {
        return None;
    };
    let side = match (unit_team(name), my_team) {
        (Some(t), mine) if !mine.is_empty() && t == mine => "Allied",
        (Some(_), mine) if !mine.is_empty() => "Enemy",
        (Some("ORDER"), _) => "Blue",
        (Some(_), _) => "Red",
        (None, _) => return Some(match kind { "turret" => "Turret", "inhibitor" => "Inhibitor", _ => "Minions" }.to_string()),
    };
    Some(format!("{side} {kind}"))
}

/// Lower-case the first letter, for a name in the middle of a sentence.
fn mid_sentence(s: String) -> String {
    let mut c = s.chars();
    match c.next() {
        Some(f) if !s.starts_with("Baron") && !s.starts_with("Dragon") && !s.starts_with("Rift") && !s.starts_with("Voidgrubs") && !s.starts_with("Atakhan") => {
            f.to_lowercase().collect::<String>() + c.as_str()
        }
        _ => s,
    }
}

/// Rewrite game unit names (`Turret_TChaos_L1_P0_…`, `Minion_T100…`) inside
/// an event description into readable ones. Used to tidy text stored by
/// earlier versions.
pub fn tidy_text(text: &str, my_team: &str) -> String {
    text.split(' ')
        .enumerate()
        .map(|(i, word)| match unit_name(word, my_team) {
            Some(name) if i == 0 => name,
            Some(name) => mid_sentence(name),
            None => word.to_string(),
        })
        .collect::<Vec<_>>()
        .join(" ")
}

/// The team that *destroyed* a structure: the other team from its owner.
fn destroyer_of_structure(structure: &str) -> &'static str {
    unit_team(structure).map_or("", other_team)
}

fn other_team(team: &str) -> &'static str {
    match team {
        "ORDER" => "CHAOS",
        "CHAOS" => "ORDER",
        _ => "",
    }
}

/// Convert one raw event. Returns `None` for event names that are not tracked
/// (e.g. `MinionsSpawning`, `FirstBrick`).
pub fn classify(raw: &RawEvent, roster: &Roster) -> Option<GameEvent> {
    let (ty, involvement, detail) = match raw.event_name.as_str() {
        "GameStart" => (EventType::GameStart, Involvement::None, "Game started".to_string()),
        "ChampionKill" => {
            let involvement = if roster.is_me(&raw.killer_name) {
                Involvement::Killer
            } else if roster.is_me(&raw.victim_name) {
                Involvement::Victim
            } else if raw.assisters.iter().any(|a| roster.is_me(a)) {
                Involvement::Assist
            } else {
                // If the killer is a turret or minion, credit the team opposite the victim.
                let victim_team = roster.find(&raw.victim_name).map(|p| p.team.as_str()).unwrap_or("");
                roster.actor_involvement(&raw.killer_name, &[], other_team(victim_team))
            };
            let detail = format!("{} killed {}", roster.label_at(&raw.killer_name, true), roster.label(&raw.victim_name));
            (EventType::ChampionKill, involvement, detail)
        }
        "Multikill" => {
            let name = match raw.kill_streak {
                2 => "Double kill",
                3 => "Triple kill",
                4 => "Quadra kill",
                5 => "Penta kill",
                _ => "Multikill",
            };
            (
                EventType::Multikill,
                roster.actor_involvement(&raw.killer_name, &[], ""),
                format!("{name} by {}", roster.label(&raw.killer_name)),
            )
        }
        "FirstBlood" => (
            EventType::FirstBlood,
            roster.actor_involvement(&raw.recipient, &[], ""),
            format!("First blood to {}", roster.label(&raw.recipient)),
        ),
        "Ace" => (
            EventType::Ace,
            roster.actor_involvement(&raw.acer, &[], &raw.acing_team),
            format!("Ace by {}", roster.label(&raw.acer)),
        ),
        "DragonKill" | "BaronKill" | "HeraldKill" | "HordeKill" | "AtakhanKill" => {
            let (ty, what) = match raw.event_name.as_str() {
                "DragonKill" if raw.dragon_type.is_empty() => (EventType::Dragon, "Dragon".to_string()),
                "DragonKill" => (EventType::Dragon, format!("{} dragon", raw.dragon_type)),
                "BaronKill" => (EventType::Baron, "Baron".to_string()),
                "HeraldKill" => (EventType::Herald, "Rift Herald".to_string()),
                "HordeKill" => (EventType::Voidgrubs, "Voidgrub".to_string()),
                _ => (EventType::Atakhan, "Atakhan".to_string()),
            };
            let stolen = if raw.stolen.eq_ignore_ascii_case("true") { " (stolen)" } else { "" };
            (
                ty,
                roster.actor_involvement(&raw.killer_name, &raw.assisters, ""),
                format!("{what} taken by {}{stolen}", roster.label(&raw.killer_name)),
            )
        }
        "TurretKilled" => (
            EventType::Turret,
            roster.actor_involvement(&raw.killer_name, &raw.assisters, destroyer_of_structure(&raw.turret_killed)),
            format!(
                "{} destroyed by {}",
                unit_name(&raw.turret_killed, roster.my_team()).unwrap_or_else(|| "Turret".into()),
                roster.label(&raw.killer_name)
            ),
        ),
        "InhibKilled" => (
            EventType::Inhibitor,
            roster.actor_involvement(&raw.killer_name, &raw.assisters, destroyer_of_structure(&raw.inhib_killed)),
            format!(
                "{} destroyed by {}",
                unit_name(&raw.inhib_killed, roster.my_team()).unwrap_or_else(|| "Inhibitor".into()),
                roster.label(&raw.killer_name)
            ),
        ),
        "GameEnd" => {
            let detail = match raw.result.as_str() {
                "Win" => "Victory",
                "Lose" => "Defeat",
                _ => "Game ended",
            };
            (EventType::GameEnd, Involvement::None, detail.to_string())
        }
        _ => return None,
    };
    Some(GameEvent { id: raw.event_id, ty, game_time: raw.event_time, involvement, detail })
}

/// The API returns the whole event list on every poll; this yields each event once.
#[derive(Debug, Default)]
pub struct EventTracker {
    next_id: u32,
}

impl EventTracker {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn take_new<'a>(&mut self, events: &'a [RawEvent]) -> Vec<&'a RawEvent> {
        let fresh: Vec<&RawEvent> = events.iter().filter(|e| e.event_id >= self.next_id).collect();
        if let Some(max) = fresh.iter().map(|e| e.event_id).max() {
            self.next_id = max + 1;
        }
        fresh
    }
}

#[cfg(test)]
mod name_tests {
    use super::*;

    #[test]
    fn unit_names() {
        assert_eq!(unit_team("Turret_TChaos_L1_P0_1017949901_0"), Some("CHAOS"));
        assert_eq!(unit_team("Turret_TOrder_L1_P0_688256741_0"), Some("ORDER"));
        assert_eq!(unit_team("Turret_T2_C_05_A"), Some("CHAOS"));
        assert_eq!(unit_team("Minion_T100L1S31N0084"), Some("ORDER"));
        assert_eq!(unit_team("Minion_T200L1S01N0010"), Some("CHAOS"));
        assert_eq!(unit_team("Garen"), None);
        assert_eq!(unit_name("Turret_TChaos_L1_P0_1_0", "ORDER").unwrap(), "Enemy turret");
        assert_eq!(unit_name("Turret_TChaos_L1_P0_1_0", "CHAOS").unwrap(), "Allied turret");
        assert_eq!(unit_name("Turret_TChaos_L1_P0_1_0", "").unwrap(), "Red turret");
        assert_eq!(unit_name("Barracks_T1_L1", "ORDER").unwrap(), "Allied inhibitor");
        assert_eq!(unit_name("Minion_T100L1S31N0084", "CHAOS").unwrap(), "Enemy minions");
        assert_eq!(unit_name("SRU_Baron17.1.1", "ORDER").unwrap(), "Baron");
        assert_eq!(unit_name("SRU_Krug5.1.1", "ORDER").unwrap(), "A jungle monster");
        assert_eq!(unit_name("Turret_X", "ORDER").unwrap(), "Turret");
        assert_eq!(unit_name("Ahri", "ORDER"), None);
    }

    #[test]
    fn tidies_stored_text() {
        assert_eq!(tidy_text("Turret_TChaos_L1_P0_1017949901_0 killed Garen", "ORDER"), "Enemy turret killed Garen");
        assert_eq!(tidy_text("Turret destroyed by Minion_T100L1S31N0084", "ORDER"), "Turret destroyed by allied minions");
        assert_eq!(tidy_text("Baron taken by SRU_Baron", "CHAOS"), "Baron taken by Baron");
        assert_eq!(tidy_text("Ahri killed Zed", "ORDER"), "Ahri killed Zed");
    }
}
