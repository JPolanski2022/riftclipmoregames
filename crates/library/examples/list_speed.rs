//! Times list_matches on a library the size of a big Outplayed import.
use library::{Library, NewClip, NewEvent, NewMatch, PlayerRow};
use league::{EventType, Involvement};
fn main() {
    let path = std::env::temp_dir().join("riftclip-speed.sqlite");
    let _ = std::fs::remove_file(&path);
    let mut lib = Library::open(&path).unwrap();
    let t = std::time::Instant::now();
    for m in 0..1400i64 {
        let id = lib.insert_match(&NewMatch { started_at: 1_700_000_000 + m * 3600, champion: "Viktor".into(), game_mode: "OUTPLAYED".into(), recording_path: None }).unwrap();
        lib.set_players(id, &[PlayerRow { is_me: true, champion: "Viktor".into(), kills: 5, ..Default::default() }]).unwrap();
        for c in 0..4 {
            lib.insert_clip(&NewClip { match_id: Some(id), start: c as f64 * 100.0, end: c as f64 * 100.0 + 20.0, path: format!("C:/x/{m}_{c}.mp4"), thumbnail_path: None, title: "c".into(), auto: true, created_at: 1 }).unwrap();
            for e in 0..5 {
                lib.insert_event(id, &NewEvent { game_event_id: Some(c * 10 + e), ty: EventType::ChampionKill, involvement: Involvement::Killer, rec_time: 1.0, game_time: 1.0, detail: "k".into() }).unwrap();
            }
        }
    }
    println!("built in {:?}", t.elapsed());
    for _ in 0..3 {
        let t = std::time::Instant::now();
        let n = lib.list_matches().unwrap().len();
        println!("list_matches: {n} rows in {:?}", t.elapsed());
    }
    let t = std::time::Instant::now();
    let n = lib.clips(None).unwrap().len();
    println!("clips: {n} rows in {:?}", t.elapsed());
}
