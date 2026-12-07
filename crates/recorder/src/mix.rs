//! Mixing several audio sources (the game, Discord, the microphone) into the
//! recording's one audio track.
//!
//! Each source is kept in step with the video on its own (see `sync.rs`):
//! every source's run of samples starts at the same recording time, so the
//! n-th sample of every source belongs at the same moment. The mixer holds
//! what each source has delivered and hands out the part that every source
//! still running has reached, summed at each source's volume. A source that
//! stops (its device went away) is no longer waited for.

use std::collections::VecDeque;

struct Lane {
    /// Interleaved stereo samples not mixed yet, already at this lane's volume.
    buf: VecDeque<f32>,
    /// Stereo frames delivered so far.
    written: i64,
    volume: f32,
    alive: bool,
}

pub struct Mixer {
    lanes: Vec<Lane>,
    /// Frames mixed and handed out so far.
    out: i64,
}

impl Mixer {
    /// One lane per source, at these volumes (1.0 = as it was played).
    pub fn new(volumes: &[f32]) -> Self {
        let lanes = volumes.iter().map(|&volume| Lane { buf: VecDeque::new(), written: 0, volume: volume.max(0.0), alive: true }).collect();
        Mixer { lanes, out: 0 }
    }

    /// `frames` frames of silence from `lane`.
    pub fn silence(&mut self, lane: usize, frames: i64) {
        let l = &mut self.lanes[lane];
        if frames <= 0 || !l.alive {
            return;
        }
        l.buf.extend(std::iter::repeat_n(0.0, frames as usize * 2));
        l.written += frames;
    }

    /// Interleaved stereo samples from `lane`.
    pub fn samples(&mut self, lane: usize, stereo: &[f32]) {
        let l = &mut self.lanes[lane];
        if !l.alive {
            return;
        }
        let v = l.volume;
        l.buf.extend(stereo.iter().map(|s| s * v));
        l.written += (stereo.len() / 2) as i64;
    }

    /// `lane` will deliver nothing more; what it already gave is still mixed.
    pub fn end(&mut self, lane: usize) {
        self.lanes[lane].alive = false;
    }

    /// Whether any source is still delivering.
    pub fn any_alive(&self) -> bool {
        self.lanes.iter().any(|l| l.alive)
    }

    /// Frames delivered by `lane` so far.
    pub fn written(&self, lane: usize) -> i64 {
        self.lanes[lane].written
    }

    /// Mix everything that every running source has reached: the frame it
    /// starts at, and 16-bit stereo PCM. `None` when nothing is ready yet.
    pub fn take(&mut self) -> Option<(i64, Vec<u8>)> {
        let ready = self.lanes.iter().filter(|l| l.alive).map(|l| l.written).min()
            // Nothing running any more: flush what is left.
            .or_else(|| self.lanes.iter().map(|l| l.written).max())?;
        let frames = ready - self.out;
        if frames <= 0 {
            return None;
        }
        let n = frames as usize * 2;
        let mut sum = vec![0f32; n];
        for l in &mut self.lanes {
            let have = l.buf.len().min(n);
            for (s, v) in sum.iter_mut().zip(l.buf.drain(..have)) {
                *s += v;
            }
        }
        let mut pcm = Vec::with_capacity(n * 2);
        for s in sum {
            pcm.extend_from_slice(&((s.clamp(-1.0, 1.0) * 32767.0) as i16).to_le_bytes());
        }
        let at = self.out;
        self.out = ready;
        Some((at, pcm))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pcm_to_i16(pcm: &[u8]) -> Vec<i16> {
        pcm.chunks_exact(2).map(|b| i16::from_le_bytes([b[0], b[1]])).collect()
    }

    #[test]
    fn one_source_passes_through_unchanged() {
        let mut m = Mixer::new(&[1.0]);
        m.samples(0, &[0.5, -0.5, 1.5, -1.5]);
        let (at, pcm) = m.take().unwrap();
        assert_eq!(at, 0);
        assert_eq!(pcm_to_i16(&pcm), vec![16383, -16383, 32767, -32767], "clamped like before");
        assert!(m.take().is_none(), "nothing new");
    }

    #[test]
    fn waits_for_the_slowest_source_then_sums_at_volume() {
        let mut m = Mixer::new(&[1.0, 0.5]);
        m.samples(0, &[0.2, 0.2, 0.2, 0.2, 0.2, 0.2]); // 3 frames
        assert!(m.take().is_none(), "the second source has given nothing yet");
        m.samples(1, &[0.4, 0.4]); // 1 frame, at half volume
        let (at, pcm) = m.take().unwrap();
        assert_eq!(at, 0);
        assert_eq!(pcm_to_i16(&pcm), vec![13106, 13106], "0.2 + 0.4 x 0.5");
        m.silence(1, 2);
        let (at, pcm) = m.take().unwrap();
        assert_eq!(at, 1);
        assert_eq!(pcm_to_i16(&pcm), vec![6553; 4]);
    }

    #[test]
    fn a_stopped_source_is_no_longer_waited_for() {
        let mut m = Mixer::new(&[1.0, 1.0]);
        m.samples(0, &[0.1; 8]); // 4 frames
        m.samples(1, &[0.1; 2]); // 1 frame
        m.end(1);
        let (_, pcm) = m.take().unwrap();
        let s = pcm_to_i16(&pcm);
        assert_eq!(s.len(), 8);
        assert_eq!(&s[..2], &[6553, 6553], "both while both had sound");
        assert_eq!(&s[2..], &[3276; 6], "then the game alone");
        assert!(m.any_alive());
        m.end(0);
        assert!(!m.any_alive());
    }

    #[test]
    fn loud_sources_are_clamped_not_wrapped() {
        let mut m = Mixer::new(&[1.0, 2.0]);
        m.samples(0, &[0.9, -0.9]);
        m.samples(1, &[0.9, -0.9]);
        let (_, pcm) = m.take().unwrap();
        assert_eq!(pcm_to_i16(&pcm), vec![32767, -32767]);
    }
}
