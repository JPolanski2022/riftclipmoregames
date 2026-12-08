//! The real recorder, wired to the engine's traits.

use crate::session::{ActiveRecording, RecorderBackend, Stopped};
use library::AppSettings;
use recorder::{AudioSources, Recorder, RecordingHandle, Settings, Target};
use std::path::Path;

/// The recorder's settings from the app's: frame rate, bitrate and sound.
fn recorder_settings(settings: &AppSettings) -> Settings {
    let a = &settings.audio;
    let vol = |v: u32| v.min(200) as f32 / 100.0;
    let device = |id: &str| (!id.is_empty()).then(|| id.to_string());
    // The sources asked for, and which of them the first track mixes.
    let mut recorded = vec!["game"];
    for (on, name) in [(a.discord, "discord"), (a.mic, "mic"), (a.whole_computer, "system")] {
        if on {
            recorded.push(name);
        }
    }
    let audio_sources = AudioSources {
        whole_computer: a.whole_computer,
        discord: a.discord,
        mic: a.mic,
        game_volume: vol(a.game_volume),
        discord_volume: vol(a.discord_volume),
        mic_volume: vol(a.mic_volume),
        system_volume: vol(a.system_volume),
        mix: library::audiomix::preset_sources(&a.clip_default, &recorded).into_iter().map(String::from).collect(),
        output_device: device(&a.output_device),
        mic_device: device(&a.mic_device),
    };
    Settings { fps: settings.fps, bitrate_kbps: settings.bitrate_kbps, audio_sources, ..Settings::default() }
}


/// The microphones that can be recorded: (device id, name).
pub fn microphones() -> Vec<(String, String)> {
    recorder::microphones()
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
        self.0
            .stop()
            .map(|s| Stopped { duration: s.duration.as_secs_f64(), note: s.audio_sync, audio_tracks: s.audio_tracks })
            .map_err(|e| e.to_string())
    }
}
