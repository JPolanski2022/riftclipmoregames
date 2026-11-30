//! Reading the clip details Outplayed keeps: its library backups
//! (`%APPDATA%\Overwolf\<Outplayed's id>\media-db-backup\library-*.json`).
//!
//! Each game ("session") there has the champion played, kills, deaths,
//! assists and the result, and each clip ("media") its file path, its place
//! in the game and the moments in it (kill, death, assist …, timed in ms from
//! the clip's start). Parts of the file are JSON stored inside JSON strings,
//! so every string that looks like JSON is opened up too.

use league::{EventType, Involvement};
use library::{Library, NewEvent, PlayerRow};
use serde_json::Value;
use std::collections::HashMap;
use std::path::PathBuf;

/// Outplayed's Overwolf app id (its folder name under Overwolf's AppData).
const APP_ID: &str = "cghphpbjeabdkomiphingnegihoigeggcfphdofo";

#[derive(Debug, Clone, PartialEq)]
pub struct Session {
    pub id: String,
    /// Data Dragon id, e.g. "DrMundo".
    pub champion: String,
    pub kills: i64,
    pub deaths: i64,
    pub assists: i64,
    pub win: Option<bool>,
    /// When the game started, Unix seconds (0 if not recorded).
    pub start: i64,
}

/// One clip as Outplayed recorded it.
#[derive(Debug, Clone, PartialEq)]
pub struct Media {
    pub session: String,
    /// Where Outplayed saved it (it may have been moved since).
    pub path: String,
    /// Seconds from the game's start.
    pub start: f64,
    pub end: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Moment {
    /// "kill", "death", "assist", …
    pub kind: String,
    /// Seconds from the clip's start.
    pub at: f64,
    /// e.g. "double_kill", from the moment's data when given.
    pub label: String,
}

#[derive(Debug, Clone, Default)]
pub struct Meta {
    pub sessions: HashMap<String, Session>,
    /// Clip file name (lower case) -> (session id, moments in it).
    pub clips: HashMap<String, (String, Vec<Moment>)>,
    /// Every League clip Outplayed recorded, once each.
    pub media: Vec<Media>,
}

impl Meta {
    pub fn is_empty(&self) -> bool {
        self.clips.is_empty()
    }
}

/// Outplayed's library backups, newest first.
pub fn backup_files() -> Vec<PathBuf> {
    let Some(appdata) = std::env::var_os("APPDATA") else { return Vec::new() };
    let dir = PathBuf::from(appdata).join("Overwolf").join(APP_ID).join("media-db-backup");
    let mut files: Vec<PathBuf> = std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|e| e == "json"))
        .collect();
    files.sort();
    files.reverse(); // names carry the date
    files
}

fn file_name(path: &str) -> Option<String> {
    let name = path.rsplit(['\\', '/']).next()?.trim();
    (!name.is_empty()).then(|| name.to_lowercase())
}

/// Visit every object, also inside strings that hold JSON.
fn walk(v: &Value, visit: &mut dyn FnMut(&serde_json::Map<String, Value>)) {
    match v {
        Value::Object(o) => {
            visit(o);
            for x in o.values() {
                walk(x, visit);
            }
        }
        Value::Array(a) => {
            for x in a {
                walk(x, visit);
            }
        }
        Value::String(s) => {
            let t = s.trim_start();
            if (t.starts_with('{') || t.starts_with('[')) && t.len() > 2 {
                if let Ok(inner) = serde_json::from_str::<Value>(t) {
                    walk(&inner, visit);
                }
            }
        }
        _ => {}
    }
}

fn num(v: Option<&Value>) -> Option<f64> {
    v.and_then(|x| x.as_f64().or_else(|| x.as_str().and_then(|s| s.parse().ok())))
}

/// Add what one backup file holds (earlier additions win).
pub fn read_into(meta: &mut Meta, json: &str) -> serde_json::Result<()> {
    let root: Value = serde_json::from_str(json)?;
    walk(&root, &mut |o| {
        let (Some(info), Some(medias)) = (o.get("info").and_then(Value::as_object), o.get("medias").and_then(Value::as_array)) else { return };
        if info.get("gameMode").and_then(Value::as_str) != Some("lol") {
            return;
        }
        // "id" names one game ("<app session>_<n>"); "sessionId" does not
        // reliably, so it is only a fallback.
        let id = match o.get("id").or_else(|| o.get("sessionId")) {
            Some(Value::String(s)) => s.clone(),
            Some(v) => v.to_string(),
            None => return,
        };
        let count = |k: &str| num(info.get(k)).unwrap_or(0.0) as i64;
        meta.sessions.entry(id.clone()).or_insert_with(|| Session {
            id: id.clone(),
            champion: info.get("selectedChampion").and_then(Value::as_str).unwrap_or("").to_string(),
            kills: count("killCount"),
            deaths: count("deathCount"),
            assists: count("assistCount"),
            win: info.get("isVictory").and_then(Value::as_bool),
            start: num(o.get("startTime")).map_or(0, |ms| (ms / 1000.0) as i64),
        });
        for m in medias {
            let Some(name) = m.get("path").or_else(|| m.get("url")).and_then(Value::as_str).and_then(file_name) else { continue };
            if !meta.clips.contains_key(&name) {
                if let Some(path) = m.get("path").and_then(Value::as_str) {
                    let start = num(m.get("startTime")).unwrap_or(0.0);
                    meta.media.push(Media { session: id.clone(), path: path.to_string(), start, end: num(m.get("endTime")).unwrap_or(start) });
                }
            }
            let moments = m
                .get("events")
                .and_then(Value::as_array)
                .map(|evs| {
                    evs.iter()
                        .filter_map(|e| {
                            let kind = e.get("type").and_then(Value::as_str)?.to_string();
                            let at = num(e.get("time"))? / 1000.0;
                            let label = e
                                .get("data")
                                .and_then(|d| match d {
                                    Value::String(s) => serde_json::from_str::<Value>(s).ok(),
                                    other => Some(other.clone()),
                                })
                                .and_then(|d| d.get("label").and_then(Value::as_str).map(str::to_string))
                                .unwrap_or_default();
                            Some(Moment { kind, at, label })
                        })
                        .collect()
                })
                .unwrap_or_default();
            meta.clips.entry(name).or_insert((id.clone(), moments));
        }
    });
    Ok(())
}

/// Read all of Outplayed's backups (the newest first, so its details win).
pub fn load() -> Meta {
    let mut meta = Meta::default();
    for f in backup_files() {
        if let Ok(text) = std::fs::read_to_string(&f) {
            let _ = read_into(&mut meta, &text);
        }
    }
    meta
}

/// "DrMundo" -> "Dr Mundo" when no proper name is known.
fn spaced(dd: &str) -> String {
    let mut out = String::new();
    for (i, c) in dd.chars().enumerate() {
        if i > 0 && c.is_uppercase() {
            out.push(' ');
        }
        out.push(c);
    }
    out
}

fn moment_event(m: &Moment, champion: &str) -> Option<(EventType, Involvement, String)> {
    let label = m.label.to_lowercase();
    let multi = ["double", "triple", "quadra", "penta"].iter().find(|w| label.contains(*w));
    Some(match m.kind.as_str() {
        "kill" if multi.is_some() => {
            let w = multi.unwrap();
            (EventType::Multikill, Involvement::Killer, format!("{}{} kill by {champion}", w[..1].to_uppercase(), &w[1..]))
        }
        "kill" => (EventType::ChampionKill, Involvement::Killer, format!("{champion} got a kill")),
        "death" => (EventType::ChampionKill, Involvement::Victim, format!("{champion} died")),
        "assist" => (EventType::ChampionKill, Involvement::Assist, format!("{champion} got an assist")),
        _ => return None,
    })
}

#[derive(Debug, Default, PartialEq)]
pub struct Applied {
    pub matches: usize,
    pub moments: usize,
}

/// Fill in imported matches from Outplayed's details: champion, my K/D/A and
/// the moments in each clip, placed on the match timeline. Outplayed's
/// records are taken as right for its own games, so they replace what an
/// earlier fill put there. Its win/loss is not reliable, so imported matches
/// have no result. Moments are not added twice.
pub fn apply(lib: &mut Library, meta: &Meta, champion_name: &dyn Fn(&str) -> Option<String>) -> library::Result<Applied> {
    let mut applied = Applied::default();
    let matches: Vec<_> = lib.list_matches()?.into_iter().map(|m| m.row).filter(|m| m.game_mode == crate::import::MODE).collect();
    for m in matches {
        let clips = lib.clips(Some(m.id))?;
        let mut session: Option<&Session> = None;
        let mut events = Vec::new();
        for c in &clips {
            let Some(name) = file_name(&c.path) else { continue };
            let Some((sid, moments)) = meta.clips.get(&name) else { continue };
            session = session.or_else(|| meta.sessions.get(sid));
            for (i, mo) in moments.iter().enumerate() {
                events.push((c.id, i, c.start + mo.at, mo.clone()));
            }
        }
        let Some(s) = session else { continue };
        let champion = champion_name(&s.champion).unwrap_or_else(|| spaced(&s.champion));
        let mut changed = false;
        if !champion.is_empty() && m.champion != champion {
            lib.set_match_champion(m.id, &champion)?;
            changed = true;
        }
        if !m.result.is_empty() {
            lib.set_match_result(m.id, "")?;
            changed = true;
        }
        let me = PlayerRow { is_me: true, champion: champion.clone(), kills: s.kills, deaths: s.deaths, assists: s.assists, ..Default::default() };
        let players = lib.players(m.id)?;
        let same = players.len() == 1 && players[0].champion == me.champion && (players[0].kills, players[0].deaths, players[0].assists) == (me.kills, me.deaths, me.assists);
        if !same {
            lib.set_players(m.id, &[me])?;
            changed = true;
        }
        for (clip_id, i, at, mo) in events {
            let Some((ty, involvement, detail)) = moment_event(&mo, &champion) else { continue };
            // A fixed id per clip and moment, so running again adds nothing.
            let id = 50_000_000 + clip_id * 100 + i as i64;
            let before = lib.events(m.id)?.len();
            lib.insert_event(m.id, &NewEvent { game_event_id: Some(id), ty, involvement, rec_time: at, game_time: at, detail })?;
            if lib.events(m.id)?.len() > before {
                applied.moments += 1;
            }
        }
        if changed {
            applied.matches += 1;
        }
    }
    Ok(applied)
}

/// Paths of Outplayed's backups, for the log.
pub fn describe(files: &[PathBuf]) -> String {
    files.iter().filter_map(|p| p.file_name().map(|n| n.to_string_lossy().into_owned())).collect::<Vec<_>>().join(", ")
}

#[cfg(test)]
mod tests {
    use super::*;
    use library::{NewClip, NewMatch};

    /// The shape seen in a real backup: the session list is JSON inside a string.
    fn backup() -> String {
        let session = serde_json::json!({
            "index": 1, "gameId": 5426, "id": "2f27_1", "sessionId": "9999",
            "info": {"gameMode": "lol", "selectedChampion": "DrMundo", "lobbySize": 8, "killCount": 16, "assistCount": 8, "deathCount": 5, "isVictory": true},
            "captureMode": "highlights", "startTime": 1767752121350i64, "endTime": 1767753710745i64,
            "medias": [
                {"startTime": 40.65, "endTime": 63.88, "type": "replay",
                 "path": "C:\\Users\\me\\Videos\\Overwolf\\Outplayed\\League of Legends\\League of Legends_01-06-2026_21-15-12-558\\League of Legends 01-06-2026 21-16-14-493_0.mp4",
                 "events": [
                    {"type": "kill", "time": 12489, "data": "{\r\n  \"label\": \"kill\",\r\n  \"count\": \"1\"\r\n}"},
                    {"type": "death", "time": 20195, "data": "{\r\n  \"count\": \"1\"\r\n}"}]},
                {"startTime": 142.65, "endTime": 163.68, "type": "replay",
                 "path": "C:\\Users\\me\\Videos\\Overwolf\\Outplayed\\League of Legends\\League of Legends_01-06-2026_21-15-12-558\\League of Legends 01-06-2026 21-17-56-985_0.mp4",
                 "events": [{"type": "kill", "time": 9000, "data": "{\"label\": \"double_kill\"}"}]}
            ]
        });
        let other = serde_json::json!({"sessionId": "cs", "info": {"gameMode": "cs2"}, "medias": [{"path": "x\\cs.mp4"}]});
        // Another game with the same sessionId (as seen in real backups): its own id keeps it apart.
        let next = serde_json::json!({
            "id": "2f27_2", "sessionId": "9999",
            "info": {"gameMode": "lol", "selectedChampion": "Viktor", "killCount": 3, "assistCount": 4, "deathCount": 5, "isVictory": false},
            "medias": [{"startTime": 10.0, "endTime": 30.0, "path": "C:\\x\\League of Legends 01-06-2026 22-10-00-000_0.mp4", "events": []}]
        });
        serde_json::json!({"version": 3, "sessions": serde_json::to_string(&vec![session, other, next]).unwrap()}).to_string()
    }

    #[test]
    fn reads_sessions_and_clips_from_a_backup() {
        let mut meta = Meta::default();
        read_into(&mut meta, &backup()).unwrap();
        assert_eq!(meta.sessions.len(), 2, "only League, one per game");
        let s = &meta.sessions["2f27_1"];
        assert_eq!((s.champion.as_str(), s.kills, s.deaths, s.assists, s.win), ("DrMundo", 16, 5, 8, Some(true)));
        let (sid, moments) = &meta.clips["league of legends 01-06-2026 21-16-14-493_0.mp4"];
        assert_eq!(sid, "2f27_1");
        assert_eq!(meta.sessions[&meta.clips["league of legends 01-06-2026 22-10-00-000_0.mp4"].0].champion, "Viktor");
        assert_eq!(moments.len(), 2);
        assert!((moments[0].at - 12.489).abs() < 1e-6 && moments[1].kind == "death");
        assert_eq!(meta.clips["league of legends 01-06-2026 21-17-56-985_0.mp4"].1[0].label, "double_kill");
        assert_eq!(meta.media.len(), 3);
        assert_eq!((meta.media[0].start, meta.media[0].session.as_str()), (40.65, "2f27_1"));
        assert!(meta.media[0].path.ends_with("21-16-14-493_0.mp4"));
        assert_eq!(s.start, 1_767_752_121);
    }

    #[test]
    fn fills_in_imported_matches() {
        let mut meta = Meta::default();
        read_into(&mut meta, &backup()).unwrap();
        let mut lib = Library::open_in_memory().unwrap();
        // As left by an earlier fill: a wrong champion and a result.
        let id = lib.insert_match(&NewMatch { started_at: 1, champion: "Garen".into(), game_mode: crate::import::MODE.into(), recording_path: None }).unwrap();
        lib.finish_match(id, 200.0, "loss").unwrap();
        let clip = |start: f64, name: &str| NewClip { match_id: Some(id), start, end: start + 20.0, path: format!("C:\\Riftclip\\clips\\x\\{name}"), thumbnail_path: None, title: "c".into(), auto: true, created_at: 1 };
        lib.insert_clip(&clip(50.0, "League of Legends 01-06-2026 21-16-14-493_0.mp4")).unwrap();
        lib.insert_clip(&clip(150.0, "League of Legends 01-06-2026 21-17-56-985_0.mp4")).unwrap();
        let names = |dd: &str| (dd == "DrMundo").then(|| "Dr. Mundo".to_string());

        let a = apply(&mut lib, &meta, &names).unwrap();
        assert_eq!(a, Applied { matches: 1, moments: 3 });
        let m = lib.get_match(id).unwrap();
        assert_eq!((m.champion.as_str(), m.result.as_str()), ("Dr. Mundo", ""), "Outplayed's champion; no result");
        let me = &lib.players(id).unwrap()[0];
        assert_eq!((me.kills, me.deaths, me.assists), (16, 5, 8));
        let listed = &lib.list_matches().unwrap()[0];
        assert_eq!((listed.kills, listed.deaths, listed.assists), (1, 1, 0), "moments now count in the list");
        let ev: Vec<(i64, String)> = lib.events(id).unwrap().into_iter().map(|e| ((e.rec_time * 10.0).round() as i64, e.detail)).collect();
        assert_eq!(ev, vec![(625, "Dr. Mundo got a kill".to_string()), (702, "Dr. Mundo died".to_string()), (1590, "Double kill by Dr. Mundo".to_string())]);
        // Again: nothing new.
        assert_eq!(apply(&mut lib, &meta, &names).unwrap(), Applied { matches: 0, moments: 0 });
    }
}
