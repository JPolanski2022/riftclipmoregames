//! Commands the library window can call.

use crate::AppState;
use engine::manage;
use engine::runner::{db_path, Command};
use library::{AppSettings, ClipRow, EventRow, Ffmpeg, Library, MatchRow, MatchSummary, PlayerRow};
use serde::Serialize;
use std::path::Path;
use tauri::{AppHandle, Emitter, Manager, State};

fn lib(state: &AppState) -> Result<Library, String> {
    Library::open(&db_path(&state.base_dir)).map_err(|e| e.to_string())
}

pub fn now_unix() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

#[tauri::command]
pub fn list_matches(state: State<AppState>) -> Result<Vec<MatchSummary>, String> {
    lib(&state)?.list_matches().map_err(|e| e.to_string())
}

/// A player with their Riftclips score in that match (when it has one).
#[derive(Serialize)]
pub struct ScoredPlayer {
    #[serde(flatten)]
    player: PlayerRow,
    score: Option<library::score::Score>,
}

/// The players of a batch of matches, for the match history page, each with
/// their score.
#[tauri::command]
pub fn match_players(state: State<AppState>, ids: Vec<i64>) -> Result<Vec<(i64, Vec<ScoredPlayer>)>, String> {
    let lib = lib(&state)?;
    let e = |e: library::Error| e.to_string();
    let batches = lib.players_for(&ids).map_err(e)?;
    let mut out = Vec::with_capacity(batches.len());
    for (id, players) in batches {
        let scores = match lib.get_match(id) {
            Ok(row) => library::score::for_match(&row, &players, lib.timeline(id).ok().flatten().as_ref()),
            Err(_) => vec![None; players.len()],
        };
        out.push((id, players.into_iter().zip(scores).map(|(player, score)| ScoredPlayer { player, score }).collect()));
    }
    Ok(out)
}

#[derive(Serialize)]
pub struct MatchDetails {
    #[serde(rename = "match")]
    row: MatchRow,
    players: Vec<PlayerRow>,
    events: Vec<EventRow>,
    clips: Vec<ClipRow>,
    /// Both teams' objectives and bans, once the game's record has been read.
    teams: Vec<league::lcu::TeamStats>,
    /// The LP this ranked game gained or lost, when recorded.
    lp: Option<library::lp::LpChange>,
    /// Each player's 0-10 score (in the order of `players`), when the game
    /// can be scored.
    scores: Vec<Option<library::score::Score>>,
    /// What I did with a lead or deficit on my lane opponent (from the
    /// timeline, once read).
    lead: Option<library::lead::Lead>,
}

#[tauri::command]
pub fn match_details(state: State<AppState>, id: i64) -> Result<MatchDetails, String> {
    let lib = lib(&state)?;
    let e = |e: library::Error| e.to_string();
    let row = lib.get_match(id).map_err(e)?;
    let players = lib.players(id).map_err(e)?;
    let timeline = lib.timeline(id).map_err(e)?;
    let scores = library::score::for_match(&row, &players, timeline.as_ref());
    let lead = match (timeline.as_ref(), players.iter().position(|p| p.is_me)) {
        (Some(t), Some(i)) => library::lead::leads(&players, t).swap_remove(i),
        _ => None,
    };
    Ok(MatchDetails {
        row,
        players,
        scores,
        lead,
        events: lib.events(id).map_err(e)?,
        clips: lib.clips(Some(id)).map_err(e)?,
        teams: lib.match_teams(id).map_err(e)?,
        lp: lib.lp_change(id).map_err(e)?,
    })
}

/// Every clip, newest first (the Classic look lists them all).
#[tauri::command(async)]
pub fn list_clips(state: State<AppState>) -> Result<Vec<ClipRow>, String> {
    lib(&state)?.clips(None).map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn clip_counts(state: State<AppState>) -> Result<(i64, i64), String> {
    lib(&state)?.clip_counts().map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn clip_page(state: State<AppState>, query: library::db::ClipQuery) -> Result<Vec<ClipRow>, String> {
    lib(&state)?.clip_page(&query).map_err(|e| e.to_string())
}

/// Cut a clip out of a match's recording. Runs ffmpeg, so it is async to keep
/// the window responsive.
#[tauri::command(async)]
pub fn create_clip(state: State<AppState>, match_id: i64, start: f64, end: f64, title: String, audio: Option<String>) -> Result<ClipRow, String> {
    let lib = lib(&state)?;
    let settings = lib.settings().map_err(|e| e.to_string())?;
    let ffmpeg = Ffmpeg::locate(settings.ffmpeg_path.as_deref());
    if !ffmpeg.is_available() {
        return Err("ffmpeg was not found. Install it (winget install Gyan.FFmpeg) or set its path in Settings.".into());
    }
    let videos = lib.settings().map(|s| s.video_dir(&state.base_dir)).unwrap_or_else(|_| state.base_dir.clone());
    let audio = audio.unwrap_or_default();
    let clip = manage::create_clip(&lib, &ffmpeg, &videos, match_id, start, end, &title, &audio, &settings.audio, now_unix())?;
    state.cloud.kick();
    Ok(clip)
}

/// One audio track of a recording or clip in the library, copied out to an
/// audio-only file (cached under `track-cache/`, cleared after a day) so the
/// player can play that sound alone. `index` 0 is the first track.
#[tauri::command(async)]
pub fn audio_track_file(state: State<AppState>, path: String, index: usize) -> Result<String, String> {
    let lib = lib(&state)?;
    // Only a video the library knows about.
    let known = lib.list_matches().map_err(|e| e.to_string())?.iter().any(|m| m.row.recording_path.as_deref() == Some(path.as_str()))
        || lib.clips(None).map_err(|e| e.to_string())?.iter().any(|c| c.path == path);
    if !known {
        return Err("That video isn't in the library.".into());
    }
    let src = std::path::Path::new(&path);
    let stamp = std::fs::metadata(src).and_then(|m| m.modified()).ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map_or(0, |d| d.as_secs());
    let cache = state.base_dir.join("track-cache");
    std::fs::create_dir_all(&cache).map_err(|e| e.to_string())?;
    // Clear out tracks listened to more than a day ago.
    if let Ok(entries) = std::fs::read_dir(&cache) {
        for e in entries.flatten() {
            let old = e.metadata().and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok()).is_some_and(|age| age.as_secs() > 86_400);
            if old {
                let _ = std::fs::remove_file(e.path());
            }
        }
    }
    let mut h = std::collections::hash_map::DefaultHasher::new();
    std::hash::Hash::hash(&path, &mut h);
    let name = format!("{:016x}-{stamp}-{index}.m4a", std::hash::Hasher::finish(&h));
    let out = cache.join(name);
    if !out.is_file() {
        let settings = lib.settings().map_err(|e| e.to_string())?;
        let ffmpeg = Ffmpeg::locate(settings.ffmpeg_path.as_deref());
        ffmpeg.extract_audio_track(src, index, &out).map_err(|e| e.to_string())?;
    }
    Ok(out.to_string_lossy().into_owned())

}

/// How each of my deaths in a match happened, and a few habits, from the
/// game's timeline (read from the League client after the game), with where
/// reading it stands while there is none.
#[derive(Serialize)]
pub struct DeathsInfo {
    pub report: Option<library::deaths::Report>,
    /// "ready", "reading", "waiting" (for the client to list the game),
    /// "client_closed" or "unavailable".
    pub state: &'static str,
    pub next_try: Option<i64>,
    pub error: String,
}

#[tauri::command(async)]
pub fn match_deaths(state: State<AppState>, match_id: i64) -> Result<DeathsInfo, String> {
    let lib = lib(&state)?;
    let report = library::deaths::for_match(&lib, match_id).map_err(|e| e.to_string())?;
    let s = state.details.status.lock().unwrap().clone();
    let st = if report.is_some() {
        "ready"
    } else if engine::backfill::details_unavailable(&lib, match_id, now_unix()).map_err(|e| e.to_string())? {
        "unavailable"
    } else if s.busy {
        "reading"
    } else if s.client_open == Some(false) {
        "client_closed"
    } else {
        "waiting"
    };
    Ok(DeathsInfo { report, state: st, next_try: s.next_try, error: s.last_error })
}

/// Gold, XP and CS over the game from its timeline (gold actually earned,
/// not item value), for the team and against my lane opponent. `None`
/// until the timeline has been read.
#[tauri::command(async)]
pub fn match_goldline(state: State<AppState>, match_id: i64) -> Result<Option<library::goldline::GoldLine>, String> {
    library::goldline::for_match(&lib(&state)?, match_id).map_err(|e| e.to_string())
}

/// My items in the order bought and skills in the order levelled, with when:
/// from the game's timeline when it has them, else as logged during the game.
#[tauri::command(async)]
pub fn match_build_path(state: State<AppState>, match_id: i64) -> Result<Option<library::buildlog::BuildPath>, String> {
    library::buildlog::for_match(&lib(&state)?, match_id).map_err(|e| e.to_string())
}

/// Look in the League client for game details now.
#[tauri::command]
pub fn fetch_details(state: State<AppState>) {
    state.details.look_now();
}

/// The microphones that can be recorded, as (device id, name).
#[tauri::command(async)]
pub fn list_microphones() -> Vec<(String, String)> {
    engine::real::microphones()
}

/// Cut a clip again with another sound (Game, Game + Discord, ...), from its
/// match's full recording.
#[tauri::command(async)]
pub fn set_clip_audio(state: State<AppState>, clip_id: i64, audio: String) -> Result<ClipRow, String> {
    let lib = lib(&state)?;
    let settings = lib.settings().map_err(|e| e.to_string())?;
    let ffmpeg = Ffmpeg::locate(settings.ffmpeg_path.as_deref());
    if !ffmpeg.is_available() {
        return Err("ffmpeg was not found (see Settings › App).".into());
    }
    let clip = manage::set_clip_audio(&lib, &ffmpeg, clip_id, &audio, &settings.audio)?;
    state.cloud.kick();
    Ok(clip)
}

/// How many ms a match's sound is moved earlier now, and the setting new
/// recordings get.
#[derive(Serialize)]
pub struct AudioSync {
    current: f64,
    default: f64,
}

#[tauri::command]
pub fn audio_sync(state: State<AppState>, match_id: i64) -> Result<AudioSync, String> {
    let lib = lib(&state)?;
    Ok(AudioSync {
        current: lib.audio_shift(match_id).map_err(|e| e.to_string())?,
        default: lib.settings().map_err(|e| e.to_string())?.audio_shift_ms,
    })
}

/// Move a match's sound so it is `total_ms` earlier than as recorded, in its
/// full recording and all its clips (no re-encoding), and use the same
/// amount for new recordings. The window must not be playing these files.
/// Progress of `set_audio_sync`, sent to the window as "audio-sync-progress".
#[derive(Serialize, Clone)]
struct SyncProgress {
    /// 0 to 1 over all files, by their length.
    fraction: f64,
    /// 1-based number of the file being done, and how many there are.
    file: usize,
    files: usize,
    /// What is being done: "Full recording" or a clip's title.
    label: String,
}

#[tauri::command(async)]
pub fn set_audio_sync(app: AppHandle, state: State<AppState>, match_id: i64, total_ms: f64) -> Result<(), String> {
    if !total_ms.is_finite() || total_ms.abs() > 5000.0 {
        return Err("Enter a number of milliseconds between -5000 and 5000.".into());
    }
    if state.status.lock().unwrap().match_id == Some(match_id) {
        return Err("This match is still being recorded.".into());
    }
    let lib = lib(&state)?;
    let settings = lib.settings().map_err(|e| e.to_string())?;
    let ffmpeg = Ffmpeg::locate(settings.ffmpeg_path.as_deref());
    if !ffmpeg.is_available() {
        return Err("ffmpeg was not found. Install it (winget install Gyan.FFmpeg) or set its path in Settings.".into());
    }
    let m = lib.get_match(match_id).map_err(|e| e.to_string())?;
    let delta = total_ms - lib.audio_shift(match_id).map_err(|e| e.to_string())?;
    if delta.abs() >= 0.5 {
        // (file, length in seconds, label)
        let files: Vec<(String, f64, String)> = m
            .recording_path
            .map(|p| (p, m.duration, "Full recording".to_string()))
            .into_iter()
            .chain(lib.clips(Some(match_id)).map_err(|e| e.to_string())?.into_iter().map(|c| (c.path, c.end - c.start, c.title)))
            .filter(|(p, _, _)| Path::new(p).is_file())
            .collect();
        let total: f64 = files.iter().map(|(_, len, _)| len.max(1.0)).sum();
        let mut done = 0.0;
        for (i, (f, len, label)) in files.iter().enumerate() {
            let len = len.max(1.0);
            let mut last = -1.0;
            let mut report = |frac: f64| {
                let fraction = (done + frac * len) / total;
                if fraction - last >= 0.005 || frac >= 1.0 {
                    last = fraction;
                    let _ = app.emit("audio-sync-progress", SyncProgress { fraction, file: i + 1, files: files.len(), label: label.clone() });
                }
            };
            report(0.0);
            ffmpeg.shift_audio_with_progress(Path::new(f), delta, len, &mut report).map_err(|e| e.to_string())?;
            done += len;
        }
        lib.set_audio_shift(match_id, total_ms).map_err(|e| e.to_string())?;
        crate::log(&state.base_dir, &format!("audio of match {match_id} moved {delta:+.0} ms ({} files), now {total_ms:+.0} ms", files.len()));
    }
    // A match's move is for that match only: new recordings are in sync.
    Ok(())
}

/// How far one clip's own sound is moved (ms; + earlier).
#[tauri::command]
pub fn clip_audio_sync(state: State<AppState>, clip_id: i64) -> Result<f64, String> {
    lib(&state)?.clip_audio_shift(clip_id).map_err(|e| e.to_string())
}

/// Move one clip's sound to `total_ms` (+ earlier), without touching its
/// match or the other clips: clips of a game that drifted are each off by a
/// different amount, and a clip may outlive its full recording.
#[tauri::command(async)]
pub fn set_clip_audio_sync(state: State<AppState>, clip_id: i64, total_ms: f64) -> Result<(), String> {
    if !total_ms.is_finite() || total_ms.abs() > 5000.0 {
        return Err("Enter a number of milliseconds between -5000 and 5000.".into());
    }
    let lib = lib(&state)?;
    let clip = lib.get_clip(clip_id).map_err(|e| e.to_string())?;
    if !clip.source.is_empty() || clip.file_offset.is_some() {
        return Err("Only clips Riftclips made have their own Audio sync; move the sound of the whole match instead.".into());
    }
    if !Path::new(&clip.path).is_file() {
        return Err("The clip's file is gone.".into());
    }
    let ffmpeg = Ffmpeg::locate(lib.settings().map_err(|e| e.to_string())?.ffmpeg_path.as_deref());
    if !ffmpeg.is_available() {
        return Err("ffmpeg was not found (Settings > Recording).".into());
    }
    let delta = total_ms - lib.clip_audio_shift(clip_id).map_err(|e| e.to_string())?;
    if delta.abs() < 0.5 {
        return Ok(());
    }
    // The player may still hold the file for a moment.
    let mut tries = 0;
    loop {
        match ffmpeg.shift_audio(Path::new(&clip.path), delta) {
            Ok(()) => break,
            Err(_) if tries < 6 => {
                tries += 1;
                std::thread::sleep(std::time::Duration::from_millis(500));
            }
            Err(e) => {
                crate::log(&state.base_dir, &format!("clip audio sync: clip {clip_id}: {e}"));
                return Err(e.to_string());
            }
        }
    }
    lib.set_clip_audio_shift(clip_id, total_ms).map_err(|e| e.to_string())?;
    crate::log(&state.base_dir, &format!("clip audio sync: clip {clip_id} sound moved to {total_ms:+.0} ms"));
    Ok(())
}

#[derive(Serialize)]
pub struct DriftReport {
    /// How long the picture and the sound last in the recording (seconds).
    picture: f64,
    sound: f64,
    /// How far the sound is behind by the end (seconds; negative: ahead).
    behind_at_end: f64,
    /// Files changed (the recording and its clips), when asked to fix.
    fixed: usize,
    /// Recorded with every frame timed: cannot drift, never stretched.
    timed: bool,
}

/// Measure (and with `apply`, undo) drift in a match Riftclip recorded: the
/// old recorder made the picture run fast when frames were skipped or
/// dropped, so the sound fell further behind through the game. The picture's
/// timing is stretched to the sound's length; each clip is stretched too, and
/// its sound moved by how far into the game it starts.
#[tauri::command(async)]
pub fn fix_drift(state: State<AppState>, match_id: i64, apply: bool) -> Result<DriftReport, String> {
    if state.status.lock().unwrap().match_id == Some(match_id) {
        return Err("This match is still being recorded.".into());
    }
    let lib = lib(&state)?;
    let ffmpeg = Ffmpeg::locate(lib.settings().map_err(|e| e.to_string())?.ffmpeg_path.as_deref());
    if !ffmpeg.is_available() {
        return Err("ffmpeg was not found (Settings > Recording).".into());
    }
    drift_of_match(&lib, &ffmpeg, &state.base_dir, match_id, apply)
}

/// Measure (and with `apply`, undo) drift in one match; see `fix_drift`.
fn drift_of_match(lib: &Library, ffmpeg: &Ffmpeg, base_dir: &Path, match_id: i64, apply: bool) -> Result<DriftReport, String> {
    let m = lib.get_match(match_id).map_err(|e| e.to_string())?;
    if !m.source.is_empty() {
        return Err("This recording is from Insights Capture or another app; only Riftclips' own recordings can be fixed here.".into());
    }
    let file = m.recording_path.clone().filter(|p| Path::new(p).is_file()).ok_or("The full recording of this match is gone, so the drift cannot be measured.")?;
    // A sound move from before (an edit list) would count as drift: take it out first.
    if apply {
        ffmpeg.undo_old_sync(Path::new(&file)).map_err(|e| {
            crate::log(base_dir, &format!("drift: match {match_id}: could not prepare the recording: {e}"));
            e.to_string()
        })?;
    }
    let (picture, sound) = library::ffmpeg::track_durations(Path::new(&file)).ok_or("Could not read the recording's track lengths.")?;
    // Audio sync cut the sound's start (earlier) or put silence before it
    // (later): count the sound as it was recorded.
    let sound = sound + lib.audio_shift(match_id).unwrap_or(0.0) / 1000.0;
    let timed = lib.timed_frames(match_id).map_err(|e| e.to_string())?;
    let mut report = DriftReport { picture, sound, behind_at_end: sound - picture, fixed: 0, timed };
    if timed {
        // Its picture ending before the sound is the game window closing first.
        return Ok(report);
    }
    crate::log(base_dir, &format!("drift: match {match_id}: picture {picture:.2} s, sound {sound:.2} s"));
    if !apply || picture <= 0.0 || report.behind_at_end.abs() < 0.3 {
        return Ok(report);
    }
    let scale = sound / picture;
    ffmpeg.fix_drift(Path::new(&file), scale, 0.0).map_err(|e| {
        crate::log(base_dir, &format!("drift: match {match_id}: could not fix the recording: {e}"));
        e.to_string()
    })?;
    let so_far = lib.drift_scale(match_id).unwrap_or(1.0);
    let _ = lib.set_drift_scale(match_id, so_far * scale);
    report.fixed += 1;
    for c in lib.clips(Some(match_id)).map_err(|e| e.to_string())? {
        if !c.source.is_empty() || c.file_offset.is_some() || !Path::new(&c.path).is_file() {
            continue;
        }
        // Cut at `start` in the recording: its picture is that much further ahead.
        match ffmpeg.fix_drift(Path::new(&c.path), scale, c.start * (scale - 1.0)) {
            Ok(()) => report.fixed += 1,
            Err(e) => crate::log(base_dir, &format!("drift: could not fix clip {}: {e}", c.path)),
        }
    }
    crate::log(base_dir, &format!("drift: match {match_id}: picture stretched by {scale:.5} in {} files", report.fixed));
    Ok(report)
}

#[derive(Serialize, Clone)]
pub struct DriftProgress {
    done: usize,
    total: usize,
    fixed: usize,
}

#[derive(Serialize)]
pub struct DriftAll {
    checked: usize,
    /// Matches that drifted and were fixed.
    fixed: usize,
    files: usize,
    failed: usize,
}

/// Fix drift in every match Riftclip recorded whose full recording is kept.
#[tauri::command(async)]
pub fn fix_drift_all(app: AppHandle, state: State<AppState>) -> Result<DriftAll, String> {
    let lib = lib(&state)?;
    let ffmpeg = Ffmpeg::locate(lib.settings().map_err(|e| e.to_string())?.ffmpeg_path.as_deref());
    if !ffmpeg.is_available() {
        return Err("ffmpeg was not found (Settings > Recording).".into());
    }
    let live = state.status.lock().unwrap().match_id;
    let ids: Vec<i64> = lib
        .list_matches()
        .map_err(|e| e.to_string())?
        .into_iter()
        .filter(|m| m.row.source.is_empty() && Some(m.row.id) != live && m.row.recording_path.as_deref().is_some_and(|p| Path::new(p).is_file()))
        .filter(|m| !lib.timed_frames(m.row.id).unwrap_or(false))
        .map(|m| m.row.id)
        .collect();
    let mut out = DriftAll { checked: 0, fixed: 0, files: 0, failed: 0 };
    let total = ids.len();
    for (i, id) in ids.into_iter().enumerate() {
        let _ = app.emit("drift-progress", DriftProgress { done: i, total, fixed: out.fixed });
        match drift_of_match(&lib, &ffmpeg, &state.base_dir, id, true) {
            Ok(r) => {
                out.checked += 1;
                if r.fixed > 0 {
                    out.fixed += 1;
                    out.files += r.fixed;
                }
            }
            Err(_) => out.failed += 1,
        }
    }
    let _ = app.emit("drift-progress", DriftProgress { done: total, total, fixed: out.fixed });
    crate::log(&state.base_dir, &format!("drift: checked {} recordings, fixed {} ({} files), {} could not be fixed", out.checked, out.fixed, out.files, out.failed));
    Ok(out)
}

/// Once: undo the stretches wrongly applied to recordings made with timed
/// frames (0.2.34 on). Their picture ends before the sound only because the
/// game window closes first, and Audio sync changes the sound's length, but
/// both were taken for drift and the picture was stretched, which made it
/// fall behind the sound more and more through the game. How much each was
/// stretched is read from riftclip.log (stretches were not kept before).
pub fn repair_wrong_drift_fixes(base_dir: &Path) {
    let run = || -> Result<(), String> {
        let lib = Library::open(&db_path(base_dir)).map_err(|e| e.to_string())?;
        let mut settings = lib.settings().map_err(|e| e.to_string())?;
        if settings.drift_repair_v1 {
            return Ok(());
        }
        let ffmpeg = Ffmpeg::locate(settings.ffmpeg_path.as_deref());
        if !ffmpeg.is_available() {
            return Ok(()); // next time
        }
        let log = std::fs::read_to_string(base_dir.join("riftclip.log")).unwrap_or_default();
        let by_path: std::collections::HashMap<String, i64> = lib
            .list_matches()
            .map_err(|e| e.to_string())?
            .into_iter()
            .filter_map(|m| m.row.recording_path.clone().map(|p| (p.to_lowercase(), m.row.id)))
            .collect();
        let mut timed: Vec<i64> = Vec::new();
        let mut scale: std::collections::HashMap<i64, f64> = std::collections::HashMap::new();
        let (mut after_update, mut last_saved): (bool, Option<i64>) = (false, None);
        let number = |text: &str| text.split_whitespace().next().and_then(|n| n.trim_end_matches(|c: char| !c.is_ascii_digit()).parse::<f64>().ok());
        for line in log.lines() {
            if line.contains("installing update 0.2.34") || line.contains("installing update 0.2.35") {
                after_update = true;
            }
            if let Some(rest) = line.split("saved recording: Some(\"").nth(1) {
                let path = rest.split("\")").next().unwrap_or("").replace("\\\\", "\\").to_lowercase();
                last_saved = by_path.get(&path).copied();
                if after_update {
                    timed.extend(last_saved);
                }
            } else if line.contains("match started as") {
                last_saved = None;
            } else if let Some(rest) = line.split("recording: drift fixed: picture stretched by ").nth(1) {
                if let (Some(id), Some(f)) = (last_saved, number(rest)) {
                    *scale.entry(id).or_insert(1.0) *= f;
                }
            } else if let Some(rest) = line.split("drift: match ").nth(1) {
                let mut parts = rest.splitn(2, ": picture stretched by ");
                if let (Some(id), Some(f)) = (parts.next().and_then(|i| i.trim().parse::<i64>().ok()), parts.next().and_then(number)) {
                    *scale.entry(id).or_insert(1.0) *= f;
                }
            }
        }
        let mut fixed = 0;
        for id in timed {
            let _ = lib.set_timed_frames(id);
            let f = scale.get(&id).copied().unwrap_or(1.0);
            if (f - 1.0).abs() < 1e-6 {
                continue;
            }
            let Ok(m) = lib.get_match(id) else { continue };
            let Some(file) = m.recording_path.filter(|p| Path::new(p).is_file()) else { continue };
            if let Err(e) = ffmpeg.fix_drift(Path::new(&file), 1.0 / f, 0.0) {
                crate::log(base_dir, &format!("drift repair: match {id}: could not undo the stretch: {e}"));
                return Ok(()); // try again next start
            }
            let _ = lib.set_drift_scale(id, 1.0);
            // Its clips were cut from the stretched picture: put them back on
            // the recording's real timeline and cut them again from it.
            for c in lib.clips(Some(id)).map_err(|e| e.to_string())? {
                if c.source.is_empty() && c.file_offset.is_none() {
                    let _ = lib.set_clip_range(c.id, c.start / f, c.end / f);
                }
            }
            let report = engine::manage::recut_some(&lib, &ffmpeg, None, &lib.settings().unwrap_or_default().audio, &|c: &library::ClipRow| c.match_id == Some(id), &mut |_, _| {})?;
            fixed += 1;
            crate::log(base_dir, &format!("drift repair: match {id}: wrong stretch of {f:.5} undone; {} clips cut again ({} failed)", report.recut, report.failed.len()));
        }
        settings.drift_repair_v1 = true;
        settings.audio_shift_ms = 0.0;
        lib.save_settings(&settings).map_err(|e| e.to_string())?;
        crate::log(base_dir, &format!("drift repair: done ({fixed} recordings put back)"));
        Ok(())
    };
    if let Err(e) = run() {
        crate::log(base_dir, &format!("drift repair: {e}"));
    }
}

/// Once, after updating: take out the sound moves made the old way. They were
/// only edit lists, which Riftclip's player and other players follow
/// differently (so the same file sounded in sync in one and not the other);
/// the files go back to playing as recorded everywhere, and new recordings are
/// no longer moved. Moving the sound again now moves it in the data.
pub fn undo_old_audio_sync(base_dir: &Path) {
    let run = || -> Result<(), String> {
        let lib = Library::open(&db_path(base_dir)).map_err(|e| e.to_string())?;
        let mut settings = lib.settings().map_err(|e| e.to_string())?;
        if settings.audio_sync_v2 {
            return Ok(());
        }
        // New recordings first: no longer moved (before the engine reads it).
        if settings.audio_shift_ms != 0.0 {
            settings.audio_shift_ms = 0.0;
            lib.save_settings(&settings).map_err(|e| e.to_string())?;
        }
        let ffmpeg = Ffmpeg::locate(settings.ffmpeg_path.as_deref());
        if !ffmpeg.is_available() {
            return Ok(()); // next time
        }
        let (mut matches, mut files, mut failed) = (0, 0, 0);
        for id in lib.matches_with_audio_shift().map_err(|e| e.to_string())? {
            let Ok(m) = lib.get_match(id) else { continue };
            let paths: Vec<String> = m.recording_path.into_iter().chain(lib.clips(Some(id)).map_err(|e| e.to_string())?.into_iter().map(|c| c.path)).collect();
            let mut ok = true;
            for p in paths.iter().filter(|p| Path::new(p).is_file()) {
                match ffmpeg.undo_old_sync(Path::new(p)) {
                    Ok(true) => files += 1,
                    Ok(false) => {}
                    Err(e) => {
                        ok = false;
                        failed += 1;
                        crate::log(base_dir, &format!("audio sync: could not put {p} back as recorded: {e}"));
                    }
                }
            }
            if ok {
                lib.set_audio_shift(id, 0.0).map_err(|e| e.to_string())?;
                matches += 1;
            }
        }
        if failed == 0 {
            settings.audio_sync_v2 = true;
        }
        lib.save_settings(&settings).map_err(|e| e.to_string())?;
        crate::log(base_dir, &format!("audio sync: old sound moves taken out of {files} files in {matches} matches ({failed} could not be changed); new recordings are not moved"));
        Ok(())
    };
    if let Err(e) = run() {
        crate::log(base_dir, &format!("audio sync: {e}"));
    }
}

#[tauri::command]
pub fn rename_clip(state: State<AppState>, id: i64, title: String) -> Result<(), String> {
    let title = title.trim();
    if title.is_empty() {
        return Err("A clip needs a name.".into());
    }
    lib(&state)?.rename_clip(id, title).map_err(|_| "That clip no longer exists.".to_string())?;
    state.cloud.kick();
    Ok(())
}

#[tauri::command]
pub fn set_favorite(state: State<AppState>, id: i64, favorite: bool) -> Result<(), String> {
    lib(&state)?.set_favorite(id, favorite).map_err(|_| "That clip no longer exists.".to_string())?;
    // A new favorite goes online (and an old one leaves) with the next upload.
    state.cloud.kick();
    Ok(())
}

#[tauri::command]
pub fn delete_clip(state: State<AppState>, id: i64, delete_file: Option<bool>, keep_moments: Option<bool>) -> Result<(), String> {
    let lib = lib(&state)?;
    // A wrong clip of a moment found by sound or picture: the guessed moment goes too.
    if !keep_moments.unwrap_or(false) {
        if let Ok(c) = lib.get_clip(id) {
            if let (Some(mid), true) = (c.match_id, c.source.is_empty()) {
                let _ = lib.delete_guessed_events(mid, c.start, c.end);
            }
        }
    }
    delete_one_clip(&lib, id, delete_file)?;
    state.cloud.kick();
    Ok(())
}

/// Delete several clips and their files (to the Trash when it is on).
/// Pieces of one Insights highlight share a file, so it goes once.
/// Returns how many clips were deleted.
#[tauri::command]
pub fn delete_clips(state: State<AppState>, ids: Vec<i64>) -> Result<usize, String> {
    let lib = lib(&state)?;
    let live = lib.clips(None).map_err(|e| e.to_string())?;
    let mut done = std::collections::HashSet::new();
    let mut deleted = 0;
    let mut first_error = None;
    for id in ids {
        if done.contains(&id) {
            continue;
        }
        let Some(c) = live.iter().find(|c| c.id == id) else { continue };
        let group: Vec<i64> = if c.source.is_empty() {
            vec![c.id]
        } else {
            live.iter().filter(|x| !x.source.is_empty() && x.path == c.path).map(|x| x.id).collect()
        };
        match delete_one_clip(&lib, id, Some(true)) {
            Ok(()) => deleted += group.len(),
            Err(e) => {
                first_error.get_or_insert(e);
            }
        }
        done.extend(group);
    }
    if deleted > 0 {
        state.cloud.kick();
    }
    match first_error {
        Some(e) if deleted == 0 => Err(e),
        _ => Ok(deleted),
    }
}

fn delete_one_clip(lib: &Library, id: i64, delete_file: Option<bool>) -> Result<(), String> {
    let clip = lib.get_clip(id).map_err(|e| e.to_string())?;
    // An Insights clip without delete_file is only removed from the library.
    let deletes_file = clip.source.is_empty() || delete_file == Some(true);
    if deletes_file && trash_days(lib) > 0 {
        return engine::trash::trash_clip(lib, id, now_unix());
    }
    if delete_file == Some(true) {
        return manage::delete_insights_clip_file(lib, id).map(|_| ());
    }
    manage::delete_clip(lib, id)
}

fn trash_days(lib: &Library) -> u32 {
    lib.settings().map(|s| s.trash_days).unwrap_or(0)
}

#[tauri::command]
pub fn delete_recording(state: State<AppState>, match_id: i64, force: Option<bool>) -> Result<(), String> {
    if state.status.lock().unwrap().match_id == Some(match_id) {
        return Err("This match is still being recorded.".into());
    }
    let mut lib = lib(&state)?;
    delete_recording_in(&mut lib, match_id)
}

/// Delete (or move to the Trash) a match's full recording; its clips stay.
fn delete_recording_in(lib: &mut Library, match_id: i64) -> Result<(), String> {
    if trash_days(lib) > 0 {
        return engine::trash::trash_recording(lib, match_id, now_unix());
    }
    let m = lib.get_match(match_id).map_err(|e| e.to_string())?;
    if m.source.starts_with("insights:") {
        // Insights' full recording, deleted at the user's request: its highlight takes over.
        return engine::insights::delete_recording_file(lib, match_id);
    }
    manage::delete_recording(lib, match_id)
}

#[tauri::command]
pub fn delete_match(state: State<AppState>, match_id: i64, delete_files: Option<bool>) -> Result<(), String> {
    if state.status.lock().unwrap().match_id == Some(match_id) {
        return Err("This match is still being recorded.".into());
    }
    let lib = lib(&state)?;
    let m = lib.get_match(match_id).map_err(|e| e.to_string())?;
    let with_files = !m.source.is_empty() && delete_files == Some(true);
    // Removing an Insights match from the library deletes nothing: no trash needed.
    let done = if (m.source.is_empty() || with_files) && trash_days(&lib) > 0 {
        engine::trash::trash_match(&lib, match_id, with_files, now_unix())
    } else if with_files {
        manage::delete_insights_match_files(&lib, match_id)
    } else {
        manage::delete_match(&lib, match_id)
    };
    // The online history drops it too.
    if done.is_ok() {
        state.cloud.kick();
    }
    done
}

/// What is in the Trash, newest first.
#[tauri::command]
pub fn list_trash(state: State<AppState>) -> Result<Vec<library::TrashEntry>, String> {
    lib(&state)?.trash().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn restore_trash(state: State<AppState>, id: i64) -> Result<(), String> {
    if engine::trash::restore(&lib(&state)?, id)? {
        state.send(Command::SyncInsights);
    }
    state.cloud.kick();
    Ok(())
}

/// Delete items from the Trash for good: one, or all with `id` absent.
#[tauri::command]
pub fn purge_trash(state: State<AppState>, id: Option<i64>) -> Result<usize, String> {
    let lib = lib(&state)?;
    let ids: Vec<i64> = match id {
        Some(id) => vec![id],
        None => lib.trash().map_err(|e| e.to_string())?.into_iter().map(|t| t.id).collect(),
    };
    for id in &ids {
        engine::trash::purge(&lib, *id)?;
    }
    Ok(ids.len())
}

#[tauri::command]
pub fn get_settings(state: State<AppState>) -> Result<AppSettings, String> {
    lib(&state)?.settings().map_err(|e| e.to_string())
}

/// Save settings and apply them: the recorder picks them up for the next
/// match, and the mark hotkey is re-registered. Returns a warning to show the
/// user if the hotkey could not be registered.
#[tauri::command]
pub fn save_settings(app: AppHandle, state: State<AppState>, mut settings: AppSettings) -> Result<Option<String>, String> {
    if !(1_000..=100_000).contains(&settings.bitrate_kbps) {
        return Err("Bitrate must be between 1,000 and 100,000 kbps.".into());
    }
    if ![30, 60].contains(&settings.fps) {
        return Err("Frame rate must be 30 or 60.".into());
    }
    let pads = [settings.auto_clips.pad_before, settings.auto_clips.pad_after];
    if pads.iter().any(|p| !p.is_finite() || !(0.0..=120.0).contains(p)) {
        return Err("Clip padding must be between 0 and 120 seconds.".into());
    }
    let h = &settings.hotkeys;
    for key in [&h.mark, &h.show_ranks, &h.replay_fullscreen, &h.replay_close] {
        engine::hotkey::parse(key)?;
    }
    if !h.toggle_page.trim().is_empty() {
        engine::hotkey::parse(&h.toggle_page)?;
    }
    if let Some(key) = settings.duplicate_hotkey() {
        return Err(format!("The hotkey {key} is used for two things. Give each one its own key."));
    }
    if !(0.5..=3.0).contains(&settings.overlay.scale) {
        return Err("Overlay size must be between 50% and 300%.".into());
    }
    if !(engine::replay::MIN_LENGTH_SECS..=engine::replay::MAX_LENGTH_SECS).contains(&settings.replay.length_secs) {
        return Err("Replay length must be between 3 and 30 seconds.".into());
    }
    if settings.heading_font.is_empty() || settings.heading_font.len() > 32 || !settings.heading_font.chars().all(|c| c.is_ascii_alphanumeric()) {
        return Err("Unknown heading font.".into());
    }
    if let Some(dir) = settings.recordings_dir.as_ref().filter(|p| !p.as_os_str().is_empty()) {
        if !dir.is_absolute() {
            return Err("Enter the recordings folder as a full path, e.g. D:\\Riftclip Videos.".into());
        }
        std::fs::create_dir_all(dir).map_err(|e| format!("Could not use {} as the recordings folder: {e}", dir.display()))?;
        let _ = app.asset_protocol_scope().allow_directory(dir, true);
    }
    if !matches!(settings.stats_site.as_str(), "opgg" | "ugg") {
        return Err("Player links open on op.gg or u.gg.".into());
    }
    settings.riot_api_key = settings.riot_api_key.trim().to_string();
    if !settings.riot_api_key.is_empty() && !league::riot::looks_like_key(&settings.riot_api_key) {
        return Err("That does not look like a Riot API key (it starts with RGAPI- and is 42 characters long).".into());
    }
    if !(1..=500).contains(&settings.discord_limit_mb) {
        return Err("The Discord upload limit must be between 1 and 500 MB.".into());
    }
    let a = &settings.audio;
    if [a.game_volume, a.discord_volume, a.mic_volume, a.system_volume].iter().any(|v| *v > 200) {
        return Err("Volumes can be at most 200%.".into());
    }
    if !settings.theme.is_valid() {
        return Err("Colors must be hex codes like #1a2b3c.".into());
    }
    if settings.trash_days > 365 {
        return Err("Keep items in the Trash for at most 365 days.".into());
    }
    if settings.insights.valorant_names.len() > 20 || settings.insights.valorant_names.iter().any(|n| n.len() > 40) {
        return Err("Too many Valorant names, or one is too long.".into());
    }
    if let Some(p) = &settings.insights.db_path {
        if !p.is_file() {
            return Err(format!("Insights' library file was not found at {}.", p.display()));
        }
    }
    let mut seen = std::collections::HashSet::new();
    for g in &settings.custom_games {
        if g.name.trim().is_empty() {
            return Err("Each added game needs a name.".into());
        }
        let p = g.process.trim();
        if !p.to_ascii_lowercase().ends_with(".exe") || p.contains(['\\', '/']) {
            return Err(format!("{}: enter the program's file name ending in .exe, e.g. Game.exe (not a full path).", g.name));
        }
        if let Some(why) = games::reserved_process(p) {
            return Err(format!("{p} cannot be added ({why})."));
        }
        if !seen.insert(p.to_ascii_lowercase()) {
            return Err(format!("{p} is in the list twice."));
        }
    }
    let lib = lib(&state)?;
    // The rank panel's place is set by dragging it in game, and the look
    // with its own switch, not by this page: keep the saved ones.
    if let Ok(saved) = lib.settings() {
        settings.overlay.ranks_pos = saved.overlay.ranks_pos;
        settings.look = saved.look;
    }
    lib.save_settings(&settings).map_err(|e| e.to_string())?;
    state.send(Command::ReloadSettings);
    if let Some(a) = &settings.archive_dir {
        let _ = app.asset_protocol_scope().allow_directory(a, true);
    }
    if let Err(e) = crate::autostart::apply(settings.start_with_windows) {
        crate::log(&state.base_dir, &e);
    }
    // Apply new recording limits now, never touching a match being recorded.
    let recording = state.status.lock().unwrap().match_id;
    match manage::apply_retention(&lib, &settings.retention_policy(), now_unix(), recording) {
        Ok(n) if n > 0 => crate::log(&state.base_dir, &format!("deleted {n} old full recording(s) after a settings change")),
        Err(e) => crate::log(&state.base_dir, &format!("could not delete old recordings: {e}")),
        _ => {}
    }
    Ok(crate::register_hotkeys(&app, &state).err())
}

/// Put the rank panel back where it starts (it is moved by dragging it).
#[tauri::command]
pub fn reset_rank_panel(state: State<AppState>) -> Result<(), String> {
    let lib = lib(&state)?;
    let mut s = lib.settings().map_err(|e| e.to_string())?;
    s.overlay.ranks_pos = library::settings::OverlaySettings::default().ranks_pos;
    lib.save_settings(&s).map_err(|e| e.to_string())?;
    state.send(Command::ReloadSettings);
    Ok(())
}

/// Put League matches saved without an account (the "You" placeholder)
/// under one of my accounts, for good. Returns how many moved.
#[tauri::command]
pub fn assign_account(state: State<AppState>, riot_id: String, match_ids: Vec<i64>) -> Result<usize, String> {
    let riot_id = riot_id.trim();
    if !riot_id.contains('#') || riot_id.len() > 64 {
        return Err("Pick an account with its full Riot ID (Name#TAG).".into());
    }
    let lib = lib(&state)?;
    let mut moved = 0;
    for id in match_ids {
        let m = lib.get_match(id).map_err(|e| e.to_string())?;
        if !(m.game.is_empty() || m.game == "league") {
            continue;
        }
        if lib.set_my_account(id, riot_id).map_err(|e| e.to_string())? {
            moved += 1;
        }
    }
    Ok(moved)
}

/// Set a match's champion and my K/D/A by hand.
#[tauri::command]
pub fn edit_match_stats(state: State<AppState>, match_id: i64, champion: String, kills: i64, deaths: i64, assists: i64) -> Result<(), String> {
    let champion = champion.trim();
    if champion.chars().count() > 40 {
        return Err("A champion's name is at most 40 characters.".into());
    }
    if [kills, deaths, assists].iter().any(|n| !(0..=999).contains(n)) {
        return Err("Kills, deaths and assists are numbers from 0 to 999.".into());
    }
    let mut lib = lib(&state)?;
    lib.get_match(match_id).map_err(|e| e.to_string())?;
    if !champion.is_empty() {
        lib.set_match_champion(match_id, champion).map_err(|e| e.to_string())?;
    }
    let mut players = lib.players(match_id).map_err(|e| e.to_string())?;
    match players.iter_mut().find(|p| p.is_me) {
        Some(me) => {
            (me.kills, me.deaths, me.assists) = (kills, deaths, assists);
            if !champion.is_empty() {
                me.champion = champion.to_string();
            }
        }
        None => players.push(library::PlayerRow { is_me: true, name: "You".into(), champion: champion.to_string(), kills, deaths, assists, ..Default::default() }),
    }
    lib.set_players(match_id, &players).map_err(|e| e.to_string())
}

/// Set the mode of matches by hand (Settings of a match, or the "Mode not
/// known" group). Returns how many changed.
#[tauri::command]
pub fn set_match_mode(state: State<AppState>, match_ids: Vec<i64>, mode: String) -> Result<usize, String> {
    let mode = mode.trim();
    if mode.is_empty() || mode.chars().count() > 60 {
        return Err("Enter a mode of up to 60 characters.".into());
    }
    let lib = lib(&state)?;
    let mut n = 0;
    for id in match_ids {
        lib.set_match_queue(id, mode).map_err(|e| e.to_string())?;
        n += 1;
    }
    Ok(n)
}

/// Set whether I won or lost games by hand ("win", "loss", or "" for not known).
#[tauri::command]
pub fn set_match_result(state: State<AppState>, match_ids: Vec<i64>, result: String) -> Result<usize, String> {
    if !matches!(result.as_str(), "win" | "loss" | "") {
        return Err("A result is a win, a loss or not known.".into());
    }
    let lib = lib(&state)?;
    for id in &match_ids {
        lib.set_match_result(*id, &result).map_err(|e| e.to_string())?;
    }
    Ok(match_ids.len())
}

#[derive(Serialize)]
pub struct ModeFill {
    /// The League client was open to ask.
    client: bool,
    filled: usize,
    remaining: usize,
}

/// Fill in the mode of League matches without one from the League client's
/// match history (as far back as the client keeps it).
#[tauri::command(async)]
pub fn fill_modes(state: State<AppState>) -> Result<ModeFill, String> {
    let mut lib = lib(&state)?;
    let missing = engine::backfill::needing_queue(&lib).map_err(|e| e.to_string())?;
    let mut out = ModeFill { client: false, filled: 0, remaining: missing.len() };
    let Some(oldest) = missing.iter().map(|m| m.started_at).min() else { return Ok(out) };
    let champs = league::ddragon::load(&state.base_dir.join("ddragon")).map(|d| d.champions);
    let (Some(creds), Some(champs)) = (league::process::ProcessWatcher::new().client_credentials(), champs.as_ref()) else { return Ok(out) };
    let client = league::client::LcuClient::new(&creds);
    let Ok(puuid) = client.my_puuid() else { return Ok(out) };
    out.client = true;
    let history = engine::backfill::fetch_history(&client, &puuid, oldest);
    out.filled = engine::backfill::fill_from_history(&mut lib, &history, champs).map_err(|e| e.to_string())?;
    out.remaining = engine::backfill::needing_queue(&lib).map_err(|e| e.to_string())?.len();
    crate::log(&state.base_dir, &format!("modes from match history: {} games read, {} filled in, {} still without a mode", history.len(), out.filled, out.remaining));
    Ok(out)
}

// ---------------------------------------------------------------- Riot API

#[derive(Serialize, Clone)]
struct RiotProgress {
    done: usize,
    total: usize,
    filled: usize,
    /// Waiting for Riot or trying again, in plain words; empty otherwise.
    note: String,
}

#[derive(Serialize, Default)]
pub struct RiotFill {
    /// Matches looked up.
    checked: usize,
    filled: usize,
    /// Still missing something afterwards (no game found at that time).
    remaining: usize,
    stopped: bool,
    /// Accounts Riot has no record of.
    unknown_accounts: Vec<String>,
    /// Matches skipped because they have no account to look up.
    no_account: usize,
    /// Matches skipped because Riot could not be reached for them.
    failed: usize,
    /// Stopped because Riot could not be reached several times in a row.
    connection_lost: bool,
    /// Riot stopped answering at the games of this match (Unix seconds):
    /// the ones before it were not looked up.
    stopped_at: Option<i64>,
}

/// Fill in League matches missing their mode, champion or score from Riot's
/// match history (match-v5, about two years back), with the key in
/// Settings. Each match is looked up by its start time, under its account.
/// One account's games on Riot, newest first, read a page at a time.
struct Walk {
    puuid: String,
    region: String,
    ids: Vec<String>,
    /// Riot has no more.
    end: bool,
    /// Where the last match's games were found.
    at: usize,
}

impl Walk {
    fn id(&mut self, api: &mut league::riot::RiotApi, i: usize) -> Result<Option<String>, league::riot::RiotError> {
        while i >= self.ids.len() && !self.end {
            let page = api.match_ids(&self.puuid, &self.region, self.ids.len(), 100)?;
            self.end = page.len() < 100;
            self.ids.extend(page);
        }
        Ok(self.ids.get(i).cloned())
    }

    fn game(&mut self, api: &mut league::riot::RiotApi, i: usize) -> Result<Option<league::lcu::HistoryGame>, league::riot::RiotError> {
        match self.id(api, i)? {
            Some(id) => api.game(&id, &self.puuid, &self.region),
            None => Ok(None),
        }
    }

    /// When game `i` started; None past the end of the list. A game Riot
    /// has no details for takes the start of the one before it.
    fn created(&mut self, api: &mut league::riot::RiotApi, i: usize) -> Result<Option<i64>, league::riot::RiotError> {
        if self.id(api, i)?.is_none() {
            return Ok(None);
        }
        let mut j = i;
        loop {
            match self.game(api, j)? {
                Some(g) => return Ok(Some(g.created)),
                None if j == 0 => return Ok(Some(i64::MAX)),
                None => j -= 1,
            }
        }
    }
}

/// League matches with a recording and no moments (old recordings): ids.
#[tauri::command(async)]
pub fn scan_candidates(state: State<AppState>) -> Result<Vec<i64>, String> {
    Ok(engine::soundscan::candidates(&lib(&state)?))
}

/// Find moments in old League recordings by their sound (kills, turrets)
/// and picture (deaths), then cut their clips the usual way. `match_ids`
/// none: every match without moments. Reports "scan-progress" (done,
/// total). The sounds are learned from the user's own clips first.
#[tauri::command(async)]
pub fn scan_recordings(app: AppHandle, state: State<AppState>, match_ids: Option<Vec<i64>>, relearn: Option<bool>) -> Result<engine::soundscan::ScanReport, String> {
    let mut lib = lib(&state)?;
    let settings = lib.settings().map_err(|e| e.to_string())?;
    let ffmpeg = Ffmpeg::locate(settings.ffmpeg_path.as_deref());
    if !ffmpeg.is_available() {
        return Err("ffmpeg was not found (see Settings › Hotkey and tools).".into());
    }
    let base_dir = state.base_dir.clone();
    let mut sounds = engine::soundscan::saved_sounds(&base_dir);
    if sounds.is_empty() || relearn.unwrap_or(false) {
        let _ = app.emit("scan-progress", (0usize, 0usize));
        sounds = engine::soundscan::learn(&lib, &ffmpeg, &base_dir)?;
    }
    let recording = state.status.lock().unwrap().match_id;
    let ids: Vec<i64> = match_ids.unwrap_or_else(|| engine::soundscan::candidates(&lib)).into_iter().filter(|id| Some(*id) != recording).collect();
    let mut report = engine::soundscan::ScanReport::default();
    let total = ids.len();
    for (done, id) in ids.into_iter().enumerate() {
        let _ = app.emit("scan-progress", (done, total));
        match engine::soundscan::scan(&mut lib, &ffmpeg, id, &sounds, &mut report) {
            Ok(0) => {}
            Ok(_) => match engine::post::resume(&mut lib, &ffmpeg, id, &settings.video_dir(&base_dir), &settings.auto_clips, now_unix()) {
                Ok(r) => report.clips += r.clips.len(),
                Err(e) => report.warnings.push(e.to_string()),
            },
            Err(e) => report.warnings.push(e),
        }
    }
    let _ = app.emit("scan-progress", (total, total));
    state.cloud.kick();
    Ok(report)
}

/// A whole game's recording, not a highlight or clip video (Insights
/// Capture makes those): only these are cut into clips.
fn full_video(m: &MatchRow) -> bool {
    matches!(m.video_kind.as_str(), "" | "full")
}

/// Clips kept outside the recordings folder's clips folder: count and size,
/// or (with `apply`) move them there. Reports "move-progress" when moving.
#[tauri::command(async)]
pub fn stray_clips(state: State<AppState>, apply: bool) -> Result<manage::StrayClips, String> {
    let lib = lib(&state)?;
    let settings = lib.settings().map_err(|e| e.to_string())?;
    let recording = state.status.lock().unwrap().match_id;
    let report = manage::stray_clips(&lib, &settings.video_dir(&state.base_dir), recording, apply)?;
    if apply {
        crate::log(&state.base_dir, &format!("storage: moved {} clips next to the recordings, {} failed", report.moved, report.failed.len()));
        for f in report.failed.iter().take(20) {
            crate::log(&state.base_dir, &format!("storage: could not move {f}"));
        }
    }
    Ok(report)
}

/// Clips that "Make clips" (0.2.91) cut out of Insights highlight and
/// clip videos: copies of a video already in the list. Ids.
#[tauri::command(async)]
pub fn highlight_copies(state: State<AppState>) -> Result<Vec<i64>, String> {
    let lib = lib(&state)?;
    let ours = state.base_dir.join("clips");
    let kinds: std::collections::HashMap<i64, (String, Option<String>)> = lib.list_matches().map_err(|e| e.to_string())?.into_iter()
        .map(|m| (m.row.id, (m.row.video_kind, m.row.recording_path))).collect();
    Ok(lib.clips(None).map_err(|e| e.to_string())?.into_iter()
        .filter(|c| c.auto && c.source.is_empty() && Path::new(&c.path).starts_with(&ours))
        .filter(|c| c.match_id.and_then(|id| kinds.get(&id)).is_some_and(|(kind, rec)| matches!(kind.as_str(), "highlight" | "clip") && rec.as_deref() != Some(c.path.as_str())))
        .map(|c| c.id).collect())
}

/// Matches with a recording and moments but no clips (older games): ids.
#[tauri::command(async)]
pub fn clipless_matches(state: State<AppState>) -> Result<Vec<i64>, String> {
    let lib = lib(&state)?;
    let recording = state.status.lock().unwrap().match_id;
    let with_clips: std::collections::HashSet<i64> = lib.clips(None).map_err(|e| e.to_string())?.into_iter().filter_map(|c| c.match_id).collect();
    Ok(lib.list_matches().map_err(|e| e.to_string())?.into_iter().map(|m| m.row)
        .filter(|m| Some(m.id) != recording && !with_clips.contains(&m.id) && full_video(m) && m.recording_path.as_deref().is_some_and(|p| std::path::Path::new(p).is_file()))
        .filter(|m| lib.events(m.id).map(|e| e.iter().any(|e| !matches!(e.ty, league::EventType::GameStart | league::EventType::GameEnd))).unwrap_or(false))
        .map(|m| m.id).collect())
}

/// Make the clips of these matches' moments, by the Automatic clips rules
/// (even when automatic clips are switched off: this was asked for). Only
/// clips not made yet are cut. Reports "clips-progress" (done, total).
/// Returns how many clips were made.
#[tauri::command(async)]
pub fn make_clips_from_moments(app: AppHandle, state: State<AppState>, match_ids: Vec<i64>) -> Result<usize, String> {
    let mut lib = lib(&state)?;
    let settings = lib.settings().map_err(|e| e.to_string())?;
    let ffmpeg = Ffmpeg::locate(settings.ffmpeg_path.as_deref());
    if !ffmpeg.is_available() {
        return Err("ffmpeg was not found (see Settings › Hotkey and tools).".into());
    }
    let mut rules = settings.auto_clips.clone();
    rules.enabled = true;
    let recording = state.status.lock().unwrap().match_id;
    let total = match_ids.len();
    let mut made = 0;
    let mut warnings = Vec::new();
    for (done, id) in match_ids.into_iter().enumerate() {
        let _ = app.emit("clips-progress", (done, total));
        if Some(id) == recording || !lib.get_match(id).map(|m| full_video(&m)).unwrap_or(false) {
            continue;
        }
        match engine::post::resume(&mut lib, &ffmpeg, id, &settings.video_dir(&state.base_dir), &rules, now_unix()) {
            Ok(r) => made += r.clips.len(),
            Err(e) => warnings.push(e.to_string()),
        }
    }
    let _ = app.emit("clips-progress", (total, total));
    state.cloud.kick();
    if made == 0 && !warnings.is_empty() {
        return Err(warnings.join("; "));
    }
    Ok(made)
}

/// Remove a moment found by sound or picture that was wrong.
#[tauri::command]
pub fn delete_found_moment(state: State<AppState>, event_id: i64) -> Result<bool, String> {
    lib(&state)?.delete_guessed_event(event_id).map_err(|e| e.to_string())
}

/// Undo "Find moments by sound" for a match: its guessed moments go, with
/// the automatic clips made only from them. Returns (moments, clips) removed.
#[tauri::command]
pub fn undo_found_moments(state: State<AppState>, match_id: i64) -> Result<(usize, usize), String> {
    let lib = lib(&state)?;
    let guessed = |e: &library::EventRow| e.game_event_id.is_none() && (e.detail.ends_with("(found by its sound)") || e.detail.ends_with("(the screen went grey)"));
    let events = lib.events(match_id).map_err(|e| e.to_string())?;
    let found: Vec<f64> = events.iter().filter(|e| guessed(e)).map(|e| e.rec_time).collect();
    let real: Vec<f64> = events.iter().filter(|e| !guessed(e) && !matches!(e.ty, league::EventType::GameStart | league::EventType::GameEnd)).map(|e| e.rec_time).collect();
    let mut clips = 0;
    for c in lib.clips(Some(match_id)).map_err(|e| e.to_string())? {
        let within = |t: &f64| *t >= c.start && *t <= c.end;
        if c.auto && c.source.is_empty() && found.iter().any(within) && !real.iter().any(within) && delete_one_clip(&lib, c.id, Some(true)).is_ok() {
            clips += 1;
        }
    }
    let moments = lib.delete_guessed_events(match_id, f64::MIN, f64::MAX).map_err(|e| e.to_string())?;
    state.cloud.kick();
    Ok((moments, clips))
}

/// Insights > Rank > Refresh: read the rank from the League client now.
#[tauri::command(async)]
pub fn refresh_ranks(state: State<AppState>) -> Result<usize, String> {
    crate::details::refresh_ranks(&state.base_dir)
}

#[tauri::command(async)]
pub fn fill_from_riot(app: AppHandle, state: State<AppState>) -> Result<RiotFill, String> {
    use std::collections::{HashMap, HashSet};
    use std::sync::atomic::Ordering;
    if state.status.lock().unwrap().match_id.is_some() {
        return Err("A match is being recorded. Fill from Riot after the game.".into());
    }
    let mut lib = lib(&state)?;
    let key = lib.settings().map_err(|e| e.to_string())?.riot_api_key;
    if !league::riot::looks_like_key(&key) {
        return Err("Paste your Riot API key in Settings > Riot API first.".into());
    }
    let champs = league::ddragon::load(&state.base_dir.join("ddragon")).map(|d| d.champions).ok_or("Could not get the champion list from Riot's Data Dragon (no internet connection?).")?;
    let summaries = lib.list_matches().map_err(|e| e.to_string())?;
    // The account and region of each match; matches without one use the
    // account and region played most.
    let most = |items: Vec<String>| {
        let mut n: HashMap<String, usize> = HashMap::new();
        for i in items.into_iter().filter(|s| !s.is_empty()) {
            *n.entry(i).or_default() += 1;
        }
        n.into_iter().max_by_key(|(_, c)| *c).map(|(k, _)| k)
    };
    let league = |g: &str| g.is_empty() || g == "league";
    let main_account = most(summaries.iter().filter(|m| league(&m.row.game) && m.account.contains('#')).map(|m| m.account.clone()).collect());
    let main_region = most(summaries.iter().map(|m| m.row.region.clone()).collect()).unwrap_or_else(|| "NA".into());
    let by_id: HashMap<i64, &MatchSummary> = summaries.iter().map(|m| (m.row.id, m)).collect();
    let mut seen = HashSet::new();
    let mut wanted: Vec<library::MatchRow> = engine::backfill::needing_history(&lib).map_err(|e| e.to_string())?;
    wanted.extend(engine::backfill::needing_queue(&lib).map_err(|e| e.to_string())?);
    // Also games missing only their length or the other players (for CS per
    // minute and the people played with), when the champion is known.
    wanted.extend(engine::backfill::needing_details(&lib).map_err(|e| e.to_string())?.into_iter().filter(|m| !m.champion.is_empty()));
    wanted.retain(|m| seen.insert(m.id));
    wanted.sort_by_key(|m| std::cmp::Reverse(m.started_at));

    state.riot_stop.store(false, Ordering::Relaxed);
    let notes = app.clone();
    let counts = std::sync::Arc::new(std::sync::Mutex::new((0usize, 0usize, 0usize)));
    let shared = counts.clone();
    let mut api = league::riot::RiotApi::new(&key).on_wait(move |note| {
        let (done, total, filled) = *shared.lock().unwrap();
        let _ = notes.emit("riot-progress", RiotProgress { done, total, filled, note: note.to_string() });
    });
    let mut puuids: HashMap<String, Option<String>> = HashMap::new();
    let mut walks: HashMap<String, Walk> = HashMap::new();
    let mut out = RiotFill::default();
    let mut batch = Vec::new();
    let total = wanted.len();
    let mut failed_in_a_row = 0;
    let _ = app.emit("riot-progress", RiotProgress { done: 0, total, filled: 0, note: String::new() });
    // Games within this long of a match are read for it (Insights dates its
    // highlights near the end of a game, Riftclip at the start).
    const NEAR: i64 = 2 * 3600;
    // Saved every so many matches: the list fills in while the rest are looked up.
    const BATCH: usize = 10;
    // Names for queues Riftclip has none for: the League client's own (when
    // it is open), else Riot's public list.
    let mut queue_names = league::process::ProcessWatcher::new()
        .client_credentials()
        .and_then(|c| league::client::LcuClient::new(&c).queues().ok())
        .map(|v| league::lcu::parse_queue_names(&v))
        .unwrap_or_default();
    for (id, name) in api.public_queue_names() {
        queue_names.entry(id).or_insert(name);
    }
    let mut unnamed: HashSet<i64> = HashSet::new();
    let mut looked_up: Vec<library::MatchRow> = Vec::new();
    let mut name_queues = |batch: &mut Vec<league::lcu::HistoryGame>| {
        for g in batch.iter_mut() {
            if g.queue.is_empty() {
                match queue_names.get(&g.queue_id) {
                    Some(n) => g.queue = n.clone(),
                    None if league::lcu::queue_name(g.queue_id) == "Other" => {
                        unnamed.insert(g.queue_id);
                    }
                    None => {}
                }
            }
        }
    };
    'matches: for (i, m) in wanted.iter().enumerate() {
        if state.riot_stop.load(Ordering::Relaxed) || state.status.lock().unwrap().match_id.is_some() {
            out.stopped = true;
            break;
        }
        // Riot answers for recent games but can stop answering for older ones:
        // stop there instead of waiting on each of them.
        if api.unreachable() {
            out.connection_lost = true;
            out.stopped = true;
            out.stopped_at = Some(m.started_at);
            crate::log(&state.base_dir, &format!("Riot match history: Riot stopped answering around the games of {} (Unix); stopped there", m.started_at));
            break;
        }
        let summary = by_id.get(&m.id);
        let account = summary.map(|s| s.account.clone()).filter(|a| a.contains('#')).or_else(|| main_account.clone());
        let Some(account) = account else {
            out.no_account += 1;
            continue;
        };
        let region = if m.region.is_empty() { main_region.clone() } else { m.region.clone() };
        if !puuids.contains_key(&account) {
            let id = match api.puuid(&account, &region) {
                Ok(p) => Some(p),
                Err(league::riot::RiotError::NoAccount(_)) => {
                    out.unknown_accounts.push(account.clone());
                    None
                }
                Err(e) => return Err(e.to_string()),
            };
            puuids.insert(account.clone(), id);
        }
        let Some(Some(puuid)) = puuids.get(&account) else { continue };
        let walk = walks.entry(account.clone()).or_insert_with(|| Walk { puuid: puuid.clone(), region: region.clone(), ids: Vec::new(), end: false, at: 0 });
        // Matches go newest first, like Riot's list: skip ahead (in growing
        // steps) past games newer than this match, then read the ones near it.
        let newest = m.started_at + NEAR;
        let mut step = 1;
        loop {
            let here = match walk.created(&mut api, walk.at) {
                Ok(Some(c)) => c,
                Ok(None) => break,
                Err(e) => match e {
                    league::riot::RiotError::Net(e) => {
                        out.failed += 1;
                        failed_in_a_row += 1;
                        crate::log(&state.base_dir, &format!("Riot match history: skipped a game, Riot did not answer: {e}"));
                        if failed_in_a_row >= 5 {
                            out.connection_lost = true;
                            out.stopped_at = Some(m.started_at);
                            out.stopped = true;
                            break 'matches;
                        }
                        walk.at += 1;
                        continue;
                    }
                    e => return Err(e.to_string()),
                },
            };
            failed_in_a_row = 0;
            if here <= newest {
                break;
            }
            if api.unreachable() {
                break;
            }
            let ahead = walk.created(&mut api, walk.at + step).ok().flatten();
            if ahead.is_some_and(|c| c > newest) {
                walk.at += step;
                step = (step * 2).min(64);
            } else {
                walk.at += 1;
                step = 1;
            }
        }
        let mut k = walk.at;
        loop {
            // A game Riot did not answer for is passed over, not the end of the list.
            let c = match walk.created(&mut api, k) {
                Ok(Some(c)) => c,
                Ok(None) => break,
                Err(_) if api.unreachable() => break,
                Err(_) => {
                    k += 1;
                    continue;
                }
            };
            if c < m.started_at - NEAR {
                break;
            }
            if let Ok(Some(g)) = walk.game(&mut api, k) {
                batch.push(g);
            }
            k += 1;
        }
        out.checked += 1;
        looked_up.push(m.clone());
        if (i + 1) % BATCH == 0 && !batch.is_empty() {
            name_queues(&mut batch);
            out.filled += engine::backfill::fill_from_history(&mut lib, &batch, &champs).map_err(|e| e.to_string())?;
            batch.clear();
        }
        *counts.lock().unwrap() = (i + 1, total, out.filled);
        let _ = app.emit("riot-progress", RiotProgress { done: i + 1, total, filled: out.filled, note: String::new() });
    }
    if !batch.is_empty() {
        name_queues(&mut batch);
        out.filled += engine::backfill::fill_from_history(&mut lib, &batch, &champs).map_err(|e| e.to_string())?;
    }
    if !unnamed.is_empty() {
        crate::log(&state.base_dir, &format!("Riot match history: queues with no name anywhere: {unnamed:?}"));
    }
    // Why the ones looked up but not filled in were not: the nearest game
    // Riot gave, for the log (to see what is going on).
    {
        let still: HashSet<i64> = engine::backfill::needing_history(&lib)
            .map_err(|e| e.to_string())?
            .into_iter()
            .chain(engine::backfill::needing_queue(&lib).map_err(|e| e.to_string())?)
            .map(|m| m.id)
            .collect();
        for m in looked_up.iter().filter(|m| still.contains(&m.id)).take(60) {
            let near = api.fetched().min_by_key(|g| {
                let end = g.created + g.duration as i64;
                if m.started_at < g.created { g.created - m.started_at } else { (m.started_at - end).max(0) }
            });
            let what = match near {
                Some(g) => format!(
                    "nearest Riot game started {} min before it, lasted {} min, {} (queue {}), {}",
                    (m.started_at - g.created) / 60,
                    (g.duration / 60.0).round(),
                    champs.get(g.champion_id).unwrap_or("?"),
                    g.queue_id,
                    match g.win { Some(true) => "win", Some(false) => "loss", None => "no result" }
                ),
                None => "no Riot games read near it".into(),
            };
            crate::log(&state.base_dir, &format!("Riot match history: not filled: match {} ({} {}, queue {:?}, result {:?}, {} s video): {what}", m.id, m.started_at, m.champion, m.queue, m.result, m.duration.round()));
        }
    }
    let mut left = engine::backfill::needing_history(&lib).map_err(|e| e.to_string())?;
    left.extend(engine::backfill::needing_queue(&lib).map_err(|e| e.to_string())?);
    out.remaining = left.iter().map(|m| m.id).collect::<HashSet<_>>().len();
    crate::log(&state.base_dir, &format!("Riot match history: {} matches looked up, {} filled in, {} still missing something{}", out.checked, out.filled, out.remaining, if out.stopped { ", stopped early" } else { "" }));
    Ok(out)
}

/// Every rank of mine Riftclip kept (for LP over time), oldest first.
#[tauri::command]
pub fn rank_history(state: State<AppState>) -> Result<Vec<library::RankSnapshot>, String> {
    lib(&state)?.rank_history().map_err(|e| e.to_string())
}

/// The people I played on a team with most often.
#[tauri::command]
pub fn teammates(state: State<AppState>) -> Result<Vec<library::Teammate>, String> {
    lib(&state)?.teammates(12).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn stop_riot(state: State<AppState>) {
    state.riot_stop.store(true, std::sync::atomic::Ordering::Relaxed);
}

// ---------------------------------------------------------------- Discord

#[derive(Serialize)]
pub struct DiscordCopy {
    /// The file put on the clipboard.
    path: String,
    bytes: u64,
    /// It was made smaller to fit Discord's limit.
    shrunk: bool,
    limit_mb: u32,
}

/// Put a clip on the clipboard as a file, ready to paste into Discord.
/// A piece of a longer file (an Insights highlight) is cut out first, and a
/// clip over the upload limit (Settings) is made smaller with ffmpeg.
#[tauri::command(async)]
pub fn copy_clip_for_discord(state: State<AppState>, id: i64) -> Result<DiscordCopy, String> {
    let (clip, settings) = {
        let lib = lib(&state)?;
        (lib.get_clip(id).map_err(|e| e.to_string())?, lib.settings().map_err(|e| e.to_string())?)
    };
    let src = Path::new(&clip.path);
    if !src.is_file() {
        return Err("The clip's file is missing.".into());
    }
    let limit_mb = settings.discord_limit_mb.clamp(1, 500);
    // Leave room for the container and Discord's own counting.
    let limit = u64::from(limit_mb) * 1_000_000 * 95 / 100;
    let length = (clip.end - clip.start).max(0.5);
    let ffmpeg = Ffmpeg::locate(settings.ffmpeg_path.as_deref());
    let dir = state.base_dir.join("discord");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    // Only the newest copies are kept.
    if let Ok(entries) = std::fs::read_dir(&dir) {
        let mut files: Vec<_> = entries.flatten().filter_map(|e| Some((e.metadata().ok()?.modified().ok()?, e.path()))).collect();
        files.sort();
        for (_, p) in files.iter().rev().skip(5) {
            let _ = std::fs::remove_file(p);
        }
    }
    let out = dir.join(format!("clip-{id}.mp4"));
    let size = |p: &Path| std::fs::metadata(p).map(|m| m.len()).unwrap_or(0);
    let mut path = src.to_path_buf();
    let mut shrunk = false;
    if let Some(offset) = clip.file_offset {
        // A piece of a highlight: just this piece, as it is.
        ffmpeg.cut(src, offset, offset + length, &out).map_err(|e| format!("Could not cut the clip out: {e}"))?;
        path = out.clone();
    }
    if size(&path) > limit {
        if !ffmpeg.is_available() {
            return Err(format!("The clip is over {limit_mb} MB and ffmpeg was not found to make it smaller."));
        }
        let start = clip.file_offset.unwrap_or(0.0);
        let whole = if clip.file_offset.is_some() { length } else { library::ffmpeg::mp4_duration(src).unwrap_or(length) };
        let total_kbps = (limit as f64 * 8.0 / 1000.0 / whole.max(1.0)) as u32;
        let video_kbps = total_kbps.saturating_sub(110).max(150);
        let height = if video_kbps >= 2500 { 1080 } else if video_kbps >= 1200 { 720 } else { 480 };
        let tmp = dir.join(format!("clip-{id}-small.mp4"));
        ffmpeg.shrink(src, start, whole, &tmp, video_kbps, height).map_err(|e| format!("Could not make the clip smaller: {e}"))?;
        let _ = std::fs::remove_file(&out);
        std::fs::rename(&tmp, &out).map_err(|e| e.to_string())?;
        path = out.clone();
        shrunk = true;
    }
    copy_file_to_clipboard(&path)?;
    Ok(DiscordCopy { path: path.to_string_lossy().into_owned(), bytes: size(&path), shrunk, limit_mb })
}

#[cfg(windows)]
fn copy_file_to_clipboard(path: &Path) -> Result<(), String> {
    let _open = clipboard_win::Clipboard::new_attempts(10).map_err(|e| format!("Could not open the clipboard: {e}"))?;
    clipboard_win::empty().map_err(|e| e.to_string())?;
    clipboard_win::raw::set_file_list(&[path.to_string_lossy()]).map_err(|e| format!("Could not copy the file: {e}"))
}

#[cfg(not(windows))]
fn copy_file_to_clipboard(_path: &Path) -> Result<(), String> {
    Err("Copying files works on Windows only.".into())
}

// ---------------------------------------------------------------- storage

#[derive(Serialize, Default, Clone)]
pub struct Space {
    bytes: u64,
    files: u64,
}

impl Space {
    fn add(&mut self, bytes: u64) {
        self.bytes += bytes;
        self.files += 1;
    }
}

#[derive(Serialize, Default, Clone)]
pub struct SpaceRow {
    key: String,
    recordings: Space,
    clips: Space,
}

/// One owner's files: Riftclips' own, or Insights Capture's.
#[derive(Serialize, Default)]
pub struct StoragePart {
    recordings: Space,
    clips: Space,
    by_game: Vec<SpaceRow>,
    by_month: Vec<SpaceRow>,
}

#[derive(Serialize)]
pub struct StorageReport {
    /// Riftclips' own files and Insights Capture's, apart (the fields
    /// below are both together).
    riftclips: StoragePart,
    insights: StoragePart,
    recordings: Space,
    clips: Space,
    trash: Space,
    by_game: Vec<SpaceRow>,
    by_month: Vec<SpaceRow>,
    /// Free space on the drive of the recordings folder, when known.
    free_bytes: Option<u64>,
    folder: String,
}

/// How much space the library takes: full recordings, clips and the Trash,
/// by game and by month. Each file counts once.
#[tauri::command(async)]
pub fn storage_report(state: State<AppState>) -> Result<StorageReport, String> {
    use std::collections::{BTreeMap, HashMap, HashSet};
    let lib = lib(&state)?;
    let settings = lib.settings().map_err(|e| e.to_string())?;
    let matches = lib.list_matches().map_err(|e| e.to_string())?;
    let clips = lib.clips(None).map_err(|e| e.to_string())?;
    let trash = lib.trash().map_err(|e| e.to_string())?;
    let size = |p: &str| std::fs::metadata(p).ok().filter(|m| m.is_file()).map(|m| m.len());
    let month = |t: i64| {
        let days = t.div_euclid(86_400);
        // Civil date from days since 1970 (Howard Hinnant's method).
        let z = days + 719_468;
        let era = z.div_euclid(146_097);
        let doe = z - era * 146_097;
        let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
        let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
        let mp = (5 * doy + 2) / 153;
        let m = if mp < 10 { mp + 3 } else { mp - 9 };
        let y = yoe + era * 400 + i64::from(m <= 2);
        format!("{y:04}-{m:02}")
    };
    let game_name = |g: &str| match g {
        "" | "league" => "League of Legends".to_string(),
        "r6" => "Rainbow Six Siege".into(),
        "valorant" => "Valorant".into(),
        "cs2" => "Counter-Strike 2".into(),
        "deadlock" => "Deadlock".into(),
        other => other.to_string(),
    };
    let mut seen = HashSet::new();
    // Per owner (0 Riftclips, 1 Insights): recordings, clips, by game, by month.
    type Parts = [(Space, Space, BTreeMap<String, SpaceRow>, BTreeMap<String, SpaceRow>); 2];
    let mut parts: Parts = Default::default();
    let mut insights_match: HashSet<i64> = HashSet::new();
    let (mut recordings, mut all_clips) = (Space::default(), Space::default());
    let mut by_game: BTreeMap<String, SpaceRow> = BTreeMap::new();
    let mut by_month: BTreeMap<String, SpaceRow> = BTreeMap::new();
    let mut match_info: HashMap<i64, (String, i64)> = HashMap::new();
    for m in &matches {
        let r = &m.row;
        match_info.insert(r.id, (game_name(&r.game), r.started_at));
        let owner = usize::from(!r.source.is_empty());
        if owner == 1 {
            insights_match.insert(r.id);
        }
        let Some(p) = r.recording_path.as_deref() else { continue };
        if !seen.insert(p.to_string()) {
            continue;
        }
        let Some(b) = size(p) else { continue };
        recordings.add(b);
        by_game.entry(game_name(&r.game)).or_default().recordings.add(b);
        by_month.entry(month(r.started_at)).or_default().recordings.add(b);
        let part = &mut parts[owner];
        part.0.add(b);
        part.2.entry(game_name(&r.game)).or_default().recordings.add(b);
        part.3.entry(month(r.started_at)).or_default().recordings.add(b);
    }
    for c in &clips {
        if !seen.insert(c.path.clone()) {
            continue;
        }
        let Some(b) = size(&c.path) else { continue };
        all_clips.add(b);
        let (game, when) = c.match_id.and_then(|id| match_info.get(&id).cloned()).unwrap_or_else(|| ("Not linked to a match".into(), c.created_at));
        // A piece of an Insights video is Insights' file; a clip Riftclips
        // cut is its own, whichever video it came from.
        let owner = usize::from(!c.source.is_empty() && c.match_id.is_none_or(|id| insights_match.contains(&id)));
        let part = &mut parts[owner];
        part.1.add(b);
        part.2.entry(game.clone()).or_default().clips.add(b);
        part.3.entry(month(when)).or_default().clips.add(b);
        by_game.entry(game).or_default().clips.add(b);
        by_month.entry(month(when)).or_default().clips.add(b);
    }
    let mut in_trash = Space::default();
    for t in &trash {
        for f in &t.files {
            if seen.insert(f.clone()) {
                if let Some(b) = size(f) {
                    in_trash.add(b);
                }
            }
        }
    }
    let rows = |m: BTreeMap<String, SpaceRow>| m.into_iter().map(|(key, mut r)| { r.key = key; r }).collect::<Vec<_>>();
    let mut by_game = rows(by_game);
    by_game.sort_by_key(|r| std::cmp::Reverse(r.recordings.bytes + r.clips.bytes));
    let mut by_month = rows(by_month);
    by_month.reverse();
    let [ours, theirs] = parts.map(|(recordings, clips, games, months)| {
        let mut by_game = rows(games);
        by_game.sort_by_key(|r| std::cmp::Reverse(r.recordings.bytes + r.clips.bytes));
        let mut by_month = rows(months);
        by_month.reverse();
        StoragePart { recordings, clips, by_game, by_month }
    });
    let folder = settings.video_dir(&state.base_dir);
    Ok(StorageReport {
        riftclips: ours,
        insights: theirs,
        recordings,
        clips: all_clips,
        trash: in_trash,
        by_game,
        by_month,
        free_bytes: free_space(&folder),
        folder: folder.to_string_lossy().into_owned(),
    })
}

#[cfg(windows)]
fn free_space(dir: &Path) -> Option<u64> {
    use std::os::windows::ffi::OsStrExt;
    use windows::core::PCWSTR;
    use windows::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
    let mut dir = dir.to_path_buf();
    while !dir.exists() {
        dir = dir.parent()?.to_path_buf();
    }
    let wide: Vec<u16> = dir.as_os_str().encode_wide().chain(Some(0)).collect();
    let mut free = 0u64;
    unsafe { GetDiskFreeSpaceExW(PCWSTR(wide.as_ptr()), Some(&mut free), None, None).ok()? };
    Some(free)
}

#[cfg(not(windows))]
fn free_space(_dir: &Path) -> Option<u64> {
    None
}

#[derive(Serialize)]
pub struct OldRecordings {
    count: usize,
    bytes: u64,
    deleted: usize,
}

/// Full recordings of matches older than `days`: how many and how much space
/// (with `apply` false), or delete them (to the Trash when it is on). Their
/// clips and the matches stay. Insights highlights standing in for a deleted
/// recording are left alone.
#[tauri::command(async)]
pub fn old_recordings(state: State<AppState>, days: u32, apply: bool) -> Result<OldRecordings, String> {
    let recording = state.status.lock().unwrap().match_id;
    let mut lib = lib(&state)?;
    let cutoff = now_unix() - i64::from(days) * 86_400;
    let full = |p: &str| {
        let name = Path::new(p).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        !name.starts_with("Highlight - ") && !name.starts_with("Clip - ")
    };
    let old: Vec<(i64, u64)> = lib
        .list_matches()
        .map_err(|e| e.to_string())?
        .into_iter()
        .map(|m| m.row)
        .filter(|r| r.started_at < cutoff && Some(r.id) != recording)
        .filter_map(|r| {
            let p = r.recording_path?;
            let bytes = std::fs::metadata(&p).ok().filter(|m| m.is_file())?.len();
            (r.source.is_empty() || full(&p)).then_some((r.id, bytes))
        })
        .collect();
    let mut deleted = 0;
    if apply {
        for (id, _) in &old {
            match delete_recording_in(&mut lib, *id) {
                Ok(()) => deleted += 1,
                Err(e) => crate::log(&state.base_dir, &format!("cleanup: could not delete the recording of match {id}: {e}")),
            }
        }
    }
    Ok(OldRecordings { count: old.len(), bytes: old.iter().map(|(_, b)| b).sum(), deleted })
}

/// Open windows that could be added as games (for Settings > Other games).
#[tauri::command]
pub fn game_windows() -> Vec<recorder::WindowInfo> {
    recorder::list_windows().into_iter().filter(|w| games::reserved_process(&w.process).is_none()).collect()
}

/// What the app is doing right now, for the window's status line.
#[tauri::command]
pub fn get_status(state: State<AppState>) -> crate::StatusInfo {
    state.status.lock().unwrap().clone()
}

#[derive(Serialize)]
pub struct AppInfo {
    data_folder: String,
    ffmpeg_found: bool,
    /// This build's version, e.g. 0.2.3.
    version: String,
}

#[tauri::command]
pub fn app_info(app: AppHandle, state: State<AppState>) -> AppInfo {
    let ffmpeg_path = lib(&state).ok().and_then(|l| l.settings().ok()).and_then(|s| s.ffmpeg_path);
    AppInfo {
        data_folder: state.base_dir.to_string_lossy().into_owned(),
        ffmpeg_found: Ffmpeg::locate(ffmpeg_path.as_deref()).is_available(),
        version: app.package_info().version.to_string(),
    }
}

/// Open a file or folder with its default program.
pub fn reveal(path: &Path) {
    #[cfg(windows)]
    let _ = std::process::Command::new("explorer").arg(path).spawn();
    #[cfg(not(windows))]
    let _ = std::process::Command::new("xdg-open").arg(path).spawn();
}

/// A path the library may open: inside Riftclip's folders (data,
/// recordings, archive), or a recording or clip in the library (such as an
/// Insights Capture video).
fn inside_data_folder(state: &AppState, path: &str) -> Result<std::path::PathBuf, String> {
    let target = Path::new(path).canonicalize().map_err(|_| "That file no longer exists.".to_string())?;
    let lib = lib(state)?;
    let settings = lib.settings().map_err(|e| e.to_string())?;
    let folders = [Some(state.base_dir.clone()), settings.recordings_dir.clone(), settings.archive_dir.clone()];
    if folders.iter().flatten().filter_map(|f| f.canonicalize().ok()).any(|f| target.starts_with(&f)) {
        return Ok(target);
    }
    let same = |p: &str| Path::new(p).canonicalize().is_ok_and(|c| c == target);
    let known = lib.list_matches().map_err(|e| e.to_string())?.iter().any(|m| m.row.recording_path.as_deref().is_some_and(same))
        || lib.clips(None).map_err(|e| e.to_string())?.iter().any(|c| same(&c.path));
    if !known {
        return Err("That file is outside the Riftclip folder.".into());
    }
    Ok(target)
}

/// Open a recording or clip in the default player. Only paths inside the
/// data folder are accepted.
#[tauri::command]
pub fn open_path(state: State<AppState>, path: String) -> Result<(), String> {
    reveal(&inside_data_folder(&state, &path)?);
    Ok(())
}

/// Show a file in File Explorer with it selected.
#[tauri::command]
pub fn show_in_folder(state: State<AppState>, path: String) -> Result<(), String> {
    let target = inside_data_folder(&state, &path)?;
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // Explorer wants a plain path, not the \\?\ form canonicalize returns,
        // and only the path quoted: `/select,"C:\a b\c.mp4"`. Quoting the whole
        // argument (as `arg` does when there is a space, e.g. in
        // "Insights Capture") makes it open Documents instead.
        let full = target.to_string_lossy();
        let plain = match full.strip_prefix(r"\\?\UNC\") {
            Some(rest) => format!(r"\\{rest}"),
            None => full.trim_start_matches(r"\\?\").to_string(),
        };
        let _ = std::process::Command::new("explorer").raw_arg(format!("/select,\"{plain}\"")).spawn();
    }
    #[cfg(not(windows))]
    reveal(target.parent().unwrap_or(&target));
    Ok(())
}

#[tauri::command]
pub fn open_data_folder(state: State<AppState>) {
    reveal(&state.base_dir);
}

/// Open the folder new recordings go to.
#[tauri::command]
pub fn open_recordings_folder(state: State<AppState>) {
    let dir = lib(&state).ok().and_then(|l| l.settings().ok()).map(|s| s.video_dir(&state.base_dir)).unwrap_or_else(|| state.base_dir.clone());
    let _ = std::fs::create_dir_all(&dir);
    reveal(&dir);
}

/// The replay page asks for its replay when it loads, in case the request
/// to play arrived before it was listening.
#[tauri::command]
pub fn replay_pending(state: State<AppState>) -> Option<crate::replay_window::Play> {
    state.replay.lock().unwrap().pending.clone()
}

/// The replay page finished playing: close the window.
#[tauri::command]
pub fn replay_finished(app: AppHandle) {
    crate::replay_window::hide(&app);
}

/// The replay page reports what it is doing, for the log.
#[tauri::command]
pub fn replay_log(state: State<AppState>, message: String) {
    let message: String = message.chars().take(300).collect();
    crate::log(&state.base_dir, &format!("replay page: {message}"));
}

/// op.gg links for a match's players (in the order `match_details` lists
/// them) and multi-search links for each team.
#[derive(Serialize)]
pub struct OpggLinks {
    players: Vec<Option<String>>,
    allies: Option<String>,
    enemies: Option<String>,
}

fn links_for(lib: &Library, match_id: i64) -> Result<OpggLinks, String> {
    let m = lib.get_match(match_id).map_err(|e| e.to_string())?;
    let players = lib.players(match_id).map_err(|e| e.to_string())?;
    let my_team = players.iter().find(|p| p.is_me).map(|p| p.team.clone()).unwrap_or_default();
    let team_ids = |mine: bool| -> Vec<&str> {
        players.iter().filter(|p| (p.team == my_team) == mine).map(|p| p.riot_id.as_str()).collect()
    };
    Ok(OpggLinks {
        players: players.iter().map(|p| league::opgg::profile_url(&m.region, &p.riot_id)).collect(),
        allies: league::opgg::multisearch_url(&m.region, &team_ids(true)),
        enemies: league::opgg::multisearch_url(&m.region, &team_ids(false)),
    })
}

#[tauri::command]
pub fn opgg_links(state: State<AppState>, match_id: i64) -> Result<OpggLinks, String> {
    links_for(&lib(&state)?, match_id)
}

/// Sites the window may open links to.
const LINK_SITES: [&str; 12] = [
    "https://developer.riotgames.com/",
    "https://mobalytics.gg/",
    "https://www.op.gg/",
    "https://op.gg/",
    "https://u.gg/",
    "https://www.onetricks.gg/",
    "https://summonerselect.com/",
    "https://lolalytics.com/",
    "https://coachless.gg/",
    "https://www.mobafire.com/",
    "https://www.leagueofgraphs.com/",
    "https://porofessor.gg/",
];

/// Open a link in the default browser. Only links to the sites above are accepted.
#[tauri::command]
pub fn open_opgg(url: String) -> Result<(), String> {
    if !LINK_SITES.iter().any(|site| url.starts_with(site)) || url.chars().any(|c| c.is_whitespace() || c == '"') {
        return Err("Only links to League stats and guide sites can be opened.".into());
    }
    open_url(&url);
    Ok(())
}

fn open_url(url: &str) {
    #[cfg(windows)]
    let _ = std::process::Command::new("rundll32").args(["url.dll,FileProtocolHandler", url]).spawn();
    #[cfg(not(windows))]
    let _ = std::process::Command::new("xdg-open").arg(url).spawn();
}

/// Open a player's profile on the site chosen in Settings (op.gg or u.gg).
/// `riot_id` is "Name#TAG"; `region` the match's client region.
#[tauri::command]
pub fn open_profile(state: State<AppState>, region: String, riot_id: String) -> Result<(), String> {
    let site = lib(&state)?.settings().map_err(|e| e.to_string())?.stats_site;
    let url = if site == "ugg" { league::opgg::ugg_profile_url(&region, &riot_id) } else { league::opgg::profile_url(&region, &riot_id) };
    let url = url.ok_or("This player's full Riot ID (Name#TAG) is not known, so there is no profile to open.")?;
    open_url(&url);
    Ok(())
}

/// Tray menu: the enemy team of the current match (or the latest one) on op.gg.
pub fn open_enemies_on_opgg(app: &AppHandle) {
    let state = app.state::<AppState>();
    let Ok(lib) = lib(&state) else { return };
    let current = state.status.lock().unwrap().match_id;
    let match_id = current.or_else(|| lib.list_matches().ok().and_then(|m| m.first().map(|m| m.row.id)));
    match match_id.map(|id| links_for(&lib, id)) {
        Some(Ok(OpggLinks { enemies: Some(url), .. })) => {
            crate::log(&state.base_dir, &format!("opening op.gg: {url}"));
            open_url(&url);
        }
        _ => crate::log(&state.base_dir, "op.gg: no enemy players with a Riot ID in the current or latest match"),
    }
}

/// Full screen for the library window (the large player view).
#[tauri::command]
pub fn set_fullscreen(app: AppHandle, fullscreen: bool) -> Result<(), String> {
    let window = app.get_webview_window("library").ok_or("The library window is not open.")?;
    window.set_fullscreen(fullscreen).map_err(|e| e.to_string())
}

/// Performance numbers for a match and the matches before it.
#[tauri::command]
pub fn match_stats(state: State<AppState>, match_id: i64) -> Result<library::stats::StatsReport, String> {
    library::stats::report(&lib(&state)?, match_id, 20).map_err(|e| e.to_string())
}

/// My lane lead in a match against my champion's par (Summoner Select).
#[derive(Serialize)]
pub struct MatchPar {
    /// Why there is nothing to show, in plain words (empty when there is).
    reason: String,
    champion: String,
    role: String,
    patch: String,
    /// Games the champion's par is based on.
    games: u64,
    first_minute: f64,
    /// Per minute from `first_minute`: par, where its games usually stand,
    /// and the range half of them stand in.
    par: Vec<f64>,
    /// How much a lead is worth (log-odds per million gold), per minute.
    worth: Vec<f64>,
    usual: Vec<f64>,
    low: Vec<f64>,
    high: Vec<f64>,
    /// (minute, my lane lead) through the game.
    lane: Vec<(f64, i64)>,
    /// My standing at 10, 15 and 20 minutes, where the game got that far.
    points: Vec<ParPoint>,
    source: String,
}

#[derive(Serialize)]
pub struct ParPoint {
    minute: f64,
    lead: i64,
    par: i64,
    win_pct: f64,
}

#[tauri::command(async)]
pub fn match_par(state: State<AppState>, match_id: i64) -> Result<MatchPar, String> {
    const ROLES: [&str; 5] = ["Top", "Jungle", "Mid", "Bot", "Support"];
    let lib = lib(&state)?;
    let mut out = MatchPar {
        reason: String::new(), champion: String::new(), role: String::new(), patch: String::new(), games: 0, first_minute: 5.0,
        par: vec![], worth: vec![], usual: vec![], low: vec![], high: vec![], lane: vec![], points: vec![], source: league::par::SOURCE_URL.into(),
    };
    let me = lib.players(match_id).map_err(|e| e.to_string())?.into_iter().find(|p| p.is_me);
    let Some(me) = me.filter(|p| !p.champion.is_empty()) else {
        out.reason = "Par needs your champion and role, which this match does not have.".into();
        return Ok(out);
    };
    out.champion = me.champion.clone();
    let Some(role) = league::par::role_index(&me.position) else {
        out.reason = "Par is for games with lanes (Summoner's Rift); this match has no role for you.".into();
        return Ok(out);
    };
    out.role = ROLES[role].into();
    let lane: Vec<(f64, i64)> = lib.lane_samples(match_id).map_err(|e| e.to_string())?.into_iter().map(|(t, d)| (t / 60.0, d)).collect();
    if lane.is_empty() {
        out.reason = "Your lane gold lead is recorded for matches played from this version on.".into();
        return Ok(out);
    }
    let Some(table) = league::par::load(&state.base_dir.join("par")) else {
        out.reason = "Par data could not be downloaded from Summoner Select (no connection?).".into();
        return Ok(out);
    };
    let champs = league::ddragon::load(&state.base_dir.join("ddragon")).map(|d| d.champions);
    let dd = champs.as_ref().and_then(|c| c.dd_for_name(&me.champion).map(str::to_string)).unwrap_or_else(|| me.champion.replace([' ', '\'', '.'], ""));
    let Some(entry) = table.get(&dd, role) else {
        out.reason = format!("Summoner Select has no par for {} in {} (too few games).", me.champion, out.role);
        return Ok(out);
    };
    out.patch = table.patch.clone();
    out.games = entry.games;
    out.first_minute = table.first_minute;
    out.par = entry.par.clone();
    out.worth = entry.worth.clone();
    out.usual = entry.usual.clone();
    out.low = entry.low.clone();
    out.high = entry.high.clone();
    for minute in [10.0, 15.0, 20.0] {
        // The sample nearest that minute, if the game got there.
        let Some(&(t, lead)) = lane.iter().min_by(|a, b| (a.0 - minute).abs().total_cmp(&(b.0 - minute).abs())) else { continue };
        if (t - minute).abs() > 0.75 {
            continue;
        }
        out.points.push(ParPoint {
            minute,
            lead,
            par: entry.par_at(table.first_minute, minute).round() as i64,
            win_pct: (entry.win_chance(table.first_minute, minute, lead as f64) * 1000.0).round() / 10.0,
        });
    }
    out.lane = lane;
    Ok(out)
}

/// Local image files for champion portraits, by champion name. Missing ones
/// are downloaded once and cached in the data folder; names without an icon
/// are left out.
#[tauri::command(async)]
pub fn champion_icons(state: State<AppState>, names: Vec<String>) -> std::collections::HashMap<String, String> {
    let cache = state.base_dir.join("ddragon");
    let mut out = std::collections::HashMap::new();
    for name in names.into_iter().take(64) {
        if out.contains_key(&name) || name.trim().is_empty() {
            continue;
        }
        if let Some(path) = league::ddragon::champion_icon(&cache, &name) {
            out.insert(name, path.to_string_lossy().into_owned());
        }
    }
    out
}

/// Valorant agents' portraits: display name -> cached image file. The list
/// and images come from valorant-api.com (a public asset site; nothing on
/// the game or its client is touched), kept under `valorant/` and the list
/// refreshed every few days for new agents.
#[tauri::command(async)]
pub fn valorant_agent_icons(state: State<AppState>) -> std::collections::HashMap<String, String> {
    use std::time::{Duration, SystemTime};
    let dir = state.base_dir.join("valorant");
    let list = dir.join("agents.json");
    let fresh = std::fs::metadata(&list).and_then(|m| m.modified()).ok().and_then(|t| SystemTime::now().duration_since(t).ok()).is_some_and(|age| age < Duration::from_secs(3 * 86_400));
    let client = reqwest::blocking::Client::builder().timeout(Duration::from_secs(15)).build().ok();
    if !fresh {
        if let Some(text) = client
            .as_ref()
            .and_then(|c| c.get("https://valorant-api.com/v1/agents?isPlayableCharacter=true").send().ok())
            .filter(|r| r.status().is_success())
            .and_then(|r| r.text().ok())
            .filter(|t| serde_json::from_str::<serde_json::Value>(t).is_ok())
        {
            let _ = std::fs::create_dir_all(&dir);
            let _ = std::fs::write(&list, text);
        }
    }
    let mut out = std::collections::HashMap::new();
    let Ok(text) = std::fs::read_to_string(&list) else { return out };
    let Ok(json) = serde_json::from_str::<serde_json::Value>(&text) else { return out };
    for agent in json["data"].as_array().into_iter().flatten() {
        let (Some(name), Some(uuid), Some(url)) = (agent["displayName"].as_str(), agent["uuid"].as_str(), agent["displayIcon"].as_str()) else { continue };
        if !url.starts_with("https://media.valorant-api.com/") || !uuid.chars().all(|c| c.is_ascii_hexdigit() || c == '-') {
            continue;
        }
        let path = dir.join(format!("{uuid}.png"));
        if !path.is_file() {
            let Some(bytes) = client.as_ref().and_then(|c| c.get(url).send().ok()).filter(|r| r.status().is_success()).and_then(|r| r.bytes().ok()) else { continue };
            let tmp = path.with_extension("part");
            if std::fs::write(&tmp, &bytes).is_err() || std::fs::rename(&tmp, &path).is_err() {
                continue;
            }
        }
        out.insert(name.to_string(), path.to_string_lossy().into_owned());
    }
    out
}

/// Every League champion's name (for picking a match's champion by hand).
#[tauri::command(async)]
pub fn champion_names(state: State<AppState>) -> Vec<String> {
    league::ddragon::cached_champion_names(&state.base_dir.join("ddragon"))
}

/// Set what a match is listed under (its champion, agent, operator or game)
/// when Riftclip got it wrong or did not know. Also my row in its players.
#[tauri::command]
pub fn set_match_title(state: State<AppState>, match_id: i64, title: String) -> Result<(), String> {
    let title = title.trim();
    if title.chars().count() > 60 {
        return Err("That name is too long.".into());
    }
    let mut lib = lib(&state)?;
    lib.set_match_champion(match_id, title).map_err(|e| e.to_string())?;
    let mut players = lib.players(match_id).map_err(|e| e.to_string())?;
    if let Some(me) = players.iter_mut().find(|p| p.is_me) {
        me.champion = title.to_string();
        lib.set_players(match_id, &players).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Speakers/headsets and microphones Windows has, for Settings > Audio.
#[derive(serde::Serialize)]
pub struct AudioDevices {
    outputs: Vec<recorder::AudioDevice>,
    inputs: Vec<recorder::AudioDevice>,
}

#[tauri::command(async)]
pub fn audio_devices() -> AudioDevices {
    let (outputs, inputs) = recorder::audio_devices();
    AudioDevices { outputs, inputs }
}

/// Look for a newer release now. Returns its version, if there is one.
#[tauri::command(async)]
pub async fn check_updates(app: AppHandle) -> Result<Option<String>, String> {
    crate::updates::check(&app).await
}

/// Install the newest release and restart.
#[tauri::command(async)]
pub async fn install_update(app: AppHandle) -> Result<(), String> {
    crate::updates::install(&app).await
}

/// Say what a match's video is: "full", "highlight" or "clip".
#[tauri::command]
pub fn set_video_kind(state: State<AppState>, match_id: i64, kind: String) -> Result<(), String> {
    if !matches!(kind.as_str(), "full" | "highlight" | "clip") {
        return Err("Unknown kind of video.".into());
    }
    lib(&state)?.set_video_kind(match_id, &kind).map_err(|e| e.to_string())
}

/// Set my K/D/A in a match by hand.
#[tauri::command]
pub fn set_match_kda(state: State<AppState>, match_id: i64, kills: i64, deaths: i64, assists: i64) -> Result<(), String> {
    if [kills, deaths, assists].iter().any(|n| !(0..=999).contains(n)) {
        return Err("Kills, deaths and assists must be between 0 and 999.".into());
    }
    lib(&state)?.set_my_kda(match_id, kills, deaths, assists).map_err(|e| e.to_string())
}

/// Portraits of Baron, the dragons and the other big monsters as local image
/// files, by name; downloaded once. Those that can't be had are left out.
#[tauri::command(async)]
pub fn monster_icons(state: State<AppState>, names: Vec<String>) -> std::collections::HashMap<String, String> {
    let dir = state.base_dir.join("ddragon").join("monsters");
    names.into_iter().take(16).filter_map(|n| league::ddragon::monster_icon(&dir, &n).map(|p| (n, p.to_string_lossy().into_owned()))).collect()
}

/// A champion's splash art as a local image file, or nothing when it can't
/// be had; downloaded once and cached in the data folder.
#[tauri::command(async)]
pub fn champion_art(state: State<AppState>, name: String) -> Option<String> {
    league::ddragon::champion_art(&state.base_dir.join("ddragon"), &name).map(|p| p.to_string_lossy().into_owned())
}

/// My notes on a champion's matchups, by opponent.
#[tauri::command]
pub fn matchup_notes(state: State<AppState>, champion: String) -> Result<std::collections::BTreeMap<String, String>, String> {
    lib(&state)?.matchup_notes(&champion).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn set_matchup_note(state: State<AppState>, champion: String, opponent: String, note: String) -> Result<(), String> {
    lib(&state)?.set_matchup_note(&champion, &opponent, &note).map_err(|e| e.to_string())
}

/// Summoner profile icon image files by icon id, for the ids that have one;
/// downloaded once and cached in the data folder.
#[tauri::command(async)]
pub fn profile_icons(state: State<AppState>, ids: Vec<u32>) -> std::collections::HashMap<u32, String> {
    let cache = state.base_dir.join("ddragon");
    ids.into_iter()
        .filter(|&i| i > 0)
        .take(16)
        .filter_map(|i| league::ddragon::profile_icon(&cache, i).map(|p| (i, p.to_string_lossy().into_owned())))
        .collect()
}

/// Ranked emblem image files by tier (as given), for the tiers that have one.
#[tauri::command]
pub fn rank_icons(state: State<AppState>, tiers: Vec<String>) -> std::collections::HashMap<String, String> {
    let dir = state.base_dir.join("ranks");
    tiers
        .into_iter()
        .take(16)
        .filter_map(|t| league::ddragon::rank_emblem(&dir, &t).map(|p| (t, p.to_string_lossy().into_owned())))
        .collect()
}

/// The current champ select, or nothing when not in one.
#[tauri::command]
pub fn get_champ_select(state: State<AppState>) -> Option<engine::champselect::ChampSelectView> {
    state.champ_select.lock().unwrap().clone()
}

/// Switch the library window between its looks (new, linen, classic)
/// (Settings > Appearance). The window reloads in the other look.
#[tauri::command]
pub fn set_look(app: AppHandle, state: State<AppState>, look: String) -> Result<(), String> {
    if !crate::ENABLED_LOOKS.contains(&look.as_str()) {
        return Err("That look isn't available.".into());
    }
    {
        let lib = lib(&state)?;
        let mut s = lib.settings().map_err(|e| e.to_string())?;
        s.look = look.clone();
        lib.save_settings(&s).map_err(|e| e.to_string())?;
    }
    // Come back to Settings after the switch.
    *state.start_tab.lock().unwrap() = Some("settings".into());
    if let Some(w) = app.get_webview_window("library") {
        let classic = look == "classic";
        let mut url = w.url().map_err(|e| e.to_string())?;
        url.set_path(crate::look_page(&look));
        // The classic look uses Windows' own title bar; the new one draws its own.
        let _ = w.set_decorations(classic);
        w.navigate(url).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// The tab the window was opened for (champ select), once.
#[tauri::command]
pub fn take_start_tab(state: State<AppState>) -> Option<String> {
    state.start_tab.lock().unwrap().take()
}

// ---------------------------------------------------------------- Outplayed import

#[derive(Serialize)]
pub struct ImportSummary {
    archive: String,
    /// Whether Outplayed's records were found (else only folders were searched).
    records: bool,
    games: usize,
    clips: usize,
    gigabytes: f64,
    /// Drives the clips are on, e.g. ["C:", "D:"].
    drives: Vec<String>,
    /// Unix times of the first and last game.
    first: Option<i64>,
    last: Option<i64>,
    /// Files that looked like clips but could not be read (left in place).
    skipped: usize,
    /// Clips in Outplayed's records that were found nowhere.
    missing: usize,
    /// Clips imported earlier, to gather into the archive.
    relocate: usize,
    relocate_gigabytes: f64,
}

/// Where imported clips go: the archive folder setting, or the data folder's clips folder.
pub fn archive_dir(base: &Path, settings: &AppSettings) -> std::path::PathBuf {
    settings.archive_dir.clone().filter(|p| !p.as_os_str().is_empty()).unwrap_or_else(|| base.join("clips"))
}

/// Plan an import: every League clip in Outplayed's records, wherever it is,
/// plus clips in Outplayed's folder (and `folder`, if given) the records miss,
/// all going to the archive folder (`archive` sets it). Remembers the plan.
#[tauri::command(async)]
pub fn outplayed_scan(app: AppHandle, state: State<AppState>, folder: Option<String>, archive: Option<String>) -> Result<ImportSummary, String> {
    let clean = |s: Option<String>| s.map(|f| f.trim().trim_matches('"').to_string()).filter(|f| !f.is_empty()).map(std::path::PathBuf::from);
    let lib = lib(&state)?;
    let mut settings = lib.settings().map_err(|e| e.to_string())?;
    if let Some(a) = clean(archive) {
        if !a.is_absolute() {
            return Err("Enter the archive folder as a full path, e.g. E:\\RiftclipArchive.".into());
        }
        if settings.archive_dir.as_ref() != Some(&a) {
            settings.archive_dir = Some(a);
            lib.save_settings(&settings).map_err(|e| e.to_string())?;
        }
    }
    let archive = archive_dir(&state.base_dir, &settings);
    std::fs::create_dir_all(&archive).map_err(|e| format!("could not use {} as the archive folder: {e}", archive.display()))?;
    let _ = app.asset_protocol_scope().allow_directory(&archive, true);

    let mut folders: Vec<std::path::PathBuf> = engine::import::default_folder().into_iter().filter(|f| f.is_dir()).collect();
    if let Some(f) = clean(folder) {
        if !f.is_dir() {
            return Err(format!("{} was not found.", f.display()));
        }
        folders.push(f);
    }
    let meta = engine::outplayed::load();
    let plan = engine::import::plan_all(&lib, &meta, &folders, &archive).map_err(|e| e.to_string())?;
    let summary = ImportSummary {
        archive: archive.display().to_string(),
        records: !meta.is_empty(),
        games: plan.games.len(),
        clips: plan.clip_count(),
        gigabytes: plan.bytes() as f64 / 1e9,
        drives: plan.drives(),
        first: plan.games.first().map(|g| g.start),
        last: plan.games.last().map(|g| g.start),
        skipped: plan.skipped,
        missing: plan.missing,
        relocate: plan.relocate.len(),
        relocate_gigabytes: plan.relocate_bytes() as f64 / 1e9,
    };
    *state.import_plan.lock().unwrap() = Some(plan);
    Ok(summary)
}

#[derive(Serialize, Clone)]
struct ImportProgress {
    stage: &'static str,
    done: usize,
    total: usize,
    game_start: i64,
}

#[derive(Serialize)]
pub struct ImportResult {
    matches: usize,
    clips: usize,
    failed: Vec<String>,
}

/// Carry out the plan from `outplayed_scan`, reporting "import-progress".
#[tauri::command(async)]
pub fn outplayed_import(app: AppHandle, state: State<AppState>) -> Result<ImportResult, String> {
    let plan = state.import_plan.lock().unwrap().take().ok_or("Look for clips first.")?;
    let mut lib = lib(&state)?;
    let ffmpeg = Ffmpeg::locate(lib.settings().map_err(|e| e.to_string())?.ffmpeg_path.as_deref());
    let mut last = 0usize;
    let archive = archive_dir(&state.base_dir, &lib.settings().map_err(|e| e.to_string())?);
    let report = engine::import::run(&mut lib, &ffmpeg, &archive, &plan, now_unix(), &mut |p| {
        // A stage change, every 1% or so, and the end.
        let step = (p.total / 100).max(5);
        if p.done == p.total || p.done >= last + step || p.done < last || p.done == 0 {
            last = p.done;
            let _ = app.emit("import-progress", ImportProgress { stage: p.stage, done: p.done, total: p.total, game_start: p.game_start });
        }
    })
    .map_err(|e| e.to_string())?;
    crate::log(&state.base_dir, &format!("imported from Outplayed into {}: {} matches, {} clips, {} not moved", archive.display(), report.matches, report.clips, report.failed.len()));
    for f in report.failed.iter().take(20) {
        crate::log(&state.base_dir, &format!("not imported: {f}"));
    }
    state.cloud.kick();
    Ok(ImportResult { matches: report.matches, clips: report.clips, failed: report.failed.into_iter().take(5).collect() })
}

#[derive(Serialize)]
pub struct FillResult {
    /// Filled in from Outplayed's own records, and moments added.
    from_outplayed: usize,
    moments: usize,
    /// Whether the League client was there to read match history from.
    client: bool,
    filled: usize,
    /// Matches still without a champion.
    remaining: usize,
    /// Games read from the match history, and the oldest one's time.
    history: usize,
    oldest: Option<i64>,
}

/// Fill in imported Outplayed matches: first from Outplayed's own records
/// (champion, K/D/A and the moments in each clip), then, for any
/// still without a champion, from the League client's match history if the
/// client is open.
#[tauri::command(async)]
pub fn fill_champions(state: State<AppState>) -> Result<FillResult, String> {
    let mut lib = lib(&state)?;
    let champs = league::ddragon::load(&state.base_dir.join("ddragon")).map(|d| d.champions);
    let name_of = |dd: &str| champs.as_ref().and_then(|c| c.name_for_dd_id(dd)).map(str::to_string);

    let backups = engine::outplayed::backup_files();
    let meta = engine::outplayed::load();
    let applied = engine::outplayed::apply(&mut lib, &meta, &name_of).map_err(|e| e.to_string())?;
    state.cloud.kick();
    crate::log(&state.base_dir, &format!(
        "Outplayed records ({}): {} sessions, {} clips known; {} matches filled in, {} moments added",
        engine::outplayed::describe(&backups), meta.sessions.len(), meta.clips.len(), applied.matches, applied.moments
    ));

    let missing: Vec<i64> = engine::backfill::needing_history(&lib).map_err(|e| e.to_string())?.into_iter().map(|m| m.started_at).collect();
    let mut result = FillResult { from_outplayed: applied.matches, moments: applied.moments, client: false, filled: 0, remaining: missing.len(), history: 0, oldest: None };
    let Some(&oldest_needed) = missing.iter().min() else { return Ok(result) };
    let (Some(creds), Some(champs)) = (league::process::ProcessWatcher::new().client_credentials(), champs.as_ref()) else { return Ok(result) };
    let client = league::client::LcuClient::new(&creds);
    let Ok(puuid) = client.my_puuid() else { return Ok(result) };
    result.client = true;
    let history = engine::backfill::fetch_history(&client, &puuid, oldest_needed);
    result.filled = engine::backfill::fill_from_history(&mut lib, &history, champs).map_err(|e| e.to_string())?;
    result.remaining = engine::backfill::needing_history(&lib).map_err(|e| e.to_string())?.len();
    result.history = history.len();
    result.oldest = history.iter().map(|g| g.created).min();
    crate::log(&state.base_dir, &format!("match history: {} games read (oldest {:?}), {} matches filled in, {} still without a champion", result.history, result.oldest, result.filled, result.remaining));
    Ok(result)
}

#[derive(Serialize)]
pub struct DetectResult {
    filled: usize,
    needed: usize,
    stopped: bool,
    /// Why it stopped by itself (a game started), if it did.
    reason: Option<String>,
}

/// Recognise the champion of imported matches that still have none from the
/// ability icons in their clips, reporting "detect-progress". Matches are
/// saved as they are recognised; `stop_detect` ends it early.
#[tauri::command(async)]
pub fn detect_champions(app: AppHandle, state: State<AppState>) -> Result<DetectResult, String> {
    use std::sync::atomic::Ordering;
    let in_game = || state.status.lock().unwrap().match_id.is_some();
    if in_game() {
        return Err("A match is being recorded. Recognise champions after the game.".into());
    }
    let mut lib = lib(&state)?;
    let ffmpeg = Ffmpeg::locate(lib.settings().map_err(|e| e.to_string())?.ffmpeg_path.as_deref());
    if !ffmpeg.is_available() {
        return Err("ffmpeg was not found (see Settings › App).".into());
    }
    let _ = app.emit("detect-progress", ImportProgress { stage: "Getting the ability icons", done: 0, total: 1, game_start: 0 });
    let icons = league::ddragon::ability_icons(&state.base_dir.join("ddragon")).ok_or("Could not get the ability icons from Riot's Data Dragon (no internet connection?).")?;
    let m = engine::champdetect::matcher(&icons);
    // Places found by earlier versions could be in the scenery: start afresh.
    let _ = std::fs::remove_file(state.base_dir.join("champion-layouts.json"));
    let layouts_file = state.base_dir.join("champion-layouts-2.json");
    let mut layouts = engine::champdetect::Layouts::load(&layouts_file);
    state.detect_stop.store(false, Ordering::Relaxed);
    let mut last = (0usize, "");
    let mut game_started = false;
    let report = engine::champdetect::run(&mut lib, &ffmpeg, &m, &mut layouts, &layouts_file, &state.detect_stop, &mut |p| {
        // It uses every core, so give way to a game.
        if in_game() {
            game_started = true;
            state.detect_stop.store(true, Ordering::Relaxed);
        }
        let step = (p.total / 200).max(1);
        if p.stage != last.1 || p.done == p.total || p.done >= last.0 + step || p.done < last.0 {
            last = (p.done, p.stage);
            let _ = app.emit("detect-progress", ImportProgress { stage: p.stage, done: p.done, total: p.total, game_start: p.game_start });
        }
    })
    .map_err(|e| e.to_string())?;
    crate::log(&state.base_dir, &format!(
        "recognised champions from video: {} of {} matches filled in, {} ability bar layouts known ({} new){}",
        report.filled, report.needed, layouts.count(), report.layouts_found, if report.stopped { ", stopped early" } else { "" }
    ));
    for note in &report.notes {
        crate::log(&state.base_dir, &format!("  {note}"));
    }
    state.cloud.kick();
    Ok(DetectResult {
        filled: report.filled,
        needed: report.needed,
        stopped: report.stopped,
        reason: game_started.then(|| "A game started.".to_string()),
    })
}

#[tauri::command]
pub fn stop_detect(state: State<AppState>) {
    state.detect_stop.store(true, std::sync::atomic::Ordering::Relaxed);
}

// ---- online match history

#[derive(Serialize)]
pub struct CloudInfo {
    signed_in: bool,
    email: String,
    /// Matches uploaded so far.
    uploaded: usize,
    #[serde(flatten)]
    status: crate::cloud_sync::CloudStatus,
}

#[tauri::command]
pub fn cloud_status(state: State<AppState>) -> Result<CloudInfo, String> {
    let lib = lib(&state)?;
    let session = cloud::load_session(&lib);
    let mut status = state.cloud.status.lock().unwrap().clone();
    if let Ok(clips) = lib.cloud_clips() {
        status.clips_online = clips.len();
        status.clips_bytes = clips.values().map(|c| c.2).sum();
    }
    Ok(CloudInfo {
        signed_in: session.is_some(),
        email: session.map(|s| s.email).unwrap_or_default(),
        uploaded: lib.cloud_synced().map(|m| m.len()).unwrap_or(0),
        status,
    })
}

/// Email a sign-in code. Stores the project URL and key in the settings.
#[tauri::command(async)]
pub fn cloud_send_code(state: State<AppState>, url: String, anon_key: String, email: String) -> Result<(), String> {
    let config = cloud::Config::new(&url, &anon_key).map_err(|e| e.to_string())?;
    let lib = lib(&state)?;
    let mut settings = lib.settings().map_err(|e| e.to_string())?;
    settings.cloud.url = config.url.clone();
    settings.cloud.anon_key = config.anon_key.clone();
    lib.save_settings(&settings).map_err(|e| e.to_string())?;
    cloud::Client::new(config).and_then(|c| c.send_code(&email)).map_err(|e| e.to_string())
}

/// Sign in with email and password (set on the website), then upload the
/// library. Stores the project URL and key in the settings.
#[tauri::command(async)]
pub fn cloud_sign_in(state: State<AppState>, url: String, anon_key: String, email: String, password: String) -> Result<(), String> {
    let config = cloud::Config::new(&url, &anon_key).map_err(|e| e.to_string())?;
    let lib = lib(&state)?;
    let mut settings = lib.settings().map_err(|e| e.to_string())?;
    settings.cloud.url = config.url.clone();
    settings.cloud.anon_key = config.anon_key.clone();
    lib.save_settings(&settings).map_err(|e| e.to_string())?;
    let session = cloud::Client::new(config).and_then(|c| c.sign_in_password(&email, &password)).map_err(|e| e.to_string())?;
    signed_in(&state, &lib, session)
}

fn signed_in(state: &AppState, lib: &Library, session: cloud::Session) -> Result<(), String> {
    // Another account (or project) holds none of what was uploaded before.
    if cloud::load_session(lib).is_none_or(|old| old.user_id != session.user_id) {
        lib.clear_cloud_synced().map_err(|e| e.to_string())?;
    }
    cloud::save_session(lib, &session).map_err(|e| e.to_string())?;
    crate::log(&state.base_dir, "online history: signed in");
    state.cloud.upload(false);
    Ok(())
}

/// Sign in with the emailed code, then upload the library.
#[tauri::command(async)]
pub fn cloud_verify(state: State<AppState>, email: String, code: String) -> Result<(), String> {
    let lib = lib(&state)?;
    let settings = lib.settings().map_err(|e| e.to_string())?;
    let client = cloud::Config::new(&settings.cloud.url, &settings.cloud.anon_key).and_then(cloud::Client::new).map_err(|e| e.to_string())?;
    let session = client.verify(&email, &code).map_err(|e| e.to_string())?;
    signed_in(&state, &lib, session)
}

/// Upload changes now, or every match again with `full`.
#[tauri::command]
pub fn cloud_upload(state: State<AppState>, full: bool) {
    state.cloud.upload(full);
}

#[tauri::command]
pub fn cloud_stop(state: State<AppState>) {
    state.cloud.stop.store(true, std::sync::atomic::Ordering::Relaxed);
}

/// Sign out here. What was uploaded stays online.
#[tauri::command]
pub fn cloud_sign_out(state: State<AppState>) -> Result<(), String> {
    state.cloud.stop.store(true, std::sync::atomic::Ordering::Relaxed);
    cloud::sign_out(&lib(&state)?).map_err(|e| e.to_string())?;
    crate::log(&state.base_dir, "online history: signed out");
    Ok(())
}

/// Every match with the facts the analytics page works from.
#[tauri::command(async)]
pub fn insight_matches(state: State<AppState>) -> Result<Vec<library::analytics::InsightMatch>, String> {
    library::analytics::all(&lib(&state)?).map_err(|e| e.to_string())
}

/// Cut every clip again from its match's recording, where that is still kept,
/// so its sound is in step with the picture (older cuts could be up to a
/// second apart). Reports progress as "recut-progress".
#[tauri::command(async)]
/// With `match_id` only that match's clips, with `clip_id` only that clip,
/// with `clip_ids` only those clips.
pub fn recut_clips(app: AppHandle, state: State<AppState>, match_id: Option<i64>, clip_id: Option<i64>, clip_ids: Option<Vec<i64>>) -> Result<manage::RecutReport, String> {
    let lib = lib(&state)?;
    let settings = lib.settings().map_err(|e| e.to_string())?;
    let ffmpeg = Ffmpeg::locate(settings.ffmpeg_path.as_deref());
    if !ffmpeg.is_available() {
        return Err("ffmpeg was not found (see Settings › App).".into());
    }
    let recording = state.status.lock().unwrap().match_id;
    // Cut from recordings without drift: fix it first where an old recording
    // has it (its clips are cut again just after, so only the recording).
    let chosen: Option<std::collections::HashSet<i64>> = clip_ids.map(|v| v.into_iter().collect());
    let pick = |c: &library::ClipRow| match (clip_id, match_id, &chosen) {
        (Some(id), _, _) => c.id == id,
        (None, Some(m), _) => c.match_id == Some(m),
        (None, None, Some(ids)) => ids.contains(&c.id),
        (None, None, None) => true,
    };
    let with_clips: std::collections::HashSet<i64> = lib.clips(None).map_err(|e| e.to_string())?.into_iter().filter(|c| c.source.is_empty() && pick(c)).filter_map(|c| c.match_id).collect();
    for id in with_clips {
        if Some(id) == recording {
            continue;
        }
        let Ok(m) = lib.get_match(id) else { continue };
        // Recorded with timed frames: nothing to fix (and its lengths differ
        // only because the picture ends first, or after an Audio sync).
        if lib.timed_frames(id).unwrap_or(false) || lib.drift_scale(id).unwrap_or(1.0) != 1.0 {
            continue;
        }
        let Some(file) = m.recording_path.filter(|p| m.source.is_empty() && Path::new(p).is_file() && !p.ends_with(".rec.mp4")) else { continue };
        if let Some((picture, sound)) = library::ffmpeg::track_durations(Path::new(&file)) {
            let sound = sound + lib.audio_shift(id).unwrap_or(0.0) / 1000.0;
            if picture > 0.0 && (sound - picture).abs() >= 0.3 {
                let _ = ffmpeg.undo_old_sync(Path::new(&file));
                match ffmpeg.fix_drift(Path::new(&file), sound / picture, 0.0) {
                    Ok(()) => {
                        let _ = lib.set_drift_scale(id, sound / picture);
                        crate::log(&state.base_dir, &format!("drift: match {id}: picture stretched by {:.5} before cutting its clips again", sound / picture))
                    }
                    Err(e) => crate::log(&state.base_dir, &format!("drift: match {id}: could not fix before cutting its clips again: {e}")),
                }
            }
        }
    }
    let report = manage::recut_some(&lib, &ffmpeg, recording, &settings.audio, &pick, &mut |done, total| {
        let _ = app.emit("recut-progress", (done, total));
    })?;
    state.cloud.kick();
    crate::log(&state.base_dir, &format!("clips cut again: {} done, {} without a recording, {} failed", report.recut, report.no_recording, report.failed.len()));
    for f in report.failed.iter().take(20) {
        crate::log(&state.base_dir, &format!("  not cut again: {f}"));
    }
    Ok(report)
}
