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
