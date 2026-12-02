//! Recognising the champion of imported matches that came without one, from
//! the ability icons (Q, W, E, R) in their clips. See the `vision` crate.
//!
//! Where the ability bar sits depends on the resolution and League's HUD
//! scale, so it is first found on a sample of games ("calibrating", slow) and
//! saved; every game is then checked against the saved places (quick). A
//! game is only filled in when its frames agree.

use crate::import::{Progress, MODE};
use library::{Ffmpeg, Library, PlayerRow};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use vision::image::RgbImage;
use vision::{Detection, Layout, Matcher};

/// Most clips looked at per game, and moments per clip.
const CLIPS_PER_GAME: usize = 4;
const MOMENTS: [f64; 2] = [0.35, 0.75];
/// Games sampled to find the ability bar each round.
const SAMPLE: usize = 12;
const ROUNDS: usize = 4;

/// The icon matcher from Data Dragon's ability icons (see
/// `league::ddragon::ability_icons`). Icons that cannot be read are skipped.
pub fn matcher(icons: &[(league::ddragon::Abilities, [PathBuf; 4])]) -> Matcher {
    let read = |p: &PathBuf| vision::image::open(p).ok().map(|i| i.to_rgb8());
    let champions = icons
        .iter()
        .filter_map(|(a, files)| {
            let imgs: Vec<RgbImage> = files.iter().filter_map(read).collect();
            let imgs: [RgbImage; 4] = imgs.try_into().ok()?;
            Some((a.id.clone(), a.name.clone(), imgs))
        })
        .collect();
    Matcher::new(champions)
}

/// Where the ability bar was found, per frame size; kept in a JSON file so
/// it is only searched for once.
#[derive(Debug, Default, Clone)]
pub struct Layouts(HashMap<(u32, u32), Vec<Layout>>);

impl Layouts {
    pub fn load(path: &Path) -> Layouts {
        let Ok(text) = std::fs::read_to_string(path) else { return Layouts::default() };
        let Ok(map) = serde_json::from_str::<HashMap<String, Vec<Vec<f32>>>>(&text) else { return Layouts::default() };
        let mut out = HashMap::new();
        for (k, v) in map {
            let Some((w, h)) = k.split_once('x').and_then(|(w, h)| Some((w.parse().ok()?, h.parse().ok()?))) else { continue };
            let ls: Vec<Layout> = v.iter().filter_map(|l| Layout::from_slice(l)).collect();
            if !ls.is_empty() {
                out.insert((w, h), ls);
            }
        }
        Layouts(out)
    }

    pub fn save(&self, path: &Path) -> std::io::Result<()> {
        let map: HashMap<String, Vec<Vec<f32>>> = self.0.iter().map(|((w, h), ls)| (format!("{w}x{h}"), ls.iter().map(Layout::to_vec).collect())).collect();
        std::fs::write(path, serde_json::to_string_pretty(&map).unwrap_or_default())
    }

    pub fn get(&self, size: (u32, u32)) -> &[Layout] {
        self.0.get(&size).map_or(&[], |v| v.as_slice())
    }

    /// Add a layout unless one in the same place is known; true if added.
    pub fn add(&mut self, size: (u32, u32), layout: Layout) -> bool {
        let list = self.0.entry(size).or_default();
        if list.iter().any(|l| vision::same_place(l, &layout)) {
            return false;
        }
        list.push(layout);
        true
    }

    pub fn count(&self) -> usize {
        self.0.values().map(Vec::len).sum()
    }
}

#[derive(Debug, Default, Clone, Copy, PartialEq)]
pub struct Report {
    /// Games that got a champion.
    pub filled: usize,
    /// Games that needed one.
    pub needed: usize,
    /// New places of the ability bar found this time.
    pub layouts_found: usize,
    pub stopped: bool,
}

struct Game {
    id: i64,
    started_at: i64,
    /// (clip file, seconds into it), in the order to try.
    frames: Vec<(PathBuf, f64)>,
}

/// Moments to look at, spread over the game: one per clip from a few clips
/// (last, first, middle ...), then a second moment from each.
fn frames_for(clips: &[library::ClipRow]) -> Vec<(PathBuf, f64)> {
    let clips: Vec<&library::ClipRow> = clips.iter().filter(|c| Path::new(&c.path).is_file() && c.end > c.start).collect();
    let n = clips.len();
    let mut picked: Vec<usize> = Vec::new();
    for i in [n.wrapping_sub(1), 0, n / 2, n / 4, n * 3 / 4] {
        if i < n && !picked.contains(&i) && picked.len() < CLIPS_PER_GAME {
            picked.push(i);
        }
    }
    let mut out = Vec::new();
    for share in MOMENTS {
        for &i in &picked {
            let c = clips[i];
            out.push((PathBuf::from(&c.path), (c.end - c.start) * share));
        }
    }
    out
}

fn grab(ffmpeg: &Ffmpeg, path: &Path, at: f64) -> Option<RgbImage> {
    let png = ffmpeg.frame_png(path, at).ok()?;
    vision::image::load_from_memory(&png).ok().map(|i| i.to_rgb8())
}

/// The surest confident reading of a frame over the known layouts.
fn judge(frame: &RgbImage, layouts: &[Layout], m: &Matcher) -> Option<Detection> {
    layouts.iter().filter_map(|l| vision::classify(frame, l, m)).filter(Detection::confident).max_by(|a, b| a.score.total_cmp(&b.score))
}

/// The champion the readings agree on: the most common one, if it is the
/// only one or clearly ahead (a stray misreading is outvoted).
pub fn decide(votes: &[usize]) -> Option<usize> {
    let mut count: HashMap<usize, usize> = HashMap::new();
    for v in votes {
        *count.entry(*v).or_default() += 1;
    }
    let (&best, &n) = count.iter().max_by_key(|(c, n)| (**n, std::cmp::Reverse(**c)))?;
    let others = votes.len() - n;
    (others == 0 || (n >= 2 && n >= 3 * others)).then_some(best)
}

/// Enough to stop looking at more frames.
fn settled(votes: &[usize]) -> bool {
    votes.len() >= 2 && votes.iter().all(|v| *v == votes[0])
}

fn read_game(game: &Game, ffmpeg: &Ffmpeg, layouts: &Layouts, m: &Matcher) -> Option<usize> {
    let mut votes = Vec::new();
    for (path, at) in &game.frames {
        let Some(frame) = grab(ffmpeg, path, *at) else { continue };
        let known = layouts.get(frame.dimensions());
        if known.is_empty() {
            // Same setup all game: nothing to compare against.
            return None;
        }
        if let Some(d) = judge(&frame, known, m) {
            votes.push(d.champion);
            if settled(&votes) {
                break;
            }
        }
    }
    decide(&votes)
}

fn set_champion(lib: &mut Library, id: i64, champion: &str) -> library::Result<()> {
    lib.set_match_champion(id, champion)?;
    let mut players = lib.players(id)?;
    match players.iter_mut().find(|p| p.is_me) {
        Some(me) => me.champion = champion.to_string(),
        None => players.push(PlayerRow { is_me: true, champion: champion.to_string(), ..Default::default() }),
    }
    lib.set_players(id, &players)
}

/// Fill in the champion of imported matches that have none. Results are saved
/// game by game, so stopping (`stop`) keeps what was found.
pub fn run(lib: &mut Library, ffmpeg: &Ffmpeg, m: &Matcher, layouts: &mut Layouts, layouts_file: &Path, stop: &AtomicBool, progress: &mut dyn FnMut(Progress)) -> library::Result<Report> {
    let mut todo = Vec::new();
    for s in lib.list_matches()? {
        if s.row.game_mode != MODE || !s.row.champion.is_empty() {
            continue;
        }
        let frames = frames_for(&lib.clips(Some(s.row.id))?);
        if !frames.is_empty() {
            todo.push(Game { id: s.row.id, started_at: s.row.started_at, frames });
        }
    }
    let mut report = Report { needed: todo.len(), ..Report::default() };
    let workers = std::thread::available_parallelism().map_or(4, |n| n.get()).clamp(2, 8);

    for round in 0..ROUNDS {
        if todo.is_empty() || stop.load(Ordering::Relaxed) {
            break;
        }
        // Find the ability bar on a sample of the games still to do (a
        // different moment each round), unless the saved places already work.
        let found = calibrate(&todo, round, ffmpeg, m, layouts, workers, stop, progress);
        if found > 0 {
            report.layouts_found += found;
            let _ = layouts.save(layouts_file);
        } else if round > 0 {
            break;
        }

        let total = todo.len();
        let next = AtomicUsize::new(0);
        let (tx, rx) = std::sync::mpsc::channel::<(usize, Option<usize>)>();
        let mut done_ids = std::collections::HashSet::new();
        let shared: &Layouts = layouts;
        std::thread::scope(|scope| -> library::Result<()> {
            for _ in 0..workers {
                let (tx, todo, next) = (tx.clone(), &todo, &next);
                scope.spawn(move || loop {
                    if stop.load(Ordering::Relaxed) {
                        break;
                    }
                    let i = next.fetch_add(1, Ordering::Relaxed);
                    let Some(game) = todo.get(i) else { break };
                    if tx.send((i, read_game(game, ffmpeg, shared, m))).is_err() {
                        break;
                    }
                });
            }
            drop(tx);
            for (n, (i, champ)) in rx.iter().enumerate() {
                let game = &todo[i];
                if let Some(c) = champ {
                    set_champion(lib, game.id, &m.champions[c].name)?;
                    report.filled += 1;
                    done_ids.insert(game.id);
                }
                progress(Progress { stage: "Recognising champions", done: n + 1, total, game_start: game.started_at });
            }
            Ok(())
        })?;
        todo.retain(|g| !done_ids.contains(&g.id));
    }
    report.stopped = stop.load(Ordering::Relaxed);
    Ok(report)
}

/// Search sampled frames for the ability bar; the number of new places found.
#[allow(clippy::too_many_arguments)]
fn calibrate(todo: &[Game], round: usize, ffmpeg: &Ffmpeg, m: &Matcher, layouts: &mut Layouts, workers: usize, stop: &AtomicBool, progress: &mut dyn FnMut(Progress)) -> usize {
    let step = (todo.len() / SAMPLE).max(1);
    let picks: Vec<(PathBuf, f64)> = todo
        .iter()
        .skip(round % step)
        .step_by(step)
        .take(SAMPLE)
        .filter_map(|g| g.frames.get(round % g.frames.len()).cloned())
        .collect();
    let total = picks.len() + 1;
    progress(Progress { stage: "Finding the ability bar", done: 0, total, game_start: 0 });
    let next = AtomicUsize::new(0);
    let frames: Vec<RgbImage> = std::thread::scope(|scope| {
        let handles: Vec<_> = (0..workers)
            .map(|_| {
                scope.spawn(|| {
                    let mut got = Vec::new();
                    while let Some((p, at)) = picks.get(next.fetch_add(1, Ordering::Relaxed)) {
                        got.extend(grab(ffmpeg, p, *at));
                    }
                    got
                })
            })
            .collect();
        handles.into_iter().flat_map(|h| h.join().unwrap_or_default()).collect()
    });
    let mut by_size: HashMap<(u32, u32), Vec<RgbImage>> = HashMap::new();
    for f in frames {
        by_size.entry(f.dimensions()).or_default().push(f);
    }
    let mut found = 0;
    let mut done = 0;
    for (size, group) in by_size {
        if stop.load(Ordering::Relaxed) {
            break;
        }
        // Frames the saved places already read need no search.
        let known = layouts.get(size).to_vec();
        let unread: Vec<RgbImage> = group.into_iter().filter(|f| judge(f, &known, m).is_none()).collect();
        if unread.len() >= 2 {
            if let Some(l) = vision::calibrate_with(&unread, m, &mut |n| progress(Progress { stage: "Finding the ability bar", done: done + n, total, game_start: 0 })) {
                found += usize::from(layouts.add(size, l));
            }
        }
        done += unread.len();
    }
    progress(Progress { stage: "Finding the ability bar", done: total, total, game_start: 0 });
    found
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn voting() {
        assert_eq!(decide(&[]), None);
        assert_eq!(decide(&[4]), Some(4));
        assert_eq!(decide(&[4, 4]), Some(4));
        assert_eq!(decide(&[4, 7]), None);
        assert_eq!(decide(&[4, 4, 7]), None);
        assert_eq!(decide(&[4, 4, 4, 7]), Some(4));
        assert!(settled(&[3, 3]) && !settled(&[3]) && !settled(&[3, 4]));
    }

    #[test]
    fn layouts_round_trip() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("l.json");
        let r = |x: f32| vision::Rect { x, y: 0.9, w: 0.03, h: 0.05 };
        let l = Layout { slots: [r(0.4), r(0.44), r(0.48), r(0.52)] };
        let mut ls = Layouts::default();
        assert!(ls.add((2560, 1440), l));
        assert!(!ls.add((2560, 1440), l), "same place twice");
        ls.save(&file).unwrap();
        let back = Layouts::load(&file);
        assert_eq!(back.get((2560, 1440)), &[l]);
        assert!(back.get((1920, 1080)).is_empty());
        assert_eq!(back.count(), 1);
    }

    #[test]
    fn spreads_frames_over_the_game() {
        let dir = tempfile::tempdir().unwrap();
        let clips: Vec<library::ClipRow> = (0..6)
            .map(|i| {
                let path = dir.path().join(format!("{i}.mp4"));
                std::fs::write(&path, b"x").unwrap();
                library::ClipRow { id: i, favorite: false, match_id: Some(1), start: i as f64 * 100.0, end: i as f64 * 100.0 + 20.0, path: path.to_string_lossy().into(), thumbnail_path: None, title: String::new(), auto: true, created_at: 0 }
            })
            .collect();
        let f = frames_for(&clips);
        assert_eq!(f.len(), 8);
        assert!(f[0].0.ends_with("5.mp4") && f[1].0.ends_with("0.mp4"));
        assert!((f[0].1 - 7.0).abs() < 1e-9 && (f[4].1 - 15.0).abs() < 1e-9);
    }
}
