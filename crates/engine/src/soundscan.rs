//! Finding moments in old League recordings that have none: kills by their
//! sound, deaths by the screen going grey.
//!
//! League plays the same sound for every kill and every turret, so a short
//! piece of it, learned from the user's own clips (whose moments are known),
//! can be searched for in a recording's game sound. The sounds are learned
//! on the user's PC from their own clips; none ship with Riftclips.
//!
//! Deaths have no such sound, but the picture turns grey while you're dead,
//! so a sudden lasting drop in colour marks one.

use league::{EventType, Involvement};
use library::{Ffmpeg, Library, NewEvent};
use rustfft::{num_complex::Complex, FftPlanner};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

const RATE: f64 = 16000.0;
/// Length of a learned sound, seconds.
const PIECE: f64 = 0.3;
/// How alike a place must be to a learned kill sound to count (0 to 1).
const MATCH: f32 = 0.45;
/// The same for the turret sound.
const TURRET_MATCH: f32 = 0.4;
/// A learned sound must be this alike, as a median, across its examples.
const LEARN_MIN: f32 = 0.4;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum Kind {
    /// I got the kill.
    MyKill,
    /// My team got a kill (I may have assisted).
    TeamKill,
    /// My team destroyed a turret.
    Turret,
}

impl Kind {
    const ALL: [Kind; 3] = [Kind::MyKill, Kind::TeamKill, Kind::Turret];
    fn is(self, ty: EventType, inv: Involvement) -> bool {
        use Involvement::*;
        match self {
            Kind::MyKill => ty == EventType::ChampionKill && inv == Killer,
            Kind::TeamKill => ty == EventType::ChampionKill && matches!(inv, Assist | Team),
            Kind::Turret => ty == EventType::Turret && matches!(inv, Killer | Assist | Team),
        }
    }
}

/// A learned sound: `lag` seconds after the moment it marks.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Sound {
    pub kind: Kind,
    pub lag: f64,
    pub samples: Vec<f32>,
    /// Median likeness across the examples it was learned from.
    pub quality: f32,
}

#[derive(Debug, Default, Clone, Serialize)]
pub struct ScanReport {
    pub scanned: usize,
    pub kills: usize,
    pub team_kills: usize,
    pub deaths: usize,
    pub turrets: usize,
    pub clips: usize,
    pub warnings: Vec<String>,
}

fn sounds_file(base_dir: &Path) -> PathBuf {
    base_dir.join("soundscan.json")
}

/// The sounds learned before, if any.
pub fn saved_sounds(base_dir: &Path) -> Vec<Sound> {
    std::fs::read_to_string(sounds_file(base_dir)).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default()
}

fn is_league(game: &str) -> bool {
    game.is_empty() || game == "league"
}

/// The game-only track of a file with these tracks (else the first).
fn game_track(tracks: &[String]) -> usize {
    tracks.iter().position(|t| t == "game").unwrap_or(0)
}

/// Learn the sounds from the user's own League clips whose moments are known.
/// Saves them for later scans.
pub fn learn(lib: &Library, ffmpeg: &Ffmpeg, base_dir: &Path) -> Result<Vec<Sound>, String> {
    let matches: std::collections::HashMap<i64, library::MatchRow> =
        lib.list_matches().map_err(|e| e.to_string())?.into_iter().map(|m| (m.row.id, m.row)).collect();
    let clips = lib.clips(None).map_err(|e| e.to_string())?;
    let mut examples: Vec<(Kind, Vec<f32>)> = Vec::new();
    let mut per_match: std::collections::HashMap<i64, Vec<library::EventRow>> = std::collections::HashMap::new();
    // Newest first: the sounds of the game as it is now.
    let mut clips: Vec<_> = clips.into_iter().filter(|c| c.source.is_empty() && c.file_offset.is_none()).collect();
    clips.sort_by_key(|c| std::cmp::Reverse(c.created_at));
    for c in clips {
        let Some(mid) = c.match_id else { continue };
        let Some(m) = matches.get(&mid) else { continue };
        // Only clips with the game on its own track: voices over it spoil the match.
        if !is_league(&m.game) || !c.audio_tracks.iter().any(|t| t == "game") || !Path::new(&c.path).is_file() {
            continue;
        }
        if Kind::ALL.iter().all(|k| examples.iter().filter(|(e, _)| e == k).count() >= 12) {
            break;
        }
        let events = per_match.entry(mid).or_insert_with(|| lib.events(mid).unwrap_or_default());
        for e in events.iter() {
            let at = e.rec_time - c.start;
            if at < 0.6 || e.rec_time > c.end - 3.1 {
                continue;
            }
            for k in Kind::ALL {
                if k.is(e.ty, e.involvement) && examples.iter().filter(|(x, _)| *x == k).count() < 12 {
                    if let Ok(w) = ffmpeg.decode_audio(Path::new(&c.path), game_track(&c.audio_tracks), Some(at - 0.5), Some(3.5)) {
                        if w.len() as f64 > 3.4 * RATE {
                            examples.push((k, w));
                        }
                    }
                }
            }
        }
    }
    let mut sounds = Vec::new();
    for k in Kind::ALL {
        let ws: Vec<&Vec<f32>> = examples.iter().filter(|(x, _)| *x == k).map(|(_, w)| w).collect();
        if ws.len() < 4 {
            continue;
        }
        if let Some(s) = best_piece(k, &ws) {
            if s.quality >= LEARN_MIN {
                sounds.push(s);
            }
        }
    }
    if sounds.is_empty() {
        return Err("Couldn't learn League's sounds yet: Riftclips needs more recent League clips with the game on its own track.".into());
    }
    let _ = std::fs::write(sounds_file(base_dir), serde_json::to_string(&sounds).unwrap_or_default());
    Ok(sounds)
}

/// The piece of one example that the other examples have most clearly too.
fn best_piece(kind: Kind, ws: &[&Vec<f32>]) -> Option<Sound> {
    let len = (PIECE * RATE) as usize;
    let mut best: Option<Sound> = None;
    for (i, w) in ws.iter().enumerate().take(10) {
        let mut off = 0.0;
        while off < 3.2 {
            let s = (off * RATE) as usize;
            off += 0.1;
            let Some(piece) = w.get(s..s + len) else { continue };
            if std_dev(piece) < 0.001 {
                continue;
            }
            let mut alike: Vec<f32> = ws.iter().enumerate().filter(|(j, _)| *j != i).map(|(_, x)| likeness(piece, x).into_iter().fold(0.0, f32::max)).collect();
            alike.sort_by(f32::total_cmp);
            let median = alike[alike.len() / 2];
            if best.as_ref().is_none_or(|b| median > b.quality) {
                // The example window starts half a second before the moment.
                best = Some(Sound { kind, lag: s as f64 / RATE - 0.5, samples: piece.to_vec(), quality: median });
            }
        }
    }
    best
}

fn std_dev(x: &[f32]) -> f32 {
    let m = x.iter().sum::<f32>() / x.len() as f32;
    (x.iter().map(|v| (v - m) * (v - m)).sum::<f32>() / x.len() as f32).sqrt()
}

/// How alike `piece` is to `x` at each place (normalized cross-correlation,
/// -1 to 1), by FFT in blocks so a whole game's sound fits in memory.
pub fn likeness(piece: &[f32], x: &[f32]) -> Vec<f32> {
    let l = piece.len();
    if x.len() < l || l == 0 {
        return Vec::new();
    }
    let mean = piece.iter().sum::<f32>() / l as f32;
    let sd = std_dev(piece).max(1e-9);
    let t: Vec<f32> = piece.iter().map(|v| (v - mean) / (sd * l as f32)).collect();
    let n = (4 * l).next_power_of_two().max(1 << 16);
    let step = n - l + 1;
    let mut planner = FftPlanner::<f32>::new();
    let fwd = planner.plan_fft_forward(n);
    let inv = planner.plan_fft_inverse(n);
    let mut tf: Vec<Complex<f32>> = t.iter().map(|&v| Complex::new(v, 0.0)).chain(std::iter::repeat(Complex::new(0.0, 0.0))).take(n).collect();
    fwd.process(&mut tf);
    let out_len = x.len() - l + 1;
    let mut raw = vec![0f32; out_len];
    let mut start = 0;
    while start < out_len {
        let mut buf: Vec<Complex<f32>> = (0..n).map(|i| Complex::new(*x.get(start + i).unwrap_or(&0.0), 0.0)).collect();
        fwd.process(&mut buf);
        for (b, t) in buf.iter_mut().zip(&tf) {
            *b *= t.conj();
        }
        inv.process(&mut buf);
        for i in 0..step.min(out_len - start) {
            raw[start + i] = buf[i].re / n as f32;
        }
        start += step;
    }
    // Divide by the spread of each window of x.
    let mut s1 = 0f64;
    let mut s2 = 0f64;
    for v in &x[..l] {
        s1 += *v as f64;
        s2 += (*v as f64) * (*v as f64);
    }
    for i in 0..out_len {
        if i > 0 {
            let (a, b) = (x[i - 1] as f64, x[i + l - 1] as f64);
            s1 += b - a;
            s2 += b * b - a * a;
        }
        let m = s1 / l as f64;
        let var = (s2 / l as f64 - m * m).max(1e-12);
        raw[i] /= var.sqrt() as f32;
    }
    raw
}

/// Places at least `min_gap` seconds apart where `score` is at least `level`
/// (the best place of each stretch).
fn peaks(score: &[f32], level: f32, min_gap: f64) -> Vec<(usize, f32)> {
    let gap = (min_gap * RATE) as usize;
    let mut out: Vec<(usize, f32)> = Vec::new();
    for (i, &v) in score.iter().enumerate() {
        if v < level {
            continue;
        }
        match out.last_mut() {
            Some(last) if i - last.0 < gap => {
                if v > last.1 {
                    *last = (i, v);
                }
            }
            _ => out.push((i, v)),
        }
    }
    out
}

/// When you died: the picture turns grey (colour falls below about half of
/// the last 20 seconds) and stays that way for a few seconds.
pub fn deaths_from_colour(frames: &[(f64, f32)]) -> Vec<f64> {
    let mut out: Vec<f64> = Vec::new();
    for (i, &(t, c)) in frames.iter().enumerate() {
        let before: Vec<f32> = frames[..i].iter().rev().take_while(|(u, _)| t - u <= 20.0).map(|(_, c)| *c).collect();
        if before.len() < 5 {
            continue;
        }
        let mut b = before.clone();
        b.sort_by(f32::total_cmp);
        let base = b[b.len() / 2];
        if base < 0.2 || c > base * 0.55 {
            continue;
        }
        // Stays grey for the next 4 seconds.
        let next: Vec<f32> = frames[i + 1..].iter().take_while(|(u, _)| *u - t <= 4.0).map(|(_, c)| *c).collect();
        if next.len() < 3 || next.iter().any(|&n| n > base * 0.75) {
            continue;
        }
        if out.last().is_none_or(|&l| t - l > 20.0) {
            out.push(t);
        }
    }
    out
}

/// League matches with a recording and no moments: the ones a scan can help.
pub fn candidates(lib: &Library) -> Vec<i64> {
    let Ok(list) = lib.list_matches() else { return Vec::new() };
    list.into_iter()
        .map(|m| m.row)
        .filter(|m| is_league(&m.game) && m.recording_path.as_deref().is_some_and(|p| Path::new(p).is_file()))
        .filter(|m| lib.events(m.id).map(|e| !e.iter().any(|e| matches!(e.ty, EventType::ChampionKill | EventType::Turret))).unwrap_or(false))
        .map(|m| m.id)
        .collect()
}

/// Scan one match's recording and save the moments found (the clips are cut
/// after, by the usual after-match step). Returns what was found.
pub fn scan(lib: &mut Library, ffmpeg: &Ffmpeg, match_id: i64, sounds: &[Sound], report: &mut ScanReport) -> Result<usize, String> {
    let m = lib.get_match(match_id).map_err(|e| e.to_string())?;
    let path = m.recording_path.clone().ok_or("This match has no recording.")?;
    let path = Path::new(&path);
    let mut found: Vec<NewEvent> = Vec::new();
    let ev = |ty, involvement, t: f64, detail: &str| NewEvent { game_event_id: None, ty, involvement, rec_time: t, game_time: t, detail: detail.into() };

    if !sounds.is_empty() {
        let audio = ffmpeg.decode_audio(path, game_track(&m.audio_tracks), None, None).map_err(|e| e.to_string())?;
        let score = |k: Kind| sounds.iter().find(|s| s.kind == k).map(|s| (likeness(&s.samples, &audio), s.lag));
        let mine = score(Kind::MyKill);
        let team = score(Kind::TeamKill);
        // A kill: either kill sound; mine when my kill's sound fits better.
        let n = mine.as_ref().map_or(0, |(s, _)| s.len()).max(team.as_ref().map_or(0, |(s, _)| s.len()));
        let at = |o: &Option<(Vec<f32>, f64)>, i: usize| o.as_ref().and_then(|(s, _)| s.get(i)).copied().unwrap_or(-1.0);
        let best: Vec<f32> = (0..n).map(|i| at(&mine, i).max(at(&team, i))).collect();
        for (i, _) in peaks(&best, MATCH, 2.0) {
            let my = at(&mine, i) >= at(&team, i);
            let lag = if my { mine.as_ref().map_or(0.0, |m| m.1) } else { team.as_ref().map_or(0.0, |t| t.1) };
            let t = (i as f64 / RATE - lag).max(0.0);
            if my {
                found.push(ev(EventType::ChampionKill, Involvement::Killer, t, "Kill (found by its sound)"));
                report.kills += 1;
            } else {
                found.push(ev(EventType::ChampionKill, Involvement::Assist, t, "Team kill (found by its sound)"));
                report.team_kills += 1;
            }
        }
        if let Some((s, lag)) = score(Kind::Turret) {
            for (i, _) in peaks(&s, TURRET_MATCH, 5.0) {
                found.push(ev(EventType::Turret, Involvement::Team, (i as f64 / RATE - lag).max(0.0), "Turret destroyed (found by its sound)"));
                report.turrets += 1;
            }
        }
    }
    match ffmpeg.keyframe_colour(path) {
        Ok(frames) => {
            for t in deaths_from_colour(&frames) {
                found.push(ev(EventType::ChampionKill, Involvement::Victim, t, "Death (the screen went grey)"));
                report.deaths += 1;
            }
        }
        Err(e) => report.warnings.push(format!("could not read the picture for deaths: {e}")),
    }
    found.sort_by(|a, b| a.rec_time.total_cmp(&b.rec_time));
    let n = found.len();
    if n > 0 {
        lib.insert_events(match_id, &found).map_err(|e| e.to_string())?;
    }
    report.scanned += 1;
    Ok(n)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn likeness_finds_a_piece_where_it_is() {
        // Noise with a known piece put in at 1.5 s.
        let mut seed = 7u32;
        let mut noise = || {
            seed = seed.wrapping_mul(1_103_515_245).wrapping_add(12345);
            (seed >> 16) as f32 / 65536.0 - 0.5
        };
        let piece: Vec<f32> = (0..4800).map(|_| noise()).collect();
        let mut x: Vec<f32> = (0..(5.0 * RATE) as usize).map(|_| noise() * 0.5).collect();
        for (i, v) in piece.iter().enumerate() {
            x[24000 + i] += v;
        }
        let s = likeness(&piece, &x);
        let (i, v) = s.iter().enumerate().fold((0, -1.0f32), |b, (i, &v)| if v > b.1 { (i, v) } else { b });
        assert_eq!(i, 24000);
        assert!(v > 0.8, "{v}");
        assert_eq!(peaks(&s, 0.5, 2.0), vec![(24000, v)]);
    }

    #[test]
    fn a_grey_screen_is_a_death() {
        let mut frames: Vec<(f64, f32)> = (0..60).map(|i| (i as f64, 0.4)).collect();
        for f in frames.iter_mut().filter(|(t, _)| (30.0..45.0).contains(t)) {
            f.1 = 0.15;
        }
        // A short dark moment (a flash, a menu) is not.
        frames[10].1 = 0.1;
        assert_eq!(deaths_from_colour(&frames), vec![30.0]);
    }
}

