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

/// Where the first sound after silence starts in `path` (seconds).
fn beep_at(path: &Path) -> f64 {
    let out = Command::new("ffmpeg").args(["-v", "info", "-i"]).arg(path).args(["-af", "silencedetect=n=-40dB:d=0.2", "-f", "null", "-"]).output().unwrap();
    let text = String::from_utf8_lossy(&out.stderr);
    let end = text.split("silence_end: ").nth(1).expect("a beep after silence");
    end.split_whitespace().next().unwrap().parse().unwrap()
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
    // A fragmented recording like the recorder's, with a beep 2 s in.
    let ok = Command::new("ffmpeg")
        .args(["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=320x180:rate=60", "-f", "lavfi", "-i", "sine=frequency=1000:sample_rate=48000:duration=0.3,adelay=2000:all=1,apad"])
        .args(["-t", "4", "-c:v", "libx264", "-preset", "ultrafast", "-g", "60", "-pix_fmt", "yuv420p", "-c:a", "aac", "-movflags", "frag_keyframe+empty_moov+default_base_moof"])
        .arg(&raw)
        .status()
        .unwrap()
        .success();
    assert!(ok);
    let ffmpeg = Ffmpeg::new("ffmpeg");
    // Where the beep is as recorded (2 s, plus the encoder's start-up samples).
    let base = beep_at(&raw);
    assert!((base - 2.0).abs() < 0.03, "beep as recorded at {base}");
    let out = dir.join("match.mp4");
    // Finalizing with a setting of 60 ms: the sound comes 60 ms sooner, and
    // both tracks still start at 0 (players that ignore edit lists see it too).
    ffmpeg.remux_synced(&raw, &out, 60.0).unwrap();
    assert!((beep_at(&out) - (base - 0.060)).abs() < 0.005, "beep at {} (as recorded {base})", beep_at(&out));
    let (v, a) = starts(&out);
    assert!(v.abs() < 0.005 && a.abs() < 0.005, "video {v}, audio {a}");
    // Then 40 ms back (to 20 ms in total), in place, reporting progress.
    let mut seen = Vec::new();
    ffmpeg.shift_audio_with_progress(&out, -40.0, 4.0, &mut |f| seen.push(f)).unwrap();
    assert_eq!(seen.last(), Some(&1.0));
    assert!(seen.windows(2).all(|w| w[0] <= w[1]), "progress only goes up: {seen:?}");
    assert!((beep_at(&out) - (base - 0.020)).abs() < 0.005, "beep at {} (as recorded {base})", beep_at(&out));
    let (v, a) = starts(&out);
    assert!(v.abs() < 0.005 && a.abs() < 0.005, "video {v}, audio {a}");
    assert!(!dir.join("match.sync.mp4").exists());
    // No setting: a plain remux.
    let plain = dir.join("plain.mp4");
    ffmpeg.remux_synced(&raw, &plain, 0.0).unwrap();
    assert!((beep_at(&plain) - base).abs() < 0.005, "beep at {} (as recorded {base})", beep_at(&plain));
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
