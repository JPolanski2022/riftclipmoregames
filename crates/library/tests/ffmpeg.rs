//! Runs the real ffmpeg against a generated fragmented recording that mimics
//! what the recorder writes (H.264 60 fps, 1 s keyframes, AAC, fragmented MP4).
//! Skipped when ffmpeg/ffprobe are not installed.

use library::Ffmpeg;
use std::path::Path;
use std::process::Command;

fn have(tool: &str) -> bool {
    Command::new(tool).arg("-version").output().is_ok_and(|o| o.status.success())
}

fn duration(path: &Path) -> f64 {
    let out = Command::new("ffprobe")
        .args(["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1"])
        .arg(path)
        .output()
        .unwrap();
    String::from_utf8_lossy(&out.stdout).trim().parse().unwrap()
}

fn stream_kinds(path: &Path) -> String {
    let out = Command::new("ffprobe")
        .args(["-v", "error", "-show_entries", "stream=codec_name", "-of", "csv=p=0"])
        .arg(path)
        .output()
        .unwrap();
    String::from_utf8_lossy(&out.stdout).split_whitespace().collect::<Vec<_>>().join(",")
}

#[test]
fn remux_cut_and_thumbnail() {
    if !have("ffmpeg") || !have("ffprobe") {
        eprintln!("skipping: ffmpeg/ffprobe not installed");
        return;
    }
    let dir = tempfile::tempdir().unwrap();
    let raw = dir.path().join("raw.mp4");
    let status = Command::new("ffmpeg")
        .args(["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=320x180:rate=60", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000"])
        .args(["-t", "20", "-c:v", "libx264", "-preset", "ultrafast", "-g", "60", "-keyint_min", "60", "-sc_threshold", "0", "-bf", "0", "-pix_fmt", "yuv420p"])
        .args(["-c:a", "aac", "-movflags", "frag_keyframe+empty_moov+default_base_moof"])
        .arg(&raw)
        .status()
        .unwrap();
    assert!(status.success());

    let ff = Ffmpeg::locate(None);
    assert!(ff.is_available());

    let full = dir.path().join("full.mp4");
    ff.remux(&raw, &full).unwrap();
    assert!((duration(&full) - 20.0).abs() < 0.2, "remux keeps the length: {}", duration(&full));
    assert_eq!(stream_kinds(&full), "h264,aac");

    // Cut 7.4 s – 13.4 s. With 1 s keyframes the clip may start up to 1 s early.
    let clip = dir.path().join("clip.mp4");
    let from = ff.cut(&full, 7.4, 13.4, &clip).unwrap();
    assert!((6.3..=7.4).contains(&from), "starts on the keyframe at or before 7.4 s: {from}");
    let d = duration(&clip);
    assert!((5.9..=7.1).contains(&d), "clip length within one keyframe interval: {d}");
    assert!((d - (13.4 - from)).abs() < 0.15, "runs from the keyframe to the end asked for: {d} vs {}", 13.4 - from);
    // Picture and sound start together (they used to differ by up to a second).
    let starts = std::process::Command::new("ffprobe")
        .args(["-v", "error", "-show_entries", "stream=start_time", "-of", "csv=p=0"])
        .arg(&clip)
        .output()
        .map(|o| String::from_utf8_lossy(&o.stdout).lines().filter_map(|l| l.trim().trim_end_matches(',').parse::<f64>().ok()).collect::<Vec<_>>())
        .unwrap_or_default();
    if starts.len() == 2 {
        assert!((starts[0] - starts[1]).abs() < 0.05, "tracks start together: {starts:?}");
    }
    assert_eq!(stream_kinds(&clip), "h264,aac");

    let thumb = dir.path().join("thumb.jpg");
    ff.thumbnail(&full, 5.0, &thumb).unwrap();
    assert!(std::fs::metadata(&thumb).unwrap().len() > 500);

    assert!(ff.cut(&full, 5.0, 5.0, &clip).is_err());
    let err = ff.remux(&dir.path().join("missing.mp4"), &full).unwrap_err();
    assert!(matches!(err, library::Error::Ffmpeg(_)));
    assert!(!Ffmpeg::new(dir.path().join("no-such-ffmpeg")).is_available());
}

/// Where the first sound after silence starts in `path` (seconds).
fn beep_at(path: &Path) -> f64 {
    let out = Command::new("ffmpeg").args(["-v", "info", "-i"]).arg(path).args(["-af", "silencedetect=n=-40dB:d=0.2", "-f", "null", "-"]).output().unwrap();
    let text = String::from_utf8_lossy(&out.stderr);
    let end = text.split("silence_end: ").nth(1).expect("a beep after silence");
    end.split_whitespace().next().unwrap().parse().unwrap()
}

fn starts(path: &Path) -> String {
    let out = Command::new("ffprobe").args(["-v", "error", "-show_entries", "stream=start_time", "-of", "csv=p=0"]).arg(path).output().unwrap();
    String::from_utf8_lossy(&out.stdout).split_whitespace().map(|s| format!("{:.2}", s.parse::<f64>().unwrap_or(9.0))).collect::<Vec<_>>().join(",")
}

#[test]
fn moving_the_sound_moves_it_in_the_data() {
    if !have("ffmpeg") || !have("ffprobe") {
        eprintln!("skipping: ffmpeg/ffprobe not installed");
        return;
    }
    let dir = tempfile::tempdir().unwrap();
    let src = dir.path().join("src.mp4");
    // A beep 2 s in.
    let status = Command::new("ffmpeg")
        .args(["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=160x90:rate=30", "-f", "lavfi", "-i", "sine=frequency=1000:duration=0.3,adelay=2000:all=1,apad"])
        .args(["-t", "6", "-c:v", "libx264", "-preset", "ultrafast", "-g", "30", "-bf", "0", "-pix_fmt", "yuv420p", "-c:a", "aac"])
        .arg(&src)
        .status()
        .unwrap();
    assert!(status.success());
    let ff = Ffmpeg::locate(None);
    assert!((beep_at(&src) - 2.0).abs() < 0.05, "beep at {}", beep_at(&src));

    // 500 ms earlier: the beep comes at 1.5 s, both tracks from 0, no edit-list trick.
    let early = dir.path().join("early.mp4");
    std::fs::copy(&src, &early).unwrap();
    ff.shift_audio(&early, 500.0).unwrap();
    assert!((beep_at(&early) - 1.5).abs() < 0.05, "earlier: beep at {}", beep_at(&early));
    assert_eq!(starts(&early), "0.00,0.00");
    assert_eq!(library::ffmpeg::track_starts(&early), (0.0, 0.0));

    // 300 ms later: the beep comes at 2.3 s.
    let late = dir.path().join("late.mp4");
    std::fs::copy(&src, &late).unwrap();
    ff.shift_audio(&late, -300.0).unwrap();
    assert!((beep_at(&late) - 2.3).abs() < 0.05, "later: beep at {}", beep_at(&late));
    assert_eq!(starts(&late), "0.00,0.00");

    // A file moved the old way (the picture started 1 s late in an edit list)
    // is read for what it meant, and moving it again builds on that.
    let old = dir.path().join("old.mp4");
    let status = Command::new("ffmpeg")
        .args(["-v", "error", "-y", "-itsoffset", "1.000", "-i"]).arg(&src).args(["-itsoffset", "0", "-i"]).arg(&src)
        .args(["-map", "0:v:0", "-map", "1:a:0", "-c", "copy", "-movflags", "+faststart"]).arg(&old)
        .status()
        .unwrap();
    assert!(status.success());
    let (v, a) = library::ffmpeg::track_starts(&old);
    assert!((v - 1.0).abs() < 0.01 && a == 0.0, "old file starts: {v} {a}");
    ff.shift_audio(&old, 200.0).unwrap();
    assert!((beep_at(&old) - 0.8).abs() < 0.05, "old + 200 ms: beep at {}", beep_at(&old));
    assert_eq!(starts(&old), "0.00,0.00");
}

#[test]
fn an_old_sound_move_is_taken_out() {
    if !have("ffmpeg") || !have("ffprobe") {
        return;
    }
    let dir = tempfile::tempdir().unwrap();
    let src = dir.path().join("src.mp4");
    assert!(Command::new("ffmpeg")
        .args(["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=160x90:rate=30", "-f", "lavfi", "-i", "sine=frequency=1000:duration=0.3,adelay=2000:all=1,apad"])
        .args(["-t", "5", "-c:v", "libx264", "-preset", "ultrafast", "-g", "30", "-bf", "0", "-pix_fmt", "yuv420p", "-c:a", "aac"])
        .arg(&src)
        .status()
        .unwrap()
        .success());
    let old = dir.path().join("old.mp4");
    assert!(Command::new("ffmpeg")
        .args(["-v", "error", "-y", "-itsoffset", "1.000", "-i"]).arg(&src).args(["-itsoffset", "0", "-i"]).arg(&src)
        .args(["-map", "0:v:0", "-map", "1:a:0", "-c", "copy", "-movflags", "+faststart"]).arg(&old)
        .status()
        .unwrap()
        .success());
    let ff = Ffmpeg::locate(None);
    assert!(ff.undo_old_sync(&old).unwrap());
    assert_eq!(starts(&old), "0.00,0.00");
    assert!((beep_at(&old) - beep_at(&src)).abs() < 0.01, "as recorded again: {} vs {}", beep_at(&old), beep_at(&src));
    assert!(!ff.undo_old_sync(&old).unwrap(), "nothing left to take out");
    assert!(!ff.undo_old_sync(&src).unwrap(), "a file never moved is left alone");
}

#[test]
fn a_picture_that_runs_fast_is_stretched_to_the_sound() {
    if !have("ffmpeg") || !have("ffprobe") {
        return;
    }
    let dir = tempfile::tempdir().unwrap();
    let src = dir.path().join("src.mp4");
    assert!(Command::new("ffmpeg")
        .args(["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=160x90:rate=30", "-f", "lavfi", "-i", "sine=frequency=1000:duration=0.3,adelay=2000:all=1,apad"])
        .args(["-t", "20", "-c:v", "libx264", "-preset", "ultrafast", "-g", "30", "-bf", "0", "-pix_fmt", "yuv420p", "-c:a", "aac"])
        .arg(&src)
        .status()
        .unwrap()
        .success());
    // The old recorder's drift: the picture's timeline 3 % short.
    let drifted = dir.path().join("drifted.mp4");
    assert!(Command::new("ffmpeg")
        .args(["-v", "error", "-y", "-itsscale", "0.97", "-i"]).arg(&src).args(["-i"]).arg(&src)
        .args(["-map", "0:v:0", "-map", "1:a:0", "-c", "copy", "-movflags", "+faststart"]).arg(&drifted)
        .status()
        .unwrap()
        .success());
    let (v, a) = library::ffmpeg::track_durations(&drifted).unwrap();
    assert!((v - 19.4).abs() < 0.1 && (a - 20.0).abs() < 0.1, "drifted: picture {v}, sound {a}");
    let ff = Ffmpeg::locate(None);
    ff.fix_drift(&drifted, a / v, 0.0).unwrap();
    let (v2, a2) = library::ffmpeg::track_durations(&drifted).unwrap();
    assert!((v2 - a2).abs() < 0.1, "fixed: picture {v2}, sound {a2}");
    assert_eq!(starts(&drifted), "0.00,0.00");
}

/// A recording with the default mix and each source on its own track: the
/// remux keeps every track, and a clip can be cut with other tracks mixed.
#[test]
fn several_audio_tracks_survive_and_mix() {
    if !have("ffmpeg") || !have("ffprobe") {
        eprintln!("skipping: ffmpeg/ffprobe not installed");
        return;
    }
    let dir = tempfile::tempdir().unwrap();
    let raw = dir.path().join("raw.mp4");
    let status = Command::new("ffmpeg")
        .args(["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=320x180:rate=60"])
        .args(["-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000", "-f", "lavfi", "-i", "sine=frequency=660:sample_rate=48000", "-f", "lavfi", "-i", "sine=frequency=880:sample_rate=48000"])
        .args(["-map", "0:v", "-map", "1:a", "-map", "2:a", "-map", "3:a", "-ac", "2"])
        .args(["-t", "12", "-c:v", "libx264", "-preset", "ultrafast", "-g", "60", "-keyint_min", "60", "-sc_threshold", "0", "-bf", "0", "-pix_fmt", "yuv420p"])
        .args(["-c:a", "aac", "-movflags", "frag_keyframe+empty_moov+default_base_moof"])
        .arg(&raw)
        .status()
        .unwrap();
    assert!(status.success());
    let ff = Ffmpeg::locate(None);
    let full = dir.path().join("full.mp4");
    ff.remux(&raw, &full).unwrap();
    assert_eq!(stream_kinds(&full), "h264,aac,aac,aac", "every audio track kept");

    let clip = dir.path().join("clip.mp4");
    let from = ff.cut_with_audio(&full, 4.4, 8.4, &clip, Some(&[(1, 1.0), (2, 0.5)]), &[]).unwrap();
    assert!((3.3..=4.4).contains(&from), "starts on a keyframe: {from}");
    assert_eq!(stream_kinds(&clip), "h264,aac", "one mixed sound");
    let d = duration(&clip);
    assert!((d - (8.4 - from)).abs() < 0.15, "length: {d}");

    // No mix asked for: the first track, copied.
    let plain = dir.path().join("plain.mp4");
    ff.cut_with_audio(&full, 4.4, 8.4, &plain, None, &[]).unwrap();
    assert_eq!(stream_kinds(&plain), "h264,aac,aac,aac", "a copied cut keeps every track");

    // Mixed, keeping the sources: the clip's own sound, then each source.
    let kept = dir.path().join("kept.mp4");
    ff.cut_with_audio(&full, 4.4, 8.4, &kept, Some(&[(1, 1.0)]), &[1, 2]).unwrap();
    assert_eq!(stream_kinds(&kept), "h264,aac,aac,aac");
    // Made again from the clip alone, then cut down to its sound.
    let remixed = dir.path().join("remixed.mp4");
    ff.remix(&kept, &remixed, &[(1, 1.0), (2, 1.0)], &[1, 2]).unwrap();
    assert_eq!(stream_kinds(&remixed), "h264,aac,aac,aac");
    assert!((duration(&remixed) - duration(&kept)).abs() < 0.1, "same length");
    let slim = dir.path().join("slim.mp4");
    ff.keep_tracks(&remixed, &slim, &[0]).unwrap();
    assert_eq!(stream_kinds(&slim), "h264,aac");
    // The web copy carries the clip's sound only.
    let web = dir.path().join("web.mp4");
    ff.web_copy(&kept, &web).unwrap();
    assert_eq!(stream_kinds(&web), "h264,aac");
}
