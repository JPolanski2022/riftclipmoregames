//! Reading my own HUD in a frame: which abilities and summoner spells were
//! ready, and how full the health bar was. Experimental (see the
//! `ready_check` example in the engine crate).
//!
//! In my own recordings the champion is known, so only that champion's four
//! icons are looked for ([`find_bar`]), which is quick and hard to fool.
//! League draws an ability that can be used with a gold frame; one that
//! cannot has a grey frame, and a blue sweep over the icon while it is
//! cooling down.

use crate::{dot, on_dark_panel, slot_features, Champion, Integral, Layout, Rect};
use image::RgbImage;

/// Distance between two abilities' left edges, in icon widths.
const PITCH: [f32; 3] = [1.105, 1.12, 1.135];
/// Below this mean correlation (over the frames looked at) no bar was found.
const FOUND: f32 = 0.4;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum State {
    Ready,
    Cooldown,
    /// Grey without a sweep: not learned yet, or not usable for another
    /// reason (no mana, silenced).
    Off,
}

/// One icon: what it was read as, and the numbers behind it.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Icon {
    pub at: Rect,
    pub state: State,
    /// How gold its frame is (0-255) and how much of it the blue sweep covers (0-1).
    pub gold: f32,
    pub blue: f32,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Hud {
    /// Q, W, E, R.
    pub abilities: [Icon; 4],
    /// The spells on D and F.
    pub summoners: [Icon; 2],
    /// Share of the health bar that is filled.
    pub health: f32,
}

/// Icons narrower than this (in pixels) are too small to tell gold from grey.
pub const MIN_ICON: f32 = 30.0;

/// What became of an ability in the seconds before a death.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Verdict {
    /// Still ready at the end.
    Up,
    /// Ready at first, then cooling down: used in the fight.
    Used,
    /// Cooling down the whole time.
    Down,
    /// Never ready and never cooling down: not learned, or no mana.
    Off,
    Unknown,
}

/// From an icon's readings in time order (`None`: the HUD could not be
/// read). Stuns and silences grey an ability out for a moment, so a reading
/// of `Off` only counts when there is nothing else.
pub fn verdict(readings: &[Option<State>]) -> Verdict {
    let seen: Vec<State> = readings.iter().flatten().copied().collect();
    let told: Vec<State> = seen.iter().copied().filter(|s| *s != State::Off).collect();
    match told.last() {
        None if seen.is_empty() => Verdict::Unknown,
        None => Verdict::Off,
        Some(State::Ready) => Verdict::Up,
        Some(_) if told.contains(&State::Ready) => Verdict::Used,
        Some(_) => Verdict::Down,
    }
}

/// Where the ability bar of `champion` is in frames from one recording, with
/// the mean correlation there. The same place is scored over all frames, so
/// abilities greyed out in some of them don't matter. `None` when the best
/// place isn't on the HUD, with my health bar under it, in at least a third
/// of the frames: scenery can look a little like four icons, but not that.
pub fn find_bar(frames: &[RgbImage], champion: &Champion) -> Option<(Layout, f32)> {
    let (w, h) = frames.first()?.dimensions();
    let (fw, fh) = (w as f32, h as f32);
    // Only the bottom of the frame matters; the rest is slow to sum up.
    let top = (fh * 0.82) as u32;
    let strips: Vec<Integral> =
        frames.iter().filter(|f| f.dimensions() == (w, h)).map(|f| Integral::new(&image::imageops::crop_imm(f, 0, top, w, h - top).to_image())).collect();
    let score = |x: f32, y: f32, size: f32, pitch: f32| -> f32 {
        let sum: f32 = strips
            .iter()
            .map(|ii| (0..4).map(|k| dot(&ii.feature(x - pitch * size * (3 - k) as f32, y - top as f32, size, size), &champion.spells[k])).sum::<f32>() / 4.0)
            .sum();
        sum / strips.len() as f32
    };
    let mut sizes = Vec::new();
    let mut s = fh * 0.024;
    while s <= fh * 0.06 {
        sizes.push(s);
        s *= 1.05;
    }
    // (score, x, y, size, pitch) of the R icon, best per size, in parallel.
    let mut best = std::thread::scope(|scope| {
        let tasks: Vec<_> = sizes
            .iter()
            .map(|&size| {
                let score = &score;
                scope.spawn(move || {
                    let step = (size / 7.0).max(1.0);
                    let mut best = (f32::MIN, 0.0, 0.0, size, PITCH[1]);
                    let mut y = fh * 0.86;
                    while y + size * 1.75 <= fh {
                        let mut x = fw * 0.36;
                        while x + size <= fw * 0.64 {
                            let v = score(x, y, size, PITCH[1]);
                            if v > best.0 {
                                best = (v, x, y, size, PITCH[1]);
                            }
                            x += step;
                        }
                        y += step;
                    }
                    best
                })
            })
            .collect();
        tasks.into_iter().filter_map(|t| t.join().ok()).max_by(|a, b| a.0.total_cmp(&b.0))
    })?;
    // Settle on the exact place, a finer step each round.
    for step in [best.3 / 14.0, best.3 / 28.0, best.3 / 56.0] {
        let (_, x, y, size, _) = best;
        for dx in [-1.0f32, 0.0, 1.0] {
            for dy in [-1.0f32, 0.0, 1.0] {
                for ds in [-1.0f32, 0.0, 1.0] {
                    for pitch in PITCH {
                        let (x, y, size) = (x + dx * step, y + dy * step, size + ds * step);
                        let v = score(x, y, size, pitch);
                        if v > best.0 {
                            best = (v, x, y, size, pitch);
                        }
                    }
                }
            }
        }
    }
    let (v, x, y, size, pitch) = best;
    let slot = |k: usize| Rect { x: (x - pitch * size * (3 - k) as f32) / fw, y: y / fh, w: size / fw, h: size / fh };
    let layout = Layout { slots: [slot(0), slot(1), slot(2), slot(3)] };
    let on_hud = frames.iter().map(Integral::new).filter(|ii| on_dark_panel(ii, &layout) && health(ii, &layout).is_some()).count();
    (v >= FOUND && on_hud * 3 >= frames.len()).then_some((layout, v))
}

/// How full the health bar under the ability bar is. `None` without one.
/// It runs from left of the passive to the right end of the summoner spells
/// and fills from the left, so its left end is green while I live.
fn health(ii: &Integral, layout: &Layout) -> Option<f32> {
    let (w, h) = (ii.w as f32, ii.h as f32);
    let r = layout.slots[3];
    let (rx, ry, s) = (r.x * w, r.y * h, r.w * w);
    let (x0, x1) = (rx - 4.2 * s, rx + 2.86 * s);
    let (y0, y1) = (ry + 1.42 * s, ry + 1.60 * s);
    const STEPS: usize = 200;
    let green = |i: usize, more: f32| {
        let x = x0 + (x1 - x0) * (i as f32 + 0.5) / STEPS as f32;
        let (r, g, b) = (ii.mean(0, x, y0, x + 2.0, y1), ii.mean(1, x, y0, x + 2.0, y1), ii.mean(2, x, y0, x + 2.0, y1));
        g >= 60.0 && g > r * more && g > b * more
    };
    // The start is clear of the numbers on the bar: its full green, which
    // grass and the like are not.
    if !(3..6).all(|i| green(i, 1.8)) {
        return None;
    }
    let last = (0..STEPS).filter(|&i| green(i, 1.25)).max()?;
    Some((last + 1) as f32 / STEPS as f32)
}

/// How well a frame's icons match the champion at a place (to tell a frame
/// where the HUD is hidden).
pub fn match_at(frame: &RgbImage, layout: &Layout, champion: &Champion) -> f32 {
    let f = slot_features(&Integral::new(frame), layout);
    (0..4).map(|k| dot(&f[k], &champion.spells[k])).sum::<f32>() / 4.0
}

/// The colour League sweeps over an icon that is cooling down.
fn is_sweep(p: &image::Rgb<u8>) -> bool {
    let (r, g, b) = (p[0] as i32, p[1] as i32, p[2] as i32);
    b >= 80 && r <= 60 && b - r >= 60 && g > r && b - g >= 25 && b - g <= 75
}

fn read_icon(frame: &RgbImage, ii: &Integral, at: Rect) -> Icon {
    let (w, h) = (ii.w as f32, ii.h as f32);
    let (x, y, s) = (at.x * w, at.y * h, at.w * w);
    // The frame is a line or two at the icon's edge: the most golden of the
    // lines around each side, and the third best side of the four (one can
    // be hidden by an effect).
    let warm = |x0: f32, y0: f32, x1: f32, y1: f32| {
        let (r, b) = (ii.mean(0, x0, y0, x1, y1), ii.mean(2, x0, y0, x1, y1));
        if r >= 60.0 { r - b } else { 0.0 }
    };
    let (lo, hi) = (-(s * 0.09).ceil() as i32, (s * 0.05).ceil() as i32);
    let mut sides = [0.0f32; 4];
    for o in lo..=hi {
        let o = o as f32;
        let (a, b) = (s * 0.2, s * 0.8);
        let lines = [warm(x + a, y + o, x + b, y + o + 1.0), warm(x + a, y + s - o - 1.0, x + b, y + s - o), warm(x + o, y + a, x + o + 1.0, y + b), warm(x + s - o - 1.0, y + a, x + s - o, y + b)];
        for (best, v) in sides.iter_mut().zip(lines) {
            *best = best.max(v);
        }
    }
    sides.sort_by(|a, b| b.total_cmp(a));
    let gold = sides[2];
    let (mut n, mut swept) = (0u32, 0u32);
    let m = s * 0.1;
    for py in (y + m) as u32..(y + s - m) as u32 {
        for px in (x + m) as u32..(x + s - m) as u32 {
            if let Some(p) = frame.get_pixel_checked(px, py) {
                n += 1;
                swept += is_sweep(p) as u32;
            }
        }
    }
    let blue = swept as f32 / n.max(1) as f32;
    let state = if gold >= 18.0 {
        State::Ready
    } else if blue >= 0.02 {
        State::Cooldown
    } else {
        State::Off
    };
    Icon { at, state, gold, blue }
}

/// Read the HUD with the ability bar at `layout`. `None` when no health bar
/// is under it: the HUD is hidden, or I am dead.
pub fn read(frame: &RgbImage, layout: &Layout) -> Option<Hud> {
    let ii = Integral::new(frame);
    let (w, h) = (ii.w as f32, ii.h as f32);
    let r = layout.slots[3];
    let (rx, s) = (r.x * w, r.w * w);
    let health = health(&ii, layout)?;
    let spell = |left: f32| {
        // Its exact place varies a little: the one with the clearest frame.
        let mut best: Option<Icon> = None;
        for dx in [-0.05f32, -0.025, 0.0, 0.025, 0.05] {
            let at = Rect { x: (rx + (left + dx) * s) / w, y: r.y, w: 0.765 * s / w, h: 0.765 * s / h };
            let i = read_icon(frame, &ii, at);
            if best.is_none_or(|b| i.gold > b.gold) {
                best = Some(i);
            }
        }
        best.unwrap()
    };
    let a = layout.slots.map(|at| read_icon(frame, &ii, at));
    Some(Hud { abilities: a, summoners: [spell(1.225), spell(2.12)], health })
}
