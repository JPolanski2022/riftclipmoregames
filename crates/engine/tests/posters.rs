//! Old small match pictures are replaced with full-resolution ones (needs ffmpeg).

use engine::post::upgrade_posters;
use library::ffmpeg::jpeg_width;
use library::{Ffmpeg, Library, NewMatch};
use std::process::Command;

#[test]
fn small_match_pictures_are_upgraded() {
    if !Command::new("ffmpeg").arg("-version").output().is_ok_and(|o| o.status.success()) {
        eprintln!("ffmpeg not found; skipped");
        return;
    }
    let dir = std::env::temp_dir().join(format!("riftclip-posters-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let video = dir.join("match.mp4");
    let ok = Command::new("ffmpeg")
        .args(["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=1920x1080:rate=30:duration=4", "-pix_fmt", "yuv420p"])
        .arg(&video)
        .status()
        .unwrap();
    assert!(ok.success());
    let ffmpeg = Ffmpeg::new("ffmpeg");
    let small = dir.join("small.jpg");
    ffmpeg.thumbnail(&video, 1.0, &small).unwrap();
    assert_eq!(jpeg_width(&small), Some(480));
    let full = dir.join("full.jpg");
    ffmpeg.poster(&video, 1.0, &full).unwrap();
    assert_eq!(jpeg_width(&full), Some(1920));
    let full_before = std::fs::read(&full).unwrap();

    let mut lib = Library::open(&dir.join("db.sqlite")).unwrap();
    let rec = Some(video.to_string_lossy().into_owned());
    let add = |lib: &Library, thumb: &std::path::Path, rec: Option<String>| {
        let id = lib.insert_match(&NewMatch { started_at: 1, champion: "Twitch".into(), game_mode: "ARAM".into(), recording_path: rec }).unwrap();
        lib.finish_match(id, 4.0, "win").unwrap();
        lib.set_match_thumbnail(id, &thumb.to_string_lossy()).unwrap();
    };
    add(&lib, &small, rec.clone()); // upgraded
    add(&lib, &full, rec); // already full size: untouched
    let gone = dir.join("gone.jpg");
    ffmpeg.thumbnail(&video, 1.0, &gone).unwrap();
    add(&lib, &gone, Some(dir.join("deleted.mp4").to_string_lossy().into_owned())); // recording deleted: kept

    assert_eq!(upgrade_posters(&mut lib, &ffmpeg).unwrap(), 1);
    assert_eq!(jpeg_width(&small), Some(1920));
    assert_eq!(std::fs::read(&full).unwrap(), full_before);
    assert_eq!(jpeg_width(&gone), Some(480));
    assert_eq!(upgrade_posters(&mut lib, &ffmpeg).unwrap(), 0, "only once");
    let _ = std::fs::remove_dir_all(&dir);
}
