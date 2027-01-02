//! Riot's static game data ("Data Dragon"): champion names and item prices.

use crate::gold::PriceTable;
use std::collections::HashMap;

/// Champion id -> display name, and -> Data Dragon id (used in image and
/// web page names: "MonkeyKing" for Wukong).
#[derive(Debug, Clone, Default)]
pub struct ChampionNames(HashMap<i64, String>, HashMap<i64, String>);

impl ChampionNames {
    /// Parse `…/cdn/<patch>/data/en_US/champion.json`.
    pub fn from_json(json: &str) -> serde_json::Result<Self> {
        let v: serde_json::Value = serde_json::from_str(json)?;
        let (mut names, mut ids) = (HashMap::new(), HashMap::new());
        if let Some(data) = v.get("data").and_then(|d| d.as_object()) {
            for champ in data.values() {
                let key = champ.get("key").and_then(|k| k.as_str()).and_then(|k| k.parse::<i64>().ok());
                let name = champ.get("name").and_then(|n| n.as_str());
                if let (Some(key), Some(name)) = (key, name) {
                    names.insert(key, name.to_string());
                    if let Some(id) = champ.get("id").and_then(|i| i.as_str()) {
                        ids.insert(key, id.to_string());
                    }
                }
            }
        }
        Ok(ChampionNames(names, ids))
    }

    pub fn get(&self, id: i64) -> Option<&str> {
        self.0.get(&id).map(String::as_str)
    }

    /// Champion id for a display name, any case.
    pub fn id_for_name(&self, name: &str) -> Option<i64> {
        self.0.iter().find(|(_, v)| v.eq_ignore_ascii_case(name)).map(|(k, _)| *k)
    }

    /// Data Dragon id for a display name ("Wukong" -> "MonkeyKing").
    pub fn dd_for_name(&self, name: &str) -> Option<&str> {
        let (key, _) = self.0.iter().find(|(_, v)| v.eq_ignore_ascii_case(name))?;
        self.dd_id(*key)
    }

    /// Display name for a Data Dragon id ("MonkeyKing" -> "Wukong"), any case.
    pub fn name_for_dd_id(&self, dd: &str) -> Option<&str> {
        let (key, _) = self.1.iter().find(|(_, v)| v.eq_ignore_ascii_case(dd))?;
        self.get(*key)
    }

    /// Data Dragon id ("MonkeyKing") for a champion id.
    pub fn dd_id(&self, id: i64) -> Option<&str> {
        self.1.get(&id).map(String::as_str)
    }

    pub fn len(&self) -> usize {
        self.0.len()
    }

    /// Every champion's display name, sorted.
    pub fn names(&self) -> Vec<String> {
        let mut v: Vec<String> = self.0.values().cloned().collect();
        v.sort();
        v
    }

    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }
}

/// Champion display name (as the game reports it, e.g. "Wukong", "Kai'Sa")
/// -> Data Dragon id used in image file names ("MonkeyKing", "Kaisa").
#[derive(Debug, Clone, Default)]
pub struct ChampionIds(HashMap<String, String>);

/// Lower-case letters and digits only, so "Kai'Sa", "kaisa" and "KaiSa" match.
fn simplify(name: &str) -> String {
    name.chars().filter(|c| c.is_alphanumeric()).flat_map(char::to_lowercase).collect()
}

impl ChampionIds {
    pub fn from_json(json: &str) -> serde_json::Result<Self> {
        let v: serde_json::Value = serde_json::from_str(json)?;
        let mut map = HashMap::new();
        if let Some(data) = v.get("data").and_then(|d| d.as_object()) {
            for champ in data.values() {
                let id = champ.get("id").and_then(|k| k.as_str());
                let name = champ.get("name").and_then(|n| n.as_str());
                if let (Some(id), Some(name)) = (id, name) {
                    map.insert(simplify(name), id.to_string());
                    map.insert(simplify(id), id.to_string());
                }
            }
        }
        Ok(ChampionIds(map))
    }

    pub fn id_for(&self, name: &str) -> Option<&str> {
        self.0.get(&simplify(name)).map(String::as_str)
    }
}

/// The newest patch in `…/api/versions.json` (a JSON array, newest first).
pub fn latest_version(json: &str) -> Option<String> {
    let v: Vec<String> = serde_json::from_str(json).ok()?;
    v.into_iter().next().filter(|s| !s.is_empty())
}

/// One champion's four abilities (Q, W, E, R) from `championFull.json`.
#[derive(Debug, Clone, PartialEq)]
pub struct Abilities {
    /// Data Dragon id, e.g. "MonkeyKing".
    pub id: String,
    /// Display name, e.g. "Wukong".
    pub name: String,
    /// Icon file names under `img/spell/`, in Q, W, E, R order.
    pub icons: [String; 4],
}

/// Every champion's ability icons from `championFull.json`, sorted by id.
pub fn parse_abilities(json: &str) -> serde_json::Result<Vec<Abilities>> {
    #[derive(serde::Deserialize)]
    struct File {
        data: HashMap<String, Champ>,
    }
    #[derive(serde::Deserialize)]
    struct Champ {
        id: String,
        name: String,
        spells: Vec<Spell>,
    }
    #[derive(serde::Deserialize)]
    struct Spell {
        image: Image,
    }
    #[derive(serde::Deserialize)]
    struct Image {
        full: String,
    }
    let file: File = serde_json::from_str(json)?;
    let mut out: Vec<Abilities> = file
        .data
        .into_values()
        .filter_map(|c| {
            let icons: [String; 4] = c.spells.into_iter().map(|s| s.image.full).collect::<Vec<_>>().try_into().ok()?;
            Some(Abilities { id: c.id, name: c.name, icons })
        })
        .collect();
    out.sort_by(|a, b| a.id.cmp(&b.id));
    Ok(out)
}

#[derive(Debug, Clone, Default)]
pub struct StaticData {
    pub version: String,
    pub champions: ChampionNames,
    pub prices: PriceTable,
}

#[cfg(feature = "client")]
mod fetch {
    use super::*;
    use std::path::{Path, PathBuf};
    use std::time::Duration;

    const BASE: &str = "https://ddragon.leagueoflegends.com";

    fn get(url: &str) -> Option<String> {
        let client = reqwest::blocking::Client::builder().timeout(Duration::from_secs(15)).build().ok()?;
        let resp = client.get(url).send().ok()?;
        resp.status().is_success().then(|| resp.text().ok()).flatten()
    }

    /// Newest patch folder already in the cache, by version number.
    fn newest_cached(cache: &Path) -> Option<String> {
        let key = |v: &str| v.split('.').map(|p| p.parse::<u32>().unwrap_or(0)).collect::<Vec<_>>();
        std::fs::read_dir(cache)
            .ok()?
            .filter_map(|e| e.ok())
            .filter(|e| e.path().join("champion.json").is_file() && e.path().join("item.json").is_file())
            .filter_map(|e| e.file_name().into_string().ok())
            .max_by_key(|v| key(v))
    }

    fn cached_or_download(dir: &Path, version: &str, file: &str) -> Option<String> {
        let path: PathBuf = dir.join(file);
        if let Ok(text) = std::fs::read_to_string(&path) {
            return Some(text);
        }
        let text = get(&format!("{BASE}/cdn/{version}/data/en_US/{file}"))?;
        let _ = std::fs::create_dir_all(dir);
        let _ = std::fs::write(&path, &text);
        Some(text)
    }

    /// Every champion's name, from the newest patch in the cache.
    pub fn cached_champion_names(cache: &Path) -> Vec<String> {
        let names = newest_cached(cache)
            .and_then(|v| std::fs::read_to_string(cache.join(v).join("champion.json")).ok())
            .and_then(|j| ChampionNames::from_json(&j).ok());
        names.map(|n| n.names()).unwrap_or_default()
    }

    /// The square portrait of a champion (by display name), cached under
    /// `cache/<patch>/champion/<Id>.png`. Uses the newest patch already in the
    /// cache (see `load`), downloading the image the first time it is needed.
    pub fn champion_icon(cache: &Path, name: &str) -> Option<PathBuf> {
        let version = newest_cached(cache)?;
        let dir = cache.join(&version);
        let ids = ChampionIds::from_json(&std::fs::read_to_string(dir.join("champion.json")).ok()?).ok()?;
        let id = ids.id_for(name)?;
        let path = dir.join("champion").join(format!("{id}.png"));
        if path.is_file() {
            return Some(path);
        }
        let client = reqwest::blocking::Client::builder().timeout(Duration::from_secs(15)).build().ok()?;
        let resp = client.get(format!("{BASE}/cdn/{version}/img/champion/{id}.png")).send().ok()?;
        if !resp.status().is_success() {
            return None;
        }
        let bytes = resp.bytes().ok()?;
        std::fs::create_dir_all(path.parent()?).ok()?;
        // Write then rename, so a half-written file is never shown.
        let tmp = path.with_extension("part");
        std::fs::write(&tmp, &bytes).ok()?;
        std::fs::rename(&tmp, &path).ok()?;
        Some(path)
    }

    /// A champion's splash art (by display name), framed on the champion,
    /// cached as `cache/art/<Id>.jpg` for every patch. Downloaded the first
    /// time it is needed.
    pub fn champion_art(cache: &Path, name: &str) -> Option<PathBuf> {
        let dir = cache.join(newest_cached(cache)?);
        let ids = ChampionIds::from_json(&std::fs::read_to_string(dir.join("champion.json")).ok()?).ok()?;
        let id = ids.id_for(name)?;
        let path = cache.join("art").join(format!("{id}.jpg"));
        if path.is_file() {
            return Some(path);
        }
        let client = reqwest::blocking::Client::builder().timeout(Duration::from_secs(15)).build().ok()?;
        // The one champion whose art is spelled differently from its id.
        let file = if id == "Fiddlesticks" { "FiddleSticks" } else { id };
        let resp = client.get(format!("{BASE}/cdn/img/champion/centered/{file}_0.jpg")).send().ok()?;
        if !resp.status().is_success() {
            return None;
        }
        let bytes = resp.bytes().ok()?;
        if !bytes.starts_with(&[0xff, 0xd8]) {
            return None;
        }
        std::fs::create_dir_all(path.parent()?).ok()?;
        let tmp = path.with_extension("part");
        std::fs::write(&tmp, &bytes).ok()?;
        std::fs::rename(&tmp, &path).ok()?;
        Some(path)
    }

    /// A summoner's profile icon by its id, cached under
    /// `cache/<patch>/profileicon/<id>.png`, downloaded the first time.
    pub fn profile_icon(cache: &Path, id: u32) -> Option<PathBuf> {
        let version = newest_cached(cache)?;
        let path = cache.join(&version).join("profileicon").join(format!("{id}.png"));
        if path.is_file() {
            return Some(path);
        }
        let client = reqwest::blocking::Client::builder().timeout(Duration::from_secs(15)).build().ok()?;
        let resp = client.get(format!("{BASE}/cdn/{version}/img/profileicon/{id}.png")).send().ok()?;
        if !resp.status().is_success() {
            return None;
        }
        let bytes = resp.bytes().ok()?;
        std::fs::create_dir_all(path.parent()?).ok()?;
        let tmp = path.with_extension("part");
        std::fs::write(&tmp, &bytes).ok()?;
        std::fs::rename(&tmp, &path).ok()?;
        Some(path)
    }

    /// An item's picture by its id, cached under `cache/<patch>/item/<id>.png`,
    /// downloaded the first time.
    pub fn item_icon(cache: &Path, id: u32) -> Option<PathBuf> {
        let version = newest_cached(cache)?;
        let path = cache.join(&version).join("item").join(format!("{id}.png"));
        if path.is_file() {
            return Some(path);
        }
        let client = reqwest::blocking::Client::builder().timeout(Duration::from_secs(15)).build().ok()?;
        let resp = client.get(format!("{BASE}/cdn/{version}/img/item/{id}.png")).send().ok()?;
        if !resp.status().is_success() {
            return None;
        }
        let bytes = resp.bytes().ok()?;
        if !bytes.starts_with(b"\x89PNG") {
            return None;
        }
        std::fs::create_dir_all(path.parent()?).ok()?;
        let tmp = path.with_extension("part");
        std::fs::write(&tmp, &bytes).ok()?;
        std::fs::rename(&tmp, &path).ok()?;
        Some(path)
    }

    /// The League client's ranked emblem for a tier ("GOLD", "Emerald", ...),
    /// as `dir/emblem-<tier>.png`, downloaded from Community Dragon (a mirror
    /// of the client's images) the first time it is needed. `None` for an
    /// unknown tier or without a connection and cache.
    ///
    /// "MASTERY7" (any level) gives the champion mastery crest instead, as
    /// `dir/mastery-<1..10>.png` (levels above 10 share the level-10 crest).
    pub fn rank_emblem(dir: &Path, tier: &str) -> Option<PathBuf> {
        const TIERS: [&str; 10] = ["iron", "bronze", "silver", "gold", "platinum", "emerald", "diamond", "master", "grandmaster", "challenger"];
        let tier = tier.trim().to_ascii_lowercase();
        let (path, url) = if let Some(level) = tier.strip_prefix("mastery").and_then(|n| n.parse::<u32>().ok()).filter(|l| *l >= 1) {
            let level = level.min(10);
            (
                dir.join(format!("mastery-{level}.png")),
                format!("https://raw.communitydragon.org/latest/plugins/rcp-fe-lol-shared-components/global/default/mastery-{level}.png"),
            )
        } else if TIERS.contains(&tier.as_str()) {
            (
                dir.join(format!("emblem-{tier}.png")),
                format!("https://raw.communitydragon.org/latest/plugins/rcp-fe-lol-static-assets/global/default/images/ranked-emblem/emblem-{tier}.png"),
            )
        } else {
            return None;
        };
        if path.is_file() {
            return Some(path);
        }
        let client = reqwest::blocking::Client::builder().timeout(Duration::from_secs(15)).build().ok()?;
        let resp = client.get(url).send().ok()?;
        if !resp.status().is_success() {
            return None;
        }
        let bytes = resp.bytes().ok()?;
        if !bytes.starts_with(b"\x89PNG") {
            return None;
        }
        std::fs::create_dir_all(dir).ok()?;
        let tmp = path.with_extension("part");
        std::fs::write(&tmp, &bytes).ok()?;
        std::fs::rename(&tmp, &path).ok()?;
        Some(path)
    }

    /// A monster's portrait, as `dir/<name>.png`, from Community Dragon the
    /// first time: "baron", "herald", "voidgrubs", "atakhan" or
    /// "dragon-<element>" ("dragon-any" when League didn't say which).
    pub fn monster_icon(dir: &Path, name: &str) -> Option<PathBuf> {
        let file = match name {
            "baron" => "sru_baron/hud/baron_square",
            "herald" => "sru_riftherald/hud/sruriftherald_square",
            "voidgrubs" => "sru_horde/hud/sru_voidgrub_square",
            "atakhan" => "sru_atakhan/hud/atakhan_r_square_128",
            "dragon-any" => "sru_dragon/hud/dragon_square",
            "dragon-fire" => "sru_dragon_fire/hud/dragon_square_fire",
            "dragon-water" => "sru_dragon_water/hud/dragon_square_water",
            "dragon-earth" => "sru_dragon_earth/hud/dragon_square_earth",
            "dragon-air" => "sru_dragon_air/hud/dragon_air_square",
            "dragon-chemtech" => "sru_dragon_chemtech/hud/icons2d/dragon_square_chemtech",
            "dragon-hextech" => "sru_dragon_hextech/hud/icons2d/dragon_square_hextech",
            "dragon-elder" => "sru_dragon_elder/hud/dragon_square_elder",
            _ => return None,
        };
        let path = dir.join(format!("{name}.png"));
        if path.is_file() {
            return Some(path);
        }
        let client = reqwest::blocking::Client::builder().timeout(Duration::from_secs(15)).build().ok()?;
        let resp = client.get(format!("https://raw.communitydragon.org/latest/game/assets/characters/{file}.png")).send().ok()?;
        if !resp.status().is_success() {
            return None;
        }
        let bytes = resp.bytes().ok()?;
        if !bytes.starts_with(b"\x89PNG") {
            return None;
        }
        std::fs::create_dir_all(dir).ok()?;
        let tmp = path.with_extension("part");
        std::fs::write(&tmp, &bytes).ok()?;
        std::fs::rename(&tmp, &path).ok()?;
        Some(path)
    }

    /// Every champion's ability icons for the newest patch, as PNG files under
    /// `cache/<patch>/spell/`, downloaded the first time (a few hundred small
    /// images). Champions whose icons could not all be fetched are left out.
    pub fn ability_icons(cache: &Path) -> Option<Vec<(Abilities, [PathBuf; 4])>> {
        let version = get(&format!("{BASE}/api/versions.json")).and_then(|j| latest_version(&j)).or_else(|| newest_cached(cache))?;
        let dir = cache.join(&version);
        let list = parse_abilities(&cached_or_download(&dir, &version, "championFull.json")?).ok()?;
        let spell_dir = dir.join("spell");
        std::fs::create_dir_all(&spell_dir).ok()?;
        let client = reqwest::blocking::Client::builder().timeout(Duration::from_secs(20)).build().ok()?;
        let wanted: Vec<&String> = list.iter().flat_map(|a| a.icons.iter()).filter(|f| !spell_dir.join(f).is_file()).collect();
        let next = std::sync::atomic::AtomicUsize::new(0);
        std::thread::scope(|scope| {
            for _ in 0..8 {
                scope.spawn(|| loop {
                    let i = next.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                    let Some(file) = wanted.get(i) else { break };
                    let Ok(resp) = client.get(format!("{BASE}/cdn/{version}/img/spell/{file}")).send() else { continue };
                    let Ok(bytes) = resp.bytes() else { continue };
                    if bytes.starts_with(b"\x89PNG") {
                        let path = spell_dir.join(file);
                        let tmp = path.with_extension("part");
                        if std::fs::write(&tmp, &bytes).is_ok() {
                            let _ = std::fs::rename(&tmp, &path);
                        }
                    }
                });
            }
        });
        let out: Vec<_> = list
            .into_iter()
            .filter_map(|a| {
                let files = a.icons.clone().map(|f| spell_dir.join(f));
                files.iter().all(|p| p.is_file()).then_some((a, files))
            })
            .collect();
        (!out.is_empty()).then_some(out)
    }

    /// Load static data for the current patch, downloading it into `cache`
    /// if needed. Offline, the newest cached patch is used. `None` when there
    /// is neither a connection nor a cache.
    pub fn load(cache: &Path) -> Option<StaticData> {
        let version = get(&format!("{BASE}/api/versions.json"))
            .and_then(|j| latest_version(&j))
            .or_else(|| newest_cached(cache))?;
        let dir = cache.join(&version);
        let champions = ChampionNames::from_json(&cached_or_download(&dir, &version, "champion.json")?).ok()?;
        let prices = PriceTable::from_ddragon_json(&cached_or_download(&dir, &version, "item.json")?).ok()?;
        Some(StaticData { version, champions, prices })
    }
}

#[cfg(feature = "client")]
pub use fetch::{ability_icons, cached_champion_names, champion_art, champion_icon, item_icon, load, monster_icon, profile_icon, rank_emblem};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn champion_names() {
        let json = r#"{"type":"champion","data":{
            "Ahri":{"id":"Ahri","key":"103","name":"Ahri"},
            "MonkeyKing":{"id":"MonkeyKing","key":"62","name":"Wukong"},
            "Broken":{"id":"Broken","key":"abc","name":"Nope"}}}"#;
        let names = ChampionNames::from_json(json).unwrap();
        assert_eq!(names.len(), 2);
        assert_eq!(names.get(62), Some("Wukong"));
        assert_eq!(names.dd_id(62), Some("MonkeyKing"));
        assert_eq!(names.get(1), None);
    }

    #[test]
    fn champion_ids() {
        let json = r#"{"data":{"MonkeyKing":{"id":"MonkeyKing","key":"62","name":"Wukong"},
            "Kaisa":{"id":"Kaisa","key":"145","name":"Kai'Sa"},"Nunu":{"id":"Nunu","key":"20","name":"Nunu & Willump"}}}"#;
        let ids = ChampionIds::from_json(json).unwrap();
        assert_eq!(ids.id_for("Wukong"), Some("MonkeyKing"));
        assert_eq!(ids.id_for("MonkeyKing"), Some("MonkeyKing"));
        assert_eq!(ids.id_for("Kai'Sa"), Some("Kaisa"));
        assert_eq!(ids.id_for("kaisa"), Some("Kaisa"));
        assert_eq!(ids.id_for("Nunu & Willump"), Some("Nunu"));
        assert_eq!(ids.id_for("Nobody"), None);
    }

    #[test]
    fn abilities() {
        let json = r#"{"data":{"MonkeyKing":{"id":"MonkeyKing","key":"62","name":"Wukong","spells":[
            {"id":"MonkeyKingDoubleAttack","image":{"full":"MonkeyKingDoubleAttack.png"}},
            {"image":{"full":"MonkeyKingDecoy.png"}},{"image":{"full":"MonkeyKingNimbus.png"}},{"image":{"full":"MonkeyKingSpinToWin.png"}}]},
            "Odd":{"id":"Odd","name":"Odd","spells":[{"image":{"full":"a.png"}}]}}}"#;
        let a = parse_abilities(json).unwrap();
        assert_eq!(a.len(), 1);
        assert_eq!(a[0].name, "Wukong");
        assert_eq!(a[0].icons[3], "MonkeyKingSpinToWin.png");
    }

    #[test]
    fn versions() {
        assert_eq!(latest_version(r#"["16.22.1","16.21.1","lolpatch_3.7"]"#), Some("16.22.1".into()));
        assert_eq!(latest_version("[]"), None);
        assert_eq!(latest_version("oops"), None);
    }
}
