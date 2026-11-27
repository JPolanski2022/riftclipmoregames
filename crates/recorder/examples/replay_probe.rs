//! Instant-replay feasibility test.
//!
//! Records the game the same way the app does and, every few seconds, tries to
//! cut "the last 8 seconds" out of the recording while it is still being
//! written. It measures how far behind real time the file on disk is and how
//! long a cut takes, which decides whether an instant replay can be built on
//! the existing recording or needs an in-memory buffer.
//!
//! Quit the Riftclip tray app first (two recordings at once would skew the
//! numbers), start a Practice Tool game in Borderless mode, then run:
//!
//!   cargo run -p recorder --release --example replay_probe
//!
//! Options: --seconds N (default 90), --every S (default 3), --length L
//! (default 8), --process NAME, --out FOLDER (default replay-probe).
//! Needs ffmpeg and ffprobe on PATH.

use recorder::{Recorder, Settings, Target};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

struct Attempt {
    n: usize,
    /// Seconds into the recording when the attempt started.
    at: f64,
    /// Could the file be opened for reading while being written?
    readable: Result<(), String>,
    /// Newest video timestamp found in the file, if any.
    newest: Option<f64>,
    probe_secs: f64,
    cut_secs: f64,
    /// Length of the produced replay, if one was produced.
    replay_len: Option<f64>,
    error: Option<String>,
}

impl Attempt {
    /// How far behind the moment of asking the file's newest frame was.
    fn lag(&self) -> Option<f64> {
        self.newest.map(|t| self.at - t)
    }
    /// How stale the end of the replay is by the time it is ready to show.
    fn staleness(&self) -> Option<f64> {
        self.lag().map(|l| l + self.probe_secs + self.cut_secs)
    }
}

fn run(cmd: &mut Command) -> Result<String, String> {
    let out = cmd.output().map_err(|e| format!("could not start {:?}: {e}", cmd.get_program()))?;
    let stdout = String::from_utf8_lossy(&out.stdout).into_owned();
    if out.status.success() || !stdout.trim().is_empty() {
        Ok(stdout)
    } else {
        Err(String::from_utf8_lossy(&out.stderr).trim().lines().last().unwrap_or("failed").to_string())
    }
}

/// Newest video packet timestamp in a (possibly still growing) file. A
/// half-written last fragment makes ffprobe complain; what came before it is
/// still listed, which is what we want.
fn newest_video_time(file: &Path) -> Result<Option<f64>, String> {
    let out = run(Command::new("ffprobe")
        .args(["-v", "error", "-select_streams", "v:0", "-show_entries", "packet=pts_time", "-of", "csv=p=0"])
        .arg(file))?;
    Ok(out.lines().filter_map(|l| l.trim().trim_end_matches(',').parse::<f64>().ok()).fold(None, |m: Option<f64>, t| Some(m.map_or(t, |m| m.max(t)))))
}

fn media_length(file: &Path) -> Option<f64> {
    run(Command::new("ffprobe").args(["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0"]).arg(file))
        .ok()?
        .trim()
        .parse()
        .ok()
}

fn attempt(n: usize, at: f64, file: &Path, out_dir: &Path, length: f64) -> Attempt {
    let mut a = Attempt { n, at, readable: Ok(()), newest: None, probe_secs: 0.0, cut_secs: 0.0, replay_len: None, error: None };
    if let Err(e) = std::fs::File::open(file) {
        a.readable = Err(e.to_string());
        return a;
    }
    let t = Instant::now();
    match newest_video_time(file) {
        Ok(Some(newest)) => a.newest = Some(newest),
        Ok(None) => a.error = Some("no complete video data in the file yet".into()),
        Err(e) => a.error = Some(format!("ffprobe: {e}")),
    }
    a.probe_secs = t.elapsed().as_secs_f64();
    let Some(newest) = a.newest else { return a };

    let replay = out_dir.join(format!("replay_{n:02}.mp4"));
    let t = Instant::now();
    let cut = run(Command::new("ffmpeg")
        .args(["-v", "error", "-y", "-ss", &format!("{:.3}", (newest - length).max(0.0)), "-i"])
        .arg(file)
        .args(["-t", &format!("{length:.3}"), "-c", "copy", "-movflags", "+faststart"])
        .arg(&replay));
    a.cut_secs = t.elapsed().as_secs_f64();
    match cut {
        Ok(_) => a.replay_len = media_length(&replay),
        Err(e) => a.error = Some(format!("ffmpeg: {e}")),
    }
    a
}

fn median(mut v: Vec<f64>) -> Option<f64> {
    if v.is_empty() {
        return None;
    }
    v.sort_by(|a, b| a.total_cmp(b));
    Some(v[v.len() / 2])
}

fn fmt(v: Option<f64>) -> String {
    v.map_or("-".into(), |v| format!("{v:.2}"))
}

fn main() {
    let mut seconds = 90.0;
    let mut every = 3.0;
    let mut length = 8.0;
    let mut process = "League of Legends.exe".to_string();
    let mut out_dir = PathBuf::from("replay-probe");
    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        let mut value = || args.next().unwrap_or_else(|| fail(&format!("{arg} needs a value")));
        match arg.as_str() {
            "--seconds" => seconds = value().parse().unwrap_or_else(|_| fail("--seconds needs a number")),
            "--every" => every = value().parse().unwrap_or_else(|_| fail("--every needs a number")),
            "--length" => length = value().parse().unwrap_or_else(|_| fail("--length needs a number")),
            "--process" => process = value(),
            "--out" => out_dir = PathBuf::from(value()),
            other => fail(&format!("unknown option {other}")),
        }
    }
    for tool in ["ffmpeg", "ffprobe"] {
        if run(Command::new(tool).arg("-version")).is_err() {
            fail(&format!("{tool} was not found on PATH (install with: winget install Gyan.FFmpeg, then open a new terminal)"));
        }
    }
    std::fs::create_dir_all(&out_dir).unwrap_or_else(|e| fail(&format!("cannot create {}: {e}", out_dir.display())));
    let file = out_dir.join("recording.rec.mp4");
    let _ = std::fs::remove_file(&file);

    let settings = Settings::default();
    let handle = Recorder::start(&Target::ProcessName(process.clone()), &file, &settings)
        .unwrap_or_else(|e| fail(&format!("could not start recording {process}: {e}")));
    let s = handle.stats();
    println!("Recording {}x{} at {} fps into {}", s.width, s.height, settings.fps, file.display());
    println!("Testing a {length:.0}-second replay every {every:.0} s for {seconds:.0} s. Keep playing normally.\n");

    // Watch how often the file actually grows: that is how often the encoder
    // hands finished video to the disk.
    // Its clock starts with the recording (within a millisecond).
    let started = Instant::now() - handle.elapsed();
    let growth: Arc<Mutex<Vec<f64>>> = Arc::default();
    let stop = Arc::new(AtomicBool::new(false));
    let watcher = {
        let (growth, stop, file) = (growth.clone(), stop.clone(), file.clone());
        std::thread::spawn(move || {
            let mut last = 0u64;
            while !stop.load(Ordering::Relaxed) {
                let size = std::fs::metadata(&file).map(|m| m.len()).unwrap_or(0);
                if size != last {
                    last = size;
                    growth.lock().unwrap().push(started.elapsed().as_secs_f64());
                }
                std::thread::sleep(Duration::from_millis(50));
            }
        })
    };

    println!(" #   at(s)  newest(s)  lag(s)  probe(s)  cut(s)  replay(s)  note");
    let mut attempts = Vec::new();
    let mut next = 10.0f64.min(seconds); // give the encoder a moment to start
    while handle.elapsed().as_secs_f64() < seconds {
        if !handle.is_running() {
            println!("The game window closed.");
            break;
        }
        let now = handle.elapsed().as_secs_f64();
        if now >= next {
            let a = attempt(attempts.len() + 1, now, &file, &out_dir, length);
            let note = match (&a.readable, &a.error) {
                (Err(e), _) => format!("FILE NOT READABLE: {e}"),
                (_, Some(e)) => e.clone(),
                _ => String::new(),
            };
            println!(
                "{:>2}  {:>6.1}  {:>9}  {:>6}  {:>8.2}  {:>6.2}  {:>9}  {}",
                a.n, a.at, fmt(a.newest), fmt(a.lag()), a.probe_secs, a.cut_secs, fmt(a.replay_len), note
            );
            attempts.push(a);
            next = handle.elapsed().as_secs_f64() + every;
        }
        std::thread::sleep(Duration::from_millis(100));
    }

    stop.store(true, Ordering::Relaxed);
    let _ = watcher.join();
    let stats = handle.stop().unwrap_or_else(|e| fail(&format!("could not finish the recording: {e}")));

    // ---- summary
    let growth = growth.lock().unwrap();
    let gaps: Vec<f64> = growth.windows(2).map(|w| w[1] - w[0]).collect();
    let max_gap = gaps.iter().cloned().fold(0.0, f64::max);
    let readable = attempts.iter().filter(|a| a.readable.is_ok()).count();
    let ok: Vec<&Attempt> = attempts.iter().filter(|a| a.replay_len.is_some()).collect();
    let lag = median(ok.iter().filter_map(|a| a.lag()).collect());
    let stale = median(ok.iter().filter_map(|a| a.staleness()).collect());
    let worst = ok.iter().filter_map(|a| a.staleness()).fold(None, |m: Option<f64>, s| Some(m.map_or(s, |m| m.max(s))));
    let short = ok.iter().filter(|a| a.replay_len.is_some_and(|l| l < length - 1.5)).count();

    println!("\n==== Summary (paste everything from here down) ====");
    println!("recorded {:.0} s at {}x{}, {} frames written, {} dropped", stats.duration.as_secs_f64(), stats.width, stats.height, stats.frames_written, stats.frames_dropped);
    println!("file grew {} times; median gap between writes {} s, longest gap {:.2} s", growth.len(), fmt(median(gaps)), max_gap);
    println!("attempts: {}, file readable while recording: {readable}, replays produced: {}", attempts.len(), ok.len());
    println!("median lag of the file behind real time: {} s", fmt(lag));
    println!("median staleness when the replay is ready (lag + probe + cut): {} s, worst {} s", fmt(stale), fmt(worst));
    println!("replays noticeably shorter than {length:.0} s: {short}");
    let verdict = match (readable, stale) {
        (0, _) => "NOT POSSIBLE this way: the file cannot be read while it is being written.",
        (_, None) => "NOT POSSIBLE this way: no replay could be cut from the growing file.",
        (_, Some(s)) if s <= 4.0 => "GOOD: replays can be cut from the live recording quickly enough.",
        (_, Some(s)) if s <= 8.0 => "BORDERLINE: works, but the replay would end several seconds before the death.",
        _ => "TOO SLOW this way: the file on disk lags too far behind; an in-memory buffer would be needed.",
    };
    println!("verdict: {verdict}");
    println!("\nThe replays are in {} (replay_NN.mp4). Open a couple to check they show the right moments.", out_dir.display());
}

fn fail(msg: &str) -> ! {
    eprintln!("{msg}");
    std::process::exit(1)
}
