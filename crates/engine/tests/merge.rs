//! Matches split in two by a game crash (before rejoined games were
//! continued) are joined at start (needs ffmpeg).

use engine::merge::merge_split_matches;
use league::{EventType, Involvement};
use library::{Ffmpeg, Library, NewClip, NewEvent, NewMatch, PlayerRow};
use std::path::Path;
use std::process::Command;

fn video(path: &Path, seconds: u32) {
    let ok = Command::new("ffmpeg")
        .args(["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=320x180:rate=30", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000"])
        .args(["-t", &seconds.to_string(), "-c:v", "libx264", "-preset", "ultrafast", "-g", "30", "-pix_fmt", "yuv420p", "-c:a", "aac", "-movflags", "+faststart"])
        .arg(path)
        .status()
        .unwrap()
        .success();
    assert!(ok);
}

fn length(path: &Path) -> f64 {
    let out = Command::new("ffprobe").args(["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0"]).arg(path).output().unwrap();
    String::from_utf8_lossy(&out.stdout).trim().parse().unwrap()
}

fn players(kills: i64) -> Vec<PlayerRow> {
    ["Ahri", "Zed", "Garen", "Lee Sin"]
        .iter()
        .enumerate()
        .map(|(i, c)| PlayerRow { champion: c.to_string(), is_me: i == 0, team: if i < 2 { "ORDER" } else { "CHAOS" }.into(), kills: if i == 0 { kills } else { 0 }, ..Default::default() })
        .collect()
}

fn event(gid: i64, t: f64, gt: f64, detail: &str) -> NewEvent {
    NewEvent { game_event_id: Some(gid), ty: EventType::ChampionKill, involvement: Involvement::Killer, rec_time: t, game_time: gt, detail: detail.into() }
}

fn clip(m: i64, s: f64, e: f64, path: &Path, auto: bool) -> NewClip {
    NewClip { match_id: Some(m), start: s, end: e, path: path.to_string_lossy().into(), thumbnail_path: None, title: "c".into(), auto, created_at: 1 }
}

#[test]
fn a_split_match_is_joined_and_others_are_left_alone() {
    if !Command::new("ffmpeg").arg("-version").output().is_ok_and(|o| o.status.success()) {
        eprintln!("ffmpeg not found; skipped");
        return;
    }
    let dir = tempfile::tempdir().unwrap();
    let d = dir.path();
    let (rec_a, rec_b, rec_c) = (d.join("a.mp4"), d.join("b.mp4"), d.join("c.mp4"));
    video(&rec_a, 10);
    video(&rec_b, 6);
    video(&rec_c, 5);
    let (clip_a, clip_b0, clip_b) = (d.join("ca.mp4"), d.join("cb0.mp4"), d.join("cb.mp4"));
    for f in [&clip_a, &clip_b0, &clip_b] {
        std::fs::write(f, b"x").unwrap();
    }

    let mut lib = Library::open(&d.join("db.sqlite")).unwrap();
    let add = |lib: &mut Library, started: i64, dur: f64, result: &str, rec: &Path, kills: i64| {
        let id = lib.insert_match(&NewMatch { started_at: started, champion: "Ahri".into(), game_mode: "CLASSIC".into(), recording_path: Some(rec.to_string_lossy().into()) }).unwrap();
        lib.finish_match(id, dur, result).unwrap();
        lib.set_players(id, &players(kills)).unwrap();
        lib.set_post_done(id).unwrap();
        id
    };
    // Part 1 crashed (no result); part 2 started 2 minutes later.
    let a = add(&mut lib, 1000, 10.0, "", &rec_a, 1);
    lib.insert_event(a, &event(1, 4.0, 300.0, "Ahri killed Zed")).unwrap();
    lib.insert_clip(&clip(a, 1.0, 7.0, &clip_a, true)).unwrap();
    let b = add(&mut lib, 1130, 6.0, "win", &rec_b, 2);
    lib.insert_event(b, &event(1, 0.0, 300.0, "Ahri killed Zed")).unwrap(); // sent again on rejoining
    lib.insert_event(b, &event(2, 3.0, 460.0, "Ahri killed Garen")).unwrap();
    lib.insert_gold_sample(b, 2.0, 459.0, 800).unwrap();
    lib.insert_clip(&clip(b, 0.0, 3.0, &clip_b0, true)).unwrap(); // around the re-sent moment
    lib.insert_clip(&clip(b, 1.0, 5.0, &clip_b, true)).unwrap();
    // A different, complete game later the same day.
    let c = add(&mut lib, 5000, 5.0, "loss", &rec_c, 0);

    let ffmpeg = Ffmpeg::new("ffmpeg");
    assert_eq!(merge_split_matches(&mut lib, &ffmpeg).unwrap().merged, 1);
    assert_eq!(merge_split_matches(&mut lib, &ffmpeg).unwrap().merged, 0, "only once");

    let ids: Vec<i64> = lib.list_matches().unwrap().iter().map(|m| m.row.id).collect();
    assert_eq!(ids, vec![c, a]);
    let m = lib.get_match(a).unwrap();
    assert_eq!((m.duration, m.result.as_str()), (16.0, "win"));
    assert_eq!(m.recording_path.as_deref(), Some(rec_a.to_str().unwrap()));
    assert!((length(&rec_a) - 16.0).abs() < 0.6, "joined: {}", length(&rec_a));
    assert!(!rec_b.exists());

    let events: Vec<(f64, String)> = lib.events(a).unwrap().into_iter().map(|e| (e.rec_time, e.detail)).collect();
    assert_eq!(events, vec![
        (4.0, "Ahri killed Zed".to_string()),
        (10.0, "Game rejoined (the time it was closed is skipped)".to_string()),
        (13.0, "Ahri killed Garen".to_string()),
    ]);
    let clips: Vec<(f64, f64)> = lib.clips(Some(a)).unwrap().iter().map(|c| (c.start, c.end)).collect();
    assert_eq!(clips, vec![(1.0, 7.0), (11.0, 15.0)]);
    assert!(!clip_b0.exists(), "the clip of re-sent moments is removed");
    assert_eq!(lib.gold_samples(a).unwrap().iter().map(|g| g.0).collect::<Vec<_>>(), vec![12.0]);
    assert_eq!(lib.players(a).unwrap().iter().find(|p| p.is_me).unwrap().kills, 2, "final scoreboard");
    assert_eq!(lib.get_match(c).unwrap().duration, 5.0);
}

/// After a reconnect the game may number its moments from scratch and not
/// send the earlier ones again: the second part is still recognised by its
/// game clock, and its moments are all kept.
#[test]
fn a_split_match_with_renumbered_moments_is_joined() {
    if !Command::new("ffmpeg").arg("-version").output().is_ok_and(|o| o.status.success()) {
        eprintln!("ffmpeg not found; skipped");
        return;
    }
    let dir = tempfile::tempdir().unwrap();
    let d = dir.path();
    let (rec_a, rec_b) = (d.join("a.mp4"), d.join("b.mp4"));
    video(&rec_a, 8);
    video(&rec_b, 6);
    let mut lib = Library::open(&d.join("db.sqlite")).unwrap();
    let add = |lib: &mut Library, started: i64, dur: f64, result: &str, rec: &Path| {
        let id = lib.insert_match(&NewMatch { started_at: started, champion: "Diana".into(), game_mode: "CLASSIC".into(), recording_path: Some(rec.to_string_lossy().into()) }).unwrap();
        lib.finish_match(id, dur, result).unwrap();
        lib.set_players(id, &players(0)).unwrap();
        id
    };
    let a = add(&mut lib, 1000, 8.0, "", &rec_a);
    lib.insert_event(a, &event(1, 3.0, 300.0, "Diana killed Zed")).unwrap();
    let b = add(&mut lib, 1300, 6.0, "win", &rec_b);
    lib.insert_event(b, &event(1, 2.0, 590.0, "Diana killed Garen")).unwrap(); // same id, different moment
    lib.insert_gold_sample(b, 1.0, 589.0, 300).unwrap();

    let r = merge_split_matches(&mut lib, &Ffmpeg::new("ffmpeg")).unwrap();
    assert_eq!(r.merged, 1, "{:?}", r.skipped);
    let kills: Vec<(f64, String)> = lib.events(a).unwrap().into_iter().filter(|e| e.game_event_id.is_some()).map(|e| (e.rec_time, e.detail)).collect();
    assert_eq!(kills, vec![(3.0, "Diana killed Zed".to_string()), (10.0, "Diana killed Garen".to_string())]);
}

/// Two separate games on the same champion are not joined, and the log says why.
#[test]
fn separate_games_are_not_joined() {
    let dir = tempfile::tempdir().unwrap();
    let d = dir.path();
    let (rec_a, rec_b) = (d.join("a.mp4"), d.join("b.mp4"));
    std::fs::write(&rec_a, b"x").unwrap();
    std::fs::write(&rec_b, b"x").unwrap();
    let mut lib = Library::open(&d.join("db.sqlite")).unwrap();
    for (started, rec, gt) in [(1000, &rec_a, 300.0), (1300, &rec_b, 20.0)] {
        let id = lib.insert_match(&NewMatch { started_at: started, champion: "Diana".into(), game_mode: "CLASSIC".into(), recording_path: Some(rec.to_string_lossy().into()) }).unwrap();
        lib.finish_match(id, 8.0, "").unwrap();
        lib.set_players(id, &players(0)).unwrap();
        lib.insert_event(id, &event(1, 3.0, gt, "Diana killed Zed")).unwrap();
    }
    let r = merge_split_matches(&mut lib, &Ffmpeg::new("ffmpeg")).unwrap();
    assert_eq!(r.merged, 0);
    assert!(r.skipped[0].contains("did not start mid-game"), "{:?}", r.skipped);
    assert_eq!(lib.list_matches().unwrap().len(), 2);
}
