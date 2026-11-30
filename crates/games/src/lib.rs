//! Games other than League of Legends: which processes they run as, and how
//! each one reports what happens in a match.
//!
//! Every game turns into the same stream of [`Signal`]s (a match started, a
//! moment happened, the match ended), which the engine records exactly like a
//! League match. How good the timeline is depends on what the game exposes:
//!
//! - **Counter-Strike 2**: Valve's Game State Integration pushes the game
//!   state to a local port while you play (kills, deaths, rounds, bomb).
//! - **Valorant**: the Riot client's local API says when a match starts and
//!   ends; the kills are read from the match's details once it is over.
//! - **Rainbow Six Siege** and **Deadlock**: no event source yet. The game is
//!   recorded while it runs and the mark hotkey adds moments.
//!
//! Nothing reads game memory or is injected into a game.

pub mod cs2;
pub mod valorant;

#[cfg(feature = "client")]
pub mod gsi_server;
#[cfg(feature = "client")]
pub mod valorant_client;
#[cfg(feature = "client")]
pub mod watch;

pub use league::{EventType, Involvement};

/// A game Riftclip can record besides League of Legends.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum GameKind {
    RainbowSix,
    Cs2,
    Valorant,
    Deadlock,
}

impl GameKind {
    pub const ALL: [GameKind; 4] = [GameKind::RainbowSix, GameKind::Cs2, GameKind::Valorant, GameKind::Deadlock];

    /// Stored in the `game` column of a match.
    pub fn slug(self) -> &'static str {
        match self {
            GameKind::RainbowSix => "r6",
            GameKind::Cs2 => "cs2",
            GameKind::Valorant => "valorant",
            GameKind::Deadlock => "deadlock",
        }
    }

    pub fn from_slug(s: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|g| g.slug() == s)
    }

    pub fn name(self) -> &'static str {
        match self {
            GameKind::RainbowSix => "Rainbow Six Siege",
            GameKind::Cs2 => "Counter-Strike 2",
            GameKind::Valorant => "Valorant",
            GameKind::Deadlock => "Deadlock",
        }
    }

    /// Executable names of the game window, most likely first. The recorder
    /// captures the first of these that has a visible window.
    pub fn processes(self) -> &'static [&'static str] {
        match self {
            // BattlEye starts RainbowSix_BE.exe, which starts the game proper;
            // the Vulkan build runs as RainbowSix_Vulkan.exe.
            GameKind::RainbowSix => &["RainbowSix.exe", "RainbowSix_Vulkan.exe", "RainbowSix_DX12.exe"],
            GameKind::Cs2 => &["cs2.exe"],
            GameKind::Valorant => &["VALORANT-Win64-Shipping.exe"],
            GameKind::Deadlock => &["deadlock.exe"],
        }
    }

    /// Whether the game reports its own matches (start, moments, end). Games
    /// that do not are recorded from launch to exit as one session.
    pub fn has_match_signals(self) -> bool {
        matches!(self, GameKind::Cs2 | GameKind::Valorant)
    }

    /// The game whose window belongs to this executable name.
    pub fn from_process(name: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|g| g.processes().iter().any(|p| p.eq_ignore_ascii_case(name)))
    }
}

/// When a moment happened.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum When {
    /// As the signal arrives (live sources).
    Now,
    /// At this wall-clock time, in Unix milliseconds (moments learned after
    /// the fact, e.g. from Valorant's match details).
    UnixMs(i64),
}

/// One moment in a match.
#[derive(Debug, Clone, PartialEq)]
pub struct Moment {
    /// Unique within the match; repeats of the same moment are ignored.
    pub key: i64,
    pub ty: EventType,
    pub involvement: Involvement,
    pub when: When,
    /// Seconds on the game's own clock, when known (0 otherwise).
    pub game_time: f64,
    pub detail: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Outcome {
    Win,
    Loss,
}

impl Outcome {
    pub fn as_str(self) -> &'static str {
        match self {
            Outcome::Win => "win",
            Outcome::Loss => "loss",
        }
    }
}

/// My kills, deaths and assists so far.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Kda {
    pub kills: i64,
    pub deaths: i64,
    pub assists: i64,
}

/// What a game source reports.
#[derive(Debug, Clone, PartialEq)]
pub enum Signal {
    /// A match began. `title` is what the match is listed under (the map,
    /// agent or hero); `mode` the game mode.
    MatchStart { game: GameKind, title: String, mode: String },
    /// A better title or mode became known after the start.
    Details { title: Option<String>, mode: Option<String> },
    Moment(Moment),
    /// My running K/D/A, for the match list.
    Score(Kda),
    /// The match is over. Recording stops a few seconds later.
    MatchEnd { outcome: Option<Outcome> },
}
