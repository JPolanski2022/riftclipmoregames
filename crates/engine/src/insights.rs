//! Riftclip as a library for Insights Capture: Insights' videos become
//! matches and clips here, with the moments Insights logged in them.
//!
//! - A full recording (or an imported video) is a match.
//! - A highlight or clip cut from a recording that is here becomes clips
//!   of that match. One without such a recording (Insights in highlight or
//!   clip mode) is a match of its own: its file is the video to watch.
//! - Files stay where Insights keeps them and are never deleted from here.
//!   A video the user removes in Riftclip is not added again.

use crate::naming::{path_string, thumbs_dir};
use league::{EventType, Involvement};
use library::insights::{Event, Reader, Video};
use library::{Ffmpeg, Library, NewClip, NewEvent, NewMatch, PlayerRow};
use std::collections::HashSet;
use std::path::{Path, PathBuf};

/// Marks matches that came from Insights (`matches.game_mode`).
pub const MODE: &str = "INSIGHTS";

fn source(uuid: &str) -> String {
    format!("insights:{uuid}")
}

#[derive(Debug, Default, Clone, PartialEq)]
pub struct Report {
    pub matches: usize,
    pub clips: usize,
    /// Folders holding the added videos (the library window must be allowed to play them).
    pub folders: Vec<PathBuf>,
    /// Added matches without a picture yet.
    pub need_posters: Vec<i64>,
}

/// What a file name says about the match (Insights names files after them).
#[derive(Debug, Default, Clone, PartialEq)]
pub struct NameInfo {
    /// Champion, agent or operator for highlights; else empty.
    pub pick: String,
    /// The game, when the name starts with it.
    pub game: String,
    pub kda: Option<(i64, i64, i64)>,
    /// Rounds (mine, theirs) when the name has a score.
    pub score: Option<(i64, i64)>,
    /// The rest: map, mode, queue ("Fortress · Bomb").
    pub mode: String,
    /// "win" or "loss" when the name says.
    pub result: &'static str,
}

fn title_case(s: &str) -> String {
    if s.chars().any(|c| c.is_lowercase()) {
        return s.to_string();
    }
    s.split(' ')
        .map(|w| {
            let mut c = w.chars();
            c.next().map(|f| f.to_string() + &c.as_str().to_lowercase()).unwrap_or_default()
        })
        .collect::<Vec<_>>()
        .join(" ")
}

/// Strip a trailing date/time ("… 10-22-2025_0-17-53-935" or "… 2026-10-30T21-05-06").
fn strip_date(s: &str) -> String {
    let words: Vec<&str> = s.split_whitespace().collect();
    let is_date = |w: &&str| w.contains(['-', '_']) && w.chars().all(|c| c.is_ascii_digit() || "-_:T.".contains(c));
    let keep = words.iter().rposition(|w| !is_date(w)).map_or(0, |i| i + 1);
    words[..keep].join(" ")
}

/// The built-in game a name refers to, if any.
fn known_game(name: &str) -> Option<&'static str> {
    let n = name.to_lowercase().replace(['\'', '\u{2019}'], "");
    if n.contains("league of legends") {
        Some("league")
    } else if n.contains("rainbow six") || n.contains("rainbow 6") {
        Some("r6")
    } else if n.contains("valorant") {
        Some("valorant")
    } else if n.contains("counter-strike 2") || n.contains("counter strike 2") {
        Some("cs2")
    } else {
        None
    }
}

/// Read an Insights file name:
/// `Highlight - Kai'Sa - 7_8_6 - Ranked Solo.mp4`,
/// `Highlight - SMOKE - 8_5_2 - FORTRESS - 5 _ 4 - BOMB.mp4`,
/// `Clip - Jinx - League of Legends - Match 1 - 3_54pm - 16_5_6 - Win - 5v5 Draft Pick.mp4`,
/// `League of Legends - 2026-10-30T21-05-06.mp4`,
/// `Counter-Strike 2 10-22-2025_0-17-53-935.mp4`.
pub fn read_name(path: &str) -> NameInfo {
    let file = path.rsplit(['\\', '/']).next().unwrap_or(path);
    let stem = file.rsplit_once('.').map_or(file, |(s, _)| s);
    // "… 5_03 PM (1)": Windows' copy number.
    let stem = match stem.rsplit_once(" (") {
        Some((s, n)) if n.strip_suffix(')').is_some_and(|n| !n.is_empty() && n.chars().all(|c| c.is_ascii_digit())) => s,
        _ => stem,
    };
    let parts: Vec<&str> = stem.split(" - ").map(str::trim).collect();
    let mut info = NameInfo::default();
    let digits = |s: &str| !s.is_empty() && s.chars().all(|c| c.is_ascii_digit());
    let is_kda = |p: &str| {
        let n: Vec<&str> = p.split('_').collect();
        n.len() == 3 && n.iter().all(|x| digits(x))
    };
    let score_of = |p: &str| {
        let (a, b) = p.split_once(" _ ")?;
        Some((a.trim().parse().ok()?, b.trim().parse().ok()?))
    };
    // "Match 3", "3_54pm", "12_24 AM": when it was, not what it was.
    let is_when = |p: &str| {
        let l = p.to_lowercase();
        let t = l.trim_end_matches("am").trim_end_matches("pm").trim();
        l.strip_prefix("match ").is_some_and(digits) || (t != l && t.split('_').all(digits))
    };
    if matches!(parts.first(), Some(&"Highlight") | Some(&"Clip")) && parts.len() >= 2 {
        let mut others = Vec::new();
        for p in &parts[1..] {
            if matches!(*p, "Highlight" | "Clip") {
                continue; // "Clip - Highlight - …": a clip of a highlight
            } else if info.game.is_empty() && known_game(p).is_some() {
                info.game = p.to_string();
            } else if is_kda(p) {
                let n: Vec<i64> = p.split('_').filter_map(|x| x.parse().ok()).collect();
                info.kda = Some((n[0], n[1], n[2]));
            } else if let Some(s) = score_of(p) {
                info.score = Some(s);
            } else if matches!(p.to_lowercase().as_str(), "win" | "victory") {
                info.result = "win";
            } else if matches!(p.to_lowercase().as_str(), "loss" | "lose" | "defeat") {
                info.result = "loss";
            } else if !is_when(p) {
                others.push(title_case(p));
            }
        }
        // With a K/D/A, the first word is who I played (champion, agent, operator).
        if info.kda.is_some() && !others.is_empty() {
            info.pick = others.remove(0);
        }
        info.mode = others.join(" · ");
    } else {
        info.game = if parts.len() >= 2 { parts[0].to_string() } else { strip_date(parts[0]) };
    }
    info
}

/// Shorter imported videos are clips, not whole games.
const SHORTEST_GAME_SECS: f64 = 5.0 * 60.0;

/// What an Insights video is: "full", "highlight" or "clip". Insights' own
/// recordings are whole games; an imported video is one only if it is long
/// enough to be.
pub fn video_kind(v: &Video) -> &'static str {
    match v.kind.as_str() {
        "highlight" => "highlight",
        "clip" | "replay" => "clip",
        "imported" if v.duration < SHORTEST_GAME_SECS => "clip",
        _ => "full",
    }
}

/// Riftclip's game for an Insights video: by Overwolf's game id, else by the
/// game named in the file. Unknown games are "custom", listed under their name.
pub fn game_of(class: Option<i64>, name_game: &str) -> (&'static str, String) {
    match class {
        Some(5426) => return ("league", String::new()),
        Some(10826) => return ("r6", String::new()),
        Some(21640) => return ("valorant", String::new()),
        Some(22730) | Some(7764) => return ("cs2", String::new()),
        _ => {}
    }
    match known_game(name_game) {
        Some(g) => (g, String::new()),
        None if name_game.trim().is_empty() => ("custom", "Other game".into()),
        None => ("custom", name_game.trim().to_string()),
    }
}

/// A Valorant name as the kill feed shows it: without the #TAG, any case.
fn feed_name(name: &str) -> String {
    name.split('#').next().unwrap_or("").trim().to_lowercase()
}

/// Insights' events for a video, as Riftclip moments. `me` are my Valorant
/// names (main and alts, for the kill feed). Also returns the result when an
/// event says it.
pub fn moments(events: &[Event], me: &[String], duration: f64) -> (Vec<NewEvent>, &'static str) {
    let me: Vec<String> = me.iter().map(|n| feed_name(n)).filter(|n| !n.is_empty()).collect();
    let mut out = Vec::new();
    let mut result = "";
    for (i, e) in events.iter().enumerate() {
        let (ty, involvement, detail) = match (e.feature.as_str(), e.key.as_str()) {
            ("kill", "kill") => (EventType::ChampionKill, Involvement::Killer, "You got a kill".to_string()),
            ("kill", "assist") | ("assist", "assist") => (EventType::ChampionKill, Involvement::Assist, "You got an assist".to_string()),
            ("death", "death") => (EventType::ChampionKill, Involvement::Victim, "You died".to_string()),
            ("announcer", "victory") | ("match_info", "victory") => {
                result = "win";
                (EventType::GameEnd, Involvement::None, "Victory".to_string())
            }
            ("announcer", "defeat") | ("match_info", "defeat") => {
                result = "loss";
                (EventType::GameEnd, Involvement::None, "Defeat".to_string())
            }
            ("match_info", "kill_feed") => {
                let Some(v) = e.value.as_deref().and_then(|v| serde_json::from_str::<serde_json::Value>(v).ok()) else { continue };
                let attacker = v["attacker"].as_str().unwrap_or("").to_string();
                let victim = v["victim"].as_str().unwrap_or("").to_string();
                let is = |n: &str| me.contains(&feed_name(n));
                if is(&attacker) {
                    (EventType::ChampionKill, Involvement::Killer, format!("You killed {victim}"))
                } else if is(&victim) {
                    (EventType::ChampionKill, Involvement::Victim, format!("{attacker} killed you"))
                } else {
                    let mine = v["is_attacker_teammate"].as_bool().unwrap_or(false);
                    (EventType::ChampionKill, if mine { Involvement::Team } else { Involvement::Enemy }, format!("{attacker} killed {victim}"))
                }
            }
            _ => continue,
        };
        let t = if duration > 0.0 { e.timestamp.clamp(0.0, duration) } else { e.timestamp.max(0.0) };
        out.push(NewEvent { game_event_id: Some(i as i64 + 1), ty, involvement, rec_time: t, game_time: t, detail });
    }
    (out, result)
}

fn kda_of(events: &[NewEvent]) -> (i64, i64, i64) {
    let n = |inv| events.iter().filter(|e| e.ty == EventType::ChampionKill && e.involvement == inv).count() as i64;
    (n(Involvement::Killer), n(Involvement::Victim), n(Involvement::Assist))
}

/// Add Insights' new videos to the library. `db` is Insights' database.
pub fn sync(lib: &mut Library, db: &Path, valorant_names: &[String]) -> Result<Report, String> {
    let reader = Reader::open(db).map_err(|e| format!("could not open Insights' library at {}: {e}", db.display()))?;
    let videos = reader.videos().map_err(|e| format!("could not read Insights' library: {e}"))?;
    // Valorant names changed (an alt added, say): place the kill feed again.
    let mut names: Vec<String> = valorant_names.iter().map(|n| feed_name(n)).filter(|n| !n.is_empty()).collect();
    names.sort();
    names.dedup();
    let names_key = names.join("\n");
    if lib.get_value("insights_valorant_names").map_err(|e| e.to_string())?.unwrap_or_default() != names_key {
        rematch_valorant(lib, &reader, &videos, valorant_names).map_err(|e| e.to_string())?;
        lib.set_value("insights_valorant_names", &names_key).map_err(|e| e.to_string())?;
    }
    let known = lib.known_sources().map_err(|e| e.to_string())?;
    let mut report = Report::default();
    let present = |v: &Video| Path::new(&v.path).is_file();

    // Recordings (and videos with no recording to belong to) become matches.
    // A highlight belongs to its recording when that recording is (or will now
    // be) in the library: its file is still there, or it was added before.
    let mut recordings: HashSet<String> = HashSet::new();
    for v in videos.iter().filter(|v| matches!(v.kind.as_str(), "recording" | "imported")) {
        let in_library = known.contains(&source(&v.uuid));
        if (present(v) && !in_library) || in_library {
            recordings.insert(v.uuid.clone());
        }
    }
    for src in &known {
        if let Some(uuid) = src.strip_prefix("insights:").filter(|u| !u.contains('#')) {
            recordings.insert(uuid.to_string());
        }
    }
    // The recording a highlight or clip was cut from: the first of its
    // pieces that comes from a recording here (Insights doesn't always put
    // that piece first).
    let parent_of = |v: &Video| v.segments.iter().find(|s| recordings.contains(&s.source)).map(|s| s.source.clone());
    let has_parent = |v: &Video| parent_of(v).is_some();
    for v in &videos {
        let standalone = match v.kind.as_str() {
            "recording" | "imported" => true,
            "highlight" | "clip" => !has_parent(v),
            _ => false,
        };
        if !standalone || known.contains(&source(&v.uuid)) || !present(v) {
            continue;
        }
        let events = reader.events(&v.uuid).map_err(|e| e.to_string())?;
        add_match(lib, v, &events, valorant_names).map_err(|e| e.to_string())?;
        report.matches += 1;
    }

    // Highlights and clips cut from a recording that is here: clips of its match.
    for v in &videos {
        if !matches!(v.kind.as_str(), "highlight" | "clip") || !has_parent(v) || !present(v) {
            continue;
        }
        let Some(parent) = parent_of(v) else { continue };
        let Some(match_id) = lib.match_by_source(&source(&parent)).map_err(|e| e.to_string())? else { continue };
        if v.kind == "highlight" {
            describe_from_highlight(lib, match_id, v).map_err(|e| e.to_string())?;
        }
        // The file is its pieces one after another: piece n starts after
        // all the pieces before it.
        let mut offset = 0.0;
        for (n, seg) in v.segments.iter().enumerate() {
            let src = format!("{}#{n}", source(&v.uuid));
            let at = offset;
            offset += (seg.end - seg.start).max(0.0);
            if seg.source != parent {
                continue;
            }
            if known.contains(&src) {
                lib.set_clip_file_offset(&src, at).map_err(|e| e.to_string())?;
                continue;
            }
            let id = lib
                .insert_clip(&NewClip {
                    match_id: Some(match_id),
                    start: seg.start,
                    end: seg.end,
                    path: v.path.clone(),
                    thumbnail_path: None,
                    title: if v.kind == "clip" { "Insights clip".into() } else { "Highlight".into() },
                    auto: v.kind == "highlight",
                    created_at: v.created_at as i64,
                })
                .map_err(|e| e.to_string())?;
            lib.set_clip_source(id, &src).map_err(|e| e.to_string())?;
            lib.set_clip_file_offset(&src, at).map_err(|e| e.to_string())?;
            report.clips += 1;
        }
    }
    remove_duplicate_highlights(lib).map_err(|e| e.to_string())?;

    // Full recordings deleted since (to save space): the match keeps going
    // with its highlight video as the video to watch.
    for m in lib.list_matches().map_err(|e| e.to_string())? {
        let row = m.row;
        if row.source.starts_with("insights:") && row.recording_path.as_deref().is_some_and(|p| !Path::new(p).is_file()) {
            recording_gone(lib, &reader, &videos, &row, valorant_names).map_err(|e| e.to_string())?;
        }
    }

    enrich(lib, &reader).map_err(|e| e.to_string())?;

    // Matches added before the kind was kept: set it from Insights' list.
    let by_uuid: std::collections::HashMap<&str, &Video> = videos.iter().map(|v| (v.uuid.as_str(), v)).collect();
    for m in lib.list_matches().map_err(|e| e.to_string())? {
        let row = m.row;
        if !row.video_kind.is_empty() || !row.source.starts_with("insights:") {
            continue;
        }
        let uuid = row.source.trim_start_matches("insights:");
        let kind = match by_uuid.get(uuid) {
            // Its full recording was replaced by its highlight.
            Some(v) if row.recording_path.as_deref() != Some(v.path.as_str()) => "highlight",
            Some(v) => video_kind(v),
            None => continue,
        };
        lib.set_video_kind(row.id, kind).map_err(|e| e.to_string())?;
    }

    report.need_posters = lib
        .list_matches()
        .map_err(|e| e.to_string())?
        .into_iter()
        .filter(|m| m.row.game_mode == MODE && m.row.thumbnail_path.is_none() && m.row.recording_path.is_some())
        .map(|m| m.row.id)
        .collect();
    report.folders = folders_in_library(lib).map_err(|e| e.to_string())?;
    Ok(report)
}

/// A highlight added as a match of its own while its pieces are already
/// clips of its game's match (the same video twice in the list): take the
/// extra entry out of the library. Only the list entry goes; the video
/// file is Insights' and is never touched.
fn remove_duplicate_highlights(lib: &mut Library) -> library::Result<()> {
    let clips = lib.clips(None)?;
    for m in lib.list_matches()? {
        let row = m.row;
        if row.video_kind != "highlight" || !row.source.starts_with("insights:") {
            continue;
        }
        let prefix = format!("{}#", row.source);
        let elsewhere = clips.iter().any(|c| c.source.starts_with(&prefix) && c.match_id != Some(row.id));
        let own = clips.iter().any(|c| c.match_id == Some(row.id));
        if elsewhere && !own {
            lib.delete_match(row.id)?;
            lib.ignore_source(&row.source)?;
        }
    }
    Ok(())
}

/// A match's video file is gone: its highlight takes over if there is one
/// (and the match has no clips cut here, which are placed on the full
/// recording's timeline); else the match keeps its timeline without video.
fn recording_gone(lib: &mut Library, reader: &Reader, videos: &[Video], row: &library::MatchRow, names: &[String]) -> library::Result<()> {
    let uuid = row.source.trim_start_matches("insights:");
    let highlight = videos
        .iter()
        .find(|v| v.kind == "highlight" && Path::new(&v.path).is_file() && v.segments.iter().any(|s| s.source == uuid));
    let own_clips = lib.clips(Some(row.id))?.iter().any(|c| c.source.is_empty());
    match highlight {
        Some(h) if !own_clips => switch_to_highlight(lib, reader, row.id, &row.result, h, names),
        _ => lib.set_recording(row.id, None, 0),
    }
}

/// Insights' database as set in Settings (or its usual place).
pub fn db_path(settings: &library::AppSettings) -> Option<PathBuf> {
    settings.insights.db_path.clone().or_else(library::insights::default_db)
}

/// Stop using an Insights match's full recording (it is being deleted): its
/// highlight becomes the match's video, as when it is deleted in Insights.
/// The file itself is left alone. Returns true when the highlight took over.
pub fn release_recording(lib: &mut Library, match_id: i64) -> Result<bool, String> {
    let row = lib.get_match(match_id).map_err(|_| "That match no longer exists.".to_string())?;
    if row.recording_path.is_none() {
        return Ok(false);
    }
    let settings = lib.settings().map_err(|e| e.to_string())?;
    let opened = db_path(&settings).filter(|p| p.is_file()).and_then(|p| Reader::open(&p).ok());
    match opened.and_then(|r| r.videos().ok().map(|v| (r, v))) {
        Some((reader, videos)) => recording_gone(lib, &reader, &videos, &row, &settings.insights.valorant_names).map_err(|e| e.to_string())?,
        None => lib.set_recording(match_id, None, 0).map_err(|e| e.to_string())?,
    }
    let now = lib.get_match(match_id).map_err(|e| e.to_string())?;
    Ok(now.recording_path.is_some())
}

/// Delete an Insights match's full recording from disk at once (to save
/// space). Its highlight then becomes its video.
pub fn delete_recording_file(lib: &mut Library, match_id: i64) -> Result<(), String> {
    let row = lib.get_match(match_id).map_err(|_| "That match no longer exists.".to_string())?;
    let Some(path) = row.recording_path.clone() else { return Ok(()) };
    release_recording(lib, match_id)?;
    if Path::new(&path).is_file() {
        std::fs::remove_file(&path).map_err(|e| format!("Could not delete {path}: {e}"))?;
    }
    Ok(())
}

/// Fill in who I played, my K/D/A, map and mode from the match's highlight,
/// when its recording's name did not say.
fn describe_from_highlight(lib: &mut Library, match_id: i64, h: &Video) -> library::Result<()> {
    let name = read_name(&h.path);
    let m = lib.get_match(match_id)?;
    if m.champion.is_empty() && !name.pick.is_empty() {
        lib.set_match_champion(match_id, &name.pick)?;
    }
    if !name.mode.is_empty() && m.queue.starts_with("Insights") {
        lib.set_match_queue(match_id, &name.mode)?;
    }
    let result = if !name.result.is_empty() {
        name.result
    } else {
        match name.score {
            Some((a, b)) if a > b => "win",
            Some((a, b)) if a < b => "loss",
            _ => "",
        }
    };
    if m.result.is_empty() && !result.is_empty() {
        lib.set_match_result(match_id, result)?;
    }
    if let (Some((k, d, a)), false) = (name.kda, m.kda_manual) {
        let pick = if m.champion.is_empty() { name.pick.clone() } else { m.champion.clone() };
        // Only the score: the account and anything else already known stay.
        let mut players = lib.players(match_id)?;
        match players.iter_mut().find(|p| p.is_me) {
            Some(p) if (p.kills, p.deaths, p.assists) == (k, d, a) => return Ok(()),
            Some(p) => {
                (p.kills, p.deaths, p.assists) = (k, d, a);
                if p.champion.is_empty() {
                    p.champion = pick;
                }
            }
            None => players.push(PlayerRow { is_me: true, name: "You".into(), champion: pick, kills: k, deaths: d, assists: a, ..PlayerRow::default() }),
        }
        lib.set_players(match_id, &players)?;
    }
    Ok(())
}

/// The match's full recording is gone: its highlight becomes the video, with
/// the moments Insights logged in the highlight, and its pieces are no
/// longer separate clips.
fn switch_to_highlight(lib: &mut Library, reader: &Reader, match_id: i64, result: &str, h: &Video, names: &[String]) -> library::Result<()> {
    let prefix = format!("{}#", source(&h.uuid));
    for c in lib.clips(Some(match_id))? {
        if c.source.starts_with(&prefix) {
            lib.delete_clip(c.id)?;
        }
    }
    lib.clear_game_events(match_id)?;
    let (moments, _) = moments(&reader.events(&h.uuid)?, names, h.duration);
    for m in &moments {
        lib.insert_event(match_id, m)?;
    }
    let bytes = std::fs::metadata(&h.path).map(|m| m.len()).unwrap_or(0);
    lib.set_recording(match_id, Some(&h.path), bytes)?;
    lib.set_video_kind(match_id, "highlight")?;
    lib.finish_match(match_id, h.duration, result)?;
    Ok(())
}

/// Valorant matches already in the library get their kill feed placed again
/// with the current names (their K/D/A from the file name stays).
fn rematch_valorant(lib: &mut Library, reader: &Reader, videos: &[Video], names: &[String]) -> library::Result<()> {
    for v in videos {
        let Some(id) = lib.match_by_source(&source(&v.uuid))? else { continue };
        let events = reader.events(&v.uuid)?;
        if !events.iter().any(|e| e.key == "kill_feed") {
            continue;
        }
        lib.clear_game_events(id)?;
        for m in moments(&events, names, v.duration).0 {
            lib.insert_event(id, &m)?;
        }
    }
    Ok(())
}

/// Folders holding the Insights videos in the library (the library window
/// must be allowed to play from them).
pub fn folders_in_library(lib: &Library) -> library::Result<Vec<PathBuf>> {
    let mut out: HashSet<PathBuf> = HashSet::new();
    for m in lib.list_matches()? {
        if let (false, Some(p)) = (m.row.source.is_empty(), m.row.recording_path.as_deref()) {
            out.extend(Path::new(p).parent().map(Path::to_path_buf));
        }
    }
    for c in lib.clips(None)? {
        if !c.source.is_empty() {
            out.extend(Path::new(&c.path).parent().map(Path::to_path_buf));
        }
    }
    let mut v: Vec<PathBuf> = out.into_iter().collect();
    v.sort();
    Ok(v)
}

fn add_match(lib: &mut Library, v: &Video, events: &[Event], valorant_names: &[String]) -> library::Result<i64> {
    let name = read_name(&v.path);
    let (game, custom_name) = game_of(v.game_class.or(events.first().map(|e| e.game_class)), &name.game);
    let title = if game == "custom" { custom_name } else { name.pick.clone() };
    // Insights stamps a highlight when the match is over; a recording when it starts.
    let started_at = if v.kind == "highlight" { (v.created_at - v.duration).max(0.0) } else { v.created_at } as i64;
    let id = lib.insert_match(&NewMatch { started_at, champion: title.clone(), game_mode: MODE.into(), recording_path: Some(v.path.clone()) })?;
    let src = source(&v.uuid);
    lib.set_match_source(id, &src)?;
    lib.set_match_game(id, game)?;
    lib.set_video_kind(id, video_kind(v))?;
    let bytes = std::fs::metadata(&v.path).map(|m| m.len()).unwrap_or(0);
    lib.set_recording(id, Some(&v.path), bytes)?;
    let queue = match (v.kind.as_str(), name.mode.is_empty()) {
        ("highlight", true) => "Insights highlight".to_string(),
        ("highlight", false) => name.mode.clone(),
        ("clip", _) => "Insights clip".to_string(),
        (_, true) => "Insights".to_string(),
        (_, false) => name.mode.clone(),
    };
    lib.set_match_queue(id, &queue)?;

    let (moments, mut result) = moments(events, valorant_names, v.duration);
    for m in &moments {
        lib.insert_event(id, m)?;
    }
    if result.is_empty() {
        result = name.result;
    }
    if result.is_empty() {
        if let Some((a, b)) = name.score {
            result = if a > b { "win" } else if a < b { "loss" } else { "" };
        }
    }
    lib.finish_match(id, v.duration, result)?;
    lib.set_post_done(id)?;
    // My K/D/A: the file name's (whole match) when it has one; else what the moments show.
    let (k, d, a) = name.kda.unwrap_or_else(|| kda_of(&moments));
    lib.set_players(id, &[PlayerRow { is_me: true, name: "You".into(), champion: title, kills: k, deaths: d, assists: a, ..PlayerRow::default() }])?;
    Ok(id)
}

/// Make the pictures for Insights matches (from their videos; Insights' own
/// thumbnails are small). Skips any that fail.
pub fn make_posters(lib: &Library, ffmpeg: &Ffmpeg, base_dir: &Path, ids: &[i64]) -> usize {
    let dir = thumbs_dir(base_dir);
    if std::fs::create_dir_all(&dir).is_err() {
        return 0;
    }
    let mut done = 0;
    for &id in ids {
        let Ok(m) = lib.get_match(id) else { continue };
        let Some(rec) = m.recording_path.as_deref() else { continue };
        let thumb = dir.join(format!("insights-{}.jpg", m.source.trim_start_matches("insights:")));
        if ffmpeg.poster(Path::new(rec), crate::post::poster_time(m.duration), &thumb).is_ok() && lib.set_match_thumbnail(id, &path_string(&thumb)).is_ok() {
            done += 1;
        }
    }
    done
}

/// What Insights' game info says about a match: who I played, my K/D/A and
/// CS, the queue and the result.
#[derive(Debug, Default, Clone, PartialEq)]
pub struct Info {
    pub pick: String,
    pub kda: Option<(i64, i64, i64)>,
    pub cs: Option<i64>,
    pub queue: String,
    pub result: &'static str,
}

fn unquote(v: &str) -> String {
    serde_json::from_str::<String>(v).unwrap_or_else(|_| v.trim_matches('"').to_string())
}

fn number(v: &str) -> Option<i64> {
    unquote(v).trim().parse().ok()
}

/// Read Insights' game info for a video (League: champion, counters and the
/// end-of-game stats; Valorant: the outcome and counters).
pub fn game_info(reader: &Reader, video: &str, game: &str) -> Info {
    // A value that cannot be read counts as not logged.
    let get = |feature: &str, key: &str| reader.info(video, feature, key).ok().flatten();
    let mut info = Info::default();
    match game {
        "league" => {
            if let Some(v) = get("summoner_info", "champion") {
                info.pick = unquote(&v);
            }
            let k = get("kill", "kills").and_then(|v| number(&v));
            let d = get("death", "deaths").and_then(|v| number(&v));
            let a = get("assist", "assists").and_then(|v| number(&v));
            if k.is_some() || d.is_some() || a.is_some() {
                info.kda = Some((k.unwrap_or(0), d.unwrap_or(0), a.unwrap_or(0)));
            }
            if let Some(q) = get("matchState", "queueId").and_then(|v| number(&v)) {
                info.queue = league::lcu::queue_name(q).to_string();
            }
            // The end-of-game screen has the final numbers and the result.
            if let Some(v) = get("end_game", "lol_end_game_stats") {
                if let Ok(j) = serde_json::from_str::<serde_json::Value>(&v) {
                    let p = &j["localPlayer"];
                    let s = &p["stats"];
                    if let Some(name) = p["championName"].as_str().filter(|n| !n.is_empty()) {
                        info.pick = name.to_string();
                    }
                    if let (Some(k), Some(d), Some(a)) = (s["CHAMPIONS_KILLED"].as_i64(), s["NUM_DEATHS"].as_i64(), s["ASSISTS"].as_i64()) {
                        info.kda = Some((k, d, a));
                    }
                    if let Some(m) = s["MINIONS_KILLED"].as_i64() {
                        info.cs = Some(m + s["NEUTRAL_MINIONS_KILLED"].as_i64().unwrap_or(0));
                    }
                    info.result = match (s["WIN"].as_i64(), s["LOSE"].as_i64()) {
                        (Some(1), _) => "win",
                        (_, Some(1)) => "loss",
                        _ => "",
                    };
                }
            }
        }
        "valorant" => {
            if let Some(v) = get("match_info", "match_outcome") {
                info.result = match unquote(&v).to_lowercase().as_str() {
                    "victory" | "win" => "win",
                    "defeat" | "loss" | "lose" => "loss",
                    _ => "",
                };
            }
            let k = get("kill", "kills").and_then(|v| number(&v));
            let d = get("death", "deaths").and_then(|v| number(&v));
            let a = get("kill", "assists").and_then(|v| number(&v));
            if k.is_some() || d.is_some() || a.is_some() {
                info.kda = Some((k.unwrap_or(0), d.unwrap_or(0), a.unwrap_or(0)));
            }
        }
        _ => {}
    }
    info
}

/// Videos already looked at in this run of the app (their info does not change).
fn looked_at() -> &'static std::sync::Mutex<HashSet<String>> {
    static SEEN: std::sync::OnceLock<std::sync::Mutex<HashSet<String>>> = std::sync::OnceLock::new();
    SEEN.get_or_init(Default::default)
}

/// Fill in Insights matches that miss their champion, K/D/A or result from
/// the game info Insights logged while recording them (also for old games
/// the League client's match history no longer has). What was set by hand
/// stays. Returns how many matches changed.
pub fn enrich(lib: &mut Library, reader: &Reader) -> library::Result<usize> {
    let mut changed = 0;
    for m in lib.list_matches()? {
        let row = m.row;
        if !row.source.starts_with("insights:") || !matches!(row.game.as_str(), "league" | "valorant") {
            continue;
        }
        let missing_kda = !row.kda_manual && m.kills == 0 && m.deaths == 0 && m.assists == 0;
        let missing_pick = row.champion.is_empty() && row.game == "league";
        if !(missing_kda || missing_pick || row.result.is_empty()) {
            continue;
        }
        let uuid = row.source.trim_start_matches("insights:").to_string();
        if !looked_at().lock().unwrap().insert(uuid.clone()) {
            continue;
        }
        let info = game_info(reader, &uuid, &row.game);
        let mut did = false;
        if missing_pick && !info.pick.is_empty() {
            lib.set_match_champion(row.id, &info.pick)?;
            did = true;
        }
        if row.result.is_empty() && !info.result.is_empty() {
            lib.set_match_result(row.id, info.result)?;
            did = true;
        }
        if !info.queue.is_empty() && row.queue.starts_with("Insights") {
            lib.set_match_queue(row.id, &info.queue)?;
            did = true;
        }
        if let (true, Some((k, d, a))) = (missing_kda, info.kda) {
            let champion = if row.champion.is_empty() { info.pick.clone() } else { row.champion.clone() };
            let mut players = lib.players(row.id)?;
            match players.iter_mut().find(|p| p.is_me) {
                Some(p) => {
                    (p.kills, p.deaths, p.assists) = (k, d, a);
                    p.cs = info.cs.unwrap_or(p.cs);
                    if p.champion.is_empty() {
                        p.champion = champion;
                    }
                }
                None => players.push(PlayerRow { is_me: true, name: "You".into(), champion, kills: k, deaths: d, assists: a, cs: info.cs.unwrap_or(0), ..PlayerRow::default() }),
            }
            lib.set_players(row.id, &players)?;
            did = true;
        }
        changed += usize::from(did);
    }
    Ok(changed)
}

/// Most clip pictures made per run (the rest follow on the next runs).
const CLIP_PICTURES_PER_RUN: usize = 120;

/// Where in a clip its picture comes from: the last kill, death or assist in
/// it when the match's timeline has one, else two thirds in. Insights' pieces
/// end about a second after the kill, so the start only shows the lead-up.
fn picture_time(lib: &Library, c: &library::ClipRow) -> f64 {
    let moment = c
        .match_id
        .and_then(|m| lib.events(m).ok())
        .unwrap_or_default()
        .into_iter()
        .filter(|e| e.ty == EventType::ChampionKill && matches!(e.involvement, Involvement::Killer | Involvement::Victim | Involvement::Assist))
        .filter(|e| e.rec_time >= c.start && e.rec_time <= c.end)
        .map(|e| e.rec_time)
        .reduce(f64::max);
    // A moment right at the end can be past the last frame: step back a little.
    moment.map(|t| t.min(c.end - 0.3).max(c.start)).unwrap_or(c.start + (c.end - c.start) * 2.0 / 3.0)
}

/// Make pictures for Insights clips that have none, at the clip's kill (see
/// `picture_time`), from its match's full recording when that is there, else
/// from the clip's own file. Returns how many were made.
pub fn make_clip_pictures(lib: &Library, ffmpeg: &Ffmpeg, base_dir: &Path) -> usize {
    let dir = thumbs_dir(base_dir);
    if std::fs::create_dir_all(&dir).is_err() {
        return 0;
    }
    let Ok(clips) = lib.clips(None) else { return 0 };
    let mut done = 0;
    for c in clips.into_iter().filter(|c| !c.source.is_empty() && c.thumbnail_path.is_none()).take(CLIP_PICTURES_PER_RUN) {
        let recording = c.match_id.and_then(|m| lib.get_match(m).ok()).and_then(|m| m.recording_path).filter(|p| p != &c.path && Path::new(p).is_file());
        let at = picture_time(lib, &c);
        let (src, at) = match recording {
            Some(rec) => (rec, at),
            // The clip's own file starts at its start (or at its offset in it).
            None => (c.path.clone(), c.file_offset.unwrap_or(0.0) + (at - c.start).max(0.0)),
        };
        let thumb = dir.join(format!("insights-clip-{}.jpg", c.id));
        if ffmpeg.thumbnail(Path::new(&src), at, &thumb).is_ok() && lib.set_clip_thumbnail(c.id, &path_string(&thumb)).is_ok() {
            done += 1;
        } else {
            // Not possible (file unreadable): do not try again every minute.
            let _ = lib.set_clip_thumbnail(c.id, "");
        }
    }
    done
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn file_names() {
        let r6 = read_name(r"D:\Insights Capture Videos\Highlight - SMOKE - 8_5_2 - FORTRESS - 5 _ 4 - BOMB.mp4");
        assert_eq!(r6, NameInfo { pick: "Smoke".into(), game: String::new(), kda: Some((8, 5, 2)), score: Some((5, 4)), mode: "Fortress · Bomb".into(), result: "" });
        let clip = read_name(r"D:\x\Clip - Jinx - League of Legends - Match 1 - 3_54pm - 16_5_6 - Win - 5v5 Draft Pick.mp4");
        assert_eq!((clip.pick.as_str(), clip.game.as_str(), clip.kda, clip.result, clip.mode.as_str()), ("Jinx", "League of Legends", Some((16, 5, 6)), "win", "5v5 Draft Pick"));
        let r6clip = read_name(r"D:\x\Clip - Rainbow Six Siege - Match 5 - 10_59pm.mp4");
        assert_eq!((r6clip.pick.as_str(), r6clip.game.as_str(), r6clip.mode.as_str()), ("", "Rainbow Six Siege", ""));
        assert_eq!(game_of(None, "Tom Clancys Rainbow Six Siege").0, "r6");
        let copy = read_name(r"D:\x\Clip - Highlight - Rainbow 6 Siege - 5_03 PM (1).mp4");
        assert_eq!((copy.game.as_str(), copy.mode.as_str()), ("Rainbow 6 Siege", ""));
        assert_eq!(game_of(None, "Checkout my League of Legends gameplay recorded with Insights_gg-2025").0, "league");
        let lol = read_name(r"D:\x\Highlight - Kai'Sa - 7_8_6 - Ranked Solo.mp4");
        assert_eq!((lol.pick.as_str(), lol.kda, lol.mode.as_str()), ("Kai'Sa", Some((7, 8, 6)), "Ranked Solo"));
        let plain = read_name(r"D:\x\Highlight - Rainbow 6 Siege - 12_24 AM.mp4");
        assert_eq!((plain.pick.as_str(), plain.game.as_str(), plain.kda, plain.mode.as_str()), ("", "Rainbow 6 Siege", None, ""));
        assert_eq!(read_name(r"D:\x\League of Legends - 2026-10-30T21-05-06.mp4").game, "League of Legends");
        assert_eq!(read_name(r"D:\x\Insights Capture\Counter-Strike 2 10-22-2025_0-17-53-935.mp4").game, "Counter-Strike 2");
        assert_eq!(read_name(r"D:\x\The Finals 01-23-2026_23-20-40-253.mp4").game, "The Finals");
    }

    #[test]
    fn games() {
        assert_eq!(game_of(Some(10826), ""), ("r6", String::new()));
        assert_eq!(game_of(None, "Counter-Strike 2"), ("cs2", String::new()));
        assert_eq!(game_of(Some(21940), "Starsector"), ("custom", "Starsector".into()));
    }

    #[test]
    fn valorant_kill_feed() {
        let ev = |t: f64, v: &str| Event { timestamp: t, occurred_at: 0.0, game_class: 21640, feature: "match_info".into(), key: "kill_feed".into(), value: Some(v.into()) };
        let events = vec![
            ev(5.0, r#"{"attacker":"Justin","victim":"Foe","is_attacker_teammate":true}"#),
            ev(9.0, r#"{"attacker":"Foe","victim":"justin","is_attacker_teammate":false}"#),
            ev(12.0, r#"{"attacker":"Mate","victim":"Foe2","is_attacker_teammate":true}"#),
        ];
        let (m, _) = moments(&events, &["Justin#NA1".to_string(), "MyAlt".to_string()], 60.0);
        let got: Vec<(Involvement, &str)> = m.iter().map(|e| (e.involvement, e.detail.as_str())).collect();
        assert_eq!(got, vec![(Involvement::Killer, "You killed Foe"), (Involvement::Victim, "Foe killed you"), (Involvement::Team, "Mate killed Foe2")]);
    }
}
