//! Matches of games other than League (see the `games` crate): started,
//! filled in and finished from the game's signals, or, for games without
//! any, recorded from launch to exit.

use super::{ActiveRecording, Engine, Notice, NoRecording};
use crate::naming::{matches_dir, path_string, timestamp};
use crate::post::PostJob;
use games::{GameKind, Kda, Moment, Signal, When};
use league::{EventType, GameEvent, Involvement};
use library::{NewEvent, NewMatch, PlayerRow};
use std::collections::HashSet;
use std::path::PathBuf;
use std::time::Instant;

/// Keep recording this long after the game says the match is over.
const END_GRACE_SECS: f64 = 5.0;

pub(super) struct OtherSession {
    game: GameKind,
    /// Recorded as one session (no match signals).
    whole_session: bool,
    /// The game's name (a user-added game's own name).
    game_name: String,
    match_id: i64,
    started_at: i64,
    /// Wall clock at the first moment of the recording, Unix milliseconds.
    wall_start_ms: i64,
    stem: String,
    recording: Box<dyn ActiveRecording>,
    raw_path: Option<PathBuf>,
    title: String,
    result: &'static str,
    end_at: Option<f64>,
    kda: Kda,
    keys: HashSet<i64>,
}

impl OtherSession {
    fn now(&self) -> f64 {
        self.recording.elapsed()
    }
}

/// What the runner tells the engine about other games each tick.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RunningGame<'a> {
    pub game: GameKind,
    /// The game's name; for a user-added game, the name given to it.
    pub name: &'a str,
    /// The executable to record.
    pub process: &'a str,
    /// Whether the game's source reports matches. Without, the game is
    /// recorded from when its window opens until it closes.
    pub signals: bool,
}

impl Engine {
    /// Whether a match of another game is being tracked.
    pub fn other_active(&self) -> bool {
        self.other.is_some()
    }

    /// Which other game the current match is from.
    pub fn other_game(&self) -> Option<GameKind> {
        self.other.as_ref().map(|s| s.game)
    }

    /// The name of the other game being recorded.
    pub fn other_game_name(&self) -> Option<&str> {
        self.other.as_ref().map(|s| s.game_name.as_str())
    }

    /// Advance matches of games other than League. `running` is the game
    /// found running (if any), `signals` what its source reported since the
    /// last call, `now_ms` the wall clock in Unix milliseconds.
    pub fn tick_other(&mut self, running: Option<RunningGame>, signals: Vec<Signal>, now_unix: i64, now_ms: i64) -> Vec<Notice> {
        let mut notices = Vec::new();
        if self.session.is_some() {
            return notices; // a League match is being recorded
        }
        let running_game = running.map(|r| r.game);
        if running_game.is_none() {
            self.other_await_exit = false;
        }

        for signal in signals {
            // A whole-session recording takes no match signals.
            if self.other.as_ref().is_some_and(|s| s.whole_session) {
                continue;
            }
            match signal {
                Signal::MatchStart { game, title, mode } => {
                    let Some(r) = running.filter(|r| r.game == game && r.signals) else { continue };
                    if let Some(s) = &self.other {
                        if s.game == game && s.end_at.is_none() && s.title == title {
                            continue; // the same match, reported again
                        }
                        self.finish_other_into(now_unix, &mut notices);
                    }
                    self.begin_other(r, &title, &mode, now_unix, now_ms, &mut notices);
                }
                Signal::Details { title, mode } => {
                    let Some(s) = self.other.as_mut() else { continue };
                    if let Some(t) = title.filter(|t| !t.is_empty()) {
                        s.title = t.clone();
                        let _ = self.lib.set_match_champion(s.match_id, &t);
                    }
                    if let Some(m) = mode.filter(|m| !m.is_empty()) {
                        let _ = self.lib.set_match_queue(s.match_id, &m);
                    }
                }
                Signal::Moment(m) => {
                    if let Err(e) = self.store_moment(m, &mut notices) {
                        notices.push(Notice::Error(format!("could not store a moment: {e}")));
                    }
                }
                Signal::Score(kda) => {
                    if let Some(s) = self.other.as_mut() {
                        s.kda = kda;
                    }
                    self.store_me();
                }
                Signal::MatchEnd { outcome } => {
                    if let Some(s) = self.other.as_mut() {
                        if s.end_at.is_none() {
                            s.end_at = Some(s.now());
                            s.result = outcome.map_or("", |o| o.as_str());
                        }
                    }
                }
            }
        }

        // Games that report nothing are recorded while they run.
        if self.other.is_none() && !self.other_await_exit {
            if let Some(r) = running.filter(|r| !r.signals) {
                if self.other_retry_at.is_none_or(|t| Instant::now() >= t) {
                    self.begin_other(r, r.name, "", now_unix, now_ms, &mut notices);
                }
            }
        }

        if let Some(s) = &self.other {
            let now = s.now();
            let over = running_game != Some(s.game)
                || !s.recording.is_running()
                || s.end_at.is_some_and(|t| now >= t + END_GRACE_SECS);
            if over {
                // A game without signals that is still open (its window was
                // closed or lost) waits for the game to exit before starting again.
                self.other_await_exit = running_game == Some(s.game) && s.whole_session;
                self.finish_other_into(now_unix, &mut notices);
            }
        }
        notices
    }

    fn begin_other(&mut self, r: RunningGame, title: &str, mode: &str, now_unix: i64, now_ms: i64, notices: &mut Vec<Notice>) {
        let stem = format!("{}_{}", timestamp(now_unix), crate::naming::slug(&format!("{} {title}", r.game.slug())));
        let mut raw_path = None;
        let mut recording: Box<dyn ActiveRecording> = Box::new(NoRecording(Instant::now()));
        if self.settings.record_enabled {
            let dir = matches_dir(&self.base_dir);
            let path = dir.join(format!("{stem}.rec.mp4"));
            let started = std::fs::create_dir_all(&dir)
                .map_err(|e| format!("create {}: {e}", dir.display()))
                .and_then(|_| self.backend.start_process(r.process, &path, &self.settings));
            match started {
                Ok(rec) => {
                    recording = rec;
                    raw_path = Some(path);
                    self.other_retry_at = None;
                }
                Err(e) if !r.signals => {
                    // Usually the window is not up yet (launcher, splash):
                    // try again shortly rather than tracking without video.
                    if self.other_retry_at.is_none() {
                        notices.push(Notice::RecordingFailed(format!("{}: {e} (will keep trying)", r.name)));
                    }
                    self.other_retry_at = Some(Instant::now() + std::time::Duration::from_secs(3));
                    return;
                }
                Err(e) => notices.push(Notice::RecordingFailed(e)),
            }
        }
        let inserted = self.lib.insert_match(&NewMatch {
            started_at: now_unix,
            champion: title.to_string(),
            game_mode: if mode.is_empty() { r.name.to_string() } else { mode.to_string() },
            recording_path: raw_path.as_deref().map(path_string),
        });
        let match_id = match inserted {
            Ok(id) => id,
            Err(e) => {
                notices.push(Notice::Error(format!("could not start tracking the match: {e}")));
                if recording.stop().is_ok() {
                    if let Some(p) = &raw_path {
                        let _ = std::fs::remove_file(p);
                    }
                }
                return;
            }
        };
        let _ = self.lib.set_match_game(match_id, r.game.slug());
        if !mode.is_empty() {
            let _ = self.lib.set_match_queue(match_id, mode);
        }
        // The recording's first frame is a moment ago; elapsed says how long.
        let wall_start_ms = now_ms - (recording.elapsed() * 1000.0) as i64;
        notices.push(Notice::MatchStarted { match_id, champion: title.to_string(), recording: raw_path.is_some() });
        self.other = Some(OtherSession {
            game: r.game,
            whole_session: !r.signals,
            game_name: r.name.to_string(),
            match_id,
            started_at: now_unix,
            wall_start_ms,
            stem,
            recording,
            raw_path,
            title: title.to_string(),
            result: "",
            end_at: None,
            kda: Kda::default(),
            keys: HashSet::new(),
        });
        self.store_me();
    }

    fn store_moment(&mut self, m: Moment, notices: &mut Vec<Notice>) -> library::Result<()> {
        let Some(s) = self.other.as_mut() else { return Ok(()) };
        if !s.keys.insert(m.key) {
            return Ok(());
        }
        let now = s.now();
        let rec_time = match m.when {
            When::Now => now,
            When::UnixMs(ms) => ((ms - s.wall_start_ms) as f64 / 1000.0).clamp(0.0, now.max(0.0)),
        };
        let game_time = if m.game_time > 0.0 { m.game_time } else { rec_time };
        self.lib.insert_event(
            s.match_id,
            &NewEvent { game_event_id: Some(m.key), ty: m.ty, involvement: m.involvement, rec_time, game_time, detail: m.detail.clone() },
        )?;
        if m.ty == EventType::GameEnd && s.end_at.is_none() {
            s.end_at = Some(now);
        }
        // Moments learned after the fact are stored but not announced (they
        // would, for example, start an instant replay of an old death).
        if m.when == When::Now {
            notices.push(Notice::Event {
                rec_time,
                event: GameEvent { id: m.key as u32, ty: m.ty, game_time, involvement: m.involvement, detail: m.detail },
            });
        }
        Ok(())
    }

    /// My row in the match's player list, for the K/D/A in the match list.
    fn store_me(&mut self) {
        let Some(s) = self.other.as_ref() else { return };
        let row = PlayerRow {
            team: String::new(),
            is_me: true,
            name: "You".into(),
            champion: s.title.clone(),
            kills: s.kda.kills,
            deaths: s.kda.deaths,
            assists: s.kda.assists,
            ..PlayerRow::default()
        };
        let id = s.match_id;
        let _ = self.lib.set_players(id, &[row]);
    }

    pub(super) fn other_mark(&mut self) -> Option<f64> {
        let s = self.other.as_ref()?;
        let rec_time = s.now();
        self.lib
            .insert_event(
                s.match_id,
                &NewEvent { game_event_id: None, ty: EventType::Manual, involvement: Involvement::None, rec_time, game_time: rec_time, detail: "Manual mark".into() },
            )
            .ok()?;
        Some(rec_time)
    }

    pub(super) fn other_recording_file(&self) -> Option<(PathBuf, f64)> {
        let s = self.other.as_ref()?;
        Some((s.raw_path.clone()?, s.recording.elapsed()))
    }

    pub(super) fn other_status(&self) -> Option<(i64, bool, f64)> {
        self.other.as_ref().map(|s| (s.match_id, s.raw_path.is_some(), s.now()))
    }

    fn finish_other_into(&mut self, now_unix: i64, notices: &mut Vec<Notice>) {
        match self.finish_other(now_unix) {
            Some(Ok(job)) => notices.push(Notice::MatchFinished(job)),
            Some(Err(e)) => notices.push(Notice::Error(format!("could not finish the match: {e}"))),
            None => {}
        }
    }

    pub(super) fn finish_other(&mut self, now_unix: i64) -> Option<library::Result<PostJob>> {
        self.store_me();
        let s = self.other.take()?;
        let fallback = s.recording.elapsed();
        let (duration, recorder_note, stop_error) = match s.recording.stop() {
            Ok(d) => (d.duration, d.note, None),
            Err(e) => (fallback, None, Some(e)),
        };
        if let Err(e) = self.lib.finish_match(s.match_id, duration, s.result) {
            return Some(Err(e));
        }
        Some(Ok(PostJob {
            match_id: s.match_id,
            started_at: s.started_at,
            stem: s.stem,
            raw_path: s.raw_path,
            duration,
            base_dir: self.base_dir.clone(),
            rules: self.settings.auto_clips.clone(),
            retention: self.settings.retention_policy(),
            now_unix,
            stop_error,
            part_start: 0.0,
            recorder_note,
            audio_shift_ms: self.settings.audio_shift_ms,
        }))
    }
}
