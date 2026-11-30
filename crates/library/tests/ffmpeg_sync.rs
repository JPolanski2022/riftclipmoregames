//! Moving a recording's sound relative to its picture (needs ffmpeg).

use library::Ffmpeg;
use std::path::Path;
use std::process::Command;

fn starts(path: &Path) -> (f64, f64) {
    let out = Command::new("ffprobe").args(["-v", "error", "-show_entries", "stream=codec_type,start_time", "-of", "csv=p=0"]).arg(path).output().unwrap();
    let (mut v, mut a) = (f64::NAN, f64::NAN);
    for line in String::from_utf8_lossy(&out.stdout).lines() {
        let mut parts = line.split(',');
        match (parts.next(), parts.next().and_then(|t| t.parse::<f64>().ok())) {
            (Some("video"), Some(t)) => v = t,
            (Some("audio"), Some(t)) => a = t,
            _ => {}
        }
    }
    (v, a)
}

#[test]
fn sound_moves_earlier_and_back() {
    if !Command::new("ffprobe").arg("-version").output().is_ok_and(|o| o.status.success()) {
        eprintln!("ffmpeg not found; skipped");
        return;
    }
    let dir = std::env::temp_dir().join(format!("riftclip-sync-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let raw = dir.join("raw.rec.mp4");
    let ok = Command::new("ffmpeg")
        .args(["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=320x180:rate=60", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000"])
        .args(["-t", "4", "-c:v", "libx264", "-preset", "ultrafast", "-g", "60", "-pix_fmt", "yuv420p", "-c:a", "aac", "-movflags", "frag_keyframe+empty_moov+default_base_moof"])
        .arg(&raw)
        .status()
        .unwrap()
        .success();
    assert!(ok);
    let ffmpeg = Ffmpeg::new("ffmpeg");
    let out = dir.join("match.mp4");
    // Finalizing with a setting of 60 ms: the picture starts 60 ms after the sound.
    ffmpeg.remux_synced(&raw, &out, 60.0).unwrap();
    let (v, a) = starts(&out);
    assert!((v - a - 0.060).abs() < 0.005, "video {v}, audio {a}");
    // Then 40 ms back (to 20 ms in total), in place, reporting progress.
    let mut seen = Vec::new();
    ffmpeg.shift_audio_with_progress(&out, -40.0, 4.0, &mut |f| seen.push(f)).unwrap();
    assert_eq!(seen.last(), Some(&1.0));
    assert!(seen.windows(2).all(|w| w[0] <= w[1]), "progress only goes up: {seen:?}");
    let (v, a) = starts(&out);
    assert!((v - a - 0.020).abs() < 0.005, "video {v}, audio {a}");
    assert!(!dir.join("match.sync.mp4").exists());
    // No setting: a plain remux.
    let plain = dir.join("plain.mp4");
    ffmpeg.remux_synced(&raw, &plain, 0.0).unwrap();
    let (v, a) = starts(&plain);
    assert!((v - a).abs() < 0.005);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn mp4_length_from_its_header() {
    if !Command::new("ffmpeg").arg("-version").output().is_ok_and(|o| o.status.success()) {
        return;
    }
    let dir = std::env::temp_dir().join(format!("riftclip-len-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    for (name, flags) in [("end.mp4", "+use_metadata_tags"), ("start.mp4", "+faststart")] {
        let f = dir.join(name);
        let ok = Command::new("ffmpeg")
            .args(["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=160x90:rate=30", "-t", "7.5", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-movflags", flags])
            .arg(&f)
            .status()
            .unwrap()
            .success();
        assert!(ok);
        let d = library::ffmpeg::mp4_duration(&f).unwrap();
        assert!((d - 7.5).abs() < 0.1, "{name}: {d}");
    }
    std::fs::write(dir.join("x.mp4"), b"not a video").unwrap();
    assert_eq!(library::ffmpeg::mp4_duration(&dir.join("x.mp4")), None);
    let _ = std::fs::remove_dir_all(&dir);
}
