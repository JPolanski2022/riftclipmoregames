//! The Trash: deleted matches, full recordings and clips are hidden at once
//! and their files are deleted for good after some days (Settings), unless
//! restored first. With 0 days, deleting is immediate as before.

use crate::manage;
use library::{Library, TrashEntry};
use serde_json::json;
use std::path::Path;

fn size(files: &[String]) -> u64 {
    files.iter().filter_map(|f| std::fs::metadata(f).ok()).map(|m| m.len()).sum()
}

fn title_of(lib: &Library, match_id: i64) -> String {
    lib.get_match(match_id)
        .map(|m| {
            let name = if m.champion.is_empty() { m.game_mode.clone() } else { m.champion.clone() };
            let day = crate::naming::timestamp(m.started_at);
            format!("{name} · {}", &day[..10])
        })
        .unwrap_or_else(|_| "Match".into())
}

/// Put a match in the trash. `with_files`: an Insights match whose files go
/// too (otherwise it is Riftclip's own: its recording goes, its clips stay).
pub fn trash_match(lib: &Library, match_id: i64, with_files: bool, now: i64) -> Result<(), String> {
    let m = lib.get_match(match_id).map_err(|_| "That match no longer exists.".to_string())?;
    let mut files: Vec<String> = m.recording_path.iter().cloned().collect();
    let mut clip_ids = Vec::new();
    if !m.source.is_empty() && with_files {
        for c in lib.clips(Some(match_id)).map_err(|e| e.to_string())?.into_iter().filter(|c| !c.source.is_empty()) {
            files.push(c.path.clone());
            clip_ids.push(c.id);
        }
    }
    files.sort();
    files.dedup();
    lib.set_match_trashed(match_id, true).map_err(|e| e.to_string())?;
    lib.set_clips_trashed(&clip_ids, true).map_err(|e| e.to_string())?;
    lib.insert_trash(&TrashEntry {
        id: 0,
        trashed_at: now,
        kind: "match".into(),
        title: title_of(lib, match_id),
        match_id: Some(match_id),
        clip_ids,
        bytes: size(&files),
        files,
        data: json!({ "with_files": with_files }),
    })
    .map_err(|e| e.to_string())?;
    Ok(())
}

/// Put a clip in the trash. An Insights highlight is one file holding
/// several clips: they all go together.
pub fn trash_clip(lib: &Library, clip_id: i64, now: i64) -> Result<(), String> {
    let c = lib.get_clip(clip_id).map_err(|_| "That clip no longer exists.".to_string())?;
    let clip_ids: Vec<i64> = if c.source.is_empty() {
        vec![c.id]
    } else {
        lib.clips(None).map_err(|e| e.to_string())?.into_iter().filter(|x| !x.source.is_empty() && x.path == c.path).map(|x| x.id).collect()
    };
    let mut files = vec![c.path.clone()];
    files.extend(c.thumbnail_path.iter().filter(|_| c.source.is_empty()).cloned());
    lib.set_clips_trashed(&clip_ids, true).map_err(|e| e.to_string())?;
    let title = if c.title.is_empty() { "Clip".to_string() } else { c.title.clone() };
    lib.insert_trash(&TrashEntry {
        id: 0,
        trashed_at: now,
        kind: "clip".into(),
        title,
        match_id: c.match_id,
        clip_ids,
        bytes: size(&files[..1]),
        files,
        data: json!({ "insights": !c.source.is_empty() }),
    })
    .map_err(|e| e.to_string())?;
    Ok(())
}

/// Put a match's full recording in the trash: the match stays (an Insights
/// match switches to its highlight); the file is deleted later.
pub fn trash_recording(lib: &mut Library, match_id: i64, now: i64) -> Result<(), String> {
    let m = lib.get_match(match_id).map_err(|_| "That match no longer exists.".to_string())?;
    let Some(path) = m.recording_path.clone() else { return Ok(()) };
    let bytes = size(std::slice::from_ref(&path));
    let insights = !m.source.is_empty();
    let swapped = if insights {
        crate::insights::release_recording(lib, match_id)?
    } else {
        lib.set_recording(match_id, None, 0).map_err(|e| e.to_string())?;
        false
    };
    lib.insert_trash(&TrashEntry {
        id: 0,
        trashed_at: now,
        kind: "recording".into(),
        title: format!("Full recording of {}", title_of(lib, match_id)),
        match_id: Some(match_id),
        clip_ids: Vec::new(),
        files: vec![path.clone()],
        bytes,
        data: json!({ "path": path, "bytes": m.recording_bytes, "insights": insights, "swapped": swapped }),
    })
    .map_err(|e| e.to_string())?;
    Ok(())
}

/// Undo a deletion. Returns true when Insights' library must be read again
/// (the match comes back from it).
pub fn restore(lib: &Library, id: i64) -> Result<bool, String> {
    let t = lib.get_trash(id).map_err(|_| "That item is no longer in the Trash.".to_string())?;
    let mut resync = false;
    match t.kind.as_str() {
        "match" => {
            if let Some(m) = t.match_id {
                let _ = lib.set_match_trashed(m, false);
            }
            lib.set_clips_trashed(&t.clip_ids, false).map_err(|e| e.to_string())?;
        }
        "clip" => lib.set_clips_trashed(&t.clip_ids, false).map_err(|e| e.to_string())?,
        "recording" => {
            let path = t.data["path"].as_str().unwrap_or_default();
            let Some(m) = t.match_id.filter(|m| lib.get_match(*m).is_ok()) else {
                return Err("Its match was deleted, so the recording cannot be put back.".into());
            };
            if !Path::new(path).is_file() {
                return Err(format!("The file is no longer there: {path}"));
            }
            if t.data["swapped"].as_bool().unwrap_or(false) {
                // The match was rebuilt on its highlight: read it from Insights again.
                lib.delete_match(m).map_err(|e| e.to_string())?;
                resync = true;
            } else {
                lib.set_recording(m, Some(path), t.data["bytes"].as_u64().unwrap_or(0)).map_err(|e| e.to_string())?;
            }
        }
        _ => {}
    }
    lib.delete_trash(id).map_err(|e| e.to_string())?;
    Ok(resync)
}

/// Delete an item's files for good and finish removing it.
pub fn purge(lib: &Library, id: i64) -> Result<(), String> {
    let t = lib.get_trash(id).map_err(|_| "That item is no longer in the Trash.".to_string())?;
    match t.kind.as_str() {
        "match" => {
            if let Some(m) = t.match_id.filter(|m| lib.get_match(*m).is_ok()) {
                lib.set_clips_trashed(&t.clip_ids, false).map_err(|e| e.to_string())?;
                if t.data["with_files"].as_bool().unwrap_or(false) {
                    manage::delete_insights_match_files(lib, m)?;
                } else {
                    manage::delete_match(lib, m)?;
                }
            }
        }
        "clip" => {
            for c in &t.clip_ids {
                if let Ok(clip) = lib.get_clip(*c) {
                    if !clip.source.is_empty() {
                        let _ = lib.delete_clip(clip.id);
                        let _ = lib.ignore_source(&clip.source);
                    } else {
                        let _ = lib.delete_clip(clip.id);
                    }
                }
            }
            for f in &t.files {
                let _ = std::fs::remove_file(f);
            }
        }
        "recording" => {
            for f in &t.files {
                // Not if it became a match's video again since.
                let in_use = lib.list_matches().map_err(|e| e.to_string())?.iter().any(|m| m.row.recording_path.as_deref() == Some(f.as_str()));
                if !in_use {
                    let _ = std::fs::remove_file(f);
                }
            }
        }
        _ => {}
    }
    lib.delete_trash(id).map_err(|e| e.to_string())?;
    Ok(())
}

/// Delete for good what has been in the trash longer than `days`.
pub fn purge_expired(lib: &Library, days: u32, now: i64) -> usize {
    let Ok(items) = lib.trash() else { return 0 };
    let limit = now - days as i64 * 86_400;
    items.into_iter().filter(|t| t.trashed_at <= limit).filter(|t| purge(lib, t.id).is_ok()).count()
}
