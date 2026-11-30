//! Importing Outplayed's League clips (needs ffmpeg to make test videos).

use engine::import::{run, scan, MODE};
use library::{Ffmpeg, Library};
use std::path::Path;
use std::process::Command;
use std::time::{Duration, UNIX_EPOCH};

fn video(path: &Path, seconds: u32) {
    let ok = Command::new("ffmpeg")
        .args(["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=160x90:rate=30", "-t", &seconds.to_string(), "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p"])
        .arg(path)
        .status()
        .unwrap()
        .success();
    assert!(ok);
}

/// Write a clip as Outplayed would, written `wrote` seconds after its name's
/// time, in a time zone `zone` seconds from UTC.
fn clip(dir: &Path, name: &str, local_unix: i64, zone: i64, seconds: u32) {
    let p = dir.join(name);
    video(&p, seconds);
    let utc = local_unix - zone + 30;
    let f = std::fs::File::options().write(true).open(&p).unwrap();
    f.set_modified(UNIX_EPOCH + Duration::from_secs(utc as u64)).unwrap();
}

#[test]
fn outplayed_league_clips_become_matches() {
    if !Command::new("ffmpeg").arg("-version").output().is_ok_and(|o| o.status.success()) {
        eprintln!("ffmpeg not found; skipped");
        return;
    }
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("Outplayed");
    let zone = -5 * 3600; // five hours behind UTC
    let g1 = root.join("League of Legends").join("League of Legends_01-06-2026_21-15-12-558");
    let g2 = root.join("League of Legends").join("League of Legends_01-06-2026_22-03-18-210");
    let cs = root.join("Counter-Strike 2").join("Counter-Strike 2_02-14-2026_20-58-40-104");
    for d in [&g1, &g2, &cs] {
        std::fs::create_dir_all(d).unwrap();
    }
    let t = |h: i64, m: i64, s: i64| 1_767_657_600 + h * 3600 + m * 60 + s; // 2026-01-06 as if UTC
    clip(&g1, "League of Legends 01-06-2026 21-16-14-493_0.mp4", t(21, 16, 14), zone, 3);
    clip(&g1, "League of Legends 01-06-2026 21-35-33-570_0.mp4", t(21, 35, 33), zone, 4);
    clip(&g1, "League of Legends 01-06-2026 21-35-33-570_1.mp4", t(21, 35, 33), zone, 2);
    clip(&g2, "League of Legends 01-06-2026 22-07-48-909_0.mp4", t(22, 7, 48), zone, 3);
    clip(&cs, "Counter-Strike 2 02-14-2026 21-06-53-887_0.mp4", t(21, 6, 53), zone, 2);
    std::fs::write(g2.join("notes.txt"), b"left alone").unwrap();

    let plan = scan(&root).unwrap();
    assert_eq!(plan.utc_offset, zone);
    assert_eq!((plan.games.len(), plan.clip_count(), plan.skipped), (2, 4, 0));
    let first = &plan.games[0];
    assert_eq!(first.start, t(21, 15, 12) - zone, "game start in UTC");
    let at: Vec<i64> = first.clips.iter().map(|c| c.at.round() as i64).collect();
    assert_eq!(at, vec![62, 1221, 1221]);
    assert!((first.clips[1].length - 4.0).abs() < 0.1);

    let base = tmp.path().join("Riftclip");
    let mut lib = Library::open(&tmp.path().join("db.sqlite")).unwrap();
    let mut seen = 0;
    let report = run(&mut lib, &Ffmpeg::new("ffmpeg"), &base, &plan, 0, &mut |p| seen = seen.max(p.done)).unwrap();
    assert_eq!((report.matches, report.clips, report.failed.len()), (2, 4, 0));
    assert_eq!(seen, 4);

    let matches = lib.list_matches().unwrap();
    assert_eq!(matches.len(), 2);
    let m = matches.iter().find(|m| m.row.started_at == t(21, 15, 12) - zone).unwrap();
    assert_eq!((m.row.game_mode.as_str(), m.row.queue.as_str(), m.clip_count), (MODE, "Imported from Outplayed", 3));
    assert!(m.row.duration >= 1225.0 && m.row.recording_path.is_none());
    let clips = lib.clips(Some(m.row.id)).unwrap();
    assert!(clips.iter().all(|c| Path::new(&c.path).is_file() && c.thumbnail_path.as_deref().is_some_and(|t| Path::new(t).is_file())));
    assert_eq!(clips[0].title, "Outplayed clip at 1:01");
    assert!(clips[0].path.contains("2026-01-07_02-15-12_Outplayed"), "{}", clips[0].path);

    // Moved out of Outplayed's folder; emptied folders removed, others kept.
    assert!(!g1.exists());
    assert!(g2.join("notes.txt").exists(), "a folder with other files stays");
    assert!(cs.read_dir().unwrap().count() == 1, "other games untouched");
    // Nothing left to import.
    let again = scan(&root).unwrap();
    assert_eq!(again.clip_count(), 0);
}

/// Through Outplayed's records: clips anywhere, gathered into one archive
/// folder together with clips imported earlier.
#[test]
fn clips_found_through_records_are_gathered_in_the_archive() {
    use engine::outplayed::{read_into, Meta};
    if !Command::new("ffmpeg").arg("-version").output().is_ok_and(|o| o.status.success()) {
        eprintln!("ffmpeg not found; skipped");
        return;
    }
    let tmp = tempfile::tempdir().unwrap();
    let t = tmp.path();
    // Game A's clips on two "drives"; one moved since Outplayed recorded it.
    let drive_c = t.join("C").join("Outplayed").join("League of Legends").join("League of Legends_01-06-2026_21-15-12-558");
    let drive_d = t.join("D").join("Clips");
    let moved_to = t.join("D").join("Old").join("misc");
    for d in [&drive_c, &drive_d, &moved_to] {
        std::fs::create_dir_all(d).unwrap();
    }
    let a1 = drive_c.join("League of Legends 01-06-2026 21-16-14-493_0.mp4");
    let a2 = drive_d.join("League of Legends 01-06-2026 21-35-33-570_0.mp4");
    let a3 = moved_to.join("League of Legends 01-06-2026 21-40-00-000_0.mp4");
    for p in [&a1, &a2, &a3] {
        video(p, 2);
    }
    // An earlier import, outside the archive.
    let old_dir = t.join("Riftclip").join("clips").join("2026-01-01_00-00-00_Outplayed");
    std::fs::create_dir_all(&old_dir).unwrap();
    let old = old_dir.join("League of Legends 01-01-2026 00-10-00-000_0.mp4");
    video(&old, 2);
    std::fs::write(old.with_extension("jpg"), b"jpg").unwrap();

    let session = |id: &str, champ: &str, start_ms: i64, medias: Vec<serde_json::Value>| serde_json::json!({
        "id": id, "sessionId": "same", "startTime": start_ms,
        "info": {"gameMode": "lol", "selectedChampion": champ, "killCount": 1, "deathCount": 2, "assistCount": 3},
        "medias": medias
    });
    let media = |path: &Path, start: f64| serde_json::json!({"path": path.to_string_lossy(), "startTime": start, "endTime": start + 2.0, "events": [{"type": "kill", "time": 1000}]});
    let gone = t.join("nowhere").join("League of Legends 01-06-2026 21-50-00-000_0.mp4");
    let records = serde_json::json!({"x": serde_json::to_string(&vec![
        session("g_1", "Viktor", 1_767_752_121_350, vec![media(&a1, 61.0), media(&a2, 1220.0), media(&t.join("D").join("stale").join(a3.file_name().unwrap()), 1500.0), media(&gone, 1700.0)]),
    ]).unwrap()});
    let mut meta = Meta::default();
    read_into(&mut meta, &records.to_string()).unwrap();

    let mut lib = Library::open(&t.join("db.sqlite")).unwrap();
    let old_match = lib.insert_match(&library::NewMatch { started_at: 1_767_225_600, champion: String::new(), game_mode: MODE.into(), recording_path: None }).unwrap();
    lib.insert_clip(&library::NewClip { match_id: Some(old_match), start: 600.0, end: 602.0, path: old.to_string_lossy().into(), thumbnail_path: Some(old.with_extension("jpg").to_string_lossy().into()), title: "old".into(), auto: true, created_at: 1 }).unwrap();

    let archive = t.join("E").join("RiftclipArchive");
    // The folder search covers D: (where the moved clip now is).
    let plan = engine::import::plan_all(&lib, &meta, &[t.join("D")], &archive).unwrap();
    assert_eq!((plan.games.len(), plan.clip_count(), plan.missing, plan.relocate.len()), (1, 3, 1, 1));
    let g = &plan.games[0];
    assert_eq!((g.start, g.session.as_deref()), (1_767_752_121, Some("g_1")), "Outplayed's own start time");
    let at: Vec<f64> = g.clips.iter().map(|c| c.at).collect();
    assert_eq!(at, vec![61.0, 1220.0, 1500.0], "Outplayed's own clip times");

    let report = run(&mut lib, &Ffmpeg::new("ffmpeg"), &archive, &plan, 0, &mut |_| {}).unwrap();
    assert_eq!((report.matches, report.clips, report.failed.len()), (1, 3, 0));
    for c in lib.clips(None).unwrap() {
        assert!(c.path.starts_with(archive.to_str().unwrap()) && Path::new(&c.path).is_file(), "in the archive: {}", c.path);
    }
    let moved_old = lib.clips(Some(old_match)).unwrap().remove(0);
    assert!(moved_old.path.contains("2026-01-01_00-00-00_Outplayed"), "keeps its match folder: {}", moved_old.path);
    assert!(moved_old.thumbnail_path.as_deref().is_some_and(|p| Path::new(p).is_file() && p.starts_with(archive.to_str().unwrap())));
    assert!(!old_dir.exists(), "emptied old folder removed");
    assert!(!a1.exists() && !a2.exists() && !a3.exists());

    // Nothing left to do.
    let again = engine::import::plan_all(&lib, &meta, &[t.join("D")], &archive).unwrap();
    assert_eq!((again.clip_count(), again.relocate.len()), (0, 0));
}
