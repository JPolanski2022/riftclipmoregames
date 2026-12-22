//! User settings, stored as one JSON document in the database.

use serde::{Deserialize, Serialize};
use std::path::PathBuf;

/// Which events become clips automatically, and how much footage surrounds them.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct AutoClipRules {
    pub enabled: bool,
    /// My kills (multikills are merged into one clip by the padding).
    pub kills: bool,
    pub deaths: bool,
    pub assists: bool,
    /// Dragons, Baron, Herald, turrets and inhibitors my team takes.
    pub objectives: bool,
    /// Seconds of footage before the event.
    pub pad_before: f64,
    /// Seconds of footage after the event.
    pub pad_after: f64,
}

impl Default for AutoClipRules {
    fn default() -> Self {
        AutoClipRules {
            enabled: true,
            kills: true,
            deaths: true,
            assists: true,
            objectives: true,
            pad_before: 12.0,
            pad_after: 6.0,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct OverlaySettings {
    pub ranks_enabled: bool,
    pub gold_enabled: bool,
    /// Top-left corner of each panel as a fraction of the screen (0.0–1.0).
    pub ranks_pos: (f32, f32),
    pub gold_pos: (f32, f32),
    pub scale: f32,
    /// How the overlay makes its background see-through: "colorkey",
    /// "alpha" or "none". Only worth changing if the panels show on black.
    pub transparency: String,
    /// Where the gold numbers sit on the Tab scoreboard.
    pub scoreboard: ScoreboardLayout,
    /// The full in-game page (ranks, mastery, live scores), opened and closed
    /// with its hotkey.
    pub page_enabled: bool,
    /// Let screen sharing and capture apps (Discord, OBS) see the overlay.
    /// Off: it is hidden from them and only you see it.
    pub show_in_captures: bool,
}

/// Fractions of the screen; see `proto::Scoreboard`.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct ScoreboardLayout {
    pub x: f32,
    pub first_row: f32,
    pub row_step: f32,
    pub total_y: f32,
}

impl Default for ScoreboardLayout {
    fn default() -> Self {
        ScoreboardLayout { x: 0.5, first_row: 0.315, row_step: 0.066, total_y: 0.26 }
    }
}

impl Default for OverlaySettings {
    fn default() -> Self {
        OverlaySettings {
            ranks_enabled: true,
            gold_enabled: true,
            ranks_pos: (0.35, 0.2),
            gold_pos: (0.01, 0.3),
            scale: 1.0,
            transparency: "colorkey".into(),
            show_in_captures: false,
            scoreboard: ScoreboardLayout::default(),
            page_enabled: true,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Hotkeys {
    pub mark: String,
    pub show_ranks: String,
    pub toggle_gold: String,
    /// Switch a showing replay between corner and full screen.
    pub replay_fullscreen: String,
    /// Close a showing replay.
    pub replay_close: String,
    /// Open and close the in-game page. Only listened for during a match.
    pub toggle_page: String,
}

impl Default for Hotkeys {
    fn default() -> Self {
        Hotkeys {
            mark: "F9".into(),
            show_ranks: "F7".into(),
            toggle_gold: "F8".into(),
            replay_fullscreen: "F10".into(),
            replay_close: "F11".into(),
            toggle_page: "Ctrl+X".into(),
        }
    }
}

/// Instant replay of my deaths while the game is running.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct ReplaySettings {
    pub enabled: bool,
    /// Seconds of footage, ending shortly after the death.
    pub length_secs: f64,
    /// "top-left", "top-right", "bottom-left" or "bottom-right".
    pub corner: String,
    /// Width of the corner window as a percentage of the screen width.
    pub size_pct: u32,
}

impl Default for ReplaySettings {
    fn default() -> Self {
        // Top-left: the minimap (bottom-right) and scoreboard (top-right) stay visible.
        ReplaySettings { enabled: true, length_secs: 8.0, corner: "top-left".into(), size_pct: 30 }
    }
}

/// Riftclip as a library for Insights Capture: Insights records and detects
/// moments; Riftclip lists its videos with their moments.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct InsightsSettings {
    /// Show Insights Capture's videos in the library. While on, Riftclip
    /// records only League itself (Insights records the other games).
    pub enabled: bool,
    /// Insights' `db.sqlite3`; `None` means the usual place in AppData.
    pub db_path: Option<PathBuf>,
    /// My Valorant names (main and alt accounts, "Name" or "Name#TAG"), to
    /// tell my kills and deaths in the kill feed.
    pub valorant_names: Vec<String>,
}

/// The library window's colors, as `#rrggbb`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Theme {
    /// The window's background; panels and lines are made from it.
    pub background: String,
    /// Buttons, highlights, the timeline.
    pub accent: String,
}

impl Default for Theme {
    fn default() -> Self {
        Theme { background: "#0e0f13".into(), accent: "#6170f5".into() }
    }
}

impl Theme {
    pub fn is_valid(&self) -> bool {
        let hex = |s: &str| s.len() == 7 && s.starts_with('#') && s[1..].chars().all(|c| c.is_ascii_hexdigit());
        hex(&self.background) && hex(&self.accent)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct RecordGames {
    pub league: bool,
}

impl Default for RecordGames {
    fn default() -> Self {
        RecordGames { league: true }
    }
}

/// A game the user added: recorded from when its window opens until the
/// game closes, with manual marks.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct CustomGame {
    /// Shown in the library, e.g. "Lethal Company".
    pub name: String,
    /// Executable file name, e.g. "Lethal Company.exe".
    pub process: String,
    /// Off keeps the game in the list without recording it.
    pub enabled: bool,
}


/// The online match history (a Supabase project the user set up). The
/// sign-in itself is stored apart from the settings.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct CloudSettings {
    /// Project URL, e.g. `https://abcd.supabase.co`.
    pub url: String,
    /// The project's public (anon) key.
    pub anon_key: String,
    /// Upload new and changed matches by itself.
    pub auto_upload: bool,
    /// Put favorite clips online (as 720p60 web copies).
    pub clips_favorites: bool,
    /// Also put online every clip from this many recent days (0: none).
    pub clips_recent_days: u32,
    /// Space the clips' web copies may take online, in MB (0: no limit).
    /// The free plan has 1 GB of storage.
    pub clips_budget_mb: u32,
}

impl Default for CloudSettings {
    fn default() -> Self {
        CloudSettings { url: String::new(), anon_key: String::new(), auto_upload: true, clips_favorites: true, clips_recent_days: 7, clips_budget_mb: 900 }
    }
}

/// The sounds recorded with a match. The game is always recorded; each
/// source switched on here gets its own audio track too, so clips can be cut
/// with any of them (see `audiomix`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct AudioSettings {
    /// Also record everything the computer plays ("desktop" in older settings).
    #[serde(alias = "desktop")]
    pub whole_computer: bool,
    /// The output device for the whole computer's sound; empty is Windows' default.
    pub output_device: String,
    /// Also record Discord voice chat (what Discord plays: the others' voices).
    pub discord: bool,
    /// Also record a microphone (your own voice).
    pub mic: bool,
    /// Which microphone: a Windows device id; empty for the default.
    pub mic_device: String,
    /// Volumes in percent (100 = as played), 0 to 200, used when mixing.
    pub game_volume: u32,
    pub discord_volume: u32,
    pub mic_volume: u32,
    pub system_volume: u32,
    /// The sound clips get unless chosen otherwise (an `audiomix` preset);
    /// also what the full recording plays.
    pub clip_default: String,
}

impl Default for AudioSettings {
    fn default() -> Self {
        AudioSettings {
            whole_computer: false,
            output_device: String::new(),
            discord: false,
            mic: false,
            mic_device: String::new(),
            game_volume: 100,
            discord_volume: 100,
            mic_volume: 100,
            system_volume: 100,
            clip_default: "game_discord".into(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct AppSettings {
    /// Where recordings and clips are written. `None` means the default
    /// (`Videos/Riftclip`), resolved by the app.
    pub recordings_dir: Option<PathBuf>,
    /// Path to `ffmpeg.exe`. `None` means "next to the app, else on PATH".
    pub ffmpeg_path: Option<PathBuf>,
    /// Where imported clips (from Outplayed) are kept. `None` means the
    /// clips folder in the data folder.
    pub archive_dir: Option<PathBuf>,
    pub record_enabled: bool,
    /// Leave Practice Tool games out entirely: not recorded or tracked, and
    /// earlier ones kept out of the library's lists, Insights and the
    /// online history.
    pub ignore_practice_tool: bool,
    /// Open the library on the champ select view when champ select starts.
    pub open_on_champ_select: bool,
    /// Start Riftclip (in the tray) when the user signs in to Windows.
    pub start_with_windows: bool,
    /// Font for headings in the library window ("inter" is the default;
    /// the others are bundled with the window).
    pub heading_font: String,
    /// The library window's look: "new" (Frost Glass), "linen" (the Home
    /// window: Linen & Ink and other themes) or "classic" (as
    /// before the redesign). Settings > Appearance.
    pub look: String,
    /// Theme of the "linen" look's window: "linen"
    /// (Linen & Ink), "frost" (Frost Glass) or "original".
    pub home_theme: String,
    /// Colors of the classic look: "nightrelay" (Night Relay) or "classic"
    /// (its own palette, or the colors set in Settings > Appearance).
    pub classic_theme: String,
    /// Where player links in Match history open: "opgg" or "ugg".
    pub stats_site: String,
    /// Discord's upload limit in MB: clips copied for Discord are made
    /// smaller than this (10 free, 50 Nitro Basic, 500 Nitro).
    pub discord_limit_mb: u32,
    /// The user's own Riot API key (developer.riotgames.com), to fill in old
    /// League matches from Riot's match history. Empty when not set.
    pub riot_api_key: String,
    /// Window colors (Settings > Colors).
    pub theme: Theme,
    /// What sound is recorded (Settings > Audio).
    pub audio: AudioSettings,
    /// Games added by the user, recorded for the whole session.
    pub custom_games: Vec<CustomGame>,
    pub insights: InsightsSettings,
    /// Deleted matches, recordings and clips stay in the Trash this many
    /// days before their files are deleted for good; 0 deletes at once.
    pub trash_days: u32,
    /// Record League's video. Off: its matches are still tracked (timeline,
    /// overlay) without video.
    pub record_games: RecordGames,
    pub bitrate_kbps: u32,
    pub fps: u32,
    /// Move the sound of new recordings this many ms earlier, to make up for
    /// the audio encoder's start-up delay (set from the library's audio sync).
    pub audio_shift_ms: f64,
    /// Sound moves made the old way (edit lists, which players treat
    /// differently) have been taken out of the files (see `undo_old_audio_sync`).
    pub audio_sync_v2: bool,
    /// Wrong drift fixes on recordings with timed frames were undone once
    /// (see `repair_wrong_drift_fixes`).
    pub drift_repair_v1: bool,
    pub auto_clips: AutoClipRules,
    /// Delete full recordings older than this many days (0 = never).
    pub retention_days: u32,
    /// Keep full recordings of only this many most recent matches (0 = all).
    /// Clips are always kept.
    pub keep_recent_recordings: u32,
    /// Delete the oldest full recordings above this total size (0 = no cap).
    pub max_recordings_gb: u32,
    pub hotkeys: Hotkeys,
    pub overlay: OverlaySettings,
    pub replay: ReplaySettings,
    pub cloud: CloudSettings,
}

impl Default for AppSettings {
    fn default() -> Self {
        AppSettings {
            recordings_dir: None,
            ffmpeg_path: None,
            archive_dir: None,
            record_enabled: true,
            ignore_practice_tool: false,
            open_on_champ_select: true,
            start_with_windows: true,
            heading_font: "inter".into(),
            look: "classic".into(),
            home_theme: "linen".into(),
            classic_theme: "nightrelay".into(),
            stats_site: "opgg".into(),
            discord_limit_mb: 10,
            riot_api_key: String::new(),
            theme: Theme::default(),
            audio: AudioSettings::default(),
            custom_games: Vec::new(),
            insights: InsightsSettings::default(),
            trash_days: 30,
            record_games: RecordGames::default(),
            bitrate_kbps: 20_000,
            fps: 60,
            audio_shift_ms: 0.0,
            audio_sync_v2: false,
            drift_repair_v1: false,
            auto_clips: AutoClipRules::default(),
            retention_days: 14,
            keep_recent_recordings: 3,
            max_recordings_gb: 100,
            hotkeys: Hotkeys::default(),
            overlay: OverlaySettings::default(),
            replay: ReplaySettings::default(),
            cloud: CloudSettings::default(),
        }
    }
}

impl AppSettings {
    /// Where new recordings and clips go: the chosen folder, else the data
    /// folder `base` (which always keeps the library, logs and settings).
    pub fn video_dir(&self, base: &std::path::Path) -> PathBuf {
        self.recordings_dir.clone().filter(|p| !p.as_os_str().is_empty()).unwrap_or_else(|| base.to_path_buf())
    }

    /// The rules for deleting old full recordings.
    pub fn retention_policy(&self) -> crate::retention::Policy {
        crate::retention::Policy {
            keep_recent: self.keep_recent_recordings,
            max_age_days: self.retention_days,
            max_total_bytes: self.max_recordings_gb as u64 * (1 << 30),
        }
    }

    /// Repair hotkey clashes left by older versions, where the overlay used
    /// F10/F11 before the instant replay took them.
    pub fn fix_hotkey_clashes(&mut self) {
        let defaults = Hotkeys::default();
        let h = &mut self.hotkeys;
        let replay = [h.replay_fullscreen.to_lowercase(), h.replay_close.to_lowercase()];
        if replay.contains(&h.show_ranks.to_lowercase()) || h.show_ranks.eq_ignore_ascii_case(&h.mark) {
            h.show_ranks = defaults.show_ranks;
        }
        // The gold key is no longer used (gold shows while Tab is held), so
        // it can never clash.
        let _ = defaults.toggle_gold;
    }

    /// The first hotkey used for two things, if any. The in-game page's key
    /// may be empty (off).
    pub fn duplicate_hotkey(&self) -> Option<String> {
        let h = &self.hotkeys;
        let keys: Vec<&String> =
            [&h.mark, &h.show_ranks, &h.replay_fullscreen, &h.replay_close, &h.toggle_page].into_iter().filter(|k| !k.trim().is_empty()).collect();
        for (i, a) in keys.iter().enumerate() {
            if keys[i + 1..].iter().any(|b| b.trim().eq_ignore_ascii_case(a.trim())) {
                return Some(a.to_string());
            }
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_page_key_counts_as_a_hotkey() {
        let mut s = AppSettings::default();
        s.hotkeys.toggle_page = "f9".into(); // the mark key
        assert_eq!(s.duplicate_hotkey(), Some("F9".into()));
        s.hotkeys.toggle_page = String::new();
        assert_eq!(s.duplicate_hotkey(), None);
    }

    #[test]
    fn old_overlay_keys_move_off_the_replay_keys() {
        let mut s = AppSettings::default();
        assert_eq!(s.duplicate_hotkey(), None);
        s.hotkeys.show_ranks = "F10".into();
        assert_eq!(s.duplicate_hotkey(), Some("F10".into()));
        s.fix_hotkey_clashes();
        assert_eq!(s.hotkeys.show_ranks, "F7");
        assert_eq!(s.duplicate_hotkey(), None);
        // Keys the user chose that clash with nothing are left alone.
        s.hotkeys.show_ranks = "Alt+R".into();
        s.fix_hotkey_clashes();
        assert_eq!(s.hotkeys.show_ranks, "Alt+R");
    }
}
