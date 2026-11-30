//! Join matches that were split in two because the game closed mid-match
//! (a crash) and was rejoined, by versions that did not continue the match.

use crate::naming::path_string;
use library::{Ffmpeg, Library, MatchRow};
use std::path::{Path, PathBuf};

/// The second part had to start within this long of the first part ending.
const MAX_GAP_SECS: i64 = 30 * 60;

/// The game clock when a match's recording began, from its moments and gold
/// samples (game time minus recording time); `None` without any.
fn clock_at_start(lib: &Library, id: i64) -> Option<f64> {
    let events = lib.events(id).ok()?;
    let gold = lib.gold_samples(id).ok()?;
    events
        .iter()
        .filter(|e| e.rec_time > 0.5 && e.game_event_id.is_some())
        .map(|e| e.game_time - e.rec_time)
        .chain(gold.iter().map(|g| g.1 - g.0))
        .fold(None, |m: Option<f64>, v| Some(m.map_or(v, |m| m.min(v))))
}

/// The furthest game clock a match saw.
fn clock_at_end(lib: &Library, id: i64) -> f64 {
    lib.last_game_time(id).unwrap_or(0.0)
}

/// Is `b` the rest of the game `a` was recording? `a` never reached the end
/// of the game, `b` started shortly after `a` stopped with the same champion,
/// mode and the same ten champions, and `b` began mid-game: its game clock
/// started at least a minute in and no earlier than where `a` stopped, or
/// the game sent `b` some of the very moments (same id and game clock) `a`
/// already had. `Err` says why not, for the log.
fn is_rejoin(lib: &Library, a: &MatchRow, b: &MatchRow) -> Result<(), String> {
    if !a.result.is_empty() || a.champion != b.champion || a.game_mode != b.game_mode {
        return Err("not the same unfinished game".into());
    }
    let gap = b.started_at - (a.started_at + a.duration.round() as i64);
    if !(-60..=MAX_GAP_SECS).contains(&gap) {
        return Err(format!("{gap} s apart"));
    }
    let champs = |id| {
        let mut c: Vec<String> = lib.players(id).unwrap_or_default().into_iter().map(|p| p.champion).collect();
        c.sort();
        c
    };
    let (ca, cb) = (champs(a.id), champs(b.id));
    if ca.is_empty() || ca != cb {
        return Err(format!("different players ({} vs {})", ca.join(", "), cb.join(", ")));
    }
    let start_b = clock_at_start(lib, b.id);
    let end_a = clock_at_end(lib, a.id);
    if start_b.is_some_and(|s| s >= 60.0 && s + 5.0 >= end_a) {
        return Ok(());
    }
    let (Ok(ea), Ok(eb)) = (lib.events(a.id), lib.events(b.id)) else { return Err("could not read moments".into()) };
    let repeated = ea.iter().filter(|e| e.game_time > 0.0).any(|x| {
        x.game_event_id.is_some() && eb.iter().any(|y| y.game_event_id == x.game_event_id && (y.game_time - x.game_time).abs() < 0.01)
    });
    if repeated {
        Ok(())
    } else {
        Err(format!("the second did not start mid-game (game clock at its start: {}, first part reached {end_a:.0} s)", start_b.map_or("unknown".into(), |s| format!("{s:.0} s"))))
    }
}

fn existing(path: Option<&str>) -> Option<PathBuf> {
    path.map(PathBuf::from).filter(|p| p.is_file())
}

#[derive(Debug, Default)]
pub struct MergeReport {
    pub merged: usize,
    /// Why likely pairs (an unfinished match followed by one on the same
    /// champion) were not joined, for the log.
    pub skipped: Vec<String>,
}

/// Find split matches and join each pair: one recording (the second part
/// appended without re-encoding) and one match.
pub fn merge_split_matches(lib: &mut Library, ffmpeg: &Ffmpeg) -> library::Result<MergeReport> {
    let mut report = MergeReport::default();
    // Only League matches Riftclip recorded itself can be split by a rejoin.
    let mut matches: Vec<MatchRow> = lib.list_matches()?.into_iter().map(|m| m.row).filter(|m| m.source.is_empty() && m.game == "league").collect();
    matches.sort_by_key(|m| (m.started_at, m.id));
    let mut i = 0;
    while i + 1 < matches.len() {
        let (a, b) = (&matches[i], &matches[i + 1]);
        let likely = a.result.is_empty() && a.champion == b.champion;
        let mut skip = |why: String| {
            if likely {
                report.skipped.push(format!("matches {} and {} ({}) not joined: {why}", a.id, b.id, a.champion));
            }
        };
        let files = (existing(a.recording_path.as_deref()), existing(b.recording_path.as_deref()));
        let (Some(first), Some(second)) = files else {
            skip("a full recording is missing".into());
            i += 1;
            continue;
        };
        if let Err(why) = is_rejoin(lib, a, b) {
            skip(why);
            i += 1;
            continue;
        }
        // The second part's first automatic clip covers the moments the game
        // sent again on rejoining, all placed at its very start: it shows the
        // rejoin, not those moments. Unless starred, it goes.
        for c in lib.clips(Some(b.id))? {
            if c.auto && !c.favorite && c.start < 0.5 {
                let _ = crate::manage::delete_clip(lib, c.id);
            }
        }
        let joined = first.with_extension("joined.mp4");
        if let Err(e) = ffmpeg.concat(&[&first, &second], &joined) {
            let _ = std::fs::remove_file(&joined);
            skip(format!("could not join the recordings: {e}"));
            i += 1;
            continue;
        }
        // Fails while the file is open elsewhere (e.g. playing); try next start.
        if let Err(e) = std::fs::rename(&joined, &first) {
            let _ = std::fs::remove_file(&joined);
            skip(format!("could not replace {}: {e}", first.display()));
            i += 1;
            continue;
        }
        let bytes = std::fs::metadata(&first).map(|m| m.len()).unwrap_or(0);
        lib.merge_matches(a.id, b.id, a.duration, &path_string(&first), bytes)?;
        let _ = std::fs::remove_file(&second);
        if let Some(t) = b.thumbnail_path.as_deref() {
            if a.thumbnail_path.as_deref() != Some(t) {
                let _ = std::fs::remove_file(Path::new(t));
            }
        }
        report.merged += 1;
        // The joined match may itself be followed by a further part.
        matches[i] = lib.get_match(a.id)?;
        matches.remove(i + 1);
    }
    Ok(report)
}
