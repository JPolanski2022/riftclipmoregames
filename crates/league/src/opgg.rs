//! Links to players' op.gg pages.

/// op.gg's region code for the League client's region (from
/// `/riotclient/region-locale`, e.g. "NA" / "na" / "LA1"). Unknown regions
/// fall back to "na".
pub fn region_code(client_region: &str) -> &'static str {
    match client_region.trim().to_ascii_lowercase().as_str() {
        "na" | "na1" => "na",
        "euw" | "euw1" => "euw",
        "eune" | "eun1" => "eune",
        "kr" => "kr",
        "jp" | "jp1" => "jp",
        "br" | "br1" => "br",
        "lan" | "la1" => "lan",
        "las" | "la2" => "las",
        "oce" | "oc1" => "oce",
        "tr" | "tr1" => "tr",
        "ru" => "ru",
        "me" | "me1" => "me",
        "sg" | "sg2" => "sg",
        "tw" | "tw2" => "tw",
        "vn" | "vn2" => "vn",
        "ph" | "ph2" => "ph",
        "th" | "th2" => "th",
        _ => "na",
    }
}

/// Percent-encode for a URL path or query component.
fn encode(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// Split "Name#TAG" into its parts; `None` without a tag.
fn split_riot_id(riot_id: &str) -> Option<(&str, &str)> {
    let (name, tag) = riot_id.rsplit_once('#')?;
    (!name.trim().is_empty() && !tag.trim().is_empty()).then(|| (name.trim(), tag.trim()))
}

/// A player's op.gg profile, from their full Riot ID ("Name#TAG").
pub fn profile_url(region: &str, riot_id: &str) -> Option<String> {
    let (name, tag) = split_riot_id(riot_id)?;
    Some(format!("https://www.op.gg/summoners/{}/{}-{}", region_code(region), encode(name), encode(tag)))
}

/// u.gg's platform code for the League client's region (u.gg uses Riot's
/// platform ids: "na1", "euw1", "kr", ...). Unknown regions fall back to "na1".
pub fn ugg_platform(client_region: &str) -> &'static str {
    match region_code(client_region) {
        "na" => "na1",
        "euw" => "euw1",
        "eune" => "eun1",
        "kr" => "kr",
        "jp" => "jp1",
        "br" => "br1",
        "lan" => "la1",
        "las" => "la2",
        "oce" => "oc1",
        "tr" => "tr1",
        "ru" => "ru",
        "me" => "me1",
        "sg" => "sg2",
        "tw" => "tw2",
        "vn" => "vn2",
        "ph" => "ph2",
        "th" => "th2",
        _ => "na1",
    }
}

/// A player's u.gg profile, from their full Riot ID ("Name#TAG").
pub fn ugg_profile_url(region: &str, riot_id: &str) -> Option<String> {
    let (name, tag) = split_riot_id(riot_id)?;
    Some(format!(
        "https://u.gg/lol/profile/{}/{}-{}/overview",
        ugg_platform(region),
        encode(&name.to_lowercase()),
        encode(&tag.to_lowercase())
    ))
}

/// op.gg's multi-search for several players at once. Players without a
/// full Riot ID are left out; `None` if none are left.
pub fn multisearch_url(region: &str, riot_ids: &[&str]) -> Option<String> {
    let ids: Vec<String> = riot_ids
        .iter()
        .filter_map(|r| split_riot_id(r))
        .map(|(n, t)| format!("{n}#{t}"))
        .collect();
    if ids.is_empty() {
        return None;
    }
    Some(format!("https://www.op.gg/multisearch/{}?summoners={}", region_code(region), encode(&ids.join(","))))
}

/// op.gg's role name for a position as the League client or game reports it.
pub fn role(position: &str) -> Option<&'static str> {
    match position.trim().to_ascii_lowercase().as_str() {
        "top" => Some("top"),
        "jungle" => Some("jungle"),
        "middle" | "mid" => Some("mid"),
        "bottom" | "bot" | "adc" => Some("adc"),
        "utility" | "support" => Some("support"),
        _ => None,
    }
}

/// op.gg page for a champion's build, by Data Dragon id ("MonkeyKing").
pub fn build_url(champion: &str, position: &str) -> Option<String> {
    let c = champion.trim().to_ascii_lowercase();
    if c.is_empty() {
        return None;
    }
    Some(match role(position) {
        Some(r) => format!("https://op.gg/lol/champions/{}/build/{r}", encode(&c)),
        None => format!("https://op.gg/lol/champions/{}/build", encode(&c)),
    })
}

/// op.gg page for one champion against another (Data Dragon ids).
pub fn matchup_url(champion: &str, opponent: &str, position: &str) -> Option<String> {
    let (c, o) = (champion.trim().to_ascii_lowercase(), opponent.trim().to_ascii_lowercase());
    if c.is_empty() || o.is_empty() {
        return None;
    }
    let path = match role(position) {
        Some(r) => format!("counters/{r}"),
        None => "counters".into(),
    };
    Some(format!("https://op.gg/lol/champions/{}/{path}?target_champion={}", encode(&c), encode(&o)))
}

/// Role names onetricks.gg uses in its `role` parameter.
fn onetricks_role(position: &str) -> Option<&'static str> {
    role(position).map(|r| if r == "adc" { "bot" } else { r })
}

/// onetricks.gg build page for a champion (Data Dragon id, e.g. "Viktor"),
/// optionally against another champion, in a role:
/// `https://www.onetricks.gg/champions/builds/Viktor?matchup=Jinx&role=bot`.
pub fn onetricks_url(champion: &str, matchup: Option<&str>, position: &str) -> Option<String> {
    let c = champion.trim();
    if c.is_empty() {
        return None;
    }
    let mut params = Vec::new();
    if let Some(m) = matchup.map(str::trim).filter(|m| !m.is_empty()) {
        params.push(format!("matchup={}", encode(m)));
    }
    if let Some(r) = onetricks_role(position) {
        params.push(format!("role={r}"));
    }
    let query = if params.is_empty() { String::new() } else { format!("?{}", params.join("&")) };
    Some(format!("https://www.onetricks.gg/champions/builds/{}{query}", encode(c)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn regions() {
        assert_eq!(region_code("NA"), "na");
        assert_eq!(region_code("EUW1"), "euw");
        assert_eq!(region_code("LA1"), "lan");
        assert_eq!(region_code("oc1"), "oce");
        assert_eq!(region_code(""), "na");
    }

    #[test]
    fn champion_pages() {
        assert_eq!(role("MIDDLE"), Some("mid"));
        assert_eq!(role("utility"), Some("support"));
        assert_eq!(role("BOTTOM"), Some("adc"));
        assert_eq!(role(""), None);
        assert_eq!(build_url("MonkeyKing", "TOP").unwrap(), "https://op.gg/lol/champions/monkeyking/build/top");
        assert_eq!(build_url("Ahri", "").unwrap(), "https://op.gg/lol/champions/ahri/build");
        assert_eq!(matchup_url("Ahri", "Zed", "middle").unwrap(), "https://op.gg/lol/champions/ahri/counters/mid?target_champion=zed");
        assert_eq!(matchup_url("LeeSin", "Kindred", "").unwrap(), "https://op.gg/lol/champions/leesin/counters?target_champion=kindred");
        assert_eq!(matchup_url("", "Zed", "mid"), None);
        assert_eq!(onetricks_url("Viktor", Some("Jinx"), "bottom").unwrap(), "https://www.onetricks.gg/champions/builds/Viktor?matchup=Jinx&role=bot");
        assert_eq!(onetricks_url("Kaisa", None, "").unwrap(), "https://www.onetricks.gg/champions/builds/Kaisa");
        assert_eq!(onetricks_url("Ahri", Some("Zed"), "middle").unwrap(), "https://www.onetricks.gg/champions/builds/Ahri?matchup=Zed&role=mid");
        assert_eq!(onetricks_url("Thresh", Some(""), "utility").unwrap(), "https://www.onetricks.gg/champions/builds/Thresh?role=support");
        assert_eq!(onetricks_url("", Some("Zed"), "top"), None);
        assert!(build_url("Ahri", "").unwrap().starts_with("https://op.gg/"));
    }

    #[test]
    fn urls() {
        assert_eq!(profile_url("NA", "Ice Creamed#Cream").unwrap(), "https://www.op.gg/summoners/na/Ice%20Creamed-Cream");
        assert_eq!(ugg_profile_url("NA", "Ice Creamed#Cream").unwrap(), "https://u.gg/lol/profile/na1/ice%20creamed-cream/overview");
        assert_eq!(ugg_profile_url("EUW1", "Me#EUW").unwrap(), "https://u.gg/lol/profile/euw1/me-euw/overview");
        assert!(ugg_profile_url("NA", "NoTag").is_none());
        assert_eq!(profile_url("KR", "도란#KR1").unwrap(), "https://www.op.gg/summoners/kr/%EB%8F%84%EB%9E%80-KR1");
        assert_eq!(profile_url("NA", "NoTag"), None);
        assert_eq!(profile_url("NA", "#TAG"), None);
        assert_eq!(
            multisearch_url("euw", &["A b#EUW", "nope", "C#1"]).unwrap(),
            "https://www.op.gg/multisearch/euw?summoners=A%20b%23EUW%2CC%231"
        );
        assert_eq!(multisearch_url("na", &["x"]), None);
    }
}
