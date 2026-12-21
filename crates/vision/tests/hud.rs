//! The HUD of a real 2560x1440 recording (Irelia at levels 2 and 3), cut out
//! of its frames and put back where it was. Flash and the other spell are on
//! cooldown throughout, R is not learned yet.

use vision::hud::{self, State, State::*, Verdict};
use vision::image::{self, imageops, RgbImage};
use vision::Matcher;

fn dir() -> std::path::PathBuf {
    std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures")
}
fn champion(name: &str) -> Matcher {
    let icon = |k: usize| image::open(dir().join(format!("icons/{name}-{k}.png"))).unwrap().to_rgb8();
    Matcher::new(vec![(name.into(), name.into(), [icon(0), icon(1), icon(2), icon(3)])])
}
fn frame(name: &str) -> RgbImage {
    let mut out = RgbImage::from_pixel(2560, 1440, image::Rgb([60, 70, 110]));
    imageops::replace(&mut out, &image::open(dir().join(name)).unwrap().to_rgb8(), 768, 1253);
    out
}

#[test]
fn reads_abilities_spells_and_health() {
    let m = champion("Irelia");
    let frames = ["00", "09", "16", "20"].map(|n| frame(&format!("hud-1440p-{n}.jpg")));
    let (layout, score) = hud::find_bar(&frames, &m.champions[0]).expect("the ability bar");
    assert!(score > 0.5, "{score}");
    let want: [([State; 4], f32); 4] = [
        ([Ready, Off, Ready, Off], 1.0),
        ([Ready, Ready, Cooldown, Off], 0.85),
        ([Cooldown, Cooldown, Cooldown, Off], 0.60), // E has 0.4 s left
        ([Cooldown, Cooldown, Ready, Off], 0.53),
    ];
    for (f, (abilities, health)) in frames.iter().zip(want) {
        assert!(hud::match_at(f, &layout, &m.champions[0]) > 0.3);
        let h = hud::read(f, &layout).expect("a HUD");
        assert_eq!(h.abilities.map(|i| i.state), abilities, "{h:?}");
        assert_eq!(h.summoners.map(|i| i.state), [Cooldown, Cooldown], "{h:?}");
        assert!((h.health - health).abs() < 0.03, "health {} for {health}", h.health);
    }
}

#[test]
fn says_nothing_without_the_hud() {
    let m = champion("Irelia");
    let bare = RgbImage::from_fn(2560, 1440, |x, y| image::Rgb([(x / 20) as u8, (y / 12) as u8, 90]));
    assert!(hud::find_bar(&[bare.clone()], &m.champions[0]).is_none());
    let f = frame("hud-1440p-09.jpg");
    let (layout, _) = hud::find_bar(&[f.clone()], &m.champions[0]).unwrap();
    assert!(hud::read(&bare, &layout).is_none(), "no health bar");
    // Someone else's icons are not found in it.
    assert!(hud::find_bar(&[f], &champion("Lux").champions[0]).is_none());
}

#[test]
fn finds_the_bar_at_another_size() {
    let f = image::open(dir().join("kalista-1000x563.jpg")).unwrap().to_rgb8();
    let (layout, _) = hud::find_bar(&[f.clone()], &champion("Kalista").champions[0]).expect("the ability bar");
    let r = layout.slots[3];
    assert!((r.y - 0.914).abs() < 0.01 && (r.x - 0.489).abs() < 0.01, "R icon at {r:?}");
    assert!((hud::read(&f, &layout).unwrap().health - 1.0).abs() < 0.03);
    assert!(r.w * 1000.0 < hud::MIN_ICON, "too small to tell gold from grey: callers leave it");
}

#[test]
fn what_became_of_an_ability() {
    let v = |r: &[State]| hud::verdict(&r.iter().map(|s| Some(*s)).collect::<Vec<_>>());
    assert_eq!(v(&[Ready, Ready, Ready]), Verdict::Up);
    assert_eq!(v(&[Ready, Ready, Off]), Verdict::Up, "stunned at the end");
    assert_eq!(v(&[Ready, Cooldown, Cooldown]), Verdict::Used);
    assert_eq!(v(&[Cooldown, Cooldown]), Verdict::Down);
    assert_eq!(v(&[Cooldown, Ready]), Verdict::Up, "came back up");
    assert_eq!(v(&[Off, Off]), Verdict::Off);
    assert_eq!(hud::verdict(&[None, None]), Verdict::Unknown);
    assert_eq!(hud::verdict(&[None, Some(Ready), None]), Verdict::Up, "dead by the last frame");
}
