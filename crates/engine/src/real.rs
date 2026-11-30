//! The real recorder, wired to the engine's traits.

use crate::session::{ActiveRecording, RecorderBackend, Stopped};
use library::AppSettings;
use recorder::{Mic, Recorder, RecordingHandle, Settings, Sound, Target};
use std::path::Path;

/// The recorder's settings from the app's: frame rate, bitrate and sound.
fn recorder_settings(settings: &AppSettings) -> Settings {
    let a = &settings.audio;
    let device = |id: &str| (!id.is_empty()).then(|| id.to_string());
    Settings {
        fps: settings.fps,
        bitrate_kbps: settings.bitrate_kbps,
        sound: if a.desktop { Sound::Desktop(device(&a.output_device)) } else { Sound::Game },
        mic: a.mic.then(|| Mic { device: device(&a.mic_device), gain: a.mic_volume as f32 / 100.0 }),
        ..Settings::default()
    }
}

/// Records the League game window, or another game's.
#[derive(Default)]
pub struct GameRecorder;

impl RecorderBackend for GameRecorder {
    fn start(&mut self, output: &Path, settings: &AppSettings) -> Result<Box<dyn ActiveRecording>, String> {
        let rec = recorder_settings(settings);
        Recorder::start(&Target::ProcessName(league::GAME_PROCESS.to_string()), output, &rec)
            .map(|h| Box::new(Active(h)) as Box<dyn ActiveRecording>)
            .map_err(|e| e.to_string())
    }

    fn start_process(&mut self, process: &str, output: &Path, settings: &AppSettings) -> Result<Box<dyn ActiveRecording>, String> {
        let rec = recorder_settings(settings);
        Recorder::start(&Target::ProcessName(process.to_string()), output, &rec)
            .map(|h| Box::new(Active(h)) as Box<dyn ActiveRecording>)
            .map_err(|e| e.to_string())
    }
}

struct Active(RecordingHandle);

impl ActiveRecording for Active {
    fn elapsed(&self) -> f64 {
        self.0.elapsed().as_secs_f64()
    }
    fn is_running(&self) -> bool {
        self.0.is_running()
    }
    fn stop(self: Box<Self>) -> Result<Stopped, String> {
        self.0.stop().map(|s| Stopped { duration: s.duration.as_secs_f64(), note: s.audio_sync }).map_err(|e| e.to_string())
    }
}
