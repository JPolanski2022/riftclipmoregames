//! Times an Outplayed import of many small clips (same drive), by stage.
use std::process::Command;
use std::time::Instant;
fn main() {
    let n_games = 60usize;
    let per_game = 10usize;
    let root = std::env::temp_dir().join("riftclip-bench");
    let _ = std::fs::remove_dir_all(&root);
    let league = root.join("Outplayed").join("League of Legends");
    std::fs::create_dir_all(&league).unwrap();
    let template = root.join("t.mp4");
    assert!(Command::new("ffmpeg").args(["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=1280x720:rate=30", "-t", "20", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p"]).arg(&template).status().unwrap().success());
    for g in 0..n_games {
        let (h, m) = (10 + g / 60, g % 60);
        let dir = league.join(format!("League of Legends_01-06-2026_{h:02}-{m:02}-00-000"));
        std::fs::create_dir_all(&dir).unwrap();
        for c in 0..per_game {
            std::fs::copy(&template, dir.join(format!("League of Legends 01-06-2026 {h:02}-{m:02}-{:02}-000_0.mp4", c * 5 + 2))).unwrap();
        }
    }
    let mut lib = library::Library::open(&root.join("db.sqlite")).unwrap();
    let t = Instant::now();
    let plan = engine::import::plan_all(&lib, &Default::default(), &[root.join("Outplayed")], &root.join("archive")).unwrap();
    println!("plan: {} clips in {} games, {:?}", plan.clip_count(), plan.games.len(), t.elapsed());
    let t = Instant::now();
    let mut stage_times: Vec<(&str, std::time::Duration)> = Vec::new();
    let mut last = ("", Instant::now());
    let report = engine::import::run(&mut lib, &library::Ffmpeg::new("ffmpeg"), &root.join("archive"), &plan, 0, &mut |p| {
        if p.stage != last.0 {
            if !last.0.is_empty() {
                stage_times.push((last.0, last.1.elapsed()));
            }
            last = (p.stage, Instant::now());
        }
    })
    .unwrap();
    stage_times.push((last.0, last.1.elapsed()));
    println!("run: {} clips, {} matches in {:?}", report.clips, report.matches, t.elapsed());
    for (s, d) in stage_times {
        println!("  {s}: {d:?}");
    }
}
