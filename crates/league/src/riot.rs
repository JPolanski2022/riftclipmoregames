//! Riot's official web API (developer.riotgames.com), with the user's own
//! API key: their account's PUUID from a Riot ID (account-v1) and their past
//! games (match-v5), to fill in matches the League client's history no
//! longer has. Read-only; nothing here talks to the game.

use crate::lcu::{HistoryGame, HistoryPlayer};
use serde_json::Value;

/// The regional host match-v5 uses for a League client region ("NA", "na1",
/// "EUW1", ...). Oceania and South East Asia go to "sea".
pub fn match_routing(client_region: &str) -> &'static str {
    match crate::opgg::region_code(client_region) {
        "na" | "br" | "lan" | "las" => "americas",
        "euw" | "eune" | "tr" | "ru" | "me" => "europe",
        "kr" | "jp" => "asia",
        "oce" | "sg" | "tw" | "vn" | "ph" | "th" => "sea",
        _ => "americas",
    }
}

/// The regional host account-v1 uses (it has no "sea": Asia serves those).
pub fn account_routing(client_region: &str) -> &'static str {
    match match_routing(client_region) {
        "sea" => "asia",
        other => other,
    }
}

/// The platform host league-v4 uses for a client region ("NA" -> "na1").
pub fn platform_routing(client_region: &str) -> &'static str {
    match crate::opgg::region_code(client_region) {
        "na" => "na1", "euw" => "euw1", "eune" => "eun1", "kr" => "kr", "jp" => "jp1", "br" => "br1",
        "lan" => "la1", "las" => "la2", "oce" => "oc1", "tr" => "tr1", "ru" => "ru", "me" => "me1",
        "sg" => "sg2", "tw" => "tw2", "vn" => "vn2", "ph" => "ph2", "th" => "th2",
        _ => "na1",
    }
}

/// One ranked queue's standing from league-v4.
#[derive(Debug, Clone, PartialEq)]
pub struct LeagueEntry {
    /// "RANKED_SOLO_5x5", "RANKED_FLEX_SR", or a newer queue's name.
    pub queue: String,
    pub tier: String,
    pub division: String,
    pub lp: i64,
    pub wins: i64,
    pub losses: i64,
}

/// league-v4 entries, TFT queues left out.
pub fn parse_league_entries(v: &Value) -> Vec<LeagueEntry> {
    v.as_array().into_iter().flatten().filter_map(|e| {
        let queue = e.get("queueType")?.as_str()?.to_string();
        if queue.contains("TFT") {
            return None;
        }
        let s = |k: &str| e.get(k).and_then(Value::as_str).unwrap_or("").to_string();
        let n = |k: &str| e.get(k).and_then(Value::as_i64).unwrap_or(0);
        let tier = s("tier");
        if tier.is_empty() {
            return None;
        }
        let high = matches!(tier.as_str(), "MASTER" | "GRANDMASTER" | "CHALLENGER");
        Some(LeagueEntry { queue, division: if high { String::new() } else { s("rank") }, tier, lp: n("leaguePoints"), wins: n("wins"), losses: n("losses") })
    }).collect()
}

/// Whether text looks like a Riot API key ("RGAPI-" and a UUID).
pub fn looks_like_key(key: &str) -> bool {
    let k = key.trim();
    k.len() == 42 && k.starts_with("RGAPI-") && k[6..].chars().all(|c| c.is_ascii_hexdigit() || c == '-')
}

/// One match-v5 game, as the history games the League client gives, for the
/// player with `puuid`. None when they did not play in it.
pub fn parse_match(v: &Value, puuid: &str) -> Option<HistoryGame> {
    let info = v.get("info")?;
    let int = |o: &Value, k: &str| o.get(k).and_then(Value::as_i64).unwrap_or(0);
    let me = info.get("participants")?.as_array()?.iter().find(|p| p.get("puuid").and_then(Value::as_str) == Some(puuid))?;
    let created_ms = match int(info, "gameStartTimestamp") {
        0 => int(info, "gameCreation"),
        t => t,
    };
    // gameDuration is in seconds since 2021 (milliseconds before, with no end stamp).
    let mut duration = int(info, "gameDuration") as f64;
    if info.get("gameEndTimestamp").is_none() && duration > 100_000.0 {
        duration /= 1000.0;
    }
    (created_ms > 0).then(|| HistoryGame {
        game_id: int(info, "gameId"),
        created: created_ms / 1000,
        duration,
        queue_id: int(info, "queueId"),
        champion_id: int(me, "championId"),
        win: me.get("win").and_then(Value::as_bool),
        kills: int(me, "kills"),
        deaths: int(me, "deaths"),
        assists: int(me, "assists"),
        cs: int(me, "totalMinionsKilled") + int(me, "neutralMinionsKilled"),
        queue: String::new(),
        players: info.get("participants").and_then(Value::as_array).into_iter().flatten().map(|p| {
            let text = |k: &str| p.get(k).and_then(Value::as_str).unwrap_or("").trim().to_string();
            let (name, tag) = (text("riotIdGameName"), text("riotIdTagline"));
            HistoryPlayer {
                riot_id: if name.is_empty() || tag.is_empty() { String::new() } else { format!("{name}#{tag}") },
                champion_id: int(p, "championId"),
                team: if int(p, "teamId") == 200 { "CHAOS" } else { "ORDER" }.to_string(),
                position: text("teamPosition"),
                kills: int(p, "kills"),
                deaths: int(p, "deaths"),
                assists: int(p, "assists"),
                cs: int(p, "totalMinionsKilled") + int(p, "neutralMinionsKilled"),
                is_me: p.get("puuid").and_then(Value::as_str) == Some(puuid),
            }
        }).collect(),
    })
}

#[cfg(feature = "client")]
pub use web::{RiotApi, RiotError};

#[cfg(feature = "client")]
mod web {
    use super::*;
    use std::time::{Duration, Instant};

    #[derive(Debug, thiserror::Error)]
    pub enum RiotError {
        #[error("Riot did not accept the API key. Development keys stop working after 24 hours: get a new one at developer.riotgames.com.")]
        BadKey,
        #[error("Riot has no account {0}.")]
        NoAccount(String),
        #[error("Riot's API answered {0}.")]
        Status(u16),
        /// The request did not get through (connection dropped, timeout).
        #[error("could not reach Riot's API (no internet connection, or Riot did not answer)")]
        Net(String),
    }

    /// Calls with a key, kept under a development key's limits (20 a second,
    /// 100 every two minutes), waiting when Riot says to slow down.
    pub struct RiotApi {
        http: reqwest::blocking::Client,
        key: String,
        last: Option<Instant>,
        /// Told when a request is waited on or tried again, to show it.
        on_wait: Box<dyn FnMut(&str) + Send>,
        /// Games already fetched, by match id (nearby matches share them).
        seen: std::collections::HashMap<String, Option<HistoryGame>>,
        /// Requests in a row Riot did not answer.
        unanswered: u32,
    }

    /// An error with the reasons under it ("error sending request: operation
    /// timed out"), for the log.
    fn chain(e: &dyn std::error::Error) -> String {
        let mut out = e.to_string();
        let mut src = e.source();
        while let Some(s) = src {
            out.push_str(": ");
            out.push_str(&s.to_string());
            src = s.source();
        }
        out
    }

    /// The slowest pace a development key allows over two minutes.
    const GAP: Duration = Duration::from_millis(1250);

    impl RiotApi {
        pub fn new(key: &str) -> Self {
            let http = reqwest::blocking::Client::builder()
                .connect_timeout(Duration::from_secs(10))
                .timeout(Duration::from_secs(20))
                .build()
                .expect("building an HTTP client cannot fail");
            RiotApi { http, key: key.trim().to_string(), last: None, on_wait: Box::new(|_| {}), seen: Default::default(), unanswered: 0 }
        }

        /// Every game fetched so far.
        pub fn fetched(&self) -> impl Iterator<Item = &HistoryGame> {
            self.seen.values().flatten()
        }

        /// Riot has stopped answering: several requests in a row timed out.
        pub fn unreachable(&self) -> bool {
            self.unanswered >= 3
        }

        /// Be told (in plain words) when Riftclip waits for Riot or tries again.
        pub fn on_wait(mut self, f: impl FnMut(&str) + Send + 'static) -> Self {
            self.on_wait = Box::new(f);
            self
        }

        fn get(&mut self, url: &str) -> Result<Value, RiotError> {
            let mut net_error = None;
            for attempt in 0..3u64 {
                if attempt > 0 {
                    (self.on_wait)(&format!("Riot did not answer; trying again ({attempt} of 2) …"));
                }
                if let Some(t) = self.last {
                    let since = t.elapsed();
                    if since < GAP {
                        std::thread::sleep(GAP - since);
                    }
                }
                self.last = Some(Instant::now());
                // The key goes in a header, never in the address (which may be logged).
                let resp = match self.http.get(url).header("X-Riot-Token", &self.key).send() {
                    Ok(r) => r,
                    // A dropped connection or timeout: wait a little longer each time and try again.
                    // A timeout: Riot is not answering for this one, and asking
                    // again only waits as long again.
                    Err(e) if e.is_timeout() => {
                        self.unanswered += 1;
                        return Err(RiotError::Net(chain(&e)));
                    }
                    Err(e) => {
                        net_error = Some(chain(&e));
                        std::thread::sleep(Duration::from_secs(2 + attempt * 3));
                        continue;
                    }
                };
                self.unanswered = 0;
                let status = resp.status().as_u16();
                match status {
                    200 => match resp.json() {
                        Ok(v) => return Ok(v),
                        Err(e) => {
                            // Cut off mid-answer: ask again.
                            net_error = Some(chain(&e));
                            continue;
                        }
                    },
                    401 | 403 => return Err(RiotError::BadKey),
                    404 => return Ok(Value::Null),
                    429 | 500..=599 => {
                        let wait = resp.headers().get("Retry-After").and_then(|v| v.to_str().ok()).and_then(|v| v.parse::<u64>().ok()).unwrap_or(10);
                        (self.on_wait)(&if status == 429 { format!("Riot asked to slow down; waiting {wait} s …") } else { format!("Riot had a problem ({status}); waiting {wait} s …") });
                        std::thread::sleep(Duration::from_secs(wait.clamp(1, 130)));
                    }
                    other => return Err(RiotError::Status(other)),
                }
            }
            Err(match net_error {
                Some(e) => RiotError::Net(e),
                None => RiotError::Status(429),
            })
        }

        /// The PUUID of a Riot ID ("Name#TAG").
        pub fn puuid(&mut self, riot_id: &str, client_region: &str) -> Result<String, RiotError> {
            let (name, tag) = riot_id.rsplit_once('#').ok_or_else(|| RiotError::NoAccount(riot_id.to_string()))?;
            let enc = |s: &str| s.trim().bytes().map(|b| if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") }).collect::<String>();
            let url = format!("https://{}.api.riotgames.com/riot/account/v1/accounts/by-riot-id/{}/{}", account_routing(client_region), enc(name), enc(tag));
            let v = self.get(&url)?;
            v.get("puuid").and_then(Value::as_str).map(str::to_string).ok_or_else(|| RiotError::NoAccount(riot_id.to_string()))
        }

        /// Every ranked queue's standing for a player (league-v4).
        pub fn league_entries(&mut self, puuid: &str, client_region: &str) -> Result<Vec<LeagueEntry>, RiotError> {
            let v = self.get(&format!("https://{}.api.riotgames.com/lol/league/v4/entries/by-puuid/{puuid}", platform_routing(client_region)))?;
            Ok(parse_league_entries(&v))
        }

        /// Queue names from Riot's public list (no key needed), by queue id.
        pub fn public_queue_names(&self) -> std::collections::HashMap<i64, String> {
            let v: Value = self.http.get("https://static.developer.riotgames.com/docs/lol/queues.json").send().and_then(|r| r.json()).unwrap_or(Value::Null);
            v.as_array()
                .into_iter()
                .flatten()
                .filter_map(|q| {
                    let id = q.get("queueId")?.as_i64()?;
                    let d = q.get("description")?.as_str()?.trim();
                    let d = d.strip_suffix(" games").unwrap_or(d).trim();
                    (!d.is_empty()).then(|| (id, d.to_string()))
                })
                .collect()
        }

        /// A page of a player's match ids, newest first (no date filter:
        /// Riot answers these quickly, unlike searches between two times).
        pub fn match_ids(&mut self, puuid: &str, client_region: &str, start: usize, count: usize) -> Result<Vec<String>, RiotError> {
            let host = match_routing(client_region);
            let v = self.get(&format!("https://{host}.api.riotgames.com/lol/match/v5/matches/by-puuid/{puuid}/ids?start={start}&count={count}"))?;
            Ok(v.as_array().into_iter().flatten().filter_map(Value::as_str).map(str::to_string).collect())
        }

        /// One game by match id (fetched once). None when the player is not
        /// in it or Riot has no record of it; a game Riot did not answer for
        /// gives the error once and None after that.
        pub fn game(&mut self, id: &str, puuid: &str, client_region: &str) -> Result<Option<HistoryGame>, RiotError> {
            if let Some(g) = self.seen.get(id) {
                return Ok(g.clone());
            }
            let host = match_routing(client_region);
            match self.get(&format!("https://{host}.api.riotgames.com/lol/match/v5/matches/{id}")) {
                Ok(v) => {
                    let g = parse_match(&v, puuid);
                    self.seen.insert(id.to_string(), g.clone());
                    Ok(g)
                }
                Err(e @ RiotError::Net(_)) => {
                    self.seen.insert(id.to_string(), None);
                    Err(e)
                }
                Err(e) => Err(e),
            }
        }

        /// The games a player started between two times (Unix seconds).
        pub fn games_between(&mut self, puuid: &str, client_region: &str, from: i64, to: i64) -> Result<Vec<HistoryGame>, RiotError> {
            let host = match_routing(client_region);
            let ids = self.get(&format!("https://{host}.api.riotgames.com/lol/match/v5/matches/by-puuid/{puuid}/ids?startTime={from}&endTime={to}&start=0&count=20"))?;
            let mut out = Vec::new();
            for id in ids.as_array().into_iter().flatten().filter_map(Value::as_str) {
                if !self.seen.contains_key(id) {
                    let v = self.get(&format!("https://{host}.api.riotgames.com/lol/match/v5/matches/{id}"))?;
                    self.seen.insert(id.to_string(), parse_match(&v, puuid));
                }
                out.extend(self.seen[id].clone());
            }
            Ok(out)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn routing() {
        assert_eq!(match_routing("NA"), "americas");
        assert_eq!(match_routing("EUW1"), "europe");
        assert_eq!(match_routing("kr"), "asia");
        assert_eq!(match_routing("OC1"), "sea");
        assert_eq!(account_routing("OC1"), "asia");
    }

    #[test]
    fn keys() {
        assert!(looks_like_key("RGAPI-0a1b2c3d-1234-5678-9abc-def012345678"));
        assert!(!looks_like_key("RGAPI-nope"));
        assert!(!looks_like_key(""));
    }

    #[test]
    fn a_match() {
        let v = json!({"info": {"gameId": 5, "gameCreation": 1_700_000_000_000i64, "gameStartTimestamp": 1_700_000_030_000i64, "gameEndTimestamp": 1, "gameDuration": 1805, "queueId": 420,
            "participants": [
                {"puuid": "other", "riotIdGameName": "Duo", "riotIdTagline": "NA1", "teamId": 100, "teamPosition": "UTILITY", "championId": 1, "kills": 0, "deaths": 0, "assists": 0, "totalMinionsKilled": 0, "neutralMinionsKilled": 0, "win": false},
                {"puuid": "me", "teamId": 100, "championId": 103, "kills": 7, "deaths": 2, "assists": 9, "totalMinionsKilled": 180, "neutralMinionsKilled": 12, "win": true}
            ]}});
        let g = parse_match(&v, "me").unwrap();
        assert_eq!((g.created, g.duration, g.queue_id, g.champion_id, g.win, g.kills, g.cs), (1_700_000_030, 1805.0, 420, 103, Some(true), 7, 192));
        assert!(parse_match(&v, "someone else").is_none());
        assert_eq!(g.players.len(), 2);
        assert_eq!((g.players[0].riot_id.as_str(), g.players[0].team.as_str(), g.players[0].is_me), ("Duo#NA1", "ORDER", false));
        assert!(g.players[1].is_me && g.players[1].riot_id.is_empty());
    }
}

#[cfg(test)]
mod league_entry_tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn league_entries_keep_every_lol_queue() {
        let v = json!([
            {"queueType": "RANKED_SOLO_5x5", "tier": "EMERALD", "rank": "II", "leaguePoints": 34, "wins": 40, "losses": 35},
            {"queueType": "RANKED_FLEX_SR", "tier": "MASTER", "rank": "I", "leaguePoints": 12, "wins": 9, "losses": 4},
            {"queueType": "RANKED_TFT", "tier": "GOLD", "rank": "I", "leaguePoints": 0, "wins": 1, "losses": 0},
            {"queueType": "RANKED_TEAM_5x5", "tier": "PLATINUM", "rank": "III", "leaguePoints": 50, "wins": 3, "losses": 2}
        ]);
        let e = parse_league_entries(&v);
        assert_eq!(e.iter().map(|x| x.queue.as_str()).collect::<Vec<_>>(), ["RANKED_SOLO_5x5", "RANKED_FLEX_SR", "RANKED_TEAM_5x5"]);
        assert_eq!(e[1].division, "", "no division at Master and above");
        assert_eq!(platform_routing("NA"), "na1");
    }
}
