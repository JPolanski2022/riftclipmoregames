//! Champion portraits: cached files are used as they are; missing ones are
//! downloaded from Data Dragon (skipped when it cannot be reached).

use std::path::Path;

fn write_champion_json(dir: &Path) {
    std::fs::create_dir_all(dir).unwrap();
    std::fs::write(dir.join("champion.json"), r#"{"data":{"MonkeyKing":{"id":"MonkeyKing","key":"62","name":"Wukong"},"Ahri":{"id":"Ahri","key":"103","name":"Ahri"}}}"#).unwrap();
    std::fs::write(dir.join("item.json"), r#"{"data":{}}"#).unwrap();
}

#[test]
fn cached_icons_are_used_and_newest_patch_wins() {
    let cache = tempfile::tempdir().unwrap();
    write_champion_json(&cache.path().join("15.1.1"));
    write_champion_json(&cache.path().join("15.10.1")); // newer than 15.9.x by number, not by text
    let icon = cache.path().join("15.10.1/champion/MonkeyKing.png");
    std::fs::create_dir_all(icon.parent().unwrap()).unwrap();
    std::fs::write(&icon, b"png").unwrap();
    assert_eq!(league::ddragon::champion_icon(cache.path(), "Wukong"), Some(icon));
    assert_eq!(league::ddragon::champion_icon(cache.path(), "Nobody"), None);
    // No cache at all: nothing to go on.
    assert_eq!(league::ddragon::champion_icon(&cache.path().join("missing"), "Ahri"), None);
}

#[test]
fn missing_icons_are_downloaded() {
    let online = std::process::Command::new("curl")
        .args(["-s", "-m", "10", "-o", "/dev/null", "-w", "%{http_code}", "https://ddragon.leagueoflegends.com/api/versions.json"])
        .output()
        .map(|o| String::from_utf8_lossy(&o.stdout) == "200")
        .unwrap_or(false);
    if !online {
        eprintln!("skipping: Data Dragon not reachable");
        return;
    }
    let cache = tempfile::tempdir().unwrap();
    let version = "14.1.1";
    write_champion_json(&cache.path().join(version));
    let icon = league::ddragon::champion_icon(cache.path(), "Ahri").expect("downloaded");
    let bytes = std::fs::read(&icon).unwrap();
    assert!(bytes.starts_with(b"\x89PNG"), "a PNG image");
    assert!(icon.ends_with("14.1.1/champion/Ahri.png"));
}
