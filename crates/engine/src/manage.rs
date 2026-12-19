//! Library actions started by the user: cutting a clip by hand and deleting
//! clips, recordings and matches together with their files.

use crate::naming::{clips_dir, path_string, slug, timestamp};
use library::{AudioSettings, ClipRow, Ffmpeg, Library, NewClip};
use std::path::Path;

/// Shortest clip that can be saved, in seconds.
pub const MIN_CLIP_SECS: f64 = 1.0;

/// Put `tmp` in place of `path`. Windows refuses while the file is open,
/// and a player that has just let go of it can hold it a moment longer, so
/// this tries for up to about three seconds.
fn replace_file(tmp: &Path, path: &Path) -> Result<(), String> {
    let mut last = None;
    for attempt in 0..15 {
        match std::fs::rename(tmp, path) {
            Ok(()) => return Ok(()),
            Err(e) => last = Some(e),
        }
        if attempt < 14 {
            std::thread::sleep(std::time::Duration::from_millis(200));
        }
    }
    Err(format!("could not replace the file (is it playing?): {}", last.map(|e| e.to_string()).unwrap_or_default()))
}

/// One change to clip files at a time: two at once on the same clip would
/// race for its file.
static CLIP_FILES: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// The start of the error for a file whose folder can't be reached. The
/// library window recognises it and offers to remove the entry anyway.
pub const FOLDER_GONE: &str = "Its folder can't be reached";

// A missing file in a reachable directory is already gone. A missing
// directory might be an unplugged archive drive, so keep its database row,
// unless `force` (the user chose to remove the entry anyway).
fn remove(path: &str, force: bool) -> Result<(), String> {
    match std::fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound
            && (force || Path::new(path).parent().is_some_and(Path::is_dir)) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            let folder = Path::new(path).parent().map(|p| p.display().to_string()).unwrap_or_default();
            Err(format!("{FOLDER_GONE} ({folder}). If it is on a drive that is unplugged, plug it in and try again."))
        }
        Err(e) => Err(format!("Could not delete {path}. Close any player using the file, check the drive and retry. {e}")),
    }
}

/// Cut `[start, end]` seconds out of a match's recording and add it to the
/// library. The range is clamped to the recording.
#[allow(clippy::too_many_arguments)] // one call site; a request struct would only rename the arguments
pub fn create_clip(
    lib: &Library,
    ffmpeg: &Ffmpeg,
    base_dir: &Path,
    match_id: i64,
    start: f64,
    end: f64,
    title: &str,
    audio: &str,
    volumes: &AudioSettings,
    now_unix: i64,
) -> Result<ClipRow, String> {
    let m = lib.get_match(match_id).map_err(|_| "That match no longer exists.".to_string())?;
    let recording = m.recording_path.filter(|p| Path::new(p).is_file()).ok_or("This match has no recording to cut from.")?;

    let too_short = || format!("A clip must be at least {MIN_CLIP_SECS:.0} second long.");
    if !(start.is_finite() && end.is_finite()) {
        return Err(too_short());
    }
    let start = start.max(0.0);
    let end = if m.duration > 0.0 { end.min(m.duration) } else { end };
    if end - start < MIN_CLIP_SECS {
        return Err(too_short());
    }

    let title = if title.trim().is_empty() { "Clip" } else { title.trim() };
    let stem = Path::new(&recording).file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_else(|| "match".into());
    let dir = clips_dir(base_dir, &stem);
    std::fs::create_dir_all(&dir).map_err(|e| format!("Could not create the clips folder: {e}"))?;

    // Unique file name even when two clips are saved in the same second.
    let base = format!("{}_{}", timestamp(now_unix), slug(title));
    let mut name = base.clone();
    let mut n = 2;
    while dir.join(format!("{name}.mp4")).exists() {
        name = format!("{base}-{n}");
        n += 1;
    }
    let clip = dir.join(format!("{name}.mp4"));
    // The clip really starts on the keyframe at or before `start`.
    let mix = library::audiomix::plan(&m.audio_tracks, audio, volumes);
    let keep = library::audiomix::source_indexes(&m.audio_tracks);
    let start = ffmpeg
        .cut_with_audio(Path::new(&recording), start, end, &clip, mix.as_deref(), &keep)
        .map_err(|e| format!("Could not cut the clip: {e}"))?;
    let thumb = dir.join(format!("{name}.jpg"));
    let thumb_ok = ffmpeg.thumbnail(&clip, (end - start) * 0.5, &thumb).is_ok();

    let id = lib
        .insert_clip(&NewClip {
            match_id: Some(match_id),
            start,
            end,
            path: path_string(&clip),
            thumbnail_path: thumb_ok.then(|| path_string(&thumb)),
            title: title.to_string(),
            auto: false,
            created_at: now_unix,
        })
        .map_err(|e| e.to_string())?;
    if m.audio_tracks.len() > 1 {
        if !audio.is_empty() {
            lib.set_clip_audio(id, audio).map_err(|e| e.to_string())?;
        }
        let tracks = library::audiomix::tracks_after(&m.audio_tracks, audio, mix.is_some());
        lib.set_clip_audio_tracks(id, &tracks).map_err(|e| e.to_string())?;
    }
    lib.get_clip(id).map_err(|e| e.to_string())
}

/// Give a clip another sound (an `audiomix` preset): made again from the
/// source tracks the clip carries, or else cut again from its match's full
/// recording. Replaces its file.
pub fn set_clip_audio(lib: &Library, ffmpeg: &Ffmpeg, clip_id: i64, audio: &str, volumes: &AudioSettings) -> Result<ClipRow, String> {
    let _one_at_a_time = CLIP_FILES.lock().unwrap_or_else(|e| e.into_inner());
    let c = lib.get_clip(clip_id).map_err(|_| "That clip no longer exists.".to_string())?;
    if library::audiomix::sources(&c.audio_tracks).len() > 1 {
        let path = Path::new(&c.path);
        let Some(mix) = library::audiomix::plan(&c.audio_tracks, audio, volumes) else {
            lib.set_clip_audio(clip_id, audio).map_err(|e| e.to_string())?;
            return lib.get_clip(clip_id).map_err(|e| e.to_string());
        };
        let keep = library::audiomix::source_indexes(&c.audio_tracks);
        let tmp = path.with_extension("audio.mp4");
        let result = ffmpeg.remix(path, &tmp, &mix, &keep).map_err(|e| e.to_string()).and_then(|_| {
            replace_file(&tmp, path)
        });
        if let Err(e) = result {
            let _ = std::fs::remove_file(&tmp);
            return Err(format!("Could not change the sound: {e}"));
        }
        let tracks = library::audiomix::tracks_after(&c.audio_tracks, audio, true);
        lib.set_clip_audio_tracks(clip_id, &tracks).map_err(|e| e.to_string())?;
        lib.set_clip_audio(clip_id, audio).map_err(|e| e.to_string())?;
        return lib.get_clip(clip_id).map_err(|e| e.to_string());
    }
    let m = c.match_id.and_then(|id| lib.get_match(id).ok()).ok_or("This clip belongs to no match.")?;
    let recording = m
        .recording_path
        .clone()
        .filter(|p| Path::new(p).is_file() && !p.ends_with(".rec.mp4"))
        .ok_or("The full recording of this match is no longer kept, so its sound can't be changed.")?;
    if m.audio_tracks.len() < 2 {
        return Err("This match was recorded with one sound only.".into());
    }
    let path = Path::new(&c.path);
    let tmp = path.with_extension("audio.mp4");
    let mix = library::audiomix::plan(&m.audio_tracks, audio, volumes);
    let keep = library::audiomix::source_indexes(&m.audio_tracks);
    let result = ffmpeg.cut_with_audio(Path::new(&recording), c.start, c.end, &tmp, mix.as_deref(), &keep).map_err(|e| e.to_string()).and_then(|_| {
        replace_file(&tmp, path)
    });
    if let Err(e) = result {
        let _ = std::fs::remove_file(&tmp);
        return Err(format!("Could not change the sound: {e}"));
    }
    lib.set_clip_audio(clip_id, audio).map_err(|e| e.to_string())?;
    lib.set_clip_audio_tracks(clip_id, &library::audiomix::tracks_after(&m.audio_tracks, audio, mix.is_some())).map_err(|e| e.to_string())?;
    lib.get_clip(clip_id).map_err(|e| e.to_string())
}

/// Remove a clip from the library and delete its files. A clip from another
/// app (Insights) only leaves the library: its file is that app's.
pub fn delete_clip(lib: &Library, clip_id: i64) -> Result<(), String> {
    delete_clip_with(lib, clip_id, false)
}

/// [`delete_clip`]; with `force`, also when its folder can't be reached
/// (the entry goes, whatever file there may be stays).
pub fn delete_clip_with(lib: &Library, clip_id: i64, force: bool) -> Result<(), String> {
    let _guard = CLIP_FILES.lock().unwrap_or_else(|e| e.into_inner());
    let clip = lib.get_clip(clip_id).map_err(|_| "That clip no longer exists.".to_string())?;
    if !clip.source.is_empty() {
        // Another app's video (Insights): leaves the library only.
        lib.delete_clip(clip_id).map_err(|e| e.to_string())?;
        let _ = lib.ignore_source(&clip.source);
        return Ok(());
    }
    remove(&clip.path, force)?;
    if let Some(t) = &clip.thumbnail_path {
        remove(t, force)?;
    }
    lib.delete_clip(clip_id).map_err(|e| e.to_string())?;
    Ok(())
}

/// Delete an Insights clip's file from disk, at the user's request. A
/// highlight is one file holding several clips: all of them go. Returns how
/// many clips were removed.
pub fn delete_insights_clip_file(lib: &Library, clip_id: i64) -> Result<usize, String> {
    let clip = lib.get_clip(clip_id).map_err(|_| "That clip no longer exists.".to_string())?;
    if clip.source.is_empty() {
        delete_clip(lib, clip_id)?;
        return Ok(1);
    }
    if Path::new(&clip.path).is_file() {
        std::fs::remove_file(&clip.path).map_err(|e| format!("Could not delete {}: {e}", clip.path))?;
    }
    let same: Vec<ClipRow> = lib.clips(None).map_err(|e| e.to_string())?.into_iter().filter(|c| c.path == clip.path && !c.source.is_empty()).collect();
    for c in &same {
        let _ = lib.delete_clip(c.id);
        let _ = lib.ignore_source(&c.source);
    }
    Ok(same.len())
}

/// Delete an Insights match and its files from disk (its video and the
/// highlights and clips Insights made from it), at the user's request.
/// Clips cut in Riftclip are kept, like for Riftclip's own matches.
pub fn delete_insights_match_files(lib: &Library, match_id: i64) -> Result<(), String> {
    let m = lib.get_match(match_id).map_err(|_| "That match no longer exists.".to_string())?;
    if m.source.is_empty() {
        return delete_match(lib, match_id);
    }
    let mut files: Vec<String> = m.recording_path.iter().cloned().collect();
    files.extend(lib.clips(Some(match_id)).map_err(|e| e.to_string())?.into_iter().filter(|c| !c.source.is_empty()).map(|c| c.path));
    files.sort();
    files.dedup();
    for f in &files {
        if Path::new(f).is_file() {
            std::fs::remove_file(f).map_err(|e| format!("Could not delete {f}: {e}"))?;
        }
    }
    delete_match(lib, match_id)
}

/// Delete a match's full recording to free space. The match, its timeline and
/// its clips stay.
pub fn delete_recording(lib: &Library, match_id: i64) -> Result<(), String> {
    delete_recording_with(lib, match_id, false)
}

/// [`delete_recording`]; with `force`, also when its folder can't be reached.
pub fn delete_recording_with(lib: &Library, match_id: i64, force: bool) -> Result<(), String> {
    let m = lib.get_match(match_id).map_err(|_| "That match no longer exists.".to_string())?;
    if let Some(p) = m.recording_path.as_ref().filter(|_| m.source.is_empty()) {
        remove(p, force)?;
    }
    lib.set_recording(match_id, None, 0).map_err(|e| e.to_string())
}

/// Delete a match with its recording and timeline. Its clips are kept.
pub fn delete_match(lib: &Library, match_id: i64) -> Result<(), String> {
    delete_match_with(lib, match_id, false)
}

/// [`delete_match`]; with `force`, also when its files' folder can't be reached.
pub fn delete_match_with(lib: &Library, match_id: i64, force: bool) -> Result<(), String> {
    let m = lib.get_match(match_id).map_err(|_| "That match no longer exists.".to_string())?;
    if !m.source.is_empty() {
        // Another app's video: removed from the library only, and not added again.
        let _ = lib.ignore_source(&m.source);
        for c in lib.clips(Some(match_id)).unwrap_or_default().into_iter().filter(|c| !c.source.is_empty()) {
            let _ = lib.delete_clip(c.id);
            let _ = lib.ignore_source(&c.source);
        }
    } else if let Some(p) = &m.recording_path {
        remove(p, force)?;
    }
    if let Some(p) = &m.thumbnail_path {
        remove(p, force)?;
    }
    lib.delete_match(match_id).map_err(|e| e.to_string())
}

/// Delete full recordings the policy no longer keeps. Matches keep their
/// timeline and clips. `protect` (the match being recorded or just finished)
/// is never touched. Returns how many recordings were deleted.
pub fn apply_retention(lib: &Library, policy: &library::retention::Policy, now_unix: i64, protect: Option<i64>) -> Result<usize, String> {
    let recordings = lib.recordings().map_err(|e| e.to_string())?;
    // This applies to every entry point, including a settings change during recovery.
    let pending: std::collections::HashSet<_> = lib.unfinished_matches()
        .map_err(|e| e.to_string())?.into_iter().collect();
    let mut deleted = 0;
    for id in library::retention::plan(&recordings, now_unix, policy) {
        if Some(id) == protect || pending.contains(&id) {
            continue;
        }
        delete_recording(lib, id)?;
        deleted += 1;
    }
    Ok(deleted)
}

/// What [`recut_clips`] did.
#[derive(Debug, Default, Clone, PartialEq, serde::Serialize)]
pub struct RecutReport {
    /// Clips cut again from their match's recording.
    pub recut: usize,
    /// Clips whose match recording is no longer kept (or that belong to no match).
    pub no_recording: usize,
    /// Clips that could not be cut again, with why.
    pub failed: Vec<String>,
}

/// Cut every clip again from its match's full recording, where that is still
/// kept, replacing the clip's file and thumbnail. Clips cut by older versions
/// could have their sound up to a second ahead of the picture (see
/// [`Ffmpeg::cut`]); cut again they are in step. `skip_match` (the match
/// being recorded) is left alone. `progress(done, total)` follows the work.
pub fn recut_clips(lib: &Library, ffmpeg: &Ffmpeg, skip_match: Option<i64>, volumes: &AudioSettings, progress: &mut dyn FnMut(usize, usize)) -> Result<RecutReport, String> {
    recut_some(lib, ffmpeg, skip_match, volumes, &|_| true, progress)
}

/// [`recut_clips`] for the clips `pick` chooses only (one match's, or one clip).
pub fn recut_some(lib: &Library, ffmpeg: &Ffmpeg, skip_match: Option<i64>, volumes: &AudioSettings, pick: &dyn Fn(&library::ClipRow) -> bool, progress: &mut dyn FnMut(usize, usize)) -> Result<RecutReport, String> {
    let clips: Vec<_> = lib.clips(None).map_err(|e| e.to_string())?.into_iter().filter(|c| pick(c)).collect();
    let mut report = RecutReport::default();
    let mut work = Vec::new();
    for c in clips {
        // Only clips Riftclip cut itself. A clip from Insights is Insights'
        // own file, and pieces of an Insights highlight all point at the
        // highlight file itself: cutting "again" would overwrite it.
        if !c.source.is_empty() || c.file_offset.is_some() {
            continue;
        }
        let recording = c
            .match_id
            .filter(|id| Some(*id) != skip_match)
            .and_then(|id| lib.get_match(id).ok())
            // A finished match's recording (a match still being recorded has a .rec.mp4).
            .filter(|m| m.recording_path.as_deref().is_some_and(|p| Path::new(p).is_file() && !p.ends_with(".rec.mp4")));
        match recording {
            Some(m) => {
                let mix = library::audiomix::plan(&m.audio_tracks, &c.audio, volumes);
                work.push((c, m.recording_path.clone().unwrap_or_default(), mix, m.audio_tracks))
            }
            None => report.no_recording += 1,
        }
    }
    let total = work.len();
    progress(0, total);
    for (i, (c, recording, mix, tracks)) in work.into_iter().enumerate() {
        let keep = library::audiomix::source_indexes(&tracks);
        let path = Path::new(&c.path);
        // Cut beside the clip, then replace it, so a failure leaves the old one.
        let tmp = path.with_extension("recut.mp4");
        let result = ffmpeg.cut_with_audio(Path::new(&recording), c.start, c.end, &tmp, mix.as_deref(), &keep).map_err(|e| e.to_string()).and_then(|start| {
            replace_file(&tmp, path)?;
            if let Some(thumb) = &c.thumbnail_path {
                let _ = ffmpeg.thumbnail(path, (c.end - start) * 0.5, Path::new(thumb));
            }
            if tracks.len() > 1 {
                lib.set_clip_audio_tracks(c.id, &library::audiomix::tracks_after(&tracks, &c.audio, mix.is_some())).map_err(|e| e.to_string())?;
            }
            lib.set_clip_start(c.id, start).map_err(|e| e.to_string())?;
            // A new cut: any sound move made on the old file is gone with it.
            lib.set_clip_audio_shift(c.id, 0.0).map_err(|e| e.to_string())
        });
        match result {
            Ok(()) => report.recut += 1,
            Err(e) => {
                let _ = std::fs::remove_file(&tmp);
                report.failed.push(format!("{}: {e}", if c.title.is_empty() { "Clip" } else { &c.title }));
            }
        }
        progress(i + 1, total);
    }
    Ok(report)
}

/// What [`remove_clip_tracks`] did.
#[derive(Debug, Default, Clone, PartialEq, serde::Serialize)]
pub struct TrackReport {
    pub changed: usize,
    pub failed: Vec<String>,
}

/// Take a source's track out of every clip that has one (`Some("discord")`:
/// also out of each clip's sound, which is made again without it), or drop
/// every clip's separate tracks (`None`: each clip keeps its sound as it is,
/// and can no longer change it). Files are replaced; nothing is re-encoded
/// except a sound made again.
pub fn remove_clip_tracks(lib: &Library, ffmpeg: &Ffmpeg, source: Option<&str>, volumes: &AudioSettings, progress: &mut dyn FnMut(usize, usize)) -> Result<TrackReport, String> {
    let _one_at_a_time = CLIP_FILES.lock().unwrap_or_else(|e| e.into_inner());
    let clips: Vec<ClipRow> = lib
        .clips(None)
        .map_err(|e| e.to_string())?
        .into_iter()
        .filter(|c| c.audio_tracks.len() > 1 && source.is_none_or(|s| c.audio_tracks.iter().any(|t| t == s)))
        .collect();
    let mut report = TrackReport::default();
    let total = clips.len();
    progress(0, total);
    for (i, c) in clips.into_iter().enumerate() {
        let path = Path::new(&c.path);
        let tmp = path.with_extension("tracks.mp4");
        let result = (|| -> Result<Vec<String>, String> {
            match source {
                None => {
                    ffmpeg.keep_tracks(path, &tmp, &[0]).map_err(|e| e.to_string())?;
                    Ok(vec![c.audio_tracks[0].clone()])
                }
                Some(s) => {
                    let r = library::audiomix::remove_source(&c.audio_tracks, s, volumes).ok_or("no such track")?;
                    match &r.remix {
                        Some(mix) => ffmpeg.remix(path, &tmp, mix, &r.keep).map_err(|e| e.to_string())?,
                        None => ffmpeg.keep_tracks(path, &tmp, &std::iter::once(0).chain(r.keep.iter().copied()).collect::<Vec<_>>()).map_err(|e| e.to_string())?,
                    }
                    Ok(r.tracks)
                }
            }
        })()
        .and_then(|tracks| {
            replace_file(&tmp, path)?;
            lib.set_clip_audio_tracks(c.id, &tracks).map_err(|e| e.to_string())
        });
        match result {
            Ok(()) => report.changed += 1,
            Err(e) => {
                let _ = std::fs::remove_file(&tmp);
                report.failed.push(format!("{}: {e}", if c.title.is_empty() { "Clip" } else { &c.title }));
            }
        }
        progress(i + 1, total);
    }
    Ok(report)
}

/// Clips whose main sound was made again before 0.2.72 had a separate track
/// marked as the one to play, so players (Riftclips' too) played the game
/// track instead of the clip's sound. Mark the main sound in each clip
/// Riftclips made that has several tracks. Returns how many were fixed.
pub fn mark_main_sound_in_clips(lib: &Library, ffmpeg: &Ffmpeg) -> usize {
    let Ok(clips) = lib.clips(None) else { return 0 };
    let mut fixed = 0;
    for c in clips.iter().filter(|c| c.source.is_empty() && c.file_offset.is_none() && c.audio_tracks.len() > 1) {
        let path = Path::new(&c.path);
        if !path.is_file() {
            continue;
        }
        let _guard = CLIP_FILES.lock().unwrap_or_else(|e| e.into_inner());
        let tmp = path.with_extension("main.mp4");
        match ffmpeg.mark_main_sound(path, &tmp).map_err(|e| e.to_string()).and_then(|_| replace_file(&tmp, path)) {
            Ok(()) => fixed += 1,
            Err(_) => { let _ = std::fs::remove_file(&tmp); }
        }
    }
    fixed
}

/// Riftclips' own clip files kept outside `video_dir`'s clips folder (made
/// before by tools that used the app's data folder): how many, how big.
#[derive(Debug, Default, serde::Serialize)]
pub struct StrayClips {
    pub count: usize,
    pub bytes: u64,
    pub moved: usize,
    pub failed: Vec<String>,
}

/// Find (or with `apply`, move) every clip of Riftclips' own that is not in
/// `video_dir`'s clips folder into it, keeping each game's subfolder, with
/// its thumbnail. Insights Capture's files are never touched. `skip_match`:
/// the match being recorded now.
pub fn stray_clips(lib: &Library, video_dir: &Path, skip_match: Option<i64>, apply: bool) -> Result<StrayClips, String> {
    let home = video_dir.join("clips");
    let mut out = StrayClips::default();
    for c in lib.clips(None).map_err(|e| e.to_string())? {
        let path = Path::new(&c.path);
        if !c.source.is_empty() || c.file_offset.is_some() || path.starts_with(&home) || (skip_match.is_some() && c.match_id == skip_match) {
            continue;
        }
        let Ok(meta) = std::fs::metadata(path) else { continue };
        if !meta.is_file() {
            continue;
        }
        out.count += 1;
        out.bytes += meta.len();
        if !apply {
            continue;
        }
        let folder = path.parent().and_then(|p| p.file_name()).map(|n| home.join(n)).unwrap_or_else(|| home.clone());
        match crate::import::move_with_thumb(path, c.thumbnail_path.as_deref().map(Path::new), &folder) {
            Ok((to, thumb)) => {
                let thumb = thumb.map(|t| path_string(&t)).or(c.thumbnail_path.clone());
                match lib.set_clip_paths(c.id, &path_string(&to), thumb.as_deref()) {
                    Ok(()) => out.moved += 1,
                    Err(e) => out.failed.push(format!("{}: {e}", c.path)),
                }
            }
            Err(e) => out.failed.push(format!("{}: {e}", c.path)),
        }
    }
    Ok(out)
}

#[cfg(test)]
mod stray_tests {
    use super::*;
    use library::NewMatch;

    #[test]
    fn clips_move_next_to_the_recordings() {
        let root = std::env::temp_dir().join(format!("rc-stray-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let (data, videos) = (root.join("data"), root.join("videos"));
        let game = data.join("clips").join("2026-12-01_Ahri");
        std::fs::create_dir_all(&game).unwrap();
        std::fs::create_dir_all(videos.join("clips")).unwrap();
        std::fs::write(game.join("a.mp4"), b"clip").unwrap();
        std::fs::write(game.join("a.jpg"), b"jpg").unwrap();
        std::fs::write(videos.join("clips").join("b.mp4"), b"home").unwrap();
        std::fs::write(root.join("insights.mp4"), b"theirs").unwrap();
        let lib = Library::open_in_memory().unwrap();
        let m = lib.insert_match(&NewMatch { started_at: 1, champion: "Ahri".into(), game_mode: "CLASSIC".into(), recording_path: None }).unwrap();
        let clip = |p: &Path, thumb: Option<&Path>| lib.insert_clip(&NewClip { match_id: Some(m), start: 0.0, end: 5.0, path: path_string(p), thumbnail_path: thumb.map(path_string), title: "x".into(), auto: true, created_at: 1 }).unwrap();
        let stray = clip(&game.join("a.mp4"), Some(&game.join("a.jpg")));
        clip(&videos.join("clips").join("b.mp4"), None);
        let theirs = clip(&root.join("insights.mp4"), None);
        lib.set_clip_source(theirs, "insights:x").unwrap();

        let found = stray_clips(&lib, &videos, None, false).unwrap();
        assert_eq!((found.count, found.bytes, found.moved), (1, 4, 0));
        let done = stray_clips(&lib, &videos, None, true).unwrap();
        assert_eq!((done.moved, done.failed.len()), (1, 0));
        let moved = lib.get_clip(stray).unwrap();
        assert_eq!(moved.path, path_string(&videos.join("clips").join("2026-12-01_Ahri").join("a.mp4")));
        assert!(Path::new(&moved.path).is_file() && !game.join("a.mp4").exists());
        assert_eq!(moved.thumbnail_path.as_deref(), Some(path_string(&videos.join("clips").join("2026-12-01_Ahri").join("a.jpg")).as_str()));
        assert!(root.join("insights.mp4").is_file());
        assert_eq!(stray_clips(&lib, &videos, None, false).unwrap().count, 0);
        let _ = std::fs::remove_dir_all(&root);
    }
}
