//! Starts the overlay program and writes messages to it.

use std::io::Write;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{sync_channel, SyncSender, TrySendError};
use std::sync::{Arc, Mutex};

pub struct OverlayProcess {
    child: Child,
    stdin: OverlaySender,
}

/// Messages waiting for the overlay to read them. Past this the overlay is
/// taken to be hung (it reads several a second when it is running).
const QUEUE: usize = 200;

/// Writes messages to the overlay; can be handed to other threads. Writing
/// never waits: messages go to a queue a thread of their own writes out, so
/// an overlay that hangs (and stops reading) can never stall the thread that
/// watches for games, which once left a whole game unrecorded.
#[derive(Clone)]
pub struct OverlaySender {
    queue: Arc<Mutex<Option<SyncSender<String>>>>,
    alive: Arc<AtomicBool>,
}

impl OverlaySender {
    /// Returns false if the overlay is no longer there, or has stopped
    /// reading (its queue is full).
    pub fn send(&self, message: &proto::Message) -> bool {
        if !self.alive.load(Ordering::Relaxed) {
            return false;
        }
        let guard = self.queue.lock().unwrap_or_else(|e| e.into_inner());
        let Some(queue) = guard.as_ref() else { return false };
        match queue.try_send(message.to_line()) {
            Ok(()) => true,
            Err(TrySendError::Full(_)) | Err(TrySendError::Disconnected(_)) => false,
        }
    }

    fn close(&self) {
        self.queue.lock().unwrap_or_else(|e| e.into_inner()).take();
    }
}

impl OverlayProcess {
    /// The overlay executable is expected next to this app's executable.
    /// `on_event` gets what the overlay reports (a panel dragged, say), on a
    /// thread of its own.
    pub fn spawn(log_file: &std::path::Path, transparency: &str, show_in_captures: bool, on_event: impl Fn(proto::Event) + Send + 'static) -> Result<Self, String> {
        let name = if cfg!(windows) { "riftclip-overlay.exe" } else { "riftclip-overlay" };
        let exe = std::env::current_exe()
            .ok()
            .and_then(|p| p.parent().map(|d| d.join(name)))
            .filter(|p| p.is_file())
            .ok_or_else(|| format!("{name} was not found next to the app"))?;
        check_protocol(&exe)?;
        let mut cmd = Command::new(exe);
        cmd.arg("--log").arg(log_file).arg("--transparency").arg(transparency).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
        if show_in_captures {
            cmd.arg("--show-in-captures");
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
        }
        let mut child = cmd.spawn().map_err(|e| e.to_string())?;
        if let Some(out) = child.stdout.take() {
            std::thread::spawn(move || {
                use std::io::BufRead;
                for line in std::io::BufReader::new(out).lines() {
                    let Ok(line) = line else { break };
                    if let Some(event) = proto::Event::from_line(&line) {
                        on_event(event);
                    }
                }
            });
        }
        let mut stdin = child.stdin.take().ok_or("the overlay's input could not be opened")?;
        let (tx, rx) = sync_channel::<String>(QUEUE);
        let alive = Arc::new(AtomicBool::new(true));
        let writer_alive = alive.clone();
        std::thread::Builder::new()
            .name("riftclip-overlay-writer".into())
            .spawn(move || {
                // Ends when the queue is closed (the overlay is being stopped)
                // or the overlay is gone; dropping its input then lets it exit.
                for line in rx {
                    if writeln!(stdin, "{line}").and_then(|_| stdin.flush()).is_err() {
                        break;
                    }
                }
                writer_alive.store(false, Ordering::Relaxed);
            })
            .map_err(|e| e.to_string())?;
        Ok(OverlayProcess { child, stdin: OverlaySender { queue: Arc::new(Mutex::new(Some(tx))), alive } })
    }

    /// Returns false if the overlay is no longer there.
    pub fn send(&mut self, message: &proto::Message) -> bool {
        self.stdin.send(message)
    }

    pub fn sender(&self) -> OverlaySender {
        self.stdin.clone()
    }
}

impl Drop for OverlayProcess {
    fn drop(&mut self) {
        // Closing its input makes the overlay exit on its own; kill is the
        // backstop (and frees a writer stuck on an overlay that hung).
        self.stdin.close();
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// Run the overlay's version check once, in the background, so that Windows
/// has checked a newly built overlay program before a game needs it.
pub fn warm_up() {
    let name = if cfg!(windows) { "riftclip-overlay.exe" } else { "riftclip-overlay" };
    if let Some(exe) = std::env::current_exe().ok().and_then(|p| p.parent().map(|d| d.join(name))).filter(|p| p.is_file()) {
        std::thread::spawn(move || {
            let _ = check_protocol(&exe);
        });
    }
}

/// The overlay is a separate program; `cargo run -p riftclip-app` does not
/// rebuild it, and an old one misreads (or ignores) what the app sends.
fn check_protocol(exe: &std::path::Path) -> Result<(), String> {
    use std::io::Read;
    let stale = || {
        format!(
            "{} is out of date (built from older code than the app). Quit Riftclips and build everything with: cargo build --release",
            exe.display()
        )
    };
    let mut cmd = Command::new(exe);
    cmd.arg("--protocol").stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let mut child = cmd.spawn().map_err(|e| e.to_string())?;
    // An old overlay does not know the flag; it starts, sees its input
    // closed and exits, printing nothing. A newly built one can take a while
    // to answer the first time, while Windows scans it: not answering in
    // time is not "out of date", and is tried again at the next chance.
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(15);
    while child.try_wait().map_err(|e| e.to_string())?.is_none() {
        if std::time::Instant::now() > deadline {
            let _ = child.kill();
            let _ = child.wait();
            return Err(format!("{} did not answer in time (Windows may still be checking the new program); trying again later", exe.display()));
        }
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
    let mut out = String::new();
    if let Some(mut o) = child.stdout.take() {
        let _ = o.read_to_string(&mut out);
    }
    if out.trim() == proto::PROTOCOL.to_string() {
        Ok(())
    } else {
        Err(stale())
    }
}
