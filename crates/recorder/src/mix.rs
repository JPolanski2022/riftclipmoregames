//! Mixing several audio sources (the game or the whole desktop, a
//! microphone) into the recording's one stereo track.
//!
//! Each source is a [`Lane`]: its packets are placed on the recording clock
//! by their capture time (see `sync.rs`), gaps become silence, and the
//! samples wait in the lane. The [`Mixer`] hands out as much as every lane
//! has, summed and turned into 16-bit samples.

use crate::sync::AudioAligner;
use std::collections::VecDeque;

/// One source: stereo float samples placed on the recording clock.
#[derive(Debug)]
pub struct Lane {
    pub name: &'static str,
    pub align: AudioAligner,
    /// Interleaved left/right samples not mixed yet.
    buf: VecDeque<f32>,
    gain: f32,
}

impl Lane {
    /// `base`: recording time (100 ns) of the first sample.
    pub fn new(name: &'static str, rate: u32, base: i64, gain: f32) -> Self {
        Lane { name, align: AudioAligner::new(rate, base), buf: VecDeque::new(), gain }
    }

    fn silence(&mut self, frames: i64) {
        if frames > 0 {
            self.buf.extend(std::iter::repeat_n(0.0, frames as usize * 2));
            self.align.advance(frames);
        }
    }

    /// A packet of interleaved stereo samples captured at recording time
    /// `captured` (100 ns; `None` when it has no usable time) that arrived at
    /// recording time `arrived` (it cannot start later than that, see sync.rs).
    pub fn push(&mut self, captured: Option<i64>, samples: &[f32], arrived: i64) {
        let frames = (samples.len() / 2) as i64;
        if frames == 0 {
            return;
        }
        let place = self.align.place(captured, frames, arrived);
        self.silence(place.silence);
        let keep = frames - place.skip;
        if keep > 0 {
            self.buf.extend(samples[place.skip as usize * 2..frames as usize * 2].iter().map(|s| s * self.gain));
            self.align.advance(keep);
        }
    }

    /// Nothing arrived lately (a silent source sends nothing): pad with
    /// silence up to shortly before `now` (recording time, 100 ns).
    pub fn idle(&mut self, now: i64) {
        let fill = self.align.idle_fill(now);
        self.silence(fill);
    }

    fn ready(&self) -> usize {
        self.buf.len() / 2
    }
}

/// Mixes lanes into 16-bit stereo, as far as all of them have arrived.
#[derive(Debug)]
pub struct Mixer {
    pub lanes: Vec<Lane>,
    rate: i64,
    base: i64,
    written: i64,
}

impl Mixer {
    pub fn new(rate: u32, base: i64, lanes: Vec<Lane>) -> Self {
        Mixer { lanes, rate: rate as i64, base, written: 0 }
    }

    /// Recording time (100 ns) of the next sample handed out.
    pub fn next_time(&self) -> i64 {
        self.base + self.written * 10_000_000 / self.rate
    }

    /// Mixed samples every lane has reached (16-bit little-endian stereo),
    /// with their recording time; empty when one lane is still behind.
    pub fn take(&mut self) -> (i64, Vec<u8>) {
        let at = self.next_time();
        let frames = self.lanes.iter().map(Lane::ready).min().unwrap_or(0);
        let mut pcm = Vec::with_capacity(frames * 4);
        for _ in 0..frames * 2 {
            let mut v = 0.0f32;
            for lane in &mut self.lanes {
                v += lane.buf.pop_front().unwrap_or(0.0);
            }
            let s = (v.clamp(-1.0, 1.0) * 32767.0) as i16;
            pcm.extend_from_slice(&s.to_le_bytes());
        }
        self.written += frames as i64;
        (at, pcm)
    }
}

#[cfg(test)]
mod tests {
    /// Packets in these tests arrive in good time (nothing is pulled back).
    const LATER: i64 = 100 * 10_000_000;
    use super::*;

    const MS: i64 = 10_000;

    fn samples(pcm: &[u8]) -> Vec<i16> {
        pcm.chunks_exact(2).map(|b| i16::from_le_bytes([b[0], b[1]])).collect()
    }

    #[test]
    fn one_lane_passes_through() {
        let mut m = Mixer::new(48_000, 0, vec![Lane::new("game", 48_000, 0, 1.0)]);
        m.lanes[0].push(Some(0), &[0.5, -0.5, 0.25, -0.25], LATER);
        let (at, pcm) = m.take();
        assert_eq!(at, 0);
        assert_eq!(samples(&pcm), vec![16383, -16383, 8191, -8191]);
        assert_eq!(m.take().1.len(), 0);
    }

    #[test]
    fn two_lanes_are_summed_once_both_arrived() {
        let mut m = Mixer::new(48_000, 0, vec![Lane::new("game", 48_000, 0, 1.0), Lane::new("mic", 48_000, 0, 0.5)]);
        m.lanes[0].push(Some(0), &[0.25; 960], LATER); // 10 ms
        assert!(m.take().1.is_empty(), "the mic has not arrived yet");
        m.lanes[1].push(Some(0), &[0.5; 480], LATER); // 5 ms
        let (_, pcm) = m.take();
        let s = samples(&pcm);
        assert_eq!(s.len(), 480);
        assert_eq!(s[0], ((0.25 + 0.25) * 32767.0) as i16);
        // The rest of the game's 10 ms waits for the mic.
        m.lanes[1].push(Some(5 * MS), &[0.0; 480], LATER);
        assert_eq!(samples(&m.take().1).len(), 480);
    }

    #[test]
    fn a_silent_lane_does_not_hold_the_mix_back() {
        let mut m = Mixer::new(48_000, 0, vec![Lane::new("game", 48_000, 0, 1.0), Lane::new("mic", 48_000, 0, 1.0)]);
        // A second of game sound; the mic sends nothing (muted).
        m.lanes[0].push(Some(0), &vec![0.1; 96_000], LATER);
        m.lanes[1].idle(1000 * MS);
        let (_, pcm) = m.take();
        // The mic is padded to 100 ms before now: 900 ms are mixed.
        assert_eq!(samples(&pcm).len(), 900 * 96);
    }

    #[test]
    fn loud_sums_are_clipped() {
        let mut m = Mixer::new(48_000, 0, vec![Lane::new("a", 48_000, 0, 1.0), Lane::new("b", 48_000, 0, 1.0)]);
        m.lanes[0].push(Some(0), &[0.9, -0.9], LATER);
        m.lanes[1].push(Some(0), &[0.9, -0.9], LATER);
        assert_eq!(samples(&m.take().1), vec![32767, -32767]);
    }
}
