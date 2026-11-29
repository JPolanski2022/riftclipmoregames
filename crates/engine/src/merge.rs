//! Join matches that were split in two because the game closed mid-match
//! (a crash) and was rejoined, by versions that did not continue the match.

use crate::naming::path_string;
use library::{Ffmpeg, Library, MatchRow};
use std::path::{Path, PathBuf};

/// The second part had to start within this long of the first part ending.
const MAX_GAP_SECS: i64 = 30 * 60;

/// Is `b` the rest of the game `a` was recording? `a` never reached the end
/// of the game, `b` started shortly after `a` stopped with the same champion,
/// mode and the same ten champions, and the game sent `b` some of the very
/// same moments (same id and game clock) that `a` had already stored.
fn is_rejoin(lib: &Library, a: &MatchRow, b: &MatchRow) -> bool {
    if !a.result.is_empty() || a.champion != b.champion || a.game_mode != b.game_mode {
        return false;
    }
    let gap = b.started_at - (a.started_at + a.duration.round() as i64);
    if !(-60..=MAX_GAP_SECS).contains(&gap) {
        return false;
    }
    let champs = |id| {
        let mut c: Vec<String> = lib.players(id).unwrap_or_default().into_iter().map(|p| p.champion).collect();
        c.sort();
        c
    };
    let ca = champs(a.id);
    if ca.is_empty() || ca != champs(b.id) {
        return false;
    }
    let (Ok(ea), Ok(eb)) = (lib.events(a.id), lib.events(b.id)) else { return false };
    ea.iter().filter(|e| e.game_time > 0.0).any(|x| {
        x.game_event_id.is_some() && eb.iter().any(|y| y.game_event_id == x.game_event_id && (y.game_time - x.game_time).abs() < 0.01)
    })
}

fn existing(path: Option<&str>) -> Option<PathBuf> {
    path.map(PathBuf::from).filter(|p| p.is_file())
}

/// Find split matches and join each pair: one recording (the second part
/// appended without re-encoding) and one match. Returns how many were joined.
pub fn merge_split_matches(lib: &mut Library, ffmpeg: &Ffmpeg) -> library::Result<usize> {
    let mut matches: Vec<MatchRow> = lib.list_matches()?.into_iter().map(|m| m.row).collect();
    matches.sort_by_key(|m| (m.started_at, m.id));
    let mut merged = 0;
    let mut i = 0;
    while i + 1 < matches.len() {
        let (a, b) = (&matches[i], &matches[i + 1]);
        let files = (existing(a.recording_path.as_deref()), existing(b.recording_path.as_deref()));
        let (Some(first), Some(second)) = files else {
            i += 1;
            continue;
        };
        if !is_rejoin(lib, a, b) {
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
        if ffmpeg.concat(&[&first, &second], &joined).is_err() {
            let _ = std::fs::remove_file(&joined);
            i += 1;
            continue;
        }
        std::fs::rename(&joined, &first)?;
        let bytes = std::fs::metadata(&first).map(|m| m.len()).unwrap_or(0);
        lib.merge_matches(a.id, b.id, a.duration, &path_string(&first), bytes)?;
        let _ = std::fs::remove_file(&second);
        if let Some(t) = b.thumbnail_path.as_deref() {
            if a.thumbnail_path.as_deref() != Some(t) {
                let _ = std::fs::remove_file(Path::new(t));
            }
        }
        merged += 1;
        // The joined match may itself be followed by a further part.
        matches[i] = lib.get_match(a.id)?;
        matches.remove(i + 1);
    }
    Ok(merged)
}
