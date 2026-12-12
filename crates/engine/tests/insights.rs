//! Insights Capture's library, shown in Riftclip: a synthetic Insights
//! database with the real schema's tables.

use engine::insights::{sync, MODE};
use league::{EventType, Involvement};
use library::Library;
use std::path::Path;

fn insights_db(dir: &Path, videos: &[(&str, &str, f64, f64, &str, Option<i64>)]) -> std::path::PathBuf {
    let path = dir.join("db.sqlite3");
    let c = rusqlite::Connection::open(&path).unwrap();
    c.execute_batch(
        r#"CREATE TABLE "video" ("uuid" uuid not null primary key, "type" varchar not null, "created_at" real not null, "duration" real not null, "file_path" varchar not null, "size" integer not null, "user_provided_name" varchar, "encode_skip_ratio" real);
           CREATE TABLE "video_game_event" ("video_uuid" uuid not null, "timestamp" real not null, "occurred_at" real not null, "game_class_id" integer not null, "feature" text not null, "key" text not null, "value" text);
           CREATE TABLE "video_game_info_internal" ("video_uuid" uuid not null, "id_type" text not null, "game_id" integer not null);
           CREATE TABLE "video_clip" ("video_uuid" uuid not null, "source_video_uuid" uuid, "start_time" real not null, "end_time" real not null, "source_start_time" real, "source_end_time" real);
           CREATE TABLE "video_recycled_at" ("video_uuid" uuid not null, "recycled_at" real);"#,
    )
    .unwrap();
    for (uuid, kind, created, dur, name, game) in videos {
        let file = dir.join(name);
        std::fs::write(&file, b"video").unwrap();
        c.execute("INSERT INTO video VALUES (?1, ?2, ?3, ?4, ?5, 5, NULL, NULL)", rusqlite::params![uuid, kind, created, dur, file.to_string_lossy()]).unwrap();
        if let Some(g) = game {
            c.execute("INSERT INTO video_game_info_internal VALUES (?1, 'overwolf_game_class_id', ?2)", rusqlite::params![uuid, g]).unwrap();
        }
    }
    path
}

fn event(c: &rusqlite::Connection, video: &str, t: f64, game: i64, feature: &str, key: &str, value: Option<&str>) {
    c.execute("INSERT INTO video_game_event VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)", rusqlite::params![video, t, 1_800_000_000.0 + t, game, feature, key, value]).unwrap();
}

#[test]
fn insights_videos_become_matches_and_clips() {
    let dir = tempfile::tempdir().unwrap();
    let db = insights_db(
        dir.path(),
        &[
            ("rec1", "recording", 1_800_000_000.0, 1800.0, "VALORANT - 2026-11-03T04-15-57.mp4", Some(21640)),
            ("hl1", "highlight", 1_800_001_900.0, 40.0, "Highlight - Veto - Haven - 34_20_5 - Competitive.mp4", Some(21640)),
            ("hl2", "highlight", 1_800_100_000.0, 58.0, "Highlight - SMOKE - 8_5_2 - FORTRESS - 5 _ 4 - BOMB.mp4", Some(10826)),
            ("rec2", "recording", 1_800_200_000.0, 3600.0, "Starsector - 2026-11-08T18-31-17.mp4", Some(21940)),
            ("gone", "recording", 1_800_300_000.0, 60.0, "Deleted - 2026-11-09T00-00-00.mp4", None),
        ],
    );
    {
        let c = rusqlite::Connection::open(&db).unwrap();
        // The Valorant recording: my kill, my death, someone else's kill.
        event(&c, "rec1", 100.0, 21640, "match_info", "kill_feed", Some(r#"{"attacker":"Justin","victim":"Foe","is_attacker_teammate":true}"#));
        event(&c, "rec1", 200.0, 21640, "match_info", "kill_feed", Some(r#"{"attacker":"Foe","victim":"Justin","is_attacker_teammate":false}"#));
        event(&c, "rec1", 210.0, 21640, "counters", "match_clock", Some("1"));
        // Its highlight: two segments of the recording.
        c.execute("INSERT INTO video_clip VALUES ('hl1', 'rec1', 0, 8, 92, 100)", []).unwrap();
        c.execute("INSERT INTO video_clip VALUES ('hl1', 'rec1', 8, 16, 192, 200)", []).unwrap();
        // The R6 highlight has no recording: a match of its own.
        event(&c, "hl2", 7.0, 10826, "kill", "kill", Some("null"));
        event(&c, "hl2", 15.0, 10826, "death", "death", Some("null"));
        c.execute("INSERT INTO video_recycled_at VALUES ('gone', 1)", []).unwrap();
    }

    let lib_dir = tempfile::tempdir().unwrap();
    let mut lib = Library::open(&lib_dir.path().join("t.db")).unwrap();
    let names = vec!["Justin#NA1".to_string()];
    let r = sync(&mut lib, &db, &names).unwrap();
    assert_eq!((r.matches, r.clips), (3, 2));
    assert_eq!(r.folders, vec![dir.path().to_path_buf()]);

    let mut ms = lib.list_matches().unwrap();
    ms.sort_by_key(|m| m.row.started_at);
    let rows: Vec<(&str, &str, &str, &str, i64, i64, i64)> = ms
        .iter()
        .map(|m| (m.row.game.as_str(), m.row.champion.as_str(), m.row.queue.as_str(), m.row.result.as_str(), m.kills, m.deaths, m.assists))
        .collect();
    assert_eq!(
        rows,
        vec![
            ("valorant", "Veto", "Haven · Competitive", "", 34, 20, 5),
            ("r6", "Smoke", "Fortress · Bomb", "win", 8, 5, 2),
            ("custom", "Starsector", "Insights", "", 0, 0, 0),
        ]
    );
    assert!(ms.iter().all(|m| m.row.game_mode == MODE && m.row.source.starts_with("insights:")));

    let val = &ms[0].row;
    let ev: Vec<(EventType, Involvement, f64)> = lib.events(val.id).unwrap().iter().map(|e| (e.ty, e.involvement, e.rec_time)).collect();
    assert_eq!(ev, vec![(EventType::ChampionKill, Involvement::Killer, 100.0), (EventType::ChampionKill, Involvement::Victim, 200.0)]);
    let clips: Vec<(f64, f64, bool)> = lib.clips(Some(val.id)).unwrap().iter().map(|c| (c.start, c.end, c.auto)).collect();
    assert_eq!(clips, vec![(92.0, 100.0, true), (192.0, 200.0, true)]);

    // Insights' recordings are never deleted by the retention rules.
    assert!(lib.recordings().unwrap().is_empty());
    // Nothing new: nothing added twice.
    let again = sync(&mut lib, &db, &names).unwrap();
    assert_eq!((again.matches, again.clips, again.folders), (0, 0, r.folders.clone()));

    // Removing a match keeps Insights' file and does not bring it back.
    let r6 = ms[1].row.clone();
    engine::manage::delete_match(&lib, r6.id).unwrap();
    assert!(Path::new(r6.recording_path.as_deref().unwrap()).is_file());
    engine::manage::delete_recording(&lib, val.id).unwrap();
    assert!(Path::new(val.recording_path.as_deref().unwrap()).is_file());
    assert_eq!(sync(&mut lib, &db, &names).unwrap().matches, 0);
}

#[test]
fn adding_an_alt_places_the_kill_feed_again() {
    let dir = tempfile::tempdir().unwrap();
    let db = insights_db(dir.path(), &[("rec1", "recording", 1_800_000_000.0, 600.0, "VALORANT - 2026-11-03T04-15-57.mp4", Some(21640))]);
    {
        let c = rusqlite::Connection::open(&db).unwrap();
        event(&c, "rec1", 100.0, 21640, "match_info", "kill_feed", Some(r#"{"attacker":"AltName","victim":"Foe","is_attacker_teammate":true}"#));
    }
    let lib_dir = tempfile::tempdir().unwrap();
    let mut lib = Library::open(&lib_dir.path().join("t.db")).unwrap();
    sync(&mut lib, &db, &["Justin#NA1".to_string()]).unwrap();
    let id = lib.list_matches().unwrap()[0].row.id;
    let mark = lib.events(id).unwrap();
    assert_eq!(mark[0].involvement, Involvement::Team);
    sync(&mut lib, &db, &["Justin#NA1".to_string(), "altname#EUW".to_string()]).unwrap();
    let ev = lib.events(id).unwrap();
    assert_eq!((ev.len(), ev[0].involvement, ev[0].detail.as_str()), (1, Involvement::Killer, "You killed Foe"));
}

#[test]
fn highlights_stand_in_for_deleted_recordings() {
    let dir = tempfile::tempdir().unwrap();
    let db = insights_db(
        dir.path(),
        &[
            ("rec1", "recording", 1_800_000_000.0, 1800.0, "Rainbow 6 Siege - 2026-11-03T04-15-57.mp4", Some(10826)),
            ("hl1", "highlight", 1_800_001_900.0, 16.0, "Highlight - SMOKE - 8_5_2 - FORTRESS - 5 _ 4 - BOMB.mp4", Some(10826)),
            ("rec2", "recording", 1_800_100_000.0, 1500.0, "Rainbow 6 Siege - 2026-11-04T04-15-57.mp4", Some(10826)),
            ("hl2", "highlight", 1_800_101_600.0, 8.0, "Highlight - ASH - 3_4_1 - BANK - 2 _ 4 - BOMB.mp4", Some(10826)),
        ],
    );
    {
        let c = rusqlite::Connection::open(&db).unwrap();
        c.execute("INSERT INTO video_clip VALUES ('hl1', 'rec1', 0, 8, 92, 100)", []).unwrap();
        c.execute("INSERT INTO video_clip VALUES ('hl1', 'rec1', 8, 16, 192, 200)", []).unwrap();
        c.execute("INSERT INTO video_clip VALUES ('hl2', 'rec2', 0, 8, 50, 58)", []).unwrap();
        event(&c, "rec1", 96.0, 10826, "kill", "kill", Some("null"));
        event(&c, "hl1", 4.0, 10826, "kill", "kill", Some("null"));
        event(&c, "hl2", 4.0, 10826, "kill", "kill", Some("null"));
    }
    // rec2 was deleted before Riftclip saw it.
    std::fs::remove_file(dir.path().join("Rainbow 6 Siege - 2026-11-04T04-15-57.mp4")).unwrap();

    let lib_dir = tempfile::tempdir().unwrap();
    let mut lib = Library::open(&lib_dir.path().join("t.db")).unwrap();
    sync(&mut lib, &db, &[]).unwrap();
    let mut ms = lib.list_matches().unwrap();
    ms.sort_by_key(|m| m.row.started_at);
    assert_eq!(ms.len(), 2);
    // The recording is here: the highlight's name fills the match in; its pieces are clips.
    let (m1, m2) = (&ms[0], &ms[1]);
    assert_eq!((m1.row.champion.as_str(), m1.row.queue.as_str(), m1.row.result.as_str(), m1.kills, m1.deaths), ("Smoke", "Fortress · Bomb", "win", 8, 5));
    assert_eq!(lib.clips(Some(m1.row.id)).unwrap().len(), 2);
    // Its recording was already gone: the highlight is the match.
    assert!(m2.row.recording_path.as_deref().unwrap().ends_with("Highlight - ASH - 3_4_1 - BANK - 2 _ 4 - BOMB.mp4"));
    assert_eq!((m2.row.champion.as_str(), m2.row.result.as_str()), ("Ash", "loss"));

    // Now rec1 is deleted too: its highlight takes over.
    std::fs::remove_file(dir.path().join("Rainbow 6 Siege - 2026-11-03T04-15-57.mp4")).unwrap();
    sync(&mut lib, &db, &[]).unwrap();
    let m = lib.get_match(m1.row.id).unwrap();
    assert!(m.recording_path.as_deref().unwrap().ends_with("Highlight - SMOKE - 8_5_2 - FORTRESS - 5 _ 4 - BOMB.mp4"));
    assert_eq!((m.duration, m.result.as_str()), (16.0, "win"));
    assert!(lib.clips(Some(m.id)).unwrap().is_empty());
    let ev: Vec<f64> = lib.events(m.id).unwrap().iter().map(|e| e.rec_time).collect();
    assert_eq!(ev, vec![4.0]);
    assert_eq!(lib.list_matches().unwrap().len(), 2);
}

#[test]
fn deleting_insights_files_on_request() {
    let dir = tempfile::tempdir().unwrap();
    let db = insights_db(
        dir.path(),
        &[
            ("rec1", "recording", 1_800_000_000.0, 1800.0, "Rainbow 6 Siege - 2026-11-03T04-15-57.mp4", Some(10826)),
            ("hl1", "highlight", 1_800_001_900.0, 16.0, "Highlight - SMOKE - 8_5_2 - FORTRESS - 5 _ 4 - BOMB.mp4", Some(10826)),
            ("rec2", "recording", 1_800_100_000.0, 1500.0, "Rainbow 6 Siege - 2026-11-04T04-15-57.mp4", Some(10826)),
            ("hl2", "highlight", 1_800_101_600.0, 16.0, "Highlight - ASH - 3_4_1 - BANK - 2 _ 4 - BOMB.mp4", Some(10826)),
        ],
    );
    {
        let c = rusqlite::Connection::open(&db).unwrap();
        c.execute("INSERT INTO video_clip VALUES ('hl1', 'rec1', 0, 8, 92, 100)", []).unwrap();
        c.execute("INSERT INTO video_clip VALUES ('hl1', 'rec1', 8, 16, 192, 200)", []).unwrap();
        c.execute("INSERT INTO video_clip VALUES ('hl2', 'rec2', 0, 8, 50, 58)", []).unwrap();
        c.execute("INSERT INTO video_clip VALUES ('hl2', 'rec2', 8, 16, 70, 78)", []).unwrap();
        event(&c, "hl1", 4.0, 10826, "kill", "kill", Some("null"));
    }
    let lib_dir = tempfile::tempdir().unwrap();
    let mut lib = Library::open(&lib_dir.path().join("t.db")).unwrap();
    let mut settings = lib.settings().unwrap();
    settings.insights.db_path = Some(db.clone());
    lib.save_settings(&settings).unwrap();
    sync(&mut lib, &db, &[]).unwrap();
    let mut ms = lib.list_matches().unwrap();
    ms.sort_by_key(|m| m.row.started_at);
    let (m1, m2) = (ms[0].row.clone(), ms[1].row.clone());
    let file = |n: &str| dir.path().join(n);

    // Delete match 1's full recording: the file goes, the highlight takes over at once.
    engine::insights::delete_recording_file(&mut lib, m1.id).unwrap();
    assert!(!file("Rainbow 6 Siege - 2026-11-03T04-15-57.mp4").exists());
    let m = lib.get_match(m1.id).unwrap();
    assert!(m.recording_path.unwrap().ends_with("Highlight - SMOKE - 8_5_2 - FORTRESS - 5 _ 4 - BOMB.mp4"));
    assert_eq!(lib.events(m1.id).unwrap().len(), 1);

    // Delete one piece of match 2's highlight: the whole highlight file and both pieces go.
    let piece = lib.clips(Some(m2.id)).unwrap()[0].id;
    assert_eq!(engine::manage::delete_insights_clip_file(&lib, piece).unwrap(), 2);
    assert!(!file("Highlight - ASH - 3_4_1 - BANK - 2 _ 4 - BOMB.mp4").exists());
    assert!(lib.clips(Some(m2.id)).unwrap().is_empty());

    // Delete match 2 with its files.
    engine::manage::delete_insights_match_files(&lib, m2.id).unwrap();
    assert!(!file("Rainbow 6 Siege - 2026-11-04T04-15-57.mp4").exists());
    assert_eq!(lib.list_matches().unwrap().len(), 1);

    // Nothing comes back on the next sync.
    assert_eq!(sync(&mut lib, &db, &[]).unwrap().matches, 0);
    assert_eq!(lib.list_matches().unwrap().len(), 1);
}

#[test]
fn the_trash_holds_deletions_until_purged() {
    use engine::trash;
    let dir = tempfile::tempdir().unwrap();
    let db = insights_db(
        dir.path(),
        &[
            ("rec1", "recording", 1_800_000_000.0, 1800.0, "Rainbow 6 Siege - 2026-11-03T04-15-57.mp4", Some(10826)),
            ("hl1", "highlight", 1_800_001_900.0, 16.0, "Highlight - SMOKE - 8_5_2 - FORTRESS - 5 _ 4 - BOMB.mp4", Some(10826)),
            ("rec2", "recording", 1_800_100_000.0, 1500.0, "Starsector - 2026-11-08T18-31-17.mp4", Some(21940)),
        ],
    );
    {
        let c = rusqlite::Connection::open(&db).unwrap();
        c.execute("INSERT INTO video_clip VALUES ('hl1', 'rec1', 0, 8, 92, 100)", []).unwrap();
        c.execute("INSERT INTO video_clip VALUES ('hl1', 'rec1', 8, 16, 192, 200)", []).unwrap();
        event(&c, "hl1", 4.0, 10826, "kill", "kill", Some("null"));
    }
    let lib_dir = tempfile::tempdir().unwrap();
    let mut lib = Library::open(&lib_dir.path().join("t.db")).unwrap();
    let mut settings = lib.settings().unwrap();
    settings.insights.db_path = Some(db.clone());
    lib.save_settings(&settings).unwrap();
    sync(&mut lib, &db, &[]).unwrap();
    let mut ms = lib.list_matches().unwrap();
    ms.sort_by_key(|m| m.row.started_at);
    let (r6, star) = (ms[0].row.clone(), ms[1].row.clone());
    let rec = dir.path().join("Rainbow 6 Siege - 2026-11-03T04-15-57.mp4");

    // Trash R6's full recording: the highlight takes over, the file stays for now.
    trash::trash_recording(&mut lib, r6.id, 1000).unwrap();
    assert!(rec.is_file());
    assert!(lib.get_match(r6.id).unwrap().recording_path.unwrap().contains("Highlight - SMOKE"));
    // Restore: the match is read from Insights again, with its full recording.
    let t = lib.trash().unwrap()[0].clone();
    assert_eq!((t.kind.as_str(), t.files.len()), ("recording", 1));
    assert!(trash::restore(&lib, t.id).unwrap());
    sync(&mut lib, &db, &[]).unwrap();
    let back = lib.list_matches().unwrap().into_iter().find(|m| m.row.source == "insights:rec1").unwrap();
    assert_eq!(back.row.recording_path.as_deref(), Some(rec.to_string_lossy().as_ref()));
    assert_eq!(lib.clips(Some(back.row.id)).unwrap().len(), 2);

    // Trash a highlight piece: both pieces hide; nothing deleted yet.
    let piece = lib.clips(Some(back.row.id)).unwrap()[0].id;
    trash::trash_clip(&lib, piece, 2000).unwrap();
    assert!(lib.clips(Some(back.row.id)).unwrap().is_empty());
    let hl = dir.path().join("Highlight - SMOKE - 8_5_2 - FORTRESS - 5 _ 4 - BOMB.mp4");
    assert!(hl.is_file());

    // Trash the Starsector match with its files: hidden from the list.
    trash::trash_match(&lib, star.id, true, 3000).unwrap();
    assert_eq!(lib.list_matches().unwrap().len(), 1);
    assert_eq!(lib.trash().unwrap().len(), 2);

    // 30 days after the clip went in (but not the match): only the clip's file goes.
    assert_eq!(trash::purge_expired(&lib, 30, 2000 + 30 * 86_400), 1);
    assert!(!hl.exists());
    assert!(dir.path().join("Starsector - 2026-11-08T18-31-17.mp4").is_file());
    assert_eq!(trash::purge_expired(&lib, 30, 3000 + 30 * 86_400), 1);
    assert!(!dir.path().join("Starsector - 2026-11-08T18-31-17.mp4").exists());
    assert!(lib.trash().unwrap().is_empty());
    // Purged items do not come back from Insights.
    assert_eq!(sync(&mut lib, &db, &[]).unwrap().matches, 0);
}

#[test]
fn a_kda_set_by_hand_is_kept() {
    use league::{EventType, Involvement};
    let dir = tempfile::tempdir().unwrap();
    let mut lib = Library::open(&dir.path().join("t.db")).unwrap();
    // Riftclip's own match whose events count 1 kill.
    let id = lib.insert_match(&library::NewMatch { started_at: 1, champion: "Ahri".into(), game_mode: "CLASSIC".into(), recording_path: None }).unwrap();
    lib.insert_event(id, &library::NewEvent { game_event_id: Some(1), ty: EventType::ChampionKill, involvement: Involvement::Killer, rec_time: 5.0, game_time: 5.0, detail: String::new() }).unwrap();
    let kda = |lib: &Library| { let m = lib.list_matches().unwrap().into_iter().find(|m| m.row.id == id).unwrap(); (m.kills, m.deaths, m.assists) };
    assert_eq!(kda(&lib), (1, 0, 0));
    lib.set_my_kda(id, 12, 3, 9).unwrap();
    assert_eq!(kda(&lib), (12, 3, 9));
    assert!(lib.get_match(id).unwrap().kda_manual);
    assert!(engine::backfill::needing_history(&lib).unwrap().is_empty());
}

#[test]
fn insights_clips_get_pictures() {
    let ffmpeg = library::Ffmpeg::locate(None);
    if !ffmpeg.is_available() {
        return;
    }
    let dir = tempfile::tempdir().unwrap();
    let db = insights_db(
        dir.path(),
        &[
            ("rec1", "recording", 1_800_000_000.0, 4.0, "League of Legends - 2026-11-03T04-15-57.mp4", Some(5426)),
            ("hl1", "highlight", 1_800_001_900.0, 2.0, "Highlight - Ahri - 1_2_3 - Ranked Solo.mp4", Some(5426)),
        ],
    );
    // Real videos for ffmpeg to read.
    for name in ["League of Legends - 2026-11-03T04-15-57.mp4", "Highlight - Ahri - 1_2_3 - Ranked Solo.mp4"] {
        let ok = std::process::Command::new("ffmpeg")
            .args(["-y", "-v", "error", "-f", "lavfi", "-i", "testsrc=size=320x180:rate=10:duration=4", "-pix_fmt", "yuv420p"])
            .arg(dir.path().join(name))
            .status()
            .unwrap()
            .success();
        assert!(ok);
    }
    {
        let c = rusqlite::Connection::open(&db).unwrap();
        c.execute("INSERT INTO video_clip VALUES ('hl1', 'rec1', 0, 1, 1, 2)", []).unwrap();
        c.execute("INSERT INTO video_clip VALUES ('hl1', 'rec1', 1, 2, 2, 3)", []).unwrap();
    }
    let lib_dir = tempfile::tempdir().unwrap();
    let mut lib = Library::open(&lib_dir.path().join("t.db")).unwrap();
    sync(&mut lib, &db, &[]).unwrap();
    assert_eq!(engine::insights::make_clip_pictures(&lib, &ffmpeg, lib_dir.path()), 2);
    for c in lib.clips(None).unwrap() {
        assert!(Path::new(c.thumbnail_path.as_deref().unwrap()).is_file());
    }
    assert_eq!(engine::insights::make_clip_pictures(&lib, &ffmpeg, lib_dir.path()), 0, "only once");
}

#[test]
fn old_games_get_their_champion_and_score_from_insights_game_info() {
    let dir = tempfile::tempdir().unwrap();
    let db = insights_db(
        dir.path(),
        &[
            ("lolold", "recording", 1_700_000_000.0, 1000.0, "League of Legends - 2025-02-07T00-05-20.mp4", Some(5426)),
            ("valold", "recording", 1_700_100_000.0, 2000.0, "VALORANT - 2025-02-08T00-05-20.mp4", Some(21640)),
        ],
    );
    {
        let c = rusqlite::Connection::open(&db).unwrap();
        c.execute_batch(r#"CREATE TABLE "video_game_info_update" ("video_uuid" uuid not null, "timestamp" real not null, "occurred_at" real not null, "game_class_id" integer not null, "feature" text not null, "category" text, "key" text, "value" text);"#).unwrap();
        let info = |v: &str, t: f64, g: i64, f: &str, k: &str, val: &str| {
            c.execute("INSERT INTO video_game_info_update VALUES (?1, ?2, 0, ?3, ?4, ?4, ?5, ?6)", rusqlite::params![v, t, g, f, k, val]).unwrap();
        };
        info("lolold", 1.0, 5426, "summoner_info", "champion", r#""Rell""#);
        info("lolold", 2.0, 5426, "kill", "kills", r#""2""#);
        info("lolold", 3.0, 5426, "matchState", "queueId", r#""420""#);
        info("lolold", 999.0, 10902, "end_game", "lol_end_game_stats", r#"{"localPlayer":{"championName":"Rell","stats":{"CHAMPIONS_KILLED":3,"NUM_DEATHS":9,"ASSISTS":42,"MINIONS_KILLED":5,"NEUTRAL_MINIONS_KILLED":1,"WIN":1}}}"#);
        info("valold", 5.0, 21640, "kill", "kills", r#""14""#);
        info("valold", 6.0, 21640, "death", "deaths", r#""11""#);
        info("valold", 7.0, 21640, "kill", "assists", "null");
        info("valold", 8.0, 21640, "match_info", "match_outcome", r#""defeat""#);
    }
    let lib_dir = tempfile::tempdir().unwrap();
    let mut lib = Library::open(&lib_dir.path().join("t.db")).unwrap();
    sync(&mut lib, &db, &[]).unwrap();
    let ms = lib.list_matches().unwrap();
    let lol = ms.iter().find(|m| m.row.game == "league").unwrap();
    assert_eq!((lol.row.champion.as_str(), lol.row.result.as_str(), lol.row.queue.as_str(), lol.kills, lol.deaths, lol.assists), ("Rell", "win", "Ranked Solo/Duo", 3, 9, 42));
    assert_eq!(lib.players(lol.row.id).unwrap()[0].cs, 6);
    let val = ms.iter().find(|m| m.row.game == "valorant").unwrap();
    assert_eq!((val.row.result.as_str(), val.kills, val.deaths, val.assists), ("loss", 14, 11, 0));
}

#[test]
fn each_match_says_what_its_video_is() {
    let dir = tempfile::tempdir().unwrap();
    let db = insights_db(
        dir.path(),
        &[
            ("k_rec", "recording", 1_600_000_000.0, 1800.0, "League of Legends - 2026-01-01T00-00-00.mp4", Some(5426)),
            ("k_imp_short", "imported", 1_600_100_000.0, 30.0, "Checkout my League of Legends gameplay.mp4", None),
            ("k_imp_long", "imported", 1_600_200_000.0, 1500.0, "League of Legends 10-18-2025_20-47-18-442.mp4", None),
            ("k_hl", "highlight", 1_600_300_000.0, 60.0, "Highlight - Ahri - 1_2_3 - Ranked Solo.mp4", Some(5426)),
            ("k_replay", "replay", 1_600_400_000.0, 60.0, "Rainbow 6 Siege - 2026-06-07T17-57-36.mp4", Some(10826)),
        ],
    );
    let lib_dir = tempfile::tempdir().unwrap();
    let mut lib = Library::open(&lib_dir.path().join("t.db")).unwrap();
    sync(&mut lib, &db, &[]).unwrap();
    let mut kinds: Vec<(i64, String)> = lib.list_matches().unwrap().into_iter().map(|m| (m.row.started_at, m.row.video_kind)).collect();
    kinds.sort();
    let kinds: Vec<&str> = kinds.iter().map(|(_, k)| k.as_str()).collect();
    assert_eq!(kinds, vec!["full", "clip", "full", "highlight"], "replays are not listed");
}

#[test]
fn a_highlight_is_never_listed_twice() {
    let dir = tempfile::tempdir().unwrap();
    let rec = "Rainbow 6 Siege - 2026-12-01T21-41-10.mp4";
    let db = insights_db(
        dir.path(),
        &[
            ("rec1", "recording", 1_800_000_000.0, 1800.0, rec, Some(10826)),
            ("hl1", "highlight", 1_800_001_900.0, 24.0, "Highlight - MAVERICK - 10_2_2 - NIGHTHAVEN LABS - 4 _ 2 - BOMB.mp4", Some(10826)),
        ],
    );
    {
        let c = rusqlite::Connection::open(&db).unwrap();
        // Its first piece comes from somewhere not in the library.
        c.execute("INSERT INTO video_clip VALUES ('hl1', 'gone', 0, 8, 10, 18)", []).unwrap();
        c.execute("INSERT INTO video_clip VALUES ('hl1', 'rec1', 8, 16, 92, 100)", []).unwrap();
        c.execute("INSERT INTO video_clip VALUES ('hl1', 'rec1', 16, 24, 192, 200)", []).unwrap();
    }
    // The recording's file is away at first, so the highlight is listed alone.
    let away = dir.path().join("away.mp4");
    std::fs::rename(dir.path().join(rec), &away).unwrap();
    let lib_dir = tempfile::tempdir().unwrap();
    let mut lib = Library::open(&lib_dir.path().join("t.db")).unwrap();
    sync(&mut lib, &db, &[]).unwrap();
    assert_eq!(lib.list_matches().unwrap().len(), 1);

    // Back: the recording is a match, the highlight's pieces its clips, and
    // the highlight's own entry goes (its file stays).
    std::fs::rename(&away, dir.path().join(rec)).unwrap();
    sync(&mut lib, &db, &[]).unwrap();
    let ms = lib.list_matches().unwrap();
    assert_eq!(ms.len(), 1, "one entry for the game");
    assert_eq!(ms[0].row.video_kind, "full");
    assert_eq!(lib.clips(Some(ms[0].row.id)).unwrap().len(), 2);
    assert!(dir.path().join("Highlight - MAVERICK - 10_2_2 - NIGHTHAVEN LABS - 4 _ 2 - BOMB.mp4").is_file());
    sync(&mut lib, &db, &[]).unwrap();
    assert_eq!(lib.list_matches().unwrap().len(), 1, "not added back");
}
