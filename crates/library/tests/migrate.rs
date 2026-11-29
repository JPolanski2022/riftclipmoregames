//! Upgrading a database from before the after-match marker existed.

use library::{Library, NewClip, NewMatch};

#[test]
fn matches_without_clips_from_older_versions_are_finished_once() {
    let base = std::env::temp_dir().join(format!("riftclip-migrate-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&base);
    std::fs::create_dir_all(&base).unwrap();
    let db = base.join("db.sqlite");
    {
        let lib = Library::open(&db).unwrap();
        let rec = |r: Option<&str>| NewMatch { started_at: 1, champion: "Ahri".into(), game_mode: "CLASSIC".into(), recording_path: r.map(String::from) };
        let a = lib.insert_match(&rec(Some("a.mp4"))).unwrap(); // kept recording, no clips
        let b = lib.insert_match(&rec(Some("b.mp4"))).unwrap(); // kept recording, has an auto clip
        let c = lib.insert_match(&rec(None)).unwrap(); // recording deleted
        lib.insert_clip(&NewClip { match_id: Some(b), start: 1.0, end: 2.0, path: "x.mp4".into(), thumbnail_path: None, title: "x".into(), auto: true, created_at: 1 }).unwrap();
        let _ = (a, c);
    }
    // Pretend this database came from before the column existed.
    let conn = rusqlite::Connection::open(&db).unwrap();
    conn.execute_batch("ALTER TABLE matches DROP COLUMN post_done").unwrap();
    drop(conn);
    let lib = Library::open(&db).unwrap();
    assert_eq!(lib.unfinished_matches().unwrap(), vec![1]);
    let _ = std::fs::remove_dir_all(&base);
}
