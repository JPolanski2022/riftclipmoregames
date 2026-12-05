//! Sound for the recording, from WASAPI: the game's own sound (process
//! loopback) or everything an output device plays (device loopback, "the
//! whole desktop"), plus a microphone if chosen. The sources are mixed into
//! one stereo track (see mix.rs).

use super::encoder::AUDIO_RATE;
use super::{qpc_100ns, Shared};
use crate::mix::{Lane, Mixer};
use crate::{AudioDevice, Mic, Sound};
use std::collections::VecDeque;
use std::sync::atomic::Ordering;
use std::sync::mpsc::{channel, Sender};
use std::sync::Arc;
use std::thread::JoinHandle;
use std::time::Duration;
use wasapi::{AudioCaptureClient, AudioClient, DeviceEnumerator, Direction, SampleType, StreamMode, WaveFormat};

/// How often sources are read; WASAPI holds 200 ms per source meanwhile.
const POLL: Duration = Duration::from_millis(10);

/// Output and input devices, by name, with Windows' default marked.
pub(crate) fn devices() -> (Vec<AudioDevice>, Vec<AudioDevice>) {
    // COM must be set up on the asking thread: use a thread of our own.
    std::thread::spawn(|| {
        let _ = wasapi::initialize_mta();
        let list = |direction: Direction| -> Vec<AudioDevice> {
            let Ok(e) = DeviceEnumerator::new() else { return Vec::new() };
            let default = e.get_default_device(direction).ok().and_then(|d| d.get_id().ok());
            let Ok(all) = e.get_device_collection(direction) else { return Vec::new() };
            (&all)
                .into_iter()
                .filter_map(|d| d.ok())
                .filter_map(|d| {
                    let id = d.get_id().ok()?;
                    Some(AudioDevice { name: d.get_friendlyname().unwrap_or_else(|_| id.clone()), default: Some(&id) == default.as_ref(), id })
                })
                .collect()
        };
        (list(Direction::Render), list(Direction::Capture))
    })
    .join()
    .unwrap_or_default()
}

/// One opened source.
struct Source {
    name: &'static str,
    client: AudioClient,
    capture: AudioCaptureClient,
    gain: f32,
}

fn format() -> WaveFormat {
    // Every source is converted by Windows to 48 kHz stereo float.
    WaveFormat::new(32, 32, SampleType::Float, AUDIO_RATE as usize, 2, None)
}

fn start_client(mut client: AudioClient, what: &str) -> Result<(AudioClient, AudioCaptureClient), String> {
    let mode = StreamMode::EventsShared { autoconvert: true, buffer_duration_hns: 2_000_000 };
    client.initialize_client(&format(), Direction::Capture, mode, None).map_err(|e| format!("initialize {what}: {e}"))?;
    // Event mode needs an event; packets are read on a timer anyway.
    let _event = client.set_get_eventhandle().map_err(|e| format!("{what} event: {e}"))?;
    let capture = client.get_audiocaptureclient().map_err(|e| format!("{what} capture: {e}"))?;
    Ok((client, capture))
}

/// Find a device by id, or the default of its kind.
fn device(direction: Direction, id: Option<&str>) -> Result<wasapi::Device, String> {
    let e = DeviceEnumerator::new().map_err(|e| format!("audio devices: {e}"))?;
    match id {
        Some(id) => e.get_device(id).map_err(|_| "the chosen audio device is not connected".to_string()),
        None => e.get_default_device(direction).map_err(|e| format!("default audio device: {e}")),
    }
}

fn open_sources(pid: u32, sound: &Sound, mic: Option<&Mic>) -> Result<(Vec<Source>, Option<String>), String> {
    let mut sources = Vec::new();
    match sound {
        Sound::Game => {
            let client = AudioClient::new_application_loopback_client(pid, true).map_err(|e| format!("open game audio: {e}"))?;
            let (client, capture) = start_client(client, "game audio")?;
            sources.push(Source { name: "game", client, capture, gain: 1.0 });
        }
        Sound::Desktop(id) => {
            // Capturing from an output device is its loopback: all it plays.
            let dev = device(Direction::Render, id.as_deref())?;
            let client = dev.get_iaudioclient().map_err(|e| format!("open desktop audio: {e}"))?;
            let (client, capture) = start_client(client, "desktop audio")?;
            sources.push(Source { name: "desktop", client, capture, gain: 1.0 });
        }
    }
    // A missing microphone does not stop the recording: it goes on without.
    let mut note = None;
    if let Some(m) = mic {
        let opened = device(Direction::Capture, m.device.as_deref())
            .and_then(|d| d.get_iaudioclient().map_err(|e| format!("open microphone: {e}")))
            .and_then(|c| start_client(c, "microphone"));
        match opened {
            Ok((client, capture)) => sources.push(Source { name: "mic", client, capture, gain: m.gain.clamp(0.0, 4.0) }),
            Err(e) => note = Some(format!("microphone not recorded: {e}")),
        }
    }
    Ok((sources, note))
}

/// The audio devices live on their own thread (COM objects stay where they
/// were made). `open` waits until they are ready, `begin` starts capturing.
pub(crate) struct AudioThread {
    go: Sender<Arc<Shared>>,
    thread: JoinHandle<()>,
}

impl AudioThread {
    pub fn open(pid: u32, sound: &Sound, mic: Option<&Mic>) -> Result<Self, String> {
        let (ready_tx, ready_rx) = channel::<Result<(), String>>();
        let (go_tx, go_rx) = channel::<Arc<Shared>>();
        let (sound, mic) = (sound.clone(), mic.cloned());
        let thread = std::thread::Builder::new()
            .name("riftclip-audio".into())
            .spawn(move || {
                let _ = wasapi::initialize_mta();
                let (sources, mic_note) = match open_sources(pid, &sound, mic.as_ref()) {
                    Ok(v) => {
                        let _ = ready_tx.send(Ok(()));
                        v
                    }
                    Err(e) => {
                        let _ = ready_tx.send(Err(e));
                        return;
                    }
                };
                // Dropped sender means the recording never started.
                let Ok(shared) = go_rx.recv() else { return };
                for s in &sources {
                    let _ = s.client.start_stream();
                }

                // Each source is placed by the capture time WASAPI gives its
                // packets, on the same clock as the video (see sync.rs). The
                // sound starts at 0 like the picture (silence until the first
                // packet), so both tracks share one starting point in the file.
                let started_after = (qpc_100ns() - shared.start).max(0);
                let base = 0;
                let lanes = sources.iter().map(|s| Lane::new(s.name, AUDIO_RATE, base, s.gain)).collect();
                let mut mixer = Mixer::new(AUDIO_RATE, base, lanes);
                let mut latency_sum: i64 = 0;
                let mut packet: VecDeque<u8> = VecDeque::new();
                let mut floats: Vec<f32> = Vec::new();

                'capture: while !shared.stop.load(Ordering::Relaxed) {
                    std::thread::sleep(POLL);
                    for (i, s) in sources.iter().enumerate() {
                        while let Ok(Some(n)) = s.capture.get_next_packet_size() {
                            if n == 0 {
                                break;
                            }
                            packet.clear();
                            let Ok(info) = s.capture.read_from_device_to_deque(&mut packet) else { break };
                            if packet.is_empty() {
                                continue;
                            }
                            let now = qpc_100ns();
                            // A usable capture time: reported, not flagged, and recent.
                            let ts = info.timestamp as i64;
                            let captured = (ts > 0 && !info.flags.timestamp_error && (now - ts).abs() < 50_000_000).then_some(ts);
                            if let Some(t) = captured {
                                latency_sum += now - t;
                            }
                            floats.clear();
                            if info.flags.silent {
                                floats.resize(packet.len() / 4, 0.0);
                            } else {
                                let bytes = packet.make_contiguous();
                                floats.extend(bytes.chunks_exact(4).map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]])));
                            }
                            mixer.lanes[i].push(captured.map(|t| t - shared.start), &floats, now - shared.start);
                        }
                        // A silent source delivers nothing: pad it so the mix goes on.
                        mixer.lanes[i].idle(qpc_100ns() - shared.start);
                    }
                    let (at, pcm) = mixer.take();
                    if !pcm.is_empty() && shared.encoder.write_audio(&pcm, at).is_err() {
                        break 'capture;
                    }
                }
                for s in &sources {
                    let _ = s.client.stop_stream();
                }
                let ms = |samples: i64| samples * 1000 / AUDIO_RATE as i64;
                let stamped: u64 = mixer.lanes.iter().map(|l| l.align.stamped).sum();
                let latency = if stamped > 0 { latency_sum / stamped as i64 / 10_000 } else { 0 };
                let lanes: Vec<String> = mixer
                    .lanes
                    .iter()
                    .map(|l| {
                        format!(
                            "{}: {} packets by capture time, {} without, {} corrections ({} ms filled, {} ms dropped, {} ms pulled back to arrival time)",
                            l.name,
                            l.align.stamped,
                            l.align.unstamped,
                            l.align.corrections,
                            ms(l.align.filled),
                            ms(l.align.trimmed),
                            ms(l.align.pulled_back)
                        )
                    })
                    .collect();
                let mut note = format!("audio: {}; capture latency about {latency} ms", lanes.join("; "));
                let first = shared.first_frame_at.load(Ordering::SeqCst);
                note.push_str(&format!(
                    "; sound started {} ms and the picture {} after the recording (both written from 0)",
                    started_after / 10_000,
                    if first < 0 { "never".to_string() } else { format!("{} ms", first / 10_000) }
                ));
                if let Some(m) = mic_note {
                    note.push_str("; ");
                    note.push_str(&m);
                }
                *shared.audio_sync.lock().unwrap() = Some(note);
            })
            .map_err(|e| format!("start audio thread: {e}"))?;

        match ready_rx.recv() {
            Ok(Ok(())) => Ok(AudioThread { go: go_tx, thread }),
            Ok(Err(e)) => Err(e),
            Err(_) => Err("audio thread exited before it was ready".into()),
        }
    }

    pub fn begin(self, shared: Arc<Shared>) -> Self {
        let _ = self.go.send(shared);
        self
    }

    pub fn join(self) {
        drop(self.go);
        let _ = self.thread.join();
    }
}
