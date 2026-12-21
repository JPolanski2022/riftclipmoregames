//! A test: did I still have Flash or my ultimate when I died? Reads the HUD
//! in the seconds before my latest deaths and makes a page to check it by
//! eye, with right / wrong buttons and the answers ready to copy.
//!
//!   cargo run --release -p engine --example ready_check
//!       [--deaths 12] [--dir <Riftclips folder>] [--no-open]
//!   ... --example ready_check -- --clip <video> <champion> <seconds of the death>
//!
//! Only reads the library. Writes `ready-check/` in the Riftclips folder.

use league::events::{EventType, Involvement};
use library::{Ffmpeg, Library};
use std::path::{Path, PathBuf};
use vision::hud::{self, Hud, State, Verdict};
use vision::image::{imageops, Rgb, RgbImage};
use vision::{Champion, Layout, Matcher};

/// Seconds before the death that are looked at.
const BEFORE: [f64; 8] = [8.0, 6.0, 5.0, 4.0, 3.0, 2.0, 1.0, 0.5];
/// Frames whose icons match less than this are not showing my HUD.
const MATCH: f32 = 0.25;

struct Job {
    title: String,
    champion: String,
    file: PathBuf,
    /// Seconds into the file.
    at: f64,
    /// Data Dragon ids of the spells on D and F, when known.
    spells: Vec<i64>,
}

struct Reading {
    before: f64,
    hud: Option<Hud>,
    picture: Option<RgbImage>,
}

fn main() {
    let (mut dir, mut deaths, mut open, mut clip) = (engine::runner::default_dir(), 12usize, true, None);
    let mut args = std::env::args().skip(1);
    while let Some(a) = args.next() {
        let mut next = |what: &str| args.next().unwrap_or_else(|| stop(&format!("{a} needs {what}")));
        match a.as_str() {
            "--dir" => dir = next("a folder").into(),
            "--deaths" => deaths = next("a number").parse().unwrap_or_else(|_| stop("--deaths needs a number")),
            "--no-open" => open = false,
            "--clip" => {
                let (file, champion, at) = (next("a video"), next("a champion"), next("the seconds of the death"));
                clip = Some((PathBuf::from(file), champion, at.parse::<f64>().unwrap_or_else(|_| stop("the time of the death is in seconds"))));
            }
            _ => stop(&format!("unknown option {a}")),
        }
    }

    let (jobs, ffmpeg) = match clip {
        Some((file, champion, at)) => (vec![Job { title: format!("{champion} · {}", file.file_name().unwrap_or_default().to_string_lossy()), champion, file, at, spells: vec![] }], Ffmpeg::locate(None)),
        None => {
            let db = engine::runner::db_path(&dir);
            if !db.is_file() {
                stop(&format!("There is no Riftclips library in {}. Use --dir with the folder shown in Settings › Recording.", dir.display()));
            }
            let lib = Library::open(&db).unwrap_or_else(|e| stop(&e.to_string()));
            let ffmpeg = Ffmpeg::locate(lib.settings().ok().and_then(|s| s.ffmpeg_path).as_deref());
            (latest_deaths(&lib, deaths).unwrap_or_else(|e| stop(&e.to_string())), ffmpeg)
        }
    };
    if !ffmpeg.is_available() {
        stop("ffmpeg was not found (see Settings › App).");
    }
    if jobs.is_empty() {
        stop("No deaths with footage found: the full recordings are gone and no clip shows the seconds before a death.");
    }
    println!("Getting ability icons (a minute or so the first time) ...");
    let icons = league::ddragon::ability_icons(&dir.join("ddragon")).unwrap_or_else(|| stop("Could not get the ability icons from Riot's Data Dragon (no internet connection?)."));
    let m = engine::champdetect::matcher(&icons);

    let out = dir.join("ready-check");
    std::fs::create_dir_all(&out).unwrap_or_else(|e| stop(&format!("{}: {e}", out.display())));
    let mut cards = String::new();
    for (n, job) in jobs.iter().enumerate() {
        print!("[{}/{}] {} ... ", n + 1, jobs.len(), job.title);
        let _ = std::io::Write::flush(&mut std::io::stdout());
        let (card, line) = match look(job, &ffmpeg, &m) {
            Ok(r) => (card(n, job, &r, &out), said(job, &r)),
            Err(e) => (format!("<section data-unread=\"{} | {}\"><h2>{}</h2><p class=dim>Not read: {}</p></section>", esc(&job.title), esc(&e), esc(&job.title), esc(&e)), format!("not read: {e}")),
        };
        println!("{line}");
        cards += &card;
    }
    let page = out.join("index.html");
    std::fs::write(&page, PAGE.replace("{{cards}}", &cards)).unwrap_or_else(|e| stop(&format!("{}: {e}", page.display())));
    println!("\nOpen this page to check the answers:\n{}", page.display());
    if open {
        #[cfg(windows)]
        let _ = std::process::Command::new("explorer").arg(&page).spawn();
    }
}

fn stop(why: &str) -> ! {
    eprintln!("{why}");
    std::process::exit(1)
}

/// My latest deaths that can still be watched: in the full recording, else
/// in a clip that starts at least 4 seconds before.
fn latest_deaths(lib: &Library, most: usize) -> library::Result<Vec<Job>> {
    let mut out = Vec::new();
    for s in lib.list_matches()? {
        if out.len() >= most {
            break;
        }
        let m = s.row;
        if m.champion.is_empty() {
            continue;
        }
        let recording = m.recording_path.as_ref().map(PathBuf::from).filter(|p| p.is_file());
        let clips = lib.clips(Some(m.id))?;
        let spells = lib.players(m.id)?.into_iter().find(|p| p.is_me).and_then(|p| p.build).map(|b| b.spells).unwrap_or_default();
        for e in lib.events(m.id)?.iter().filter(|e| e.ty == EventType::ChampionKill && e.involvement == Involvement::Victim) {
            let t = e.rec_time;
            let footage = recording.clone().map(|r| (r, t)).or_else(|| {
                clips.iter().find(|c| c.start <= t - 4.0 && c.end >= t - 0.5 && Path::new(&c.path).is_file()).map(|c| (PathBuf::from(&c.path), t - c.start))
            });
            if let Some((file, at)) = footage {
                if out.len() < most {
                    out.push(Job { title: format!("{} · {} · {}", m.champion, clock(t), e.detail), champion: m.champion.clone(), file, at, spells: spells.clone() });
                }
            }
        }
    }
    Ok(out)
}

fn look(job: &Job, ffmpeg: &Ffmpeg, m: &Matcher) -> Result<Vec<Reading>, String> {
    let champion: &Champion = m.champions.iter().find(|c| c.name.eq_ignore_ascii_case(&job.champion)).ok_or(format!("no ability icons for {}", job.champion))?;
    let times: Vec<f64> = BEFORE.iter().copied().filter(|b| job.at - b >= 0.0).collect();
    let frames: Vec<Option<RgbImage>> = std::thread::scope(|scope| {
        let grabs: Vec<_> = times
            .iter()
            .map(|b| scope.spawn(move || ffmpeg.frame_png(&job.file, job.at - b).ok().and_then(|png| vision::image::load_from_memory(&png).ok()).map(|i| i.to_rgb8())))
            .collect();
        grabs.into_iter().map(|g| g.join().ok().flatten()).collect()
    });
    let got: Vec<RgbImage> = frames.iter().flatten().cloned().collect();
    if got.is_empty() {
        return Err("no frame could be read from the video".into());
    }
    let (layout, _) = hud::find_bar(&got, champion).ok_or("the ability bar was not found")?;
    let icon = layout.slots[3].w * got[0].width() as f32;
    if icon < hud::MIN_ICON {
        return Err(format!("the picture is too small ({}x{}, icons {icon:.0} pixels wide)", got[0].width(), got[0].height()));
    }
    Ok(times
        .into_iter()
        .zip(frames)
        .map(|(before, f)| {
            let hud = f.as_ref().filter(|f| hud::match_at(f, &layout, champion) >= MATCH).and_then(|f| hud::read(f, &layout));
            Reading { before, picture: f.map(|f| strip(&f, &layout, hud.as_ref())), hud }
        })
        .collect())
}

/// The HUD cut out of a frame, each icon outlined in what it was read as.
fn strip(frame: &RgbImage, layout: &Layout, hud: Option<&Hud>) -> RgbImage {
    let (w, h) = (frame.width() as f32, frame.height() as f32);
    let r = layout.slots[3];
    let s = r.w * w;
    let (x0, y0) = ((r.x * w - 4.4 * s).max(0.0), (r.y * h - 0.35 * s).max(0.0));
    let mut out = imageops::crop_imm(frame, x0 as u32, y0 as u32, (7.6 * s) as u32, (2.4 * s) as u32).to_image();
    for i in hud.iter().flat_map(|h| h.abilities.iter().chain(&h.summoners)) {
        let colour = Rgb(match i.state {
            State::Ready => [60, 220, 120],
            State::Cooldown => [80, 160, 255],
            State::Off => [230, 90, 90],
        });
        let (x, y, n) = ((i.at.x * w - x0) as i64, (i.at.y * h - y0) as i64, (i.at.w * w) as i64);
        for t in 3..6 {
            for k in -t..n + t {
                for (px, py) in [(x + k, y - t), (x + k, y + n + t - 1), (x - t, y + k), (x + n + t - 1, y + k)] {
                    if px >= 0 && py >= 0 && (px as u32) < out.width() && (py as u32) < out.height() {
                        out.put_pixel(px as u32, py as u32, colour);
                    }
                }
            }
        }
    }
    out
}

fn answers(job: &Job, r: &[Reading]) -> Vec<(String, Verdict)> {
    let of = |f: &dyn Fn(&Hud) -> State| hud::verdict(&r.iter().map(|x| x.hud.as_ref().map(f)).collect::<Vec<_>>());
    let spell = |i: usize| job.spells.get(i).and_then(|id| spell_name(*id)).map_or(["D", "F"][i].to_string(), |n| format!("{n} ({})", ["D", "F"][i]));
    vec![("R".into(), of(&|h| h.abilities[3].state)), (spell(0), of(&|h| h.summoners[0].state)), (spell(1), of(&|h| h.summoners[1].state))]
}

fn words(v: Verdict) -> &'static str {
    match v {
        Verdict::Up => "still up",
        Verdict::Used => "used in the fight",
        Verdict::Down => "on cooldown",
        Verdict::Off => "not learned, or no mana",
        Verdict::Unknown => "could not tell",
    }
}

fn health(r: &[Reading]) -> String {
    let seen: Vec<String> = r.iter().filter_map(|x| x.hud.as_ref()).map(|h| format!("{:.0}%", h.health * 100.0)).collect();
    if seen.is_empty() { "not seen".into() } else { seen.join(" → ") }
}

fn said(job: &Job, r: &[Reading]) -> String {
    answers(job, r).into_iter().map(|(n, v)| format!("{n} {}", words(v))).collect::<Vec<_>>().join(", ")
}

fn card(n: usize, job: &Job, r: &[Reading], out: &Path) -> String {
    let pictures: String = r
        .iter()
        .enumerate()
        .filter_map(|(i, x)| {
            let file = format!("{n}-{i}.png");
            x.picture.as_ref()?.save(out.join(&file)).ok()?;
            Some(format!("<figure><img src=\"{file}\" alt=\"\"><figcaption>{} s before{}</figcaption></figure>", x.before, if x.hud.is_none() { " · not read" } else { "" }))
        })
        .collect();
    let rows: String = answers(job, r)
        .into_iter()
        .map(|(name, v)| {
            let text = format!("{} | {name}: {}", job.title, words(v));
            format!(
                "<div class=row data-text=\"{}\"><b>{}</b><span>{}</span><label><input type=radio name=\"{n}-{}\" value=right>Right</label><label><input type=radio name=\"{n}-{}\" value=WRONG>Wrong</label></div>",
                esc(&text), esc(&name), words(v), esc(&name), esc(&name)
            )
        })
        .collect();
    format!("<section><h2>{}</h2>{rows}<p class=dim>Health: {}</p><div class=strips>{pictures}</div></section>", esc(&job.title), health(r))
}

fn clock(t: f64) -> String {
    format!("{:02}:{:02}", t as u64 / 60, t as u64 % 60)
}

fn esc(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

fn spell_name(id: i64) -> Option<&'static str> {
    Some(match id {
        1 => "Cleanse",
        3 => "Exhaust",
        4 => "Flash",
        6 => "Ghost",
        7 => "Heal",
        11 => "Smite",
        12 => "Teleport",
        13 => "Clarity",
        14 => "Ignite",
        21 => "Barrier",
        32 => "Mark",
        _ => return None,
    })
}

const PAGE: &str = r#"<!doctype html><html lang=en><meta charset=utf-8><meta name=viewport content="width=device-width"><title>Ready check</title>
<style>
:root { color-scheme: light dark; --bg: light-dark(#f7f7f4, #14120b); --card: light-dark(#fff, #1f1d16); --text: light-dark(#26251e, #edecec); --dim: light-dark(#66645a, #a09e94); --line: light-dark(#dddcd6, #36342b); }
body { margin: 0 auto; max-width: 1100px; padding: 28px 20px 140px; background: var(--bg); color: var(--text); font: 15px/1.5 system-ui, sans-serif; }
h1 { font-size: 24px; margin: 0 0 6px; } h2 { font-size: 17px; margin: 0 0 8px; } .dim { color: var(--dim); }
section { background: var(--card); border-radius: 8px; padding: 16px 18px; margin-top: 14px; }
.row { display: grid; grid-template-columns: 130px 1fr auto auto; gap: 16px; padding: 6px 0; border-top: 1px solid var(--line); }
.row label { cursor: pointer; } .row input { margin: 0 6px 0 0; }
.strips { display: grid; grid-template-columns: repeat(auto-fill, minmax(320px, 1fr)); gap: 10px; }
figure { margin: 0; } img { width: 100%; display: block; border-radius: 4px; } figcaption { font-size: 12px; color: var(--dim); }
footer { position: fixed; inset: auto 0 0; background: var(--card); border-top: 1px solid var(--line); padding: 12px 20px; display: flex; gap: 14px; align-items: center; justify-content: center; }
button { font: inherit; padding: 8px 18px; border-radius: 99px; border: 0; background: var(--text); color: var(--bg); cursor: pointer; }
textarea { width: 340px; height: 44px; font: 12px/1.3 ui-monospace, monospace; background: var(--bg); color: var(--text); border: 1px solid var(--line); border-radius: 6px; }
i { display: inline-block; width: 12px; height: 12px; border: 3px solid; border-radius: 3px; vertical-align: -3px; margin: 0 5px 0 12px; }
</style>
<h1>What was still up when you died?</h1>
<p>Compare each answer with the pictures (or your memory) and mark it. Then copy the results and paste them into the chat.</p>
<p class=dim>Outlines: <i style="color:#3cdc78"></i>ready <i style="color:#50a0ff"></i>on cooldown <i style="color:#e65a5a"></i>greyed out</p>
{{cards}}
<footer><span id=n></span><button id=copy>Copy results</button><textarea id=text readonly aria-label="Results"></textarea></footer>
<script>
const rows = [...document.querySelectorAll(".row")], text = document.getElementById("text");
const draw = () => {
  const done = rows.map((r) => [r.dataset.text, r.querySelector("input:checked")?.value]).filter(([, v]) => v);
  document.getElementById("n").textContent = `${done.length} of ${rows.length} marked`;
  text.value = [...done.map(([t, v]) => `${v}: ${t}`), ...[...document.querySelectorAll("[data-unread]")].map((s) => `not read: ${s.dataset.unread}`)].join("\n");
};
document.addEventListener("change", draw); draw();
document.getElementById("copy").addEventListener("click", async (e) => {
  text.select();
  try { await navigator.clipboard.writeText(text.value); } catch { document.execCommand("copy"); }
  e.target.textContent = "Copied"; setTimeout(() => { e.target.textContent = "Copy results"; }, 1500);
});
</script></html>"#;
