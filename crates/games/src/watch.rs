//! Finds which user-added game is running.

use crate::{CustomGame, GameKind};
use std::path::PathBuf;
use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};

/// A running game.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Running {
    pub game: GameKind,
    /// What the match is listed under: the game's name.
    pub name: String,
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

    /// The first of `custom` that is running.
    pub fn running(&mut self, custom: &[CustomGame]) -> Option<Running> {
        self.sys.refresh_processes_specifics(ProcessesToUpdate::All, true, ProcessRefreshKind::nothing().with_exe(UpdateKind::OnlyIfNotSet));
        let procs: Vec<(String, u32, Option<PathBuf>)> = self
            .sys
            .processes()
            .values()
            .map(|p| (p.name().to_string_lossy().into_owned(), p.pid().as_u32(), p.exe().map(PathBuf::from)))
            .collect();
        pick(&procs, custom)
    }
}

/// The game to record among running processes `(name, pid, exe)`.
pub fn pick(procs: &[(String, u32, Option<PathBuf>)], custom: &[CustomGame]) -> Option<Running> {
    for c in custom {
        if let Some((name, pid, exe)) = procs.iter().find(|(n, _, _)| n.eq_ignore_ascii_case(&c.process)) {
            return Some(Running { game: GameKind::Custom, name: c.name.clone(), process: name.clone(), pid: *pid, exe: exe.clone() });
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_added_games() {
        let procs = vec![("Lethal Company.exe".to_string(), 1, None), ("cs2.exe".to_string(), 2, None)];
        let custom = vec![CustomGame { name: "Lethal Company".into(), process: "lethal company.exe".into() }];
        let r = pick(&procs, &custom).unwrap();
        assert_eq!((r.game, r.name.as_str(), r.process.as_str()), (GameKind::Custom, "Lethal Company", "Lethal Company.exe"));
        assert_eq!(pick(&procs, &[]), None);
    }
}
