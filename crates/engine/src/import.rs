//! Importing League clips saved by Outplayed.
//!
//! Outplayed keeps one folder per game, named after when the game started,
//! with each clip named after its own moment (both in local time):
//!
//! ```text
//! League of Legends\League of Legends_01-06-2026_21-15-12-558\League of Legends 01-06-2026 21-35-33-570_0.mp4
//! ```
//!
//! Each folder becomes a match ("Outplayed", no champion: the names do not
//! say) and each clip is placed on its timeline at its own time. The files
//! are moved into Riftclip's clips folder; other games' folders are left alone.

use crate::naming::{path_string, timestamp};
use library::{Ffmpeg, Library, NewClip, NewMatch};
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

/// `game_mode` of imported matches.
pub const MODE: &str = "OUTPLAYED";
const GAME: &str = "League of Legends";

#[derive(Debug, Clone)]
pub struct Clip {
    pub path: PathBuf,
    /// Seconds after the game's start.
    pub at: f64,
    pub length: f64,
    pub bytes: u64,
}

#[derive(Debug, Clone)]
pub struct Game {
    /// Outplayed's folder for the game (emptied folders are removed).
    pub folder: PathBuf,
    /// Unix time the game started.
    pub start: i64,
    /// Outplayed's id for the game, when found through its records.
    pub session: Option<String>,
    pub clips: Vec<Clip>,
}

/// A clip already in the library, to be moved into the archive folder.
#[derive(Debug, Clone)]
pub struct Relocate {
    pub clip_id: i64,
    pub from: PathBuf,
    pub thumb: Option<PathBuf>,
    /// Folder name to keep in the archive (one per match).
    pub dir: String,
    pub bytes: u64,
}

#[derive(Debug, Clone, Default)]
pub struct Plan {
    pub games: Vec<Game>,
    /// Local time minus UTC, in seconds, as worked out from the files.
    pub utc_offset: i64,
    /// Files that looked like clips but could not be read (left in place).
    pub skipped: usize,
    /// Clips in Outplayed's records whose file was found nowhere.
    pub missing: usize,
    /// Imported clips to gather into the archive folder.
    pub relocate: Vec<Relocate>,
}

impl Plan {
    pub fn clip_count(&self) -> usize {
        self.games.iter().map(|g| g.clips.len()).sum()
    }
    pub fn bytes(&self) -> u64 {
        self.games.iter().flat_map(|g| &g.clips).map(|c| c.bytes).sum()
    }
    pub fn relocate_bytes(&self) -> u64 {
        self.relocate.iter().map(|r| r.bytes).sum()
    }
    /// Drives (or roots) the clips to import are on, e.g. ["C:", "D:"].
    pub fn drives(&self) -> Vec<String> {
        let mut d: Vec<String> = self
            .games
            .iter()
            .flat_map(|g| &g.clips)
            .filter_map(|c| c.path.components().next().map(|p| p.as_os_str().to_string_lossy().trim_end_matches(['\\', '/']).to_string()))
            .collect();
        d.sort();
        d.dedup();
        d
    }
}

/// The Outplayed folder most people have.
pub fn default_folder() -> Option<PathBuf> {
    let home = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME"))?;
    Some(PathBuf::from(home).join("Videos").join("Overwolf").join("Outplayed"))
}

/// Days since 1970-01-01 for a civil date (Howard Hinnant's algorithm).
fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

/// The `MM-DD-YYYY?HH-MM-SS-mmm` time at the end of an Outplayed name, as
/// seconds since 1970 read as if it were UTC (it is local time).
pub fn name_time(name: &str) -> Option<f64> {
    let stem = name.strip_suffix(".mp4").unwrap_or(name);
    // Drop a trailing "_0", "_1" … clip number.
    let stem = match stem.rsplit_once('_') {
        Some((head, n)) if !n.is_empty() && n.len() <= 3 && n.chars().all(|c| c.is_ascii_digit()) => head,
        _ => stem,
    };
    let digits: Vec<i64> = stem
        .split(|c: char| !c.is_ascii_digit())
        .filter(|p| !p.is_empty())
        .map(|p| p.parse().ok())
        .collect::<Option<Vec<_>>>()?;
    let n = digits.len();
    if n < 7 {
        return None;
    }
    let [mo, d, y, h, mi, s, ms] = digits[n - 7..] else { return None };
    if !(1..=12).contains(&mo) || !(1..=31).contains(&d) || !(2000..=2100).contains(&y) || h > 23 || mi > 59 || s > 60 {
        return None;
    }
    Some((days_from_civil(y, mo, d) * 86_400 + h * 3600 + mi * 60 + s) as f64 + ms as f64 / 1000.0)
}

struct Found {
    folder: PathBuf,
    game_local: f64,
    path: PathBuf,
    clip_local: f64,
    modified: Option<i64>,
    bytes: u64,
}

/// Look through `root` (the Outplayed folder, or its League folder) and plan
/// the import. Reads only names, dates and video headers.
pub fn scan(root: &Path) -> std::io::Result<Plan> {
    let league = if root.join(GAME).is_dir() { root.join(GAME) } else { root.to_path_buf() };
    let mut found = Vec::new();
    let mut skipped = 0;
    for dir in std::fs::read_dir(&league)?.flatten() {
        let folder = dir.path();
        if !folder.is_dir() {
            continue;
        }
        let Some(game_local) = name_time(&dir.file_name().to_string_lossy()) else { continue };
        for f in std::fs::read_dir(&folder)?.flatten() {
            let path = f.path();
            if !path.extension().is_some_and(|e| e.eq_ignore_ascii_case("mp4")) {
                continue;
            }
            let Some(clip_local) = name_time(&f.file_name().to_string_lossy()) else {
                skipped += 1;
                continue;
            };
            let meta = f.metadata()?;
            let modified = meta.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map(|d| d.as_secs() as i64);
            found.push(Found { folder: folder.clone(), game_local, path, clip_local, modified, bytes: meta.len() });
        }
    }

    // Local time zone: a clip's file was last written shortly after the time
    // in its name. The usual difference, to the nearest quarter hour.
    let mut diffs: Vec<i64> = found
        .iter()
        .filter_map(|f| f.modified.map(|m| ((m as f64 - f.clip_local) / 900.0).round() as i64 * 900))
        .filter(|d| d.abs() <= 14 * 3600)
        .collect();
    diffs.sort_unstable();
    let to_local = diffs.get(diffs.len() / 2).copied().unwrap_or(0); // UTC + this = local … as seen from the files
    let utc_offset = -to_local;

    let mut games: Vec<Game> = Vec::new();
    found.sort_by(|a, b| a.game_local.total_cmp(&b.game_local).then(a.clip_local.total_cmp(&b.clip_local)).then(a.path.cmp(&b.path)));
    for f in found {
        let Some(length) = library::ffmpeg::mp4_duration(&f.path) else {
            skipped += 1;
            continue;
        };
        let start = (f.game_local + to_local as f64) as i64;
        if games.last().is_none_or(|g| g.folder != f.folder) {
            games.push(Game { folder: f.folder.clone(), start, session: None, clips: Vec::new() });
        }
        let at = (f.clip_local - f.game_local).max(0.0);
        games.last_mut().unwrap().clips.push(Clip { path: f.path, at, length, bytes: f.bytes });
    }
    games.retain(|g| !g.clips.is_empty());
    Ok(Plan { games, utc_offset, skipped, ..Default::default() })
}

fn lower_name(p: &Path) -> Option<String> {
    p.file_name().map(|n| n.to_string_lossy().to_lowercase())
}

/// League clips under `root`, by file name (lower case).
fn index_folder(root: &Path, out: &mut std::collections::HashMap<String, PathBuf>) {
    let Ok(entries) = std::fs::read_dir(root) else { return };
    for e in entries.flatten() {
        let p = e.path();
        if p.is_dir() {
            index_folder(&p, out);
        } else if p.extension().is_some_and(|x| x.eq_ignore_ascii_case("mp4")) {
            if let Some(n) = lower_name(&p).filter(|n| n.starts_with("league of legends")) {
                out.entry(n).or_insert(p);
            }
        }
    }
}

/// Plan an import from Outplayed's own records: every League clip it saved,
/// wherever it is now (its recorded path, or found by name in `folders`),
/// grouped by game with Outplayed's timing. Clips in `folders` that the
/// records do not mention are added by their folder (see [`scan`]). Clips
/// already in the library are not imported again; those outside `archive`
/// are planned to move there.
pub fn plan_all(lib: &Library, meta: &crate::outplayed::Meta, folders: &[PathBuf], archive: &Path) -> library::Result<Plan> {
    use std::collections::{HashMap, HashSet};
    // Already imported, by file name.
    let imported: Vec<(i64, i64, PathBuf, Option<PathBuf>)> = {
        let outplayed: HashSet<i64> = lib.list_matches()?.into_iter().filter(|m| m.row.game_mode == MODE).map(|m| m.row.id).collect();
        lib.clips(None)?
            .into_iter()
            .filter(|c| c.match_id.is_some_and(|m| outplayed.contains(&m)))
            .map(|c| (c.id, c.match_id.unwrap_or(0), PathBuf::from(c.path), c.thumbnail_path.map(PathBuf::from)))
            .collect()
    };
    let known: HashSet<String> = imported.iter().filter_map(|(_, _, p, _)| lower_name(p)).collect();

    let mut found: HashMap<String, PathBuf> = HashMap::new();
    for f in folders {
        index_folder(f, &mut found);
    }

    let mut plan = Plan::default();
    let mut games: HashMap<String, Game> = HashMap::new();
    let mut covered: HashSet<String> = HashSet::new();
    for m in &meta.media {
        let Some(name) = lower_name(Path::new(&m.path.replace('\\', "/"))) else { continue };
        covered.insert(name.clone());
        if known.contains(&name) {
            continue;
        }
        let recorded = PathBuf::from(&m.path);
        let Some(path) = (if recorded.is_file() { Some(recorded) } else { found.get(&name).cloned() }) else {
            plan.missing += 1;
            continue;
        };
        let Some(session) = meta.sessions.get(&m.session) else { continue };
        let bytes = std::fs::metadata(&path).map(|x| x.len()).unwrap_or(0);
        let length = library::ffmpeg::mp4_duration(&path).unwrap_or((m.end - m.start).max(1.0));
        let folder = path.parent().map(Path::to_path_buf).unwrap_or_default();
        let game = games.entry(m.session.clone()).or_insert_with(|| Game { folder, start: session.start, session: Some(m.session.clone()), clips: Vec::new() });
        game.clips.push(Clip { path, at: m.start.max(0.0), length, bytes });
    }

    // Folders' clips that the records do not mention.
    for f in folders {
        if let Ok(by_folder) = scan(f) {
            plan.utc_offset = by_folder.utc_offset;
            plan.skipped += by_folder.skipped;
            for mut g in by_folder.games {
                g.clips.retain(|c| lower_name(&c.path).is_some_and(|n| !covered.contains(&n) && !known.contains(&n)));
                if !g.clips.is_empty() {
                    plan.games.push(g);
                }
            }
        }
    }
    let mut from_records: Vec<Game> = games.into_values().filter(|g| g.start > 0).collect();
    for g in &mut from_records {
        g.clips.sort_by(|a, b| a.at.total_cmp(&b.at));
    }
    plan.games.extend(from_records);
    plan.games.sort_by_key(|g| g.start);

    // Imported clips not yet in the archive.
    for (clip_id, _, path, thumb) in imported {
        if path.starts_with(archive) || !path.is_file() {
            continue;
        }
        let dir = path.parent().and_then(|p| p.file_name()).map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "Outplayed".into());
        let bytes = std::fs::metadata(&path).map(|x| x.len()).unwrap_or(0);
        plan.relocate.push(Relocate { clip_id, from: path, thumb, dir, bytes });
    }
    Ok(plan)
}

/// Progress of [`run`]: which stage, how far through it, and the game being done.
pub struct Progress {
    /// "Moving clips" or "Making thumbnails".
    pub stage: &'static str,
    pub done: usize,
    pub total: usize,
    pub game_start: i64,
}

#[derive(Debug, Default)]
pub struct Report {
    pub matches: usize,
    pub clips: usize,
    /// Clips that could not be moved, with why (left where they were).
    pub failed: Vec<String>,
}

/// Move a file, copying across drives when a plain move is not possible.
fn move_file(from: &Path, to: &Path) -> std::io::Result<()> {
    if std::fs::rename(from, to).is_ok() {
        return Ok(());
    }
    std::fs::copy(from, to)?;
    std::fs::remove_file(from)
}

/// Move a clip and its thumbnail into `dir`, returning their new paths.
pub(crate) fn move_with_thumb(from: &Path, thumb: Option<&Path>, dir: &Path) -> std::io::Result<(PathBuf, Option<PathBuf>)> {
    std::fs::create_dir_all(dir)?;
    let dest = dir.join(from.file_name().unwrap_or_default());
    move_file(from, &dest)?;
    let thumb = thumb.filter(|t| t.is_file()).and_then(|t| {
        let d = dir.join(t.file_name()?);
        move_file(t, &d).ok().map(|_| d)
    });
    Ok((dest, thumb))
}

/// Carry out a plan: one match per game, its clips moved into `archive`
/// (a folder per game), and clips imported earlier gathered there too; then
/// thumbnails, made several at a time. Safe to run again after an
/// interruption: moved clips are not planned again, a game's match is
/// reused, and clips still without a thumbnail get one.
///
/// Moving within a drive is a rename (instant); between drives it copies.
pub fn run(lib: &mut Library, ffmpeg: &Ffmpeg, archive: &Path, plan: &Plan, now_unix: i64, progress: &mut dyn FnMut(Progress)) -> library::Result<Report> {
    let mut report = Report::default();
    let total = plan.clip_count() + plan.relocate.len();
    let mut done = 0;
    let moving = |done, game_start| Progress { stage: "Moving clips", done, total, game_start };

    // Matches that already hold some clip of a game, by clip file name.
    let mut match_of_clip: std::collections::HashMap<String, i64> = std::collections::HashMap::new();
    for c in lib.clips(None)? {
        if let (Some(m), Some(n)) = (c.match_id, lower_name(Path::new(&c.path))) {
            match_of_clip.insert(n, m);
        }
    }

    for r in &plan.relocate {
        progress(moving(done, 0));
        done += 1;
        match move_with_thumb(&r.from, r.thumb.as_deref(), &archive.join(&r.dir)) {
            Ok((path, thumb)) => {
                lib.set_clip_paths(r.clip_id, &path_string(&path), thumb.as_deref().map(path_string).as_deref())?;
                if let Some(old) = r.from.parent() {
                    let _ = std::fs::remove_dir(old);
                }
            }
            Err(e) => report.failed.push(format!("{}: {e}", r.from.display())),
        }
    }

    for game in &plan.games {
        let end = game.clips.iter().map(|c| c.at + c.length).fold(0.0, f64::max);
        let earlier = game.clips.iter().filter_map(|c| lower_name(&c.path)).find_map(|n| match_of_clip.get(&n).copied());
        let reuse = match earlier {
            Some(id) => Some(id),
            None => lib.find_match(game.start, MODE)?,
        };
        let match_id = match reuse {
            Some(id) => id,
            None => {
                let id = lib.insert_match(&NewMatch { started_at: game.start, champion: String::new(), game_mode: MODE.into(), recording_path: None })?;
                lib.finish_match(id, end + 5.0, "")?;
                lib.set_match_queue(id, "Imported from Outplayed")?;
                lib.set_post_done(id)?;
                report.matches += 1;
                id
            }
        };
        let dir = archive.join(format!("{}_Outplayed", timestamp(game.start)));
        std::fs::create_dir_all(&dir)?;
        // Move the game's clips, then record them all at once.
        let mut rows = Vec::with_capacity(game.clips.len());
        for (i, clip) in game.clips.iter().enumerate() {
            progress(moving(done, game.start));
            done += 1;
            let name = clip.path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| format!("clip_{i}.mp4"));
            let dest = dir.join(&name);
            if let Err(e) = move_file(&clip.path, &dest) {
                report.failed.push(format!("{}: {e}", clip.path.display()));
                continue;
            }
            let mins = clip.at as i64 / 60;
            rows.push(NewClip {
                match_id: Some(match_id),
                start: clip.at,
                end: clip.at + clip.length,
                path: path_string(&dest),
                thumbnail_path: None,
                title: format!("Outplayed clip at {mins}:{:02}", clip.at as i64 % 60),
                auto: true,
                created_at: game.start + clip.at as i64,
            });
        }
        report.clips += lib.insert_clips(&rows)?.len();
        // Tidy up the emptied Outplayed folder.
        let _ = std::fs::remove_dir(&game.folder);
    }
    progress(moving(total, 0));

    make_thumbnails(lib, ffmpeg, progress)?;
    let _ = now_unix;
    Ok(report)
}

/// Thumbnails for imported clips that have none, made several at a time
/// (each is one short ffmpeg run) and saved in batches.
pub fn make_thumbnails(lib: &mut Library, ffmpeg: &Ffmpeg, progress: &mut dyn FnMut(Progress)) -> library::Result<usize> {
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::mpsc;
    let imported: std::collections::HashSet<i64> = lib.list_matches()?.into_iter().filter(|m| m.row.game_mode == MODE).map(|m| m.row.id).collect();
    let todo: Vec<(i64, PathBuf, f64)> = lib
        .clips(None)?
        .into_iter()
        .filter(|c| c.thumbnail_path.is_none() && c.match_id.is_some_and(|m| imported.contains(&m)))
        .map(|c| (c.id, PathBuf::from(c.path), ((c.end - c.start) * 0.5).max(0.0)))
        .filter(|(_, p, _)| p.is_file())
        .collect();
    let total = todo.len();
    if total == 0 {
        return Ok(0);
    }
    let workers = std::thread::available_parallelism().map_or(4, |n| n.get()).clamp(2, 8);
    let next = AtomicUsize::new(0);
    let (tx, rx) = mpsc::channel::<(i64, Option<String>)>();
    let mut made = 0;
    std::thread::scope(|scope| -> library::Result<()> {
        for _ in 0..workers {
            let (tx, todo, next) = (tx.clone(), &todo, &next);
            scope.spawn(move || loop {
                let i = next.fetch_add(1, Ordering::Relaxed);
                let Some((id, path, at)) = todo.get(i) else { break };
                let thumb = path.with_extension("jpg");
                let ok = ffmpeg.thumbnail(path, *at, &thumb).is_ok();
                if tx.send((*id, ok.then(|| path_string(&thumb)))).is_err() {
                    break;
                }
            });
        }
        drop(tx);
        let mut batch = Vec::new();
        for (n, (id, thumb)) in rx.iter().enumerate() {
            if let Some(t) = thumb {
                batch.push((id, t));
            }
            if batch.len() >= 200 {
                made += batch.len();
                lib.set_thumbnails(&std::mem::take(&mut batch))?;
            }
            progress(Progress { stage: "Making thumbnails", done: n + 1, total, game_start: 0 });
        }
        made += batch.len();
        lib.set_thumbnails(&batch)?;
        Ok(())
    })?;
    Ok(made)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_outplayed_times() {
        let t = name_time("League of Legends 01-06-2026 21-35-33-570_1.mp4").unwrap();
        assert_eq!(t as i64, 1_767_735_333); // 2026-01-06 21:35:33 as if UTC
        assert!((t.fract() - 0.57).abs() < 0.001);
        assert_eq!(name_time("League of Legends_01-06-2026_21-15-12-558").map(|t| t as i64), Some(1_767_734_112));
        assert_eq!(name_time("League of Legends 13-06-2026 21-35-33-570_0.mp4"), None);
        assert_eq!(name_time("random.mp4"), None);
    }
}
