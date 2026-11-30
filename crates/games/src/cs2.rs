//! Counter-Strike 2 through Valve's Game State Integration (GSI).
//!
//! CS2 reads every `game/csgo/cfg/gamestate_integration_*.cfg` when it starts
//! and from then on POSTs the game state as JSON to the address in that file
//! whenever something changes. [`Tracker`] turns successive states into
//! [`Signal`]s. Only the local player's own numbers are trusted: while you are
//! dead and spectating, `player` describes someone else.

use crate::{EventType, GameKind, Involvement, Kda, Moment, Outcome, Signal, When};
use serde::Deserialize;

/// Port the listener uses; written into the config file.
pub const PORT: u16 = 3417;
pub const CFG_NAME: &str = "gamestate_integration_riftclip.cfg";

/// The config file CS2 needs. `token` is sent back with every update so
/// stray requests to the port are ignored.
pub fn cfg_text(port: u16, token: &str) -> String {
    format!(
        r#""Riftclip"
{{
  "uri"       "http://127.0.0.1:{port}/cs2"
  "timeout"   "2.0"
  "buffer"    "0.0"
  "throttle"  "0.1"
  "heartbeat" "10.0"
  "auth"
  {{
    "token" "{token}"
  }}
  "data"
  {{
    "provider"            "1"
    "map"                 "1"
    "round"               "1"
    "player_id"           "1"
    "player_state"        "1"
    "player_match_stats"  "1"
  }}
}}
"#
    )
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct State {
    #[serde(default)]
    pub provider: Option<Provider>,
    #[serde(default)]
    pub map: Option<MapState>,
    #[serde(default)]
    pub round: Option<RoundState>,
    #[serde(default)]
    pub player: Option<PlayerState>,
    #[serde(default)]
    pub auth: Option<Auth>,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct Auth {
    #[serde(default)]
    pub token: String,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct Provider {
    #[serde(default)]
    pub steamid: String,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct MapState {
    #[serde(default)]
    pub mode: String,
    #[serde(default)]
    pub name: String,
    /// "warmup", "live", "intermission" or "gameover".
    #[serde(default)]
    pub phase: String,
    #[serde(default)]
    pub round: i64,
    #[serde(default)]
    pub team_ct: TeamScore,
    #[serde(default)]
    pub team_t: TeamScore,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct TeamScore {
    #[serde(default)]
    pub score: i64,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct RoundState {
    /// "freezetime", "live" or "over".
    #[serde(default)]
    pub phase: String,
    /// "planted", "defused" or "exploded" once something happened to the bomb.
    #[serde(default)]
    pub bomb: String,
    /// "CT" or "T" once the round is over.
    #[serde(default)]
    pub win_team: String,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct PlayerState {
    #[serde(default)]
    pub steamid: String,
    #[serde(default)]
    pub name: String,
    /// "CT" or "T".
    #[serde(default)]
    pub team: String,
    #[serde(default)]
    pub state: Option<Vitals>,
    #[serde(default)]
    pub match_stats: Option<MatchStats>,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct Vitals {
    #[serde(default)]
    pub health: i64,
    #[serde(default)]
    pub round_kills: i64,
    #[serde(default)]
    pub round_killhs: i64,
}

#[derive(Debug, Clone, Copy, Default, Deserialize)]
pub struct MatchStats {
    #[serde(default)]
    pub kills: i64,
    #[serde(default)]
    pub assists: i64,
    #[serde(default)]
    pub deaths: i64,
}

impl State {
    pub fn parse(json: &str) -> Result<State, serde_json::Error> {
        serde_json::from_str(json)
    }

    /// The `player` block, only when it describes me (not someone I spectate).
    fn me(&self) -> Option<&PlayerState> {
        let me = &self.provider.as_ref()?.steamid;
        self.player.as_ref().filter(|p| !me.is_empty() && &p.steamid == me)
    }
}

/// "de_dust2" -> "Dust2", "cs_office" -> "Office".
pub fn map_title(name: &str) -> String {
    let bare = name.split_once('_').map_or(name, |(_, rest)| rest);
    let mut out = String::new();
    for (i, word) in bare.split('_').filter(|w| !w.is_empty()).enumerate() {
        if i > 0 {
            out.push(' ');
        }
        let mut chars = word.chars();
        if let Some(c) = chars.next() {
            out.extend(c.to_uppercase());
            out.push_str(chars.as_str());
        }
    }
    if out.is_empty() {
        name.to_string()
    } else {
        out
    }
}

fn mode_title(mode: &str) -> String {
    match mode {
        "competitive" => "Competitive".into(),
        "scrimcomp2v2" => "Wingman".into(),
        "casual" => "Casual".into(),
        "deathmatch" => "Deathmatch".into(),
        "gungameprogressive" => "Arms Race".into(),
        "premier" => "Premier".into(),
        other => map_title(&format!("_{other}")),
    }
}

/// Turns the stream of states into signals.
#[derive(Debug, Default)]
pub struct Tracker {
    in_match: bool,
    map_name: String,
    my_team: String,
    stats: Option<MatchStats>,
    round_kills: i64,
    round_killhs: i64,
    round_phase: String,
    bomb: String,
    last_round: i64,
    next_key: i64,
}

impl Tracker {
    pub fn new() -> Self {
        Self::default()
    }

    fn moment(&mut self, ty: EventType, involvement: Involvement, detail: String) -> Signal {
        self.next_key += 1;
        Signal::Moment(Moment { key: self.next_key, ty, involvement, when: When::Now, game_time: 0.0, detail })
    }

    fn side(&self, team: &str) -> Involvement {
        if self.my_team.is_empty() {
            Involvement::None
        } else if team == self.my_team {
            Involvement::Team
        } else {
            Involvement::Enemy
        }
    }

    fn score(map: &MapState, my_team: &str) -> (i64, i64) {
        let (ct, t) = (map.team_ct.score, map.team_t.score);
        if my_team == "T" {
            (t, ct)
        } else {
            (ct, t)
        }
    }

    /// Feed one state; returns what changed.
    pub fn update(&mut self, state: &State) -> Vec<Signal> {
        let mut out = Vec::new();
        let Some(map) = state.map.as_ref().filter(|m| !m.name.is_empty()) else {
            // Back in the menus: the match is over (left, or ended).
            if self.in_match {
                *self = Tracker { next_key: self.next_key, ..Tracker::default() };
                out.push(Signal::MatchEnd { outcome: None });
            }
            return out;
        };

        if !self.in_match || map.name != self.map_name {
            if self.in_match {
                out.push(Signal::MatchEnd { outcome: None });
            }
            *self = Tracker { next_key: self.next_key, ..Tracker::default() };
            if map.phase == "gameover" {
                return out; // joined a finished match's scoreboard
            }
            self.in_match = true;
            self.map_name = map.name.clone();
            self.last_round = map.round;
            out.push(Signal::MatchStart { game: GameKind::Cs2, title: map_title(&map.name), mode: mode_title(&map.mode) });
        }

        if let Some(me) = state.me() {
            if !me.team.is_empty() {
                self.my_team = me.team.clone();
            }
            if let Some(v) = &me.state {
                // A new round resets these; remember the round's headshots
                // before reading new kills.
                if v.round_kills < self.round_kills {
                    self.round_kills = 0;
                    self.round_killhs = 0;
                }
            }
            if let Some(now) = me.match_stats {
                let before = self.stats.unwrap_or(MatchStats { kills: now.kills, assists: now.assists, deaths: now.deaths });
                let first = self.stats.is_none();
                self.stats = Some(now);
                if !first {
                    let (rk, rhs) = me.state.as_ref().map_or((0, 0), |v| (v.round_kills, v.round_killhs));
                    for _ in 0..(now.kills - before.kills).clamp(0, 5) {
                        let hs = rhs > self.round_killhs;
                        if hs {
                            self.round_killhs += 1;
                        }
                        self.round_kills += 1;
                        let detail = if hs { "You got a headshot kill" } else { "You got a kill" };
                        out.push(self.moment(EventType::ChampionKill, Involvement::Killer, detail.into()));
                        if self.round_kills >= 3 {
                            let name = match self.round_kills {
                                3 => "3K",
                                4 => "4K",
                                _ => "ACE",
                            };
                            out.push(self.moment(EventType::Multikill, Involvement::Killer, format!("{name} this round")));
                        }
                    }
                    self.round_kills = self.round_kills.max(rk);
                    self.round_killhs = self.round_killhs.max(rhs);
                    for _ in 0..(now.deaths - before.deaths).clamp(0, 1) {
                        out.push(self.moment(EventType::ChampionKill, Involvement::Victim, "You died".into()));
                    }
                    for _ in 0..(now.assists - before.assists).clamp(0, 5) {
                        out.push(self.moment(EventType::ChampionKill, Involvement::Assist, "You got an assist".into()));
                    }
                    if (now.kills, now.deaths, now.assists) != (before.kills, before.deaths, before.assists) {
                        out.push(Signal::Score(Kda { kills: now.kills, deaths: now.deaths, assists: now.assists }));
                    }
                } else {
                    out.push(Signal::Score(Kda { kills: now.kills, deaths: now.deaths, assists: now.assists }));
                }
            }
        }

        if let Some(round) = &state.round {
            if round.bomb != self.bomb {
                match round.bomb.as_str() {
                    "planted" => {
                        let who = self.side("T");
                        out.push(self.moment(EventType::BombPlant, who, "Bomb planted".into()));
                    }
                    "defused" => {
                        let who = self.side("CT");
                        out.push(self.moment(EventType::BombDefuse, who, "Bomb defused".into()));
                    }
                    _ => {}
                }
                self.bomb = round.bomb.clone();
            }
            if round.phase != self.round_phase {
                if round.phase == "over" && !round.win_team.is_empty() {
                    let (mine, theirs) = Self::score(map, &self.my_team);
                    let won = round.win_team == self.my_team;
                    let who = self.side(&round.win_team);
                    let detail = if self.my_team.is_empty() {
                        format!("Round won by {}", round.win_team)
                    } else {
                        format!("Round {} ({mine}-{theirs})", if won { "won" } else { "lost" })
                    };
                    out.push(self.moment(EventType::RoundEnd, who, detail));
                }
                if round.phase == "freezetime" || round.phase == "live" && self.round_phase == "over" {
                    self.round_kills = 0;
                    self.round_killhs = 0;
                }
                self.round_phase = round.phase.clone();
            }
        }

        if map.phase == "gameover" {
            let (mine, theirs) = Self::score(map, &self.my_team);
            let outcome = if self.my_team.is_empty() || mine == theirs {
                None
            } else if mine > theirs {
                Some(Outcome::Win)
            } else {
                Some(Outcome::Loss)
            };
            out.push(self.moment(EventType::GameEnd, Involvement::None, format!("Match over ({mine}-{theirs})")));
            out.push(Signal::MatchEnd { outcome });
            self.in_match = false;
            // Stay on this map name so the scoreboard that follows does not
            // start a new match; a new map (or the menu) resets.
            let (keep_map, keep_key) = (self.map_name.clone(), self.next_key);
            *self = Tracker { map_name: keep_map, next_key: keep_key, ..Tracker::default() };
        }
        self.last_round = map.round;
        out
    }

    /// Whether a state arriving for the finished match's map should be ignored.
    pub fn after_gameover(&self, state: &State) -> bool {
        !self.in_match && state.map.as_ref().is_some_and(|m| m.name == self.map_name && !self.map_name.is_empty())
    }
}

/// Wraps [`Tracker`]: ignores the scoreboard after a match ended until the
/// map changes or the player is back in the menu.
#[derive(Debug, Default)]
pub struct Session {
    tracker: Tracker,
}

impl Session {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn update(&mut self, state: &State) -> Vec<Signal> {
        if self.tracker.after_gameover(state) {
            return Vec::new();
        }
        if state.map.as_ref().is_none_or(|m| m.name.is_empty()) && !self.tracker.in_match {
            self.tracker.map_name.clear();
            return Vec::new();
        }
        self.tracker.update(state)
    }
}
