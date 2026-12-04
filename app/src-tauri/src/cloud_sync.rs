//! Uploads to the online match history in the background: shortly after
//! start-up, after each match, after deletes and imports, every 15 minutes,
//! and when asked from Settings. Never while a match is being played.

use crate::AppState;
use engine::runner::db_path;
use library::Library;
use serde::Serialize;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{channel, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Manager};

const EVERY: Duration = Duration::from_secs(15 * 60);

#[derive(Debug, Clone, Default, Serialize)]
pub struct CloudStatus {
    pub busy: bool,
    pub done: usize,
    pub total: usize,
    /// Unix seconds of the last finished upload.
    pub last_sync: Option<i64>,
    /// What the last upload did, in plain words.
    pub last_result: String,
    pub last_error: String,
}

#[derive(Clone, Copy, Default)]
struct Job {
    /// Upload every match again.
    full: bool,
    /// Asked for in Settings: run even with automatic uploads off.
    manual: bool,
}

pub struct CloudWorker {
    tx: Mutex<Sender<Job>>,
    rx: Mutex<Option<Receiver<Job>>>,
    pub status: Arc<Mutex<CloudStatus>>,
    pub stop: Arc<AtomicBool>,
}

impl CloudWorker {
    pub fn new() -> CloudWorker {
        let (tx, rx) = channel();
        CloudWorker { tx: Mutex::new(tx), rx: Mutex::new(Some(rx)), status: Default::default(), stop: Default::default() }
    }

    /// Upload changes soon, if signed in and automatic uploads are on.
    pub fn kick(&self) {
        let _ = self.tx.lock().unwrap().send(Job::default());
    }

    /// Upload now (all matches with `full`), even with automatic uploads off.
    pub fn upload(&self, full: bool) {
        let _ = self.tx.lock().unwrap().send(Job { full, manual: true });
    }

    pub fn spawn(&self, app: AppHandle) {
        let Some(rx) = self.rx.lock().unwrap().take() else { return };
        std::thread::spawn(move || {
            // The first look a minute after start-up, then every 15 minutes.
            let mut wait = Duration::from_secs(60);
            loop {
                let mut job = match rx.recv_timeout(wait) {
                    Ok(job) => job,
                    Err(RecvTimeoutError::Timeout) => Job::default(),
                    Err(RecvTimeoutError::Disconnected) => return,
                };
                wait = EVERY;
                // Let a burst of changes (a delete of many matches) settle.
                let settle = if job.manual { 1 } else { 5 };
                while let Ok(more) = rx.recv_timeout(Duration::from_secs(settle)) {
                    job.full |= more.full;
                    job.manual |= more.manual;
                }
                run(&app, job);
            }
        });
    }
}

fn run(app: &AppHandle, job: Job) {
    let state = app.state::<AppState>();
    let cloud = &state.cloud;
    let in_match = || state.status.lock().unwrap().match_id.is_some();
    let set = |f: &dyn Fn(&mut CloudStatus)| f(&mut cloud.status.lock().unwrap());
    if in_match() {
        if job.manual {
            set(&|s| s.last_error = "Not uploaded: a match is being recorded. It uploads after the game.".into());
        }
        return;
    }
    let Ok(mut lib) = Library::open(&db_path(&state.base_dir)) else { return };
    let settings = lib.settings().unwrap_or_default();
    if !job.manual && !settings.cloud.auto_upload {
        return;
    }
    let Some(mut session) = cloud::load_session(&lib) else {
        if job.manual {
            set(&|s| s.last_error = "Sign in first.".into());
        }
        return;
    };
    let client = match cloud::Config::new(&settings.cloud.url, &settings.cloud.anon_key).and_then(cloud::Client::new) {
        Ok(c) => c,
        Err(e) => {
            set(&|s| s.last_error = e.to_string());
            return;
        }
    };
    cloud.stop.store(false, Ordering::Relaxed);
    set(&|s| {
        s.busy = true;
        s.done = 0;
        s.total = 0;
        s.last_error.clear();
    });
    let result = cloud::sync(
        &mut lib,
        &client,
        &mut session,
        job.full,
        &crate::commands::now_unix,
        &mut |done, total| set(&|s| {
            s.done = done;
            s.total = total;
        }),
        // Give way to a game.
        &|| cloud.stop.load(Ordering::Relaxed) || in_match(),
    );
    let mut s = cloud.status.lock().unwrap();
    s.busy = false;
    match result {
        Ok(report) => {
            s.last_sync = Some(crate::commands::now_unix());
            s.last_result = report.describe();
            if report.uploaded + report.deleted > 0 {
                crate::log(&state.base_dir, &format!("online history: {} ({} unchanged)", s.last_result, report.unchanged));
            }
        }
        Err(e) => {
            if matches!(e, cloud::Error::SignedOut) {
                let _ = cloud::sign_out(&lib);
            }
            s.last_error = e.to_string();
            crate::log(&state.base_dir, &format!("online history: upload failed: {e}"));
        }
    }
}
