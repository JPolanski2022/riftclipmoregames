//! Finds which supported game is running.

use crate::GameKind;
use std::path::PathBuf;
use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};

/// A running game.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Running {
    pub game: GameKind,
    /// Executable name, for the recorder.
    pub process: String,
    pub pid: u32,
    /// Full path of the executable, when the system reveals it.
    pub exe: Option<PathBuf>,
}

pub struct Watcher {
    sys: System,
}

impl Default for Watcher {
    fn default() -> Self {
        Self::new()
    }
}

impl Watcher {
    pub fn new() -> Self {
        Watcher { sys: System::new().expect("process listing is available") }
    }

    /// The first supported game found running (in `GameKind::ALL` order).
    pub fn running(&mut self) -> Option<Running> {
        self.sys.refresh_processes_specifics(ProcessesToUpdate::All, true, ProcessRefreshKind::nothing().with_exe(UpdateKind::OnlyIfNotSet));
        let mut found: Vec<Running> = self
            .sys
            .processes()
            .values()
            .filter_map(|p| {
                let name = p.name().to_string_lossy().into_owned();
                let game = GameKind::from_process(&name)?;
                Some(Running { game, process: name, pid: p.pid().as_u32(), exe: p.exe().map(PathBuf::from) })
            })
            .collect();
        // Prefer the executable listed first for the game (the one with the window).
        found.sort_by_key(|r| {
            let order = GameKind::ALL.iter().position(|g| *g == r.game).unwrap_or(usize::MAX);
            let idx = r.game.processes().iter().position(|p| p.eq_ignore_ascii_case(&r.process)).unwrap_or(usize::MAX);
            (order, idx)
        });
        found.into_iter().next()
    }
}
