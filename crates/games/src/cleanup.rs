//! Removes what earlier versions set up for games Riftclip no longer records
//! itself: the CS2 Game State Integration config file.

use std::path::{Path, PathBuf};

const CFG_NAME: &str = "gamestate_integration_riftclip.cfg";

/// The `"path"` entries of Steam's `libraryfolders.vdf`.
fn library_paths(vdf: &str) -> Vec<PathBuf> {
    vdf.lines()
        .filter_map(|l| {
            let rest = l.trim().strip_prefix("\"path\"")?.trim();
            let value = rest.strip_prefix('"')?.strip_suffix('"')?;
            Some(PathBuf::from(value.replace("\\\\", "\\")))
        })
        .collect()
}

/// Delete Riftclip's CS2 config file wherever CS2 is installed. Returns the
/// files removed. `base_dir`'s token file goes too.
pub fn remove_cs2_setup(base_dir: &Path) -> Vec<PathBuf> {
    let _ = std::fs::remove_file(base_dir.join("cs2-gsi-token.txt"));
    let roots = [
        std::env::var_os("ProgramFiles(x86)").map(|p| PathBuf::from(p).join("Steam")),
        std::env::var_os("ProgramFiles").map(|p| PathBuf::from(p).join("Steam")),
    ];
    let mut removed = Vec::new();
    for root in roots.into_iter().flatten() {
        let mut libraries = vec![root.clone()];
        if let Ok(text) = std::fs::read_to_string(root.join("steamapps").join("libraryfolders.vdf")) {
            libraries.extend(library_paths(&text));
        }
        for lib in libraries {
            let cfg = lib.join("steamapps").join("common").join("Counter-Strike Global Offensive").join("game").join("csgo").join("cfg").join(CFG_NAME);
            if cfg.is_file() && std::fs::remove_file(&cfg).is_ok() {
                removed.push(cfg);
            }
        }
    }
    removed
}

#[cfg(test)]
mod tests {
    #[test]
    fn reads_library_folders() {
        let vdf = "\t\t\"path\"\t\t\"D:\\\\SteamLibrary\"\n";
        assert_eq!(super::library_paths(vdf), vec![std::path::PathBuf::from(r"D:\SteamLibrary")]);
    }
}
