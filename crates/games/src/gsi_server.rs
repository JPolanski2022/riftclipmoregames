//! The local HTTP endpoint CS2 posts its game state to, and installing the
//! config file that tells CS2 about it.

use crate::cs2::{self, Session, State};
use crate::Signal;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::mpsc::Sender;
use std::time::Duration;

/// Listen on 127.0.0.1:`port` on a background thread and send the signals of
/// every state posted with `token`. Returns an error when the port is taken.
pub fn spawn(port: u16, token: String, tx: Sender<Signal>) -> std::io::Result<()> {
    let listener = TcpListener::bind(("127.0.0.1", port))?;
    std::thread::spawn(move || {
        let mut session = Session::new();
        for stream in listener.incoming() {
            let Ok(stream) = stream else { continue };
            let Some(body) = read_request(stream) else { continue };
            let Ok(state) = State::parse(&body) else { continue };
            if state.auth.as_ref().map(|a| a.token.as_str()) != Some(token.as_str()) {
                continue;
            }
            for signal in session.update(&state) {
                if tx.send(signal).is_err() {
                    return;
                }
            }
        }
    });
    Ok(())
}

/// Read one HTTP request, answer 200 and return its body.
fn read_request(mut stream: TcpStream) -> Option<String> {
    stream.set_read_timeout(Some(Duration::from_secs(2))).ok()?;
    let mut reader = BufReader::new(stream.try_clone().ok()?);
    let mut length = 0usize;
    let mut line = String::new();
    loop {
        line.clear();
        if reader.read_line(&mut line).ok()? == 0 {
            return None;
        }
        let l = line.trim_end();
        if l.is_empty() {
            break;
        }
        if let Some((k, v)) = l.split_once(':') {
            if k.trim().eq_ignore_ascii_case("content-length") {
                length = v.trim().parse().ok()?;
            }
        }
    }
    if length > 1 << 20 {
        return None;
    }
    let mut body = vec![0u8; length];
    reader.read_exact(&mut body).ok()?;
    let _ = stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
    String::from_utf8(body).ok()
}

/// `game\csgo\cfg` from the path of a running `cs2.exe`
/// (`...\game\bin\win64\cs2.exe`).
pub fn cfg_dir_from_exe(exe: &Path) -> Option<PathBuf> {
    let game = exe.parent()?.parent()?.parent()?;
    let dir = game.join("csgo").join("cfg");
    dir.is_dir().then_some(dir)
}

/// `game\csgo\cfg` of a CS2 install found through Steam's library list.
pub fn find_cfg_dir() -> Option<PathBuf> {
    let steam_roots = [
        std::env::var_os("ProgramFiles(x86)").map(|p| PathBuf::from(p).join("Steam")),
        std::env::var_os("ProgramFiles").map(|p| PathBuf::from(p).join("Steam")),
        Some(PathBuf::from(r"C:\Program Files (x86)\Steam")),
    ];
    for root in steam_roots.into_iter().flatten() {
        let vdf = root.join("steamapps").join("libraryfolders.vdf");
        let mut libraries = vec![root.clone()];
        if let Ok(text) = std::fs::read_to_string(&vdf) {
            libraries.extend(library_paths(&text));
        }
        for lib in libraries {
            let dir = lib.join("steamapps").join("common").join("Counter-Strike Global Offensive").join("game").join("csgo").join("cfg");
            if dir.is_dir() {
                return Some(dir);
            }
        }
    }
    None
}

/// The `"path"` entries of Steam's `libraryfolders.vdf`.
pub fn library_paths(vdf: &str) -> Vec<PathBuf> {
    vdf.lines()
        .filter_map(|l| {
            let l = l.trim();
            let rest = l.strip_prefix("\"path\"")?.trim();
            let value = rest.strip_prefix('"')?.strip_suffix('"')?;
            Some(PathBuf::from(value.replace("\\\\", "\\")))
        })
        .collect()
}

/// Write the config into `cfg_dir` if it is missing or different. Returns
/// true when it was written (CS2 must then be restarted once to read it).
pub fn install(cfg_dir: &Path, token: &str) -> std::io::Result<bool> {
    let path = cfg_dir.join(cs2::CFG_NAME);
    let text = cs2::cfg_text(cs2::PORT, token);
    if std::fs::read_to_string(&path).is_ok_and(|t| t == text) {
        return Ok(false);
    }
    std::fs::write(&path, text)?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_library_folders() {
        let vdf = "\"libraryfolders\"\n{\n\t\"0\"\n\t{\n\t\t\"path\"\t\t\"C:\\\\Program Files (x86)\\\\Steam\"\n\t}\n\t\"1\"\n\t{\n\t\t\"path\"\t\t\"D:\\\\SteamLibrary\"\n\t}\n}\n";
        let paths = library_paths(vdf);
        assert_eq!(paths, vec![PathBuf::from(r"C:\Program Files (x86)\Steam"), PathBuf::from(r"D:\SteamLibrary")]);
    }

    #[test]
    fn serves_posted_states() {
        use std::sync::mpsc::channel;
        let (tx, rx) = channel();
        let port = 34170;
        spawn(port, "secret".into(), tx).unwrap();
        let post = |body: &str| {
            let mut s = TcpStream::connect(("127.0.0.1", port)).unwrap();
            write!(s, "POST /cs2 HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}", body.len()).unwrap();
            let mut reply = String::new();
            let _ = s.read_to_string(&mut reply);
            assert!(reply.starts_with("HTTP/1.1 200"), "{reply}");
        };
        post(r#"{"auth":{"token":"wrong"},"provider":{"steamid":"1"},"map":{"name":"de_inferno","mode":"competitive","phase":"live"}}"#);
        post(r#"{"auth":{"token":"secret"},"provider":{"steamid":"1"},"map":{"name":"de_inferno","mode":"competitive","phase":"live"}}"#);
        let got = rx.recv_timeout(Duration::from_secs(2)).unwrap();
        assert_eq!(got, Signal::MatchStart { game: crate::GameKind::Cs2, title: "Inferno".into(), mode: "Competitive".into() });
        assert!(rx.try_recv().is_err(), "the wrong token was ignored");
    }
}
