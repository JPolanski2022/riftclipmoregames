//! Valorant through the Riot client's local API (the same one tracker sites
//! use; unofficial and may change). Runs on its own thread and sends signals.
//!
//! - In a match: the local player's presence says `INGAME`.
//! - When it leaves `INGAME`, the newest match in the player's history is
//!   fetched and its kills become the timeline.

use crate::valorant::{find_str, loop_state, map_name, queue_name, Lockfile, MatchDetails};
use crate::{GameKind, Signal};
use base64::Engine;
use serde_json::Value;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::Sender;
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// Sent with every request to Riot's game servers; any valid platform works.
const CLIENT_PLATFORM: &str = "ew0KCSJwbGF0Zm9ybVR5cGUiOiAiUEMiLA0KCSJwbGF0Zm9ybU9TIjogIldpbmRvd3MiLA0KCSJwbGF0Zm9ybU9TVmVyc2lvbiI6ICIxMC4wLjE5MDQyLjEuMjU2LjY0Yml0IiwNCgkicGxhdGZvcm1DaGlwc2V0IjogIlVua25vd24iDQp9";

fn lockfile_path() -> Option<PathBuf> {
    let local = std::env::var_os("LOCALAPPDATA")?;
    Some(PathBuf::from(local).join("Riot Games").join("Riot Client").join("Config").join("lockfile"))
}

fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

struct Tokens {
    access: String,
    entitlements: String,
    puuid: String,
}

struct Local {
    http: reqwest::blocking::Client,
    base: String,
    auth: String,
}

impl Local {
    fn connect() -> Option<Local> {
        let text = std::fs::read_to_string(lockfile_path()?).ok()?;
        let lf = Lockfile::parse(&text)?;
        let http = reqwest::blocking::Client::builder()
            // The local API has a self-signed certificate; only loopback is contacted with this client.
            .danger_accept_invalid_certs(true)
            .no_proxy()
            .timeout(Duration::from_secs(3))
            .build()
            .ok()?;
        let auth = format!("Basic {}", base64::engine::general_purpose::STANDARD.encode(format!("riot:{}", lf.password)));
        Some(Local { http, base: format!("https://127.0.0.1:{}", lf.port), auth })
    }

    fn get(&self, path: &str) -> Option<Value> {
        let r = self.http.get(format!("{}{path}", self.base)).header("Authorization", &self.auth).send().ok()?;
        r.status().is_success().then_some(())?;
        r.json().ok()
    }

    fn tokens(&self) -> Option<Tokens> {
        let v = self.get("/entitlements/v1/token")?;
        Some(Tokens {
            access: v["accessToken"].as_str()?.to_string(),
            entitlements: v["token"].as_str()?.to_string(),
            puuid: v["subject"].as_str()?.to_string(),
        })
    }

    /// My private presence, decoded.
    fn my_presence(&self, puuid: &str) -> Option<Value> {
        let v = self.get("/chat/v4/presences")?;
        let me = v["presences"].as_array()?.iter().find(|p| p["puuid"].as_str() == Some(puuid) && p["product"].as_str() == Some("valorant"))?;
        let raw = base64::engine::general_purpose::STANDARD.decode(me["private"].as_str()?).ok()?;
        serde_json::from_slice(&raw).ok()
    }

    /// The game's shard ("na", "eu", "ap", "kr") and client version, from
    /// how the Riot client launched Valorant.
    fn shard_and_version(&self) -> Option<(String, String)> {
        let v = self.get("/product-session/v1/external-sessions")?;
        let session = v.as_object()?.values().find(|s| s["productId"].as_str() == Some("valorant"))?;
        let args = session["launchConfiguration"]["arguments"].as_array()?;
        let region = args.iter().filter_map(|a| a.as_str()).find_map(|a| a.strip_prefix("-ares-deployment="))?.to_string();
        let shard = match region.as_str() {
            "latam" | "br" => "na".to_string(),
            r => r.to_string(),
        };
        let version = session["version"].as_str().unwrap_or_default().to_string();
        Some((shard, version))
    }
}

struct Remote {
    http: reqwest::blocking::Client,
    shard: String,
    version: String,
}

impl Remote {
    fn get(&self, t: &Tokens, path: &str) -> Option<Value> {
        let url = format!("https://pd.{}.a.pvp.net{path}", self.shard);
        let r = self
            .http
            .get(url)
            .header("Authorization", format!("Bearer {}", t.access))
            .header("X-Riot-Entitlements-JWT", &t.entitlements)
            .header("X-Riot-ClientPlatform", CLIENT_PLATFORM)
            .header("X-Riot-ClientVersion", &self.version)
            .send()
            .ok()?;
        r.status().is_success().then_some(())?;
        r.json().ok()
    }

    fn latest_match_id(&self, t: &Tokens) -> Option<String> {
        let v = self.get(t, &format!("/match-history/v1/history/{}?startIndex=0&endIndex=1", t.puuid))?;
        v["History"].as_array()?.first()?["MatchID"].as_str().map(str::to_string)
    }

    fn details(&self, t: &Tokens, id: &str) -> Option<MatchDetails> {
        let v = self.get(t, &format!("/match-details/v1/matches/{id}"))?;
        serde_json::from_value(v).ok()
    }
}

/// Agent names by character id, from valorant-api.com (public game data).
fn agent_names() -> HashMap<String, String> {
    let fetch = || -> Option<HashMap<String, String>> {
        let v: Value = reqwest::blocking::Client::builder().timeout(Duration::from_secs(5)).build().ok()?
            .get("https://valorant-api.com/v1/agents?isPlayableCharacter=true").send().ok()?.json().ok()?;
        Some(
            v["data"].as_array()?.iter()
                .filter_map(|a| Some((a["uuid"].as_str()?.to_lowercase(), a["displayName"].as_str()?.to_string())))
                .collect(),
        )
    };
    fetch().unwrap_or_default()
}

/// Follow Valorant on a background thread until `tx` is dropped. While
/// `enabled` is false nothing is contacted at all.
pub fn spawn(tx: Sender<Signal>, log: Sender<String>, enabled: Arc<AtomicBool>) {
    std::thread::spawn(move || {
        let mut agents: HashMap<String, String> = HashMap::new();
        let mut in_match: Option<i64> = None; // when the match was seen starting (unix ms)
        loop {
            std::thread::sleep(Duration::from_secs(2));
            if !enabled.load(Ordering::Relaxed) {
                in_match = None;
                continue;
            }
            let Some(local) = Local::connect() else {
                if in_match.take().is_some() && tx.send(Signal::MatchEnd { outcome: None }).is_err() {
                    return;
                }
                continue;
            };
            let Some(tokens) = local.tokens() else { continue };
            let Some(presence) = local.my_presence(&tokens.puuid) else { continue };
            let state = loop_state(&presence).unwrap_or_default();
            match (in_match, state.as_str()) {
                (None, "INGAME") => {
                    in_match = Some(now_ms());
                    let map = find_str(&presence, "matchMap").unwrap_or_default();
                    let queue = find_str(&presence, "queueId").unwrap_or_default();
                    let title = if map.is_empty() { "Valorant".to_string() } else { map_name(&map) };
                    if tx.send(Signal::MatchStart { game: GameKind::Valorant, title, mode: queue_name(&queue) }).is_err() {
                        return;
                    }
                }
                (Some(started), s) if s != "INGAME" => {
                    in_match = None;
                    if agents.is_empty() {
                        agents = agent_names();
                    }
                    let signals = fetch_result(&local, &tokens, started, &agents, &log);
                    for s in signals {
                        if tx.send(s).is_err() {
                            return;
                        }
                    }
                }
                _ => {}
            }
        }
    });
}

/// The finished match's timeline, waiting up to a minute for it to appear
/// in the match history. Always ends with `MatchEnd`.
fn fetch_result(local: &Local, tokens: &Tokens, started_ms: i64, agents: &HashMap<String, String>, log: &Sender<String>) -> Vec<Signal> {
    let ended = vec![Signal::MatchEnd { outcome: None }];
    let Some((shard, mut version)) = local.shard_and_version() else {
        let _ = log.send("Valorant: could not tell the region, so the match has no timeline".into());
        return ended;
    };
    let Ok(http) = reqwest::blocking::Client::builder().timeout(Duration::from_secs(8)).build() else { return ended };
    if version.is_empty() {
        version = http.get("https://valorant-api.com/v1/version").send().ok()
            .and_then(|r| r.json::<Value>().ok())
            .and_then(|v| v["data"]["riotClientVersion"].as_str().map(str::to_string))
            .unwrap_or_default();
    }
    let remote = Remote { http, shard, version };
    let deadline = Instant::now() + Duration::from_secs(60);
    while Instant::now() < deadline {
        if let Some(d) = remote.latest_match_id(tokens).and_then(|id| remote.details(tokens, &id)) {
            // The newest match must be this one: started within a few minutes
            // before Riftclip saw it start (loading takes a while).
            let start = d.match_info.game_start_millis;
            if start > started_ms - 10 * 60_000 && start < started_ms + 2 * 60_000 {
                return d.signals(&tokens.puuid, &|id| agents.get(&id.to_lowercase()).cloned().unwrap_or_default());
            }
        }
        std::thread::sleep(Duration::from_secs(5));
    }
    let _ = log.send("Valorant: the match did not show up in your match history within a minute, so it has no timeline".into());
    ended
}
