//! Cutting a replay from a recording that is still being written, with the
//! real ffmpeg: a fragmented MP4 produced in real time stands in for the game
//! recording.

use engine::replay::{cut, plan};
use library::Ffmpeg;
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

fn have_ffmpeg() -> bool {
    ["ffmpeg", "ffprobe"].iter().all(|t| Command::new(t).arg("-version").output().is_ok_and(|o| o.status.success()))
}

fn duration(path: &Path) -> f64 {
    let out = Command::new("ffprobe")
        .args(["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1"])
        .arg(path)
        .output()
        .unwrap();
    String::from_utf8_lossy(&out.stdout).trim().parse().unwrap()
}

#[test]
fn cuts_from_a_growing_recording() {
    if !have_ffmpeg() {
        eprintln!("skipping: ffmpeg/ffprobe not installed");
        return;
    }
    let dir = tempfile::tempdir().unwrap();
    let rec = dir.path().join("live.rec.mp4");
    // Written in real time (-re), 1 s keyframes, fragmented like the recorder's output.
    let mut writer = Command::new("ffmpeg")
        .args(["-v", "error", "-y", "-re", "-f", "lavfi", "-i", "testsrc=size=320x180:rate=60", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000"])
        .args(["-t", "30", "-c:v", "libx264", "-preset", "ultrafast", "-g", "60", "-bf", "0", "-pix_fmt", "yuv420p"])
        .args(["-c:a", "aac", "-movflags", "frag_keyframe+empty_moov+default_base_moof"])
        .arg(&rec)
        .stdin(Stdio::null())
        .spawn()
        .unwrap();
    let started = Instant::now();

    // A "death" at 6 s into the recording; cut as soon as the plan allows,
    // allowing for the encoder here starting a little later than the clock.
    let p = plan(6.0, 5.0);
    let wait = Duration::from_secs_f64(p.ready_at + 1.5).saturating_sub(started.elapsed());
    std::thread::sleep(wait);
    let out = dir.path().join("replays").join("replay_001.mp4");
    let result = cut(&Ffmpeg::locate(None), &rec, &p, &out);
    let still_recording = writer.try_wait().unwrap().is_none();
    let _ = writer.kill();
    let _ = writer.wait();

    result.unwrap();
    assert!(still_recording, "the cut happened while the recording was still being written");
    let d = duration(&out);
    assert!((4.8..=6.2).contains(&d), "replay is about 5 s long: {d}");
}
