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
    fn urls() {
        assert_eq!(profile_url("NA", "Ice Creamed#Cream").unwrap(), "https://www.op.gg/summoners/na/Ice%20Creamed-Cream");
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
