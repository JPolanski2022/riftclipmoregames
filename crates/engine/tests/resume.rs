//! A match whose after-match work was interrupted is finished at the next
//! start (needs ffmpeg).

use engine::post::resume;
use league::{EventType, Involvement};
use library::{AutoClipRules, Ffmpeg, Library, NewEvent, NewMatch};
use std::process::Command;

fn have_ffmpeg() -> bool {
    Command::new("ffmpeg").arg("-version").output().is_ok_and(|o| o.status.success())
}

#[test]
fn interrupted_match_is_finished_once() {
    if !have_ffmpeg() {
        eprintln!("ffmpeg not found; skipped");
        return;
    }
    let base = std::env::temp_dir().join(format!("riftclip-resume-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&base);
    let raw_dir = base.join("matches");
    std::fs::create_dir_all(&raw_dir).unwrap();
    // A raw fragmented recording, as left behind when the app stops mid-match.
    let raw = raw_dir.join("2026-11-28_2333_Twitch.rec.mp4");
    let ok = Command::new("ffmpeg")
        .args(["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=640x360:rate=30:duration=60", "-g", "30", "-pix_fmt", "yuv420p"])
        .args(["-movflags", "frag_keyframe+empty_moov+default_base_moof"])
        .arg(&raw)
        .status()
        .unwrap();
    assert!(ok.success());

    let mut lib = Library::open(&base.join("db.sqlite")).unwrap();
    let id = lib
        .insert_match(&NewMatch { started_at: 1, champion: "Twitch".into(), game_mode: "ARAM".into(), recording_path: Some(raw.to_string_lossy().into_owned()) })
        .unwrap();
    let event = |gid, ty, involvement, t: f64, detail: &str| NewEvent { game_event_id: Some(gid), ty, involvement, rec_time: t, game_time: t, detail: detail.into() };
    lib.insert_event(id, &event(1, EventType::ChampionKill, Involvement::Killer, 12.0, "Twitch killed Ahri")).unwrap();
    lib.insert_event(id, &event(2, EventType::ChampionKill, Involvement::Victim, 45.0, "Zed killed Twitch")).unwrap();
    // The app stopped before the match was finished: no length, nothing cut.
    assert_eq!(lib.unfinished_matches().unwrap(), vec![id]);

    // The sound adjustment from the settings applies here as well.
    lib.save_settings(&library::AppSettings { audio_shift_ms: 150.0, ..lib.settings().unwrap() }).unwrap();

    let ffmpeg = Ffmpeg::new("ffmpeg");
    let rules = AutoClipRules { pad_before: 5.0, pad_after: 3.0, ..Default::default() };
    let report = resume(&mut lib, &ffmpeg, id, &base, &rules, 100).unwrap();
    assert!(report.warnings.is_empty(), "{:?}", report.warnings);
    assert_eq!(report.clips.len(), 2);
    let m = lib.get_match(id).unwrap();
    let rec = m.recording_path.unwrap();
    assert!(rec.ends_with("2026-11-28_2333_Twitch.mp4") && std::path::Path::new(&rec).is_file(), "remuxed: {rec}");
    assert!(!raw.exists(), "raw file removed");
    assert_eq!(lib.audio_shift(id).unwrap(), 150.0, "sound adjusted like any other match");
    assert!(m.thumbnail_path.is_some_and(|t| std::path::Path::new(&t).is_file()));
    assert_eq!(lib.clips(Some(id)).unwrap().iter().filter(|c| c.auto).count(), 2);
    assert!(lib.unfinished_matches().unwrap().is_empty());

    // A second run (or a partly done first one) cuts nothing twice.
    let again = resume(&mut lib, &ffmpeg, id, &base, &rules, 100).unwrap();
    assert!(again.clips.is_empty());
    assert_eq!(lib.clips(Some(id)).unwrap().len(), 2);
    let _ = std::fs::remove_dir_all(&base);
}
