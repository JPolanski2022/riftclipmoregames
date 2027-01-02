// No console window in release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

//! Riftclips tray app: runs the match runner in the background, shows status
//! in the tray, owns the hotkeys and the overlay process, and opens the
//! library window on demand. No window (and no webview) exists until asked for.

mod autostart;
mod cloud_sync;
mod details;
mod commands;
mod overlay_proc;
mod replay_window;
mod updates;
mod storage;

use engine::overlay::Phase;
use engine::real::GameRecorder;
use engine::runner::{db_path, default_dir, Command, Runner, Update};
use library::Library;
use overlay_proc::OverlayProcess;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{channel, Sender};
use std::sync::Mutex;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Manager, RunEvent, WebviewUrl, WebviewWindowBuilder};
use engine::hotkey::{self, KeySpec};

/// The in-game overlay (ranks and gold) runs as a separate program. It needs
/// Smart App Control off on Windows 11, which blocks unsigned programs.
const OVERLAY_ENABLED: bool = true;

/// What the app is doing, for the tray and the library window.
#[derive(Clone, Default, serde::Serialize)]
pub struct StatusInfo {
    pub text: String,
    /// The match currently being tracked, if any.
    pub match_id: Option<i64>,
    pub recording: bool,
    /// Unix time the current match started.
    pub since: Option<i64>,
    /// Goes up when matches were added from elsewhere (Insights Capture),
    /// so the library window reloads its list.
    pub library_rev: u64,
    /// A newer release that can be installed, by version.
    pub update: Option<String>,
}

/// Shared with commands and hotkey handlers.
pub struct AppState {
    pub base_dir: PathBuf,
    pub status: Mutex<StatusInfo>,
    pub replay: Mutex<replay_window::ReplayState>,
    /// The current champ select, if any, for the library window.
    pub champ_select: Mutex<Option<engine::champselect::ChampSelectView>>,
    /// A tab the library window should open on (taken once by the page).
    pub start_tab: Mutex<Option<String>>,
    /// An Outplayed import looked at but not yet carried out.
    pub import_plan: Mutex<Option<engine::import::Plan>>,
    /// Set to stop "Recognise from video" early.
    pub detect_stop: std::sync::atomic::AtomicBool,
    /// Set to stop "Fill from Riot" early.
    pub riot_stop: std::sync::atomic::AtomicBool,
    /// Uploads to the online match history.
    pub cloud: cloud_sync::CloudWorker,
    /// Reads items, runes and timelines from the League client after games.
    pub details: details::DetailsWorker,
    commands: Mutex<Sender<Command>>,
    hotkeys: Mutex<Vec<(String, KeySpec, Hotkey)>>,
    /// The tray's update item, renamed when an update is found.
    pub update_item: Mutex<Option<MenuItem<tauri::Wry>>>,
}

#[derive(Clone, Copy, PartialEq)]
enum Hotkey {
    Mark,
    Ranks,
    ReplayFullscreen,
    ReplayClose,
    Page,
}

impl Hotkey {
    fn name(&self) -> &'static str {
        match self {
            Hotkey::Mark => "mark",
            Hotkey::Ranks => "ranks",
            Hotkey::ReplayFullscreen => "replay full screen / replay again",
            Hotkey::Page => "in-game page",
            Hotkey::ReplayClose => "replay close",
        }
    }
}

impl AppState {
    pub fn send(&self, command: Command) {
        let _ = self.commands.lock().unwrap().send(command);
    }
}

const RANK_TIERS: [&str; 10] = ["IRON", "BRONZE", "SILVER", "GOLD", "PLATINUM", "EMERALD", "DIAMOND", "MASTER", "GRANDMASTER", "CHALLENGER"];

/// Ranked emblems and mastery crests already downloaded, as (key, file) for
/// the overlay ("GOLD" …, "MASTERY1" … "MASTERY10").
fn cached_emblems(base_dir: &Path) -> Vec<(String, String)> {
    let dir = base_dir.join("ranks");
    RANK_TIERS
        .iter()
        .map(|t| (t.to_string(), dir.join(format!("emblem-{}.png", t.to_ascii_lowercase()))))
        .chain((1..=10).map(|l| (format!("MASTERY{l}"), dir.join(format!("mastery-{l}.png")))))
        .filter(|(_, p)| p.is_file())
        .map(|(t, p)| (t, p.to_string_lossy().into_owned()))
        .collect()
}

/// Champion portraits for the overlay's in-game page, looked up (and
/// downloaded the first time) on their own thread so the runner never waits.
fn send_portraits(sender: overlay_proc::OverlaySender, cache: PathBuf, champions: Vec<String>) {
    std::thread::spawn(move || {
        let files: Vec<(String, String)> = champions
            .iter()
            .filter_map(|c| league::ddragon::champion_icon(&cache, c).map(|p| (format!("CHAMP:{c}"), p.to_string_lossy().into_owned())))
            .collect();
        if !files.is_empty() {
            sender.send(&proto::Message::Emblems { files });
        }
    });
}

/// Download pictures by id (cached) and hand them to the overlay as
/// "<kind>:<id>": "ICON" for summoner icons, "ITEM" for items.
fn send_pictures(sender: overlay_proc::OverlaySender, cache: PathBuf, kind: &'static str, ids: Vec<u32>) {
    let find = if kind == "ITEM" { league::ddragon::item_icon } else { league::ddragon::profile_icon };
    std::thread::spawn(move || {
        let files: Vec<(String, String)> = ids
            .iter()
            .filter_map(|&i| find(&cache, i).map(|p| (format!("{kind}:{i}"), p.to_string_lossy().into_owned())))
            .collect();
        if !files.is_empty() {
            sender.send(&proto::Message::Emblems { files });
        }
    });
}

/// Largest a log file grows before it is moved aside (one older file is kept).
const LOG_LIMIT: u64 = 5 * 1024 * 1024;

/// If `path` has grown past the limit, move it to `<name>.old.log`
/// (replacing an older one) so writing starts a fresh file.
pub fn rotate_log(path: &Path) {
    if std::fs::metadata(path).is_ok_and(|m| m.len() > LOG_LIMIT) {
        let _ = std::fs::rename(path, path.with_extension("old.log"));
    }
}

/// Appends a line to `riftclip.log` in the data folder (the app has no console).
pub fn log(base_dir: &Path, line: &str) {
    let path = base_dir.join("riftclip.log");
    rotate_log(&path);
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&path) {
        let secs = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
        let _ = writeln!(f, "[{secs}] {line}");
    }
}

fn beep() {
    #[cfg(windows)]
    unsafe {
        use windows::Win32::System::Diagnostics::Debug::MessageBeep;
        use windows::Win32::UI::WindowsAndMessaging::MB_OK;
        let _ = MessageBeep(MB_OK);
    }
}

fn open_library(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("library") {
        let _ = window.unminimize();
        let _ = window.set_focus();
        return;
    }
    // Only the classic look is offered for now (see `ENABLED_LOOKS`).
    let look = enabled_look(&current_settings(&app.state::<AppState>()).look).to_string();
    let classic = look == "classic";
    let built = WebviewWindowBuilder::new(app, "library", WebviewUrl::App(look_page(&look).trim_start_matches('/').into()))
        .title("Riftclips")
        .inner_size(1280.0, 800.0)
        .min_inner_size(900.0, 600.0)
        // The new look draws its own title bar to match the theme (the
        // system still gives the frameless window its shadow and resize
        // edges); the classic look uses Windows' own.
        .decorations(classic)
        .shadow(true)
        .build();
    if let Err(e) = built {
        log(&app.state::<AppState>().base_dir, &format!("could not open the library window: {e}"));
    }
}

/// The looks that can be picked. The New and Home looks' pages are still in
/// the app (and kept merged), just not offered; add them back here.
pub const ENABLED_LOOKS: &[&str] = &["classic"];

/// `look` if it is offered, else the first look that is.
pub fn enabled_look(look: &str) -> &str {
    if ENABLED_LOOKS.contains(&look) { look } else { ENABLED_LOOKS[0] }
}

/// The library window's page for a look: "new", "linen" (the Home window)
/// or "classic".
pub fn look_page(look: &str) -> &'static str {
    match look {
        "classic" => "/classic/index.html",
        "linen" => "/home/index.html",
        _ => "/index.html",
    }
}

/// Open the library window on a tab, or switch an open window to it.
fn show_tab(app: &AppHandle, tab: &str) {
    use tauri::Emitter;
    if app.get_webview_window("library").is_some() {
        let _ = app.emit_to("library", "show-tab", tab.to_string());
        open_library(app);
    } else {
        *app.state::<AppState>().start_tab.lock().unwrap() = Some(tab.to_string());
        let app = app.clone();
        // Window creation must not block the runner thread on the event loop.
        std::thread::spawn(move || open_library(&app));
    }
}

fn clock(secs: f64) -> String {
    format!("{:02}:{:02}", secs as u64 / 60, secs as u64 % 60)
}

/// Runs the match runner until Quit, mirroring its updates to the tray, the
/// log file and the overlay process. Exits the app when the runner returns.
fn runner_thread(app: AppHandle, base_dir: PathBuf, rx: std::sync::mpsc::Receiver<Command>, status: MenuItem<tauri::Wry>) {
    std::thread::spawn(move || {
        let set_status = |text: &str| {
            app.state::<AppState>().status.lock().unwrap().text = text.to_string();
            let _ = status.set_text(text);
            if let Some(tray) = app.tray_by_id("main") {
                let _ = tray.set_tooltip(Some(format!("Riftclips — {text}")));
            }
        };
        let mut runner = match Runner::new(base_dir.clone(), Box::new(GameRecorder)) {
            Ok(r) => r,
            Err(e) => {
                log(&base_dir, &format!("startup failed: {e}"));
                set_status("Startup failed (see riftclip.log)");
                return;
            }
        };
        if !runner.ffmpeg_available() {
            log(&base_dir, "ffmpeg was not found: recordings will not be finalized or cut into clips");
        }
        set_status("Idle");

        let mut overlay: Option<OverlayProcess> = None;
        // Champions whose portraits the overlay has been sent (or is being sent).
        let mut portraits_sent: std::collections::HashSet<String> = Default::default();

        // Set when the overlay program is out of date; not retried until restart.

        let mut overlay_stale = false;
        let mut in_match = false;
        let mut finishing = 0u32;
        let mut on_update = |update: Update| match update {
            Update::Phase(phase) => {
                match phase {
                    Phase::Idle => {
                        overlay = None; // dropping it closes the overlay
                        replay_window::destroy(&app);
                        in_match = false;
                        {
                            let state = app.state::<AppState>();
                            let mut st = state.status.lock().unwrap();
                            st.match_id = None;
                            st.recording = false;
                            st.since = None;
                        }
                        let _ = register_hotkeys(&app, &app.state::<AppState>());
                        if finishing == 0 {
                            set_status("Idle");
                        }
                    }
                    Phase::Loading | Phase::InGame => {
                        if phase == Phase::InGame && current_settings(&app.state::<AppState>()).replay.enabled {
                            replay_window::prepare(&app);
                        }
                        if OVERLAY_ENABLED && overlay.is_none() && !overlay_stale {
                            let overlay_settings = current_settings(&app.state::<AppState>()).overlay;
                            let (transparency, show_in_captures) = (overlay_settings.transparency, overlay_settings.show_in_captures);
                            rotate_log(&base_dir.join("overlay.log"));
                            let handle = app.clone();
                            let on_event = move |event: proto::Event| match event {
                                proto::Event::RanksClosed => handle.state::<AppState>().send(Command::CloseRanks),
                                // Dragged with the mouse: keep the new place.
                                proto::Event::RanksMoved { x, y } => {
                                    let state = handle.state::<AppState>();
                                    let saved = Library::open(&db_path(&state.base_dir)).and_then(|lib| {
                                        let mut s = lib.settings()?;
                                        s.overlay.ranks_pos = (x.clamp(0.0, 0.95), y.clamp(0.0, 0.95));
                                        lib.save_settings(&s)
                                    });
                                    match saved {
                                        Ok(()) => state.send(Command::ReloadSettings),
                                        Err(e) => log(&state.base_dir, &format!("could not save the rank panel's place: {e}")),
                                    }
                                }
                            };
                            match OverlayProcess::spawn(&base_dir.join("overlay.log"), &transparency, show_in_captures, on_event) {
                                Ok(mut p) => {
                                    log(&base_dir, "overlay started");
                                    p.send(&proto::Message::Emblems { files: cached_emblems(&base_dir) });
                                    portraits_sent.clear();
                                    overlay = Some(p)
                                }
                                Err(e) => {
                                    overlay_stale = e.contains("out of date");
                                    log(&base_dir, &format!("overlay could not start: {e}"));
                                }
                            }
                        }
                        if phase == Phase::Loading {
                            set_status(if overlay_stale { "Game loading · overlay out of date: run cargo build --release" } else { "Game loading" });
                        }
                    }
                }
                log(&base_dir, &format!("phase: {phase:?}"));
            }
            Update::Overlay(message) => {
                if let Some(p) = overlay.as_ref() {
                    let champions: Vec<String> = match &message {
                        proto::Message::Ranks { rows } => rows.iter().map(|r| r.champion.clone()).collect(),
                        proto::Message::Live(live) => live.players.iter().map(|p| p.champion.clone()).collect(),
                        _ => Vec::new(),
                    };
                    let new: Vec<String> = champions.into_iter().filter(|c| !c.is_empty() && portraits_sent.insert(c.clone())).collect();
                    if !new.is_empty() {
                        send_portraits(p.sender(), base_dir.join("ddragon"), new);
                    }
                    // Summoner icons and finished items, for the in-game page.
                    let (kind, ids): (_, Vec<u32>) = match &message {
                        proto::Message::Ranks { rows } => ("ICON", rows.iter().map(|r| r.profile_icon).collect()),
                        proto::Message::Live(live) => ("ITEM", live.players.iter().flat_map(|p| &p.full_items).map(|i| i.id).collect()),
                        _ => ("", Vec::new()),
                    };
                    let new: Vec<u32> = ids.into_iter().filter(|&i| i > 0 && portraits_sent.insert(format!("{kind}:{i}"))).collect();
                    if !new.is_empty() {
                        send_pictures(p.sender(), base_dir.join("ddragon"), kind, new);
                    }
                }
                if let Some(p) = overlay.as_mut() {
                    if !p.send(&message) {
                        log(&base_dir, "overlay stopped responding");
                        overlay = None;
                    }
                }
            }
            Update::LibraryChanged => app.state::<AppState>().status.lock().unwrap().library_rev += 1,
            Update::InsightsSynced { added, folders } => {
                for f in &folders {
                    let _ = app.asset_protocol_scope().allow_directory(f, true);
                }
                if added > 0 {
                    app.state::<AppState>().status.lock().unwrap().library_rev += 1;
                }
            }
            Update::OtherGame(Some(game)) => {
                if current_settings(&app.state::<AppState>()).replay.enabled {
                    replay_window::prepare(&app);
                }
                log(&base_dir, &format!("{game} match detected"));
            }
            Update::OtherGame(None) => {
                replay_window::destroy(&app);
                in_match = false;
                {
                    let state = app.state::<AppState>();
                    let mut st = state.status.lock().unwrap();
                    st.match_id = None;
                    st.recording = false;
                    st.since = None;
                }
                let _ = register_hotkeys(&app, &app.state::<AppState>());
            }
            Update::MatchStarted { match_id, champion, recording } => {
                in_match = true;
                {
                    let state = app.state::<AppState>();
                    let mut st = state.status.lock().unwrap();
                    st.match_id = Some(match_id);
                    st.recording = recording;
                    st.since = Some(std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0));
                }
                set_status(&if recording { format!("Recording — {champion}") } else { format!("In game (not recording) — {champion}") });
                log(&base_dir, &format!("match started as {champion}, recording: {recording}"));
                if recording {
                    // What the recording's main sound was asked to be (its mix).
                    let a = current_settings(&app.state::<AppState>()).audio;
                    log(&base_dir, &format!(
                        "sound: clips default \"{}\"; recording game{}{}{}",
                        a.clip_default,
                        if a.discord { " + Discord" } else { "" },
                        if a.mic { " + mic" } else { "" },
                        if a.whole_computer { " + whole computer" } else { "" }
                    ));
                }
                let _ = register_hotkeys(&app, &app.state::<AppState>());
            }
            Update::RecordingFailed(e) => log(&base_dir, &format!("recording could not start: {e}")),
            Update::Event { rec_time, detail, involvement } => {
                log(&base_dir, &format!("event [{}] {detail} ({})", clock(rec_time), involvement.as_str()))
            }
            Update::Marked(at) => {
                if let Some(t) = at {
                    beep();
                    log(&base_dir, &format!("manual mark at {}", clock(t)));
                }
            }
            Update::PostStarted { duration } => {
                finishing += 1;
                set_status("Finishing recording …");
                log(&base_dir, &format!("match over after {}, finishing files", clock(duration)));
            }
            Update::PostFinished(result) => {
                finishing = finishing.saturating_sub(1);
                app.state::<AppState>().cloud.kick();
                app.state::<AppState>().details.after_match();
                match result {
                    Ok(r) => {
                        log(&base_dir, &format!("saved recording: {:?}, clips: {}, old recordings deleted: {}", r.recording, r.clips.len(), r.recordings_deleted));
                        for w in r.warnings {
                            log(&base_dir, &format!("warning: {w}"));
                        }
                        for n in r.notes {
                            log(&base_dir, &format!("recording: {n}"));
                        }
                        if finishing == 0 && !in_match {
                            set_status(&format!("Idle — last match: {} clip(s)", r.clips.len()));
                        }
                    }
                    Err(e) => {
                        log(&base_dir, &format!("could not finish match files: {e}"));
                        if finishing == 0 && !in_match {
                            set_status("Idle — last match failed to save (see riftclip.log)");
                        }
                    }
                }
            }
            Update::Replay { path, length } => {
                let settings = current_settings(&app.state::<AppState>());
                log(&base_dir, &format!("showing a {length:.1} s death replay"));
                replay_window::play(&app, &path, &settings.replay, &settings.hotkeys.replay_fullscreen, &settings.hotkeys.replay_close);
            }
            Update::Respawned => replay_window::hide(&app),
            Update::ChampSelect(view) => {
                let state = app.state::<AppState>();
                let started = view.is_some() && state.champ_select.lock().unwrap().is_none();
                if started {
                    log(&base_dir, "champ select started");
                    // My ranks just before the game, so its LP change can be told.
                    state.details.ranks_now();
                }
                *state.champ_select.lock().unwrap() = view;
                if started && current_settings(&state).open_on_champ_select {
                    show_tab(&app, "champselect");
                }
            }
            Update::Info(s) => log(&base_dir, &s),
            Update::Error(e) => log(&base_dir, &format!("error: {e}")),
        };
        // The runner watches for games: if it ever crashes, it is started again
        // (the crash is in riftclip.log) rather than leaving every later game
        // unrecorded until Riftclips restarts.
        loop {
            let done = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| runner.run(&rx, &mut on_update)));
            if done.is_ok() {
                break;
            }
            log(&base_dir, "the game watcher crashed (see the line above); starting it again");
            std::thread::sleep(std::time::Duration::from_secs(2));
            runner = match Runner::new(base_dir.clone(), Box::new(GameRecorder)) {
                Ok(r) => r,
                Err(e) => {
                    log(&base_dir, &format!("could not start the game watcher again: {e}"));
                    set_status("Stopped after an error: restart Riftclips (see riftclip.log)");
                    return;
                }
            };
        }
        drop(overlay);
        app.exit(0);
    });
}

/// The saved settings, or the defaults if they cannot be read.
pub fn current_settings(state: &AppState) -> library::AppSettings {
    Library::open(&db_path(&state.base_dir)).and_then(|l| l.settings()).unwrap_or_default()
}

/// (Re)register the global hotkeys from the saved settings. Returns a
/// plain-language message if one could not be registered.
pub fn register_hotkeys(_app: &AppHandle, state: &AppState) -> Result<(), String> {
    let settings = current_settings(state);
    let mut wanted = vec![(settings.hotkeys.mark, Hotkey::Mark)];
    if OVERLAY_ENABLED {
        // Gold has no hotkey: it shows while Tab (the scoreboard) is held.
        wanted.push((settings.hotkeys.show_ranks, Hotkey::Ranks));
    }
    // The replay keys act during a match (F10 can show the last replay
    // again) and while a replay is showing.
    let in_match = state.status.lock().unwrap().match_id.is_some();
    if in_match || state.replay.lock().unwrap().showing {
        wanted.push((settings.hotkeys.replay_fullscreen, Hotkey::ReplayFullscreen));
        wanted.push((settings.hotkeys.replay_close, Hotkey::ReplayClose));
    }
    // Only during a match: Ctrl+X (the default) is Cut everywhere else.
    if OVERLAY_ENABLED
        && in_match
        && settings.overlay.page_enabled
        && !settings.hotkeys.toggle_page.trim().is_empty()
    {
        wanted.push((settings.hotkeys.toggle_page, Hotkey::Page));
    }
    let mut active = Vec::new();
    let mut problem = None;
    for (text, action) in wanted {
        match hotkey::parse(&text) {
            Ok(spec) => active.push((text, spec, action)),
            Err(message) => {
                log(&state.base_dir, &message);
                problem.get_or_insert(message);
            }
        }
    }
    let names: Vec<String> = active.iter().map(|(t, _, a)| format!("{t} = {}", a.name())).collect();
    log(&state.base_dir, &format!("hotkeys active: {}", if names.is_empty() { "none".to_string() } else { names.join(", ") }));
    *state.hotkeys.lock().unwrap() = active;
    problem.map_or(Ok(()), Err)
}

/// Act on a hotkey going down (`pressed`) or up.
fn on_hotkey(app: &AppHandle, text: &str, action: Hotkey, pressed: bool) {
    let state = app.state::<AppState>();
    log(&state.base_dir, &format!("hotkey {text} {} ({})", if pressed { "pressed" } else { "released" }, action.name()));
    match action {
        Hotkey::Mark if pressed => state.send(Command::Mark),
        Hotkey::Ranks => state.send(Command::HoldRanks(pressed)),
        Hotkey::ReplayFullscreen if pressed => replay_window::fullscreen_or_replay_last(app, &current_settings(&state)),
        Hotkey::ReplayClose if pressed => replay_window::hide(app),
        Hotkey::Page if pressed => state.send(Command::TogglePage),
        _ => {}
    }
}

/// Watch the hotkeys by reading the keyboard state 40 times a second.
/// System-wide registered hotkeys are not delivered while League (which runs
/// with administrator rights) has focus; reading the key state still works,
/// and the keys keep reaching the game.
fn watch_hotkeys(app: AppHandle) {
    std::thread::spawn(move || {
        // Keys down now, with what they do.
        let mut held: std::collections::HashMap<(String, KeySpec), Hotkey> = Default::default();
        loop {
            std::thread::sleep(std::time::Duration::from_millis(25));
            let keys = app.state::<AppState>().hotkeys.lock().unwrap().clone();
            // A key held while the hotkeys changed (a game starting or ending)
            // would never be seen let go: let it go now, or the rank panel
            // stays up.
            let gone: Vec<_> = held.keys().filter(|(t, sp)| !keys.iter().any(|(kt, ks, _)| kt == t && ks == sp)).cloned().collect();
            for id in gone {
                if let Some(action) = held.remove(&id) {
                    on_hotkey(&app, &id.0, action, false);
                }
            }
            for (text, spec, action) in keys {
                let down = hotkey::is_held(&spec, key_down);
                let id = (text.clone(), spec);
                if down && !held.contains_key(&id) {
                    held.insert(id, action);
                    on_hotkey(&app, &text, action, true);
                } else if !down && held.remove(&id).is_some() {
                    on_hotkey(&app, &text, action, false);
                }
            }
        }
    });
}

#[cfg(windows)]
fn key_down(vk: u16) -> bool {
    use windows::Win32::UI::Input::KeyboardAndMouse::GetAsyncKeyState;
    unsafe { (GetAsyncKeyState(vk as i32) as u16 & 0x8000) != 0 }
}

#[cfg(not(windows))]
fn key_down(_vk: u16) -> bool {
    false
}

fn main() {
    let base_dir = default_dir();
    // Any crash, in any thread, is written to riftclip.log with where it was.
    {
        let dir = base_dir.clone();
        let default_hook = std::panic::take_hook();
        std::panic::set_hook(Box::new(move |info| {
            let thread = std::thread::current();
            log(&dir, &format!("crash in thread '{}': {info}", thread.name().unwrap_or("unnamed")));
            default_hook(info);
        }));
    }
    let _ = std::fs::create_dir_all(&base_dir);
    let (tx, rx) = channel::<Command>();
    let state = AppState {
        base_dir: base_dir.clone(),
        status: Mutex::new(StatusInfo { text: "Starting …".into(), ..Default::default() }),
        replay: Mutex::new(Default::default()),
        champ_select: Mutex::new(None),
        start_tab: Mutex::new(None),
        import_plan: Mutex::new(None),
        detect_stop: std::sync::atomic::AtomicBool::new(false),
        riot_stop: std::sync::atomic::AtomicBool::new(false),
        cloud: cloud_sync::CloudWorker::new(),
        details: details::DetailsWorker::new(),
        commands: Mutex::new(tx),
        hotkeys: Mutex::new(Vec::new()),
        update_item: Mutex::new(None),
    };

    let mut builder = tauri::Builder::default();
    // Installed copies update from GitHub releases; home builds do not.
    if let Some(updater) = updates::plugin() {
        builder = builder.plugin(updater);
    }
    let app = builder
        // A second launch just brings up the library window of the first;
        // `riftclip-app --quit` (used by the install script) quits it, after
        // finishing any recording, like Quit in the tray menu.
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            if args.iter().any(|a| a == "--quit") {
                app.state::<AppState>().send(Command::Quit);
            } else {
                open_library(app)
            }
        }))
        .manage(state)
        .invoke_handler(tauri::generate_handler![
            commands::list_matches,
            commands::champion_art,
            commands::matchup_notes,
            commands::set_matchup_note,
            commands::match_players,
            commands::match_details,
            commands::list_clips,
            commands::refresh_ranks,
            commands::scan_candidates,
            commands::scan_recordings,
            commands::delete_found_moment,
            commands::undo_found_moments,
            commands::clipless_matches,
            commands::highlight_copies,
            commands::stray_clips,
            commands::make_clips_from_moments,
            commands::clip_counts,
            commands::clip_page,
            commands::create_clip,
            commands::set_clip_audio,
            commands::list_microphones,
            commands::match_deaths,
            commands::match_goldline,
            commands::match_build_path,
            commands::fetch_details,
            storage::preview_upload,
            storage::storage_overview,
            storage::delete_recordings,
            storage::clear_web_cache,
            storage::set_clip_web,
            storage::cloud_wipe,
            storage::remove_clip_tracks,
            commands::rename_clip,
            commands::delete_clip,
            commands::delete_clips,
            commands::set_favorite,
            commands::delete_recording,
            commands::delete_match,
            commands::get_settings,
            commands::save_settings,
            commands::game_windows,
            commands::champion_names,
            commands::set_match_title,
            commands::set_match_kda,
            commands::set_video_kind,
            commands::check_updates,
            commands::audio_devices,
            commands::reset_rank_panel,
            commands::set_look,
            commands::open_profile,
            commands::copy_clip_for_discord,
            commands::assign_account,
            commands::set_match_mode,
            commands::set_match_result,
            commands::edit_match_stats,
            commands::fix_drift,
            commands::clip_audio_sync,
            commands::set_clip_audio_sync,
            commands::fix_drift_all,
            commands::fill_modes,
            commands::fill_from_riot,
            commands::stop_riot,
            commands::rank_history,
            commands::teammates,
            commands::storage_report,
            commands::old_recordings,
            commands::install_update,
            commands::open_recordings_folder,
            commands::list_trash,
            commands::restore_trash,
            commands::purge_trash,
            commands::get_status,
            commands::app_info,
            commands::open_path,
            commands::show_in_folder,
            commands::open_data_folder,
            commands::replay_pending,
            commands::replay_finished,
            commands::replay_log,
            commands::opgg_links,
            commands::open_opgg,
            commands::set_fullscreen,
            commands::match_stats,
            commands::champion_icons,
            commands::valorant_agent_icons,
            commands::audio_track_file,
            commands::monster_icons,
            commands::rank_icons,
            commands::profile_icons,
            commands::match_par,
            commands::audio_sync,
            commands::outplayed_scan,
            commands::outplayed_import,
            commands::fill_champions,
            commands::detect_champions,
            commands::stop_detect,
            commands::set_audio_sync,
            commands::get_champ_select,
            commands::take_start_tab,
            commands::cloud_status,
            commands::cloud_send_code,
            commands::cloud_verify,
            commands::cloud_sign_in,
            commands::insight_matches,
            commands::recut_clips,
            commands::cloud_upload,
            commands::cloud_stop,
            commands::cloud_sign_out,
        ])
        .setup(move |app| {
            let handle = app.handle().clone();
            app.state::<AppState>().cloud.spawn(handle.clone());
            {
                let base = app.state::<AppState>().base_dir.clone();
                std::thread::spawn(move || {
                    commands::undo_old_audio_sync(&base);
                    commands::repair_wrong_drift_fixes(&base);
                    // Once: clips whose sound was changed played the wrong track.
                    if let Ok(lib) = Library::open(&db_path(&base)) {
                        if lib.get_value("main_sound_marked_v1").ok().flatten().is_none() {
                            if let Ok(settings) = lib.settings() {
                                let ffmpeg = library::Ffmpeg::locate(settings.ffmpeg_path.as_deref());
                                if ffmpeg.is_available() {
                                    let n = engine::manage::mark_main_sound_in_clips(&lib, &ffmpeg);
                                    let _ = lib.set_value("main_sound_marked_v1", "1");
                                    log(&base, &format!("marked the main sound in {n} clip(s)"));
                                }
                            }
                        }
                    }
                    if let Ok(lib) = Library::open(&db_path(&base)) {
                        let n = engine::post::remove_leftover_raw(&lib);
                        if n > 0 {
                            log(&base, &format!("removed {n} leftover raw recording file(s)"));
                        }
                    }
                });
            }
            app.state::<AppState>().details.spawn(handle.clone());
            // A newly built overlay is checked by Windows on its first run:
            // get that done now rather than on a game's loading screen.
            overlay_proc::warm_up();
            let status = MenuItem::with_id(app, "status", "Starting …", false, None::<&str>)?;
            let open = MenuItem::with_id(app, "open", "Open library", true, None::<&str>)?;
            let folder = MenuItem::with_id(app, "folder", "Open recordings folder", true, None::<&str>)?;
            let opgg = MenuItem::with_id(app, "opgg-enemies", "Enemy team on op.gg", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
            let update = MenuItem::with_id(app, "update", "Check for updates", updates::enabled(), None::<&str>)?;
            *app.state::<AppState>().update_item.lock().unwrap() = Some(update.clone());
            let menu = Menu::with_items(app, &[&status, &PredefinedMenuItem::separator(app)?, &open, &opgg, &folder, &update, &quit])?;

            let mut tray = TrayIconBuilder::with_id("main").tooltip("Riftclips").menu(&menu).show_menu_on_left_click(true);
            if let Some(icon) = app.default_window_icon() {
                tray = tray.icon(icon.clone());
            }
            let quit_status = status.clone();
            tray.on_menu_event(move |app, event| {
                let state = app.state::<AppState>();
                match event.id().as_ref() {
                    "open" => open_library(app),
                    "folder" => commands::reveal(&state.base_dir),
                    "opgg-enemies" => {
                        let app = app.clone();
                        std::thread::spawn(move || commands::open_enemies_on_opgg(&app));
                    }
                    "update" => {
                        let app = app.clone();
                        tauri::async_runtime::spawn(async move {
                            let has_update = app.state::<AppState>().status.lock().unwrap().update.is_some();
                            let result = if has_update { updates::install(&app).await } else { updates::check(&app).await.map(|_| ()) };
                            if let Err(e) = result {
                                log(&app.state::<AppState>().base_dir, &e);
                            } else if !has_update && app.state::<AppState>().status.lock().unwrap().update.is_none() {
                                if let Some(tray) = app.tray_by_id("main") {
                                    let _ = tray.set_tooltip(Some("Riftclips is up to date"));
                                }
                            }
                        });
                    }
                    "quit" => {
                        // The runner finishes any recording, then exits the app.
                        let _ = quit_status.set_text("Quitting …");
                        state.send(Command::Quit);
                    }
                    _ => {}
                }
            })
            .build(app)?;

            updates::check_in_background(handle.clone());

            // Asked to quit a running copy, but none was running.
            if std::env::args().any(|a| a == "--quit") {
                std::process::exit(0);
            }
            // Started by an update (`--open`): bring the library window up
            // rather than only the tray icon.
            if std::env::args().any(|a| a == "--open") {
                open_library(&handle);
            }
            // Start with Windows (or not), pointing at this copy of the program.
            let start_with_windows = Library::open(&db_path(&base_dir)).and_then(|l| l.settings()).map(|s| s.start_with_windows).unwrap_or(true);
            if let Err(e) = autostart::apply(start_with_windows) {
                log(&base_dir, &e);
            }

            // Let the library window load recordings, clips and thumbnails.
            let _ = app.asset_protocol_scope().allow_directory(&base_dir, true);
            // …and the archive folder for imported clips, if it is elsewhere.
            if let Some(a) = Library::open(&db_path(&base_dir)).and_then(|l| l.settings()).ok().and_then(|s| s.archive_dir) {
                let _ = app.asset_protocol_scope().allow_directory(&a, true);
            }
            // …and the recordings folder, if one is chosen.
            if let Some(r) = Library::open(&db_path(&base_dir)).and_then(|l| l.settings()).ok().and_then(|s| s.recordings_dir) {
                let _ = app.asset_protocol_scope().allow_directory(&r, true);
            }
            // …and the folders of Insights Capture videos already in the library.
            if let Ok(folders) = Library::open(&db_path(&base_dir)).and_then(|l| engine::insights::folders_in_library(&l)) {
                for f in folders {
                    let _ = app.asset_protocol_scope().allow_directory(&f, true);
                }
            }
            let _ = register_hotkeys(&handle, &app.state::<AppState>());
            watch_hotkeys(handle.clone());
            // Ranked emblems for the rank panel, fetched once in the background.
            {
                let dir = base_dir.join("ranks");
                std::thread::spawn(move || {
                    for tier in RANK_TIERS {
                        let _ = league::ddragon::rank_emblem(&dir, tier);
                    }
                    for level in 1..=10 {
                        let _ = league::ddragon::rank_emblem(&dir, &format!("MASTERY{level}"));
                    }
                });
            }
            runner_thread(handle, base_dir.clone(), rx, status);
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while starting Riftclips");

    app.run(|_app, event| {
        // Closing the library window must not quit the tray app; only an
        // explicit exit (code set) does.
        if let RunEvent::ExitRequested { api, code, .. } = event {
            if code.is_none() {
                api.prevent_exit();
            }
        }
    });
}
