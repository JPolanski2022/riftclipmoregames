//! Choosing a clip's sound from a recording's audio tracks.
//!
//! A match recorded with more than one sound source has the default mix on
//! its first audio track ("mix:game,discord") and then each source on its
//! own ("game", "discord", "mic", "system"). A clip's sound is a preset; it is
//! made from the source tracks when it differs from the default mix.

use crate::settings::AudioSettings;

/// The choices, in order: key, label.
pub const PRESETS: [(&str, &str); 7] = [
    ("game", "Game"),
    ("game_discord", "Game + Discord"),
    ("game_discord_mic", "Game + Discord + my voice"),
    ("everything", "Whole computer + my voice"),
    ("discord_mic", "Discord + my voice"),
    ("discord", "Discord only"),
    ("mic", "My voice only"),
];

/// The sources a preset is made of, with the sources a match has.
pub fn preset_sources(key: &str, sources: &[&str]) -> Vec<&'static str> {
    let has = |s: &str| sources.contains(&s);
    let want: &[&'static str] = match key {
        "game_discord" => &["game", "discord"],
        "game_discord_mic" => &["game", "discord", "mic"],
        "everything" if has("system") => &["system", "mic"],
        "everything" => &["game", "discord", "mic"],
        "discord_mic" => &["discord", "mic"],
        "discord" => &["discord"],
        "mic" => &["mic"],
        _ => &["game"],
    };
    want.iter().copied().filter(|s| has(s)).collect()
}

/// The source tracks of a recording (not the mix), by name.
pub fn sources(tracks: &[String]) -> Vec<&str> {
    tracks.iter().map(String::as_str).filter(|t| !t.starts_with("mix:")).collect()
}

/// The presets a match can offer: those adding something over the one
/// before (so with only Discord recorded there is no "+ my voice").
pub fn available(tracks: &[String]) -> Vec<&'static str> {
    let src = sources(tracks);
    if src.len() < 2 {
        return Vec::new();
    }
    let mut seen: Vec<Vec<&str>> = Vec::new();
    let mut out = Vec::new();
    for (key, _) in PRESETS {
        let set = preset_sources(key, &src);
        // The "only" sounds are offered only when all their sources are there.
        let whole = match key {
            "discord_mic" => 2,
            "discord" | "mic" => 1,
            _ => set.len(),
        };
        if !set.is_empty() && set.len() == whole && !seen.contains(&set) {
            seen.push(set);
            out.push(key);
        }
    }
    out
}

/// The preset the recording's own first track already is, if any.
pub fn default_preset(tracks: &[String]) -> Option<&'static str> {
    let mix: Vec<&str> = tracks.first()?.strip_prefix("mix:")?.split(',').collect();
    let src = sources(tracks);
    PRESETS.iter().map(|(k, _)| *k).find(|k| {
        let mut a = preset_sources(k, &src);
        let mut b = mix.clone();
        a.sort_unstable();
        b.sort_unstable();
        a == b
    })
}

/// How to make a clip's sound with `preset`: `None` to copy the first track
/// (one source, no preset, or the preset the mix already is), else the
/// tracks to mix with their volumes.
pub fn plan(tracks: &[String], preset: &str, volumes: &AudioSettings) -> Option<Vec<(usize, f32)>> {
    if preset.is_empty() || tracks.len() < 2 || default_preset(tracks) == Some(preset) {
        return None;
    }
    let src = sources(tracks);
    let want = preset_sources(preset, &src);
    if want.is_empty() {
        return None;
    }
    Some(want.iter().filter_map(|s| tracks.iter().position(|t| t == s).map(|i| (i, volume_of(s, volumes)))).collect())
}

/// The audio tracks that hold one source each (not the mix), by index.
pub fn source_indexes(tracks: &[String]) -> Vec<usize> {
    if tracks.len() < 2 {
        return Vec::new();
    }
    tracks.iter().enumerate().filter(|(_, t)| !t.starts_with("mix:")).map(|(i, _)| i).collect()
}

/// The sources in the first track's mix ("mix:game,discord"), or the one
/// source of a single-source file.
pub fn mix_sources(tracks: &[String]) -> Vec<&str> {
    match tracks.first() {
        Some(t) => match t.strip_prefix("mix:") {
            Some(list) => list.split(',').filter(|s| !s.is_empty()).collect(),
            None => vec![t.as_str()],
        },
        None => Vec::new(),
    }
}

/// The tracks a clip has after being cut from a file with `tracks`: copied
/// as they are, or (with a mix planned for `preset`) the new mix first and
/// then the sources.
pub fn tracks_after(tracks: &[String], preset: &str, mixed: bool) -> Vec<String> {
    if !mixed {
        return tracks.to_vec();
    }
    let src = sources(tracks);
    let mix = preset_sources(preset, &src);
    std::iter::once(format!("mix:{}", mix.join(","))).chain(src.iter().map(|s| s.to_string())).collect()
}

/// How to take `source` out of a clip: the tracks to remix its sound from
/// (`None` when its sound didn't include `source`), the tracks to keep after
/// it, and the tracks it has afterwards. `None` when it has no such track.
pub struct Removal {
    pub remix: Option<Vec<(usize, f32)>>,
    pub keep: Vec<usize>,
    pub tracks: Vec<String>,
}

pub fn remove_source(tracks: &[String], source: &str, volumes: &AudioSettings) -> Option<Removal> {
    let idx = tracks.iter().position(|t| t == source)?;
    if tracks.len() < 2 {
        return None;
    }
    let keep: Vec<usize> = source_indexes(tracks).into_iter().filter(|&i| i != idx).collect();
    let mut mix: Vec<&str> = mix_sources(tracks);
    let in_mix = mix.contains(&source);
    mix.retain(|s| *s != source);
    if mix.is_empty() {
        let left: Vec<&str> = keep.iter().map(|&i| tracks[i].as_str()).collect();
        mix = if left.contains(&"game") { vec!["game"] } else { left.into_iter().take(1).collect() };
    }
    let remix = in_mix.then(|| mix.iter().filter_map(|s| tracks.iter().position(|t| t == s).map(|i| (i, volume_of(s, volumes)))).collect::<Vec<_>>());
    let head = if in_mix { format!("mix:{}", mix.join(",")) } else { tracks[0].clone() };
    let new_tracks = std::iter::once(head).chain(keep.iter().map(|&i| tracks[i].clone())).collect();
    // The remix reads the old file, whose track numbers `keep` refers to.
    Some(Removal { remix, keep, tracks: new_tracks })
}

fn volume_of(s: &str, v: &AudioSettings) -> f32 {
    (match s {
        "discord" => v.discord_volume,
        "mic" => v.mic_volume,
        "system" => v.system_volume,
        _ => v.game_volume,
    })
    .min(200) as f32
        / 100.0
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tracks(t: &[&str]) -> Vec<String> {
        t.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn one_track_offers_nothing() {
        let t = tracks(&["game"]);
        assert!(available(&t).is_empty());
        assert_eq!(plan(&t, "game_discord", &AudioSettings::default()), None);
    }

    #[test]
    fn presets_follow_what_was_recorded() {
        let t = tracks(&["mix:game,discord", "game", "discord"]);
        assert_eq!(available(&t), vec!["game", "game_discord", "discord"], "no mic, no system: nothing more to add");
        let t = tracks(&["mix:game", "game", "discord", "mic", "system"]);
        assert_eq!(available(&t), vec!["game", "game_discord", "game_discord_mic", "everything", "discord_mic", "discord", "mic"]);
        assert_eq!(default_preset(&t), Some("game"));
    }

    #[test]
    fn the_default_mix_is_copied_others_are_mixed() {
        let t = tracks(&["mix:game,discord", "game", "discord", "mic"]);
        let v = AudioSettings { discord_volume: 60, ..AudioSettings::default() };
        assert_eq!(plan(&t, "game_discord", &v), None, "that is the first track already");
        assert_eq!(plan(&t, "game", &v), Some(vec![(1, 1.0)]));
        assert_eq!(plan(&t, "game_discord_mic", &v), Some(vec![(1, 1.0), (2, 0.6), (3, 1.0)]));
        assert_eq!(plan(&t, "everything", &v), Some(vec![(1, 1.0), (2, 0.6), (3, 1.0)]), "without the whole computer: all sources");
        let t = tracks(&["mix:game", "game", "mic", "system"]);
        assert_eq!(plan(&t, "everything", &v), Some(vec![(3, 1.0), (2, 1.0)]));
    }

    #[test]
    fn clips_keep_their_sources() {
        let t = tracks(&["mix:game,discord", "game", "discord", "mic"]);
        assert_eq!(tracks_after(&t, "game_discord", false), t, "copied as they are");
        assert_eq!(tracks_after(&t, "game", true), tracks(&["mix:game", "game", "discord", "mic"]));
        assert_eq!(source_indexes(&t), vec![1, 2, 3]);
        assert_eq!(mix_sources(&t), vec!["game", "discord"]);
        assert!(source_indexes(&tracks(&["game"])).is_empty());
    }

    #[test]
    fn removing_a_source() {
        let v = AudioSettings::default();
        let t = tracks(&["mix:game,discord", "game", "discord", "mic"]);
        // Not in the clip's sound: just its track goes.
        let r = remove_source(&t, "mic", &v).unwrap();
        assert!(r.remix.is_none());
        assert_eq!(r.keep, vec![1, 2]);
        assert_eq!(r.tracks, tracks(&["mix:game,discord", "game", "discord"]));
        // In it: the sound is made again without it.
        let r = remove_source(&t, "discord", &v).unwrap();
        assert_eq!(r.remix, Some(vec![(1, 1.0)]));
        assert_eq!(r.keep, vec![1, 3]);
        assert_eq!(r.tracks, tracks(&["mix:game", "game", "mic"]));
        // A clip without that source: nothing to do.
        assert!(remove_source(&tracks(&["mix:game", "game", "mic"]), "discord", &v).is_none());
        assert!(remove_source(&tracks(&["game"]), "game", &v).is_none());
    }
}
