//! Games other than League that Riftclip records itself: the ones the user
//! adds in Settings (a name and an executable). Each is recorded from when
//! its window opens until it closes; the mark hotkey adds moments.
//!
//! (Rainbow Six Siege, CS2 and Valorant are recorded by Insights Capture,
//! whose library Riftclip shows; see `engine::insights`.)
//!
//! Nothing reads game memory or is injected into a game.

#[cfg(feature = "client")]
pub mod cleanup;
#[cfg(feature = "client")]
pub mod watch;

pub use league::{EventType, Involvement};

/// What kind of game Riftclip records besides League.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum GameKind {
    /// A game the user added in Settings (see [`CustomGame`]).
    Custom,
}

impl GameKind {
    /// Stored in the `game` column of a match.
    pub fn slug(self) -> &'static str {
        match self {
            GameKind::Custom => "custom",
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            GameKind::Custom => "Custom game",
        }
    }

    /// Whether the game reports its own matches (start, moments, end). Games
    /// that do not are recorded from launch to exit as one session.
    pub fn has_match_signals(self) -> bool {
        false
    }
}

/// A game the user added: a name for the library and its executable.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CustomGame {
    pub name: String,
    pub process: String,
}

/// Executables that are never games (or are recorded another way), so they
/// cannot be added as custom games.
pub fn reserved_process(process: &str) -> Option<&'static str> {
    let p = process.to_ascii_lowercase();
    if p == league::GAME_PROCESS.to_ascii_lowercase() {
        return Some("League of Legends");
    }
    const NOT_GAMES: [&str; 11] = ["explorer.exe", "riftclip-app.exe", "riftclip-overlay.exe", "steam.exe", "steamwebhelper.exe", "discord.exe", "discordptb.exe", "discordcanary.exe", "vesktop.exe", "obs64.exe", "dwm.exe"];
    NOT_GAMES.contains(&p.as_str()).then_some("not a game")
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
