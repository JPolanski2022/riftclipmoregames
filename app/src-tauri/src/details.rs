//! Reads each game's items, runes, damage and timeline (for the deaths
//! review) from the League client after the game. The client takes a little
//! while to list a finished game, so after a match it tries again a few
//! times; otherwise it looks shortly after start-up and every 15 minutes.

use crate::AppState;
use engine::runner::db_path;
use library::Library;
use serde::Serialize;
use std::sync::mpsc::{channel, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};

const EVERY: Duration = Duration::from_secs(15 * 60);
/// Waits between tries after a match, while the client hasn't listed it yet.
const RETRIES: [u64; 7] = [15, 30, 45, 60, 120, 240, 480];

#[derive(Debug, Clone, Default, Serialize)]
pub struct DetailsStatus {
    /// Reading from the League client right now.
    pub busy: bool,
    /// Whether the client answered on the last try.
    pub client_open: Option<bool>,
    /// Unix seconds of the next try after a match, while waiting for it.
    pub next_try: Option<i64>,
    pub last_error: String,
}

#[derive(Clone, Copy, PartialEq)]
enum Job {
    Look,
    /// A match just ended: keep trying until the client has it.
    AfterMatch,
    /// Only note my ranks (at champ select, so the coming game's LP change
    /// has a "before" to compare with).
    Ranks,
}

pub struct DetailsWorker {
    tx: Mutex<Sender<Job>>,
    rx: Mutex<Option<Receiver<Job>>>,
    pub status: Arc<Mutex<DetailsStatus>>,
}

impl DetailsWorker {
    pub fn new() -> DetailsWorker {
        let (tx, rx) = channel();
        DetailsWorker { tx: Mutex::new(tx), rx: Mutex::new(Some(rx)), status: Default::default() }
    }

    pub fn look_now(&self) {
        let _ = self.tx.lock().unwrap().send(Job::Look);
    }

    pub fn ranks_now(&self) {
        let _ = self.tx.lock().unwrap().send(Job::Ranks);
    }

    pub fn after_match(&self) {
        let _ = self.tx.lock().unwrap().send(Job::AfterMatch);
    }

    pub fn spawn(&self, app: AppHandle) {
        let Some(rx) = self.rx.lock().unwrap().take() else { return };
        let status = self.status.clone();
        std::thread::spawn(move || {
            let mut wait = Duration::from_secs(20);
            // Tries left for the newest match.
            let mut retry: Option<usize> = None;
            loop {
                let job = match rx.recv_timeout(wait) {
                    Ok(job) => job,
                    Err(RecvTimeoutError::Timeout) => Job::Look,
                    Err(RecvTimeoutError::Disconnected) => return,
                };
                if job == Job::AfterMatch {
                    retry = Some(0);
                }
                let state = app.state::<AppState>();
                if state.status.lock().unwrap().match_id.is_some() {
                    // Never while playing; the match's end sends AfterMatch.
                    wait = EVERY;
                    continue;
                }
                if job == Job::Ranks {
                    // Keeps the current wait schedule (a retry after the last match
                    // carries on with the next look).
                    look_at_ranks(&app);
                    continue;
                }
                let newest_done = run(&app, &status);
                retry = match retry {
                    Some(i) if !newest_done && i < RETRIES.len() => Some(i),
                    _ => None,
                };
                wait = match retry {
                    Some(i) => {
                        retry = Some(i + 1);
                        Duration::from_secs(RETRIES[i])
                    }
                    None => EVERY,
                };
                let next = retry.map(|_| crate::commands::now_unix() + wait.as_secs() as i64);
                status.lock().unwrap().next_try = next;
                let _ = app.emit("details-changed", status.lock().unwrap().clone());
            }
        });
    }
}

/// Compare my ranks now with the last look; returns how many matches got
/// their LP change.
fn record_lp(base_dir: &std::path::Path, lib: &Library, client: &league::client::LcuClient, puuid: &str, now: i64) -> usize {
    // The rank of every ranked queue (Solo/Duo, Flex, Ranked 5s, ...) as the
    // client shows it now, kept in the rank history for Insights.
    if let (Ok(stats), Ok(Some((name, tag)))) = (client.get(&format!("/lol-ranked/v1/ranked-stats/{puuid}")), client.riot_id(puuid)) {
        for queue in league::lcu::ranked_queues(&stats) {
            let r = league::lcu::rank_from_stats(&stats, &queue);
            if r.is_ranked() {
                let _ = lib.add_rank(&library::RankSnapshot { at: now, account: format!("{name}#{tag}"), queue, tier: r.tier, division: r.division, lp: r.lp, wins: r.wins, losses: r.losses });
            }
        }
    }
    let Ok((solo, flex)) = client.ranks(puuid) else { return 0 };
    match library::lp::record(lib, &solo, &flex, now) {
        Ok(ids) if !ids.is_empty() => {
            crate::log(base_dir, &format!("details: LP change recorded for {} match(es)", ids.len()));
            ids.len()
        }
        Ok(_) => 0,
        Err(e) => {
            crate::log(base_dir, &format!("details: LP: {e}"));
            0
        }
    }
}

/// Read every ranked queue's rank from the League client now (Insights >
/// Rank > Refresh). Returns how many queues changed.
pub fn refresh_ranks(base_dir: &std::path::Path) -> Result<usize, String> {
    let lib = Library::open(&db_path(base_dir)).map_err(|e| e.to_string())?;
    let creds = league::process::ProcessWatcher::new().client_credentials().ok_or("Open the League client first: the rank is read from it.")?;
    let client = league::client::LcuClient::new(&creds);
    let puuid = client.my_puuid().map_err(|_| "The League client isn't signed in yet.".to_string())?;
    let stats = client.get(&format!("/lol-ranked/v1/ranked-stats/{puuid}")).map_err(|e| e.to_string())?;
    let (name, tag) = client.riot_id(&puuid).ok().flatten().ok_or("The League client didn't give your Riot ID.")?;
    let now = crate::commands::now_unix();
    let mut changed = 0;
    for queue in league::lcu::ranked_queues(&stats) {
        let r = league::lcu::rank_from_stats(&stats, &queue);
        if r.is_ranked() && lib.add_rank(&library::RankSnapshot { at: now, account: format!("{name}#{tag}"), queue, tier: r.tier, division: r.division, lp: r.lp, wins: r.wins, losses: r.losses }).unwrap_or(false) {
            changed += 1;
        }
    }
    Ok(changed)
}

/// Just the rank look (champ select).
fn look_at_ranks(app: &AppHandle) {
    let state = app.state::<AppState>();
    let Ok(lib) = Library::open(&db_path(&state.base_dir)) else { return };
    let Some(creds) = league::process::ProcessWatcher::new().client_credentials() else { return };
    let client = league::client::LcuClient::new(&creds);
    let Ok(puuid) = client.my_puuid() else { return };
    if record_lp(&state.base_dir, &lib, &client, &puuid, crate::commands::now_unix()) > 0 {
        state.cloud.kick();
    }
}

/// One look. Returns whether the newest match is settled (has its timeline,
/// or the client won't have it).
fn run(app: &AppHandle, status: &Arc<Mutex<DetailsStatus>>) -> bool {
    let state = app.state::<AppState>();
    let base_dir = &state.base_dir;
    let Ok(mut lib) = Library::open(&db_path(base_dir)) else { return true };
    let newest_settled = |lib: &Library| -> bool {
        let Ok(matches) = lib.list_matches() else { return true };
        let Some(m) = matches.into_iter().map(|m| m.row).max_by_key(|m| m.started_at) else { return true };
        let has = lib.timeline_ids().map(|ids| ids.contains(&m.id)).unwrap_or(false);
        has || engine::backfill::details_unavailable(lib, m.id, crate::commands::now_unix()).unwrap_or(true)
    };
    let set = |f: &dyn Fn(&mut DetailsStatus)| {
        let mut s = status.lock().unwrap();
        f(&mut s);
        let _ = app.emit("details-changed", s.clone());
    };
    let Some(champs) = league::ddragon::load(&base_dir.join("ddragon")).map(|d| d.champions) else {
        set(&|s| s.last_error = "Champion names aren't downloaded yet.".into());
        return newest_settled(&lib);
    };
    let Some(creds) = league::process::ProcessWatcher::new().client_credentials() else {
        set(&|s| {
            s.client_open = Some(false);
            s.last_error.clear();
        });
        return newest_settled(&lib);
    };
    let client = league::client::LcuClient::new(&creds);
    let Ok(puuid) = client.my_puuid() else {
        set(&|s| {
            s.client_open = Some(false);
            s.last_error = "The League client didn't answer.".into();
        });
        return newest_settled(&lib);
    };
    set(&|s| {
        s.busy = true;
        s.client_open = Some(true);
        s.last_error.clear();
    });
    let now = crate::commands::now_unix();
    let result = engine::backfill::fill_builds(
        &mut lib,
        |oldest| engine::backfill::fetch_history(&client, &puuid, oldest),
        |id| client.game(id).ok(),
        |id| client.game_timeline(id).ok(),
        &champs,
        now,
    );
    match &result {
        Ok(0) => {}
        Ok(n) => crate::log(base_dir, &format!("details: items, runes and timelines read for {n} matches")),
        Err(e) => crate::log(base_dir, &format!("details: {e}")),
    }
    // LP: compare my ranks now with those after the previous game.
    let lp_recorded = record_lp(base_dir, &lib, &client, &puuid, now);
    set(&|s| {
        s.busy = false;
        if let Err(e) = &result {
            s.last_error = e.to_string();
        }
    });
    if matches!(result, Ok(n) if n > 0) || lp_recorded > 0 {
        // Upload what was filled in.
        state.cloud.kick();
    }
    newest_settled(&lib)
}
