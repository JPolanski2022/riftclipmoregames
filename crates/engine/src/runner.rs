//! The polling loop shared by the command-line runner and the tray app:
//! watches for the game, drives the engine, fetches ranks from the League
//! client, feeds the overlay, and finishes match files in the background.

use crate::overlay::{OverlayState, Phase};
use crate::post::{PostJob, PostReport};
use crate::replay::{self, RespawnWatch};
use crate::session::{Engine, Notice, RecorderBackend, Status};
use league::client::{LcuClient, LiveClient};
use league::ddragon::StaticData;
use league::process::ProcessWatcher;
use league::ranks::{self, ClientPlayer};
use league::{gold_report, EventType, Involvement};
use library::{Ffmpeg, Library};
use std::path::{Path, PathBuf};
use std::sync::mpsc::{channel, Receiver, RecvTimeoutError, Sender};
use std::thread::JoinHandle;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// Requests from the user interface.
#[derive(Debug, Clone, PartialEq)]
pub enum Command {
    /// Add a manual marker to the current match.
    Mark,
    /// Settings were changed in the database.
    ReloadSettings,
    /// The show-ranks key went down (`true`) or up (`false`).
    HoldRanks(bool),
    /// The rank panel's close button: hide it until the ranks key is pressed again.
    CloseRanks,
    ToggleGold,
    /// Read Insights Capture's library now (e.g. after restoring from the Trash).
    SyncInsights,
    /// Open or close the in-game page.
    TogglePage,
    /// Finish any match in progress and return from `run`.
    Quit,
}

/// What the runner reports back.
#[derive(Debug)]
pub enum Update {
    Phase(Phase),
    /// Forward to the overlay process, if one is running.
    Overlay(proto::Message),
    MatchStarted { match_id: i64, champion: String, recording: bool },
    RecordingFailed(String),
    Event { rec_time: f64, detail: String, involvement: Involvement },
    /// Result of a `Mark` command: the recording time, or `None` outside a match.
    Marked(Option<f64>),
    /// A match ended and its files are being finished.
    PostStarted { duration: f64 },
    PostFinished(Result<PostReport, String>),
    /// An instant replay of my death is ready to show.
    Replay { path: PathBuf, length: f64 },
    /// I am alive again; a replay still showing should close.
    Respawned,
    /// A match of another game (CS2, Valorant, ...) began (`Some(game name)`)
    /// or its recording ended (`None`). League matches use `Phase` instead.
    OtherGame(Option<String>),
    /// Champ select started, changed (`Some`) or ended (`None`).
    ChampSelect(Option<crate::champselect::ChampSelectView>),
    /// Insights Capture's library was read: `added` new matches or clips,
    /// whose videos are in `folders` (let the library window play them).
    InsightsSynced { added: usize, folders: Vec<PathBuf> },
    /// Matches were filled in (e.g. from League's match history): reload the list.
    LibraryChanged,
    Info(String),
    Error(String),
}

enum Internal {
    Static(Box<StaticData>),
    Par(Box<league::par::ParTable>),
    Client { players: Vec<ClientPlayer>, my_puuid: String, queue: String, region: String },
    Post(Result<PostReport, String>),
    /// A match whose after-match work was interrupted, finished at start.
    Resumed(Result<PostReport, String>),
    Info(String),
    Replay(Result<(PathBuf, f64), String>),
    ChampSelect(Option<crate::champselect::ChampSelectView>),
    Insights(Result<crate::insights::Report, String>),
    /// League matches filled in from the match history: (filled, still missing).
    History(Result<(usize, usize), String>),
}

/// How often League's match history is checked for matches missing their
/// champion or K/D/A (while the League client is open).
const HISTORY_EVERY: Duration = Duration::from_secs(30 * 60);

/// Fill in League matches from the client's match history, on a thread.
fn fill_from_history(db: PathBuf, champs: league::ddragon::ChampionNames, tx: Sender<Internal>) {
    std::thread::spawn(move || {
        let result = (|| {
            let mut lib = Library::open(&db).map_err(|e| e.to_string())?;
            let mut missing = crate::backfill::needing_history(&lib).map_err(|e| e.to_string())?;
            missing.extend(crate::backfill::needing_queue(&lib).map_err(|e| e.to_string())?);
            let Some(oldest) = missing.iter().map(|m| m.started_at).min() else { return Ok((0, 0)) };
            let creds = ProcessWatcher::new().client_credentials().ok_or("the League client is not open")?;
            let client = LcuClient::new(&creds);
            let puuid = client.my_puuid().map_err(|e| e.to_string())?;
            let history = crate::backfill::fetch_history(&client, &puuid, oldest);
            let filled = crate::backfill::fill_from_history(&mut lib, &history, &champs).map_err(|e| e.to_string())?;
            let left = crate::backfill::needing_history(&lib).map_err(|e| e.to_string())?.len()
                + crate::backfill::needing_queue(&lib).map_err(|e| e.to_string())?.len();
            Ok((filled, left))
        })();
        let _ = tx.send(Internal::History(result));
    });
}

/// How often Insights Capture's library is read for new videos.
const INSIGHTS_EVERY: Duration = Duration::from_secs(60);

pub struct Runner {
    engine: Engine,
    base_dir: PathBuf,
    db_path: PathBuf,
    ffmpeg: Ffmpeg,
}

fn now_unix() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

/// `Videos\Riftclip` in the user's profile.
pub fn default_dir() -> PathBuf {
    let home = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")).map(PathBuf::from);
    home.unwrap_or_else(|| PathBuf::from(".")).join("Videos").join("Riftclip")
}

pub fn db_path(base_dir: &Path) -> PathBuf {
    base_dir.join("riftclip.db")
}

/// Ask the League client who is in the game. Retries for a while because the
/// client fills the session in shortly after the game launches.
fn fetch_client_info(tx: Sender<Internal>) {
    std::thread::spawn(move || {
        let mut watcher = ProcessWatcher::new();
        for _ in 0..20 {
            if let Some(creds) = watcher.client_credentials() {
                let client = LcuClient::new(&creds);
                if let Ok((session, players)) = client.game_players() {
                    if !players.is_empty() {
                        // The standard name for queues it knows ("Ranked Flex"), so
                        // games match those read back from the match history; else
                        // the client's own description.
                        let known = league::lcu::queue_name(session.queue_id);
                        let queue = if (known != "Other" && known != "Custom") || session.queue_description.is_empty() {
                            known.to_string()
                        } else {
                            session.queue_description
                        };
                        let my_puuid = client.my_puuid().unwrap_or_default();
                        let region = client.region().unwrap_or_default();
                        let _ = tx.send(Internal::Client { players, my_puuid, queue, region });
                        return;
                    }
                }
            }
            if watcher.game_pid().is_none() {
                return; // game closed while we were waiting
            }
            std::thread::sleep(Duration::from_secs(3));
        }
    });
}

/// Keep my rank in each ranked queue whenever it changes (checked every
/// minute while the League client is open), for LP over time.
fn watch_my_rank(db: PathBuf, stop: std::sync::Arc<std::sync::atomic::AtomicBool>) {
    std::thread::spawn(move || {
        let mut watcher = ProcessWatcher::new();
        let mut me: Option<(String, String)> = None; // (puuid, Riot ID)
        while !stop.load(std::sync::atomic::Ordering::Relaxed) {
            let _ = (|| -> Option<()> {
                let creds = watcher.client_credentials()?;
                let client = LcuClient::new(&creds);
                // Asked each time: another account may have signed in.
                let puuid = client.my_puuid().ok()?;
                if me.as_ref().map(|(p, _)| p) != Some(&puuid) {
                    let (name, tag) = client.riot_id(&puuid).ok()??;
                    me = Some((puuid, format!("{name}#{tag}")));
                }
                let (puuid, account) = me.clone()?;
                let stats = client.get(&format!("/lol-ranked/v1/ranked-stats/{puuid}")).ok()?;
                let lib = Library::open(&db).ok()?;
                let at = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0);
                // Every ranked queue (Solo/Duo, Flex, Ranked 5s, ...).
                for queue in league::lcu::ranked_queues(&stats) {
                    let r = league::lcu::rank_from_stats(&stats, &queue);
                    if r.is_ranked() {
                        let _ = lib.add_rank(&library::RankSnapshot { at, account: account.clone(), queue, tier: r.tier, division: r.division, lp: r.lp, wins: r.wins, losses: r.losses });
                    }
                }
                Some(())
            })();
            for _ in 0..60 {
                if stop.load(std::sync::atomic::Ordering::Relaxed) {
                    return;
                }
                std::thread::sleep(Duration::from_secs(1));
            }
        }
    });
}

/// Follow champ select: every 1.5 s while in one (every 3 s otherwise),
/// read the session, look up names and ranks the client reveals (once per
/// player), and report the view when it changes.
fn watch_champ_select(tx: Sender<Internal>, cache: PathBuf, stop: std::sync::Arc<std::sync::atomic::AtomicBool>) {
    use crate::champselect::{build_view, KnownNames};
    use std::collections::HashMap;
    std::thread::spawn(move || {
        let mut watcher = ProcessWatcher::new();
        let mut champs: Option<league::ddragon::ChampionNames> = None;
        let mut ranks: HashMap<String, league::lcu::Rank> = HashMap::new();
        let mut names = KnownNames::new();
        let mut region = String::new();
        let mut last: Option<crate::champselect::ChampSelectView> = None;
        let mut active = false;
        while !stop.load(std::sync::atomic::Ordering::Relaxed) {
            let in_select = (|| {
                let creds = watcher.client_credentials()?;
                let client = LcuClient::new(&creds);
                if client.gameflow_phase().ok()?.as_str() != "ChampSelect" {
                    return None;
                }
                let cs = client.champ_select().ok()?;
                if champs.is_none() {
                    champs = league::ddragon::load(&cache).map(|d| d.champions);
                }
                if region.is_empty() {
                    region = client.region().unwrap_or_default();
                }
                for seat in cs.my_team.iter().chain(cs.their_team.iter()) {
                    if seat.hidden || seat.puuid.is_empty() {
                        continue;
                    }
                    if !ranks.contains_key(&seat.puuid) {
                        if let Ok(rank) = client.solo_rank(&seat.puuid) {
                            ranks.insert(seat.puuid.clone(), rank);
                        }
                    }
                    if seat.game_name.is_empty() && !names.contains_key(&seat.puuid) {
                        if let Ok(Some(id)) = client.riot_id(&seat.puuid) {
                            names.insert(seat.puuid.clone(), id);
                        }
                    }
                }
                Some(build_view(&cs, champs.as_ref().unwrap_or(&Default::default()), &ranks, &names, &region))
            })();
            match in_select {
                Some(view) => {
                    active = true;
                    if last.as_ref() != Some(&view) {
                        last = Some(view.clone());
                        if tx.send(Internal::ChampSelect(Some(view))).is_err() {
                            return;
                        }
                    }
                }
                None if active => {
                    active = false;
                    last = None;
                    ranks.clear();
                    names.clear();
                    if tx.send(Internal::ChampSelect(None)).is_err() {
                        return;
                    }
                }
                None => {}
            }
            std::thread::sleep(Duration::from_millis(if active { 1500 } else { 3000 }));
        }
    });
}

impl Runner {
    pub fn new(base_dir: PathBuf, backend: Box<dyn RecorderBackend>) -> Result<Self, String> {
        std::fs::create_dir_all(&base_dir).map_err(|e| format!("cannot create {}: {e}", base_dir.display()))?;
        let db_path = db_path(&base_dir);
        let lib = Library::open(&db_path).map_err(|e| format!("cannot open {}: {e}", db_path.display()))?;
        let engine = Engine::new(lib, backend, base_dir.clone()).map_err(|e| format!("cannot load settings: {e}"))?;
        let ffmpeg = Ffmpeg::locate(engine.settings().ffmpeg_path.as_deref());
        Ok(Runner { engine, base_dir, db_path, ffmpeg })
    }

    pub fn base_dir(&self) -> &Path {
        &self.base_dir
    }

    pub fn ffmpeg_available(&self) -> bool {
        self.ffmpeg.is_available()
    }

    /// Cut a replay of a death at `death` seconds into the recording, in the
    /// background, as soon as that stretch is on disk.
    fn replay(&self, recording: PathBuf, now: f64, death: f64, n: u32, tx: &Sender<Internal>) {
        let settings = &self.engine.settings().replay;
        let plan = replay::plan(death, settings.length_secs);
        let out = replay::replay_path(&self.base_dir, n);
        let (ffmpeg, tx) = (self.ffmpeg.clone(), tx.clone());
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_secs_f64((plan.ready_at - now).max(0.0)));
            let result = replay::cut(&ffmpeg, &recording, &plan, &out).map(|()| (out, plan.end - plan.start));
            let _ = tx.send(Internal::Replay(result));
        });
    }

    fn post(&self, job: PostJob, tx: &Sender<Internal>) -> JoinHandle<()> {
        let (db, ffmpeg, tx) = (self.db_path.clone(), self.ffmpeg.clone(), tx.clone());
        std::thread::spawn(move || {
            let result = Library::open(&db).and_then(|mut lib| job.run(&mut lib, &ffmpeg)).map_err(|e| e.to_string());
            let _ = tx.send(Internal::Post(result));
        })
    }

    /// Run until `Quit` arrives or the command channel closes.
    pub fn run(mut self, commands: &Receiver<Command>, on_update: &mut dyn FnMut(Update)) {
        let (tx, internal) = channel::<Internal>();
        let started = Instant::now();
        let now = || started.elapsed().as_secs_f64();

        let mut watcher = ProcessWatcher::new();
        let live_client = LiveClient::new();
        let mut live_poller = league::livepoll::LivePoller::new();
        let mut overlay = OverlayState::new(self.engine.settings().overlay.clone());
        let mut statics = StaticData::default();
        let mut par_table: Option<league::par::ParTable> = None;
        let mut client_players: Vec<ClientPlayer> = Vec::new();
        let mut my_puuid = String::new();
        let mut queue = String::new();
        let mut region = String::new();
        let mut client_requested = false;
        let mut match_over = false; // match finished but the game is still open
        let mut game_running = false;
        let mut jobs: Vec<JoinHandle<()>> = Vec::new();
        let mut pending_posts = 0usize;
        let mut last_poll = Instant::now() - Duration::from_secs(10);
        let mut last_process_check = Instant::now() - Duration::from_secs(10);
        let mut respawn = RespawnWatch::default();
        let mut replays = 0u32;
        // Whether a replay was already started for the current death (a death
        // is seen both as a kill event and as the game's "dead" flag).
        let mut replay_started = false;
        let mut live_error: Option<String> = None;
        replay::clean(&self.base_dir, None);

        // ---- games added in Settings are recorded while they run
        let mut other_watcher = games::watch::Watcher::new();
        let mut other_running: Option<games::watch::Running> = None;
        let mut insights_at: Option<Instant> = None; // last read of Insights' library
        let mut insights_busy = false;
        let mut insights_error: Option<String> = None;
        let mut trash_checked: Option<Instant> = None;
        let mut history_at: Option<Instant> = None; // last look at League's match history
        let mut history_busy = false;
        let mut history_missing: Option<usize> = None; // matches still missing after it
        // Earlier versions recorded CS2 with a config file in its folder: remove it.
        for f in games::cleanup::remove_cs2_setup(&self.base_dir) {
            on_update(Update::Info(format!("removed the old CS2 game events file {}", f.display())));
        }

        // Finish matches whose after-match work was interrupted (the app was
        // closed while it ran), then replace small pictures from older
        // versions. Listed now, before any new match can start.
        {
            let unfinished = self.engine.library().unfinished_matches().unwrap_or_default();
            if !unfinished.is_empty() {
                on_update(Update::Info(format!("finishing {} match(es) that were interrupted", unfinished.len())));
            }
            let (db, ffmpeg, tx) = (self.db_path.clone(), self.ffmpeg.clone(), tx.clone());
            let (base, rules) = (self.engine.video_dir(), self.engine.settings().auto_clips.clone());
            std::thread::spawn(move || {
                let Ok(mut lib) = Library::open(&db) else { return };
                for id in unfinished {
                    let result = crate::post::resume(&mut lib, &ffmpeg, id, &base, &rules, now_unix()).map_err(|e| e.to_string());
                    let _ = tx.send(Internal::Resumed(result));
                }
                match crate::merge::merge_split_matches(&mut lib, &ffmpeg) {
                    Ok(r) => {
                        if r.merged > 0 {
                            let _ = tx.send(Internal::Info(format!("joined {} match(es) that a game crash had split in two", r.merged)));
                        }
                        for why in r.skipped {
                            let _ = tx.send(Internal::Info(why));
                        }
                    }
                    Err(e) => {
                        let _ = tx.send(Internal::Info(format!("could not join split matches: {e}")));
                    }
                }
                // Use the current policy in case it changed during a long recovery.
                if let Ok(settings) = lib.settings() {
                    match crate::manage::apply_retention(&lib, &settings.retention_policy(), now_unix(), None) {
                        Ok(0) => {}
                        Ok(n) => { let _ = tx.send(Internal::Info(format!("deleted {n} old full recordings after recovery"))); }
                        Err(e) => { let _ = tx.send(Internal::Info(format!("could not delete old recordings: {e}"))); }
                    }
                }
                let _ = crate::post::upgrade_posters(&mut lib, &ffmpeg);
            });
        }

        // Champ select, followed on its own thread while the League client is open.
        let stop_watchers = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        watch_champ_select(tx.clone(), self.base_dir.join("ddragon"), stop_watchers.clone());
        watch_my_rank(self.db_path.clone(), stop_watchers.clone());

        // Champion names and item prices; the app works without them.
        {
            let (tx, cache, par_dir) = (tx.clone(), self.base_dir.join("ddragon"), self.base_dir.join("par"));
            std::thread::spawn(move || {
                if let Some(data) = league::ddragon::load(&cache) {
                    let _ = tx.send(Internal::Static(Box::new(data)));
                }
                // Par (Summoner Select), cached a day; optional.
                if let Some(par) = league::par::load(&par_dir) {
                    let _ = tx.send(Internal::Par(Box::new(par)));
                }
            });
        }

        macro_rules! overlay_out {
            ($msgs:expr) => {
                for m in $msgs {
                    on_update(Update::Overlay(m));
                }
            };
        }

        'main: loop {
            // ---- commands (also paces the loop: wakes at least every 200 ms)
            match commands.recv_timeout(Duration::from_millis(200)) {
                Ok(Command::Quit) | Err(RecvTimeoutError::Disconnected) => break 'main,
                Ok(Command::Mark) => on_update(Update::Marked(self.engine.mark())),
                Ok(Command::HoldRanks(held)) => overlay_out!(overlay.hold_ranks(held, now())),
                Ok(Command::CloseRanks) => overlay_out!(overlay.close_ranks(now())),
                Ok(Command::ToggleGold) => overlay_out!(overlay.toggle_gold(now())),
                Ok(Command::SyncInsights) => insights_at = None,
                Ok(Command::TogglePage) => overlay_out!(overlay.toggle_page()),
                Ok(Command::ReloadSettings) => {
                    if let Err(e) = self.engine.reload_settings() {
                        on_update(Update::Error(format!("could not reload settings: {e}")));
                    }
                    self.ffmpeg = Ffmpeg::locate(self.engine.settings().ffmpeg_path.as_deref());
                    overlay_out!(overlay.set_config(self.engine.settings().overlay.clone(), now()));
                }
                Err(RecvTimeoutError::Timeout) => {}
            }

            // ---- results from background threads
            while let Ok(msg) = internal.try_recv() {
                match msg {
                    Internal::Par(p) => par_table = Some(*p),
                    Internal::Static(data) => {
                        on_update(Update::Info(format!("Loaded game data for patch {}", data.version)));
                        statics = *data;
                    }
                    // About a game that is being ignored (it can arrive late).
                    Internal::Client { .. } if self.engine.ignoring() => {}
                    Internal::Client { players, my_puuid: me, queue: q, region: r } => {
                        client_players = players;
                        my_puuid = me;
                        queue = q;
                        region = r;
                        let rows = ranks::join(&client_players, self.engine.live(), &statics.champions, &my_puuid);
                        overlay_out!(overlay.set_ranks(&rows, &region, now()));
                        if let Err(e) = self.engine.set_client_info(rows, queue.clone(), region.clone()) {
                            on_update(Update::Error(format!("could not store ranks: {e}")));
                        }
                    }
                    Internal::Post(result) => {
                        pending_posts = pending_posts.saturating_sub(1);
                        on_update(Update::PostFinished(result));
                    }
                    Internal::Resumed(result) => on_update(Update::PostFinished(result)),
                    Internal::Info(text) => on_update(Update::Info(text)),
                    Internal::Replay(Ok((path, length))) => {
                        // A replay that finishes cutting after the match ended is dropped.
                        if overlay.phase() == Phase::InGame || self.engine.other_active() {
                            on_update(Update::Replay { path, length });
                        }
                    }
                    Internal::Replay(Err(e)) => on_update(Update::Error(format!("instant replay failed: {e}"))),
                    Internal::ChampSelect(view) => on_update(Update::ChampSelect(view)),
                    Internal::History(result) => {
                        history_busy = false;
                        match result {
                            Ok((filled, left)) => {
                                if filled > 0 {
                                    on_update(Update::Info(format!("filled in {filled} League match(es) from your match history; {left} still have no K/D/A")));
                                    on_update(Update::LibraryChanged);
                                }
                                history_missing = Some(left);
                            }
                            // Usually the client is just not open; tried again in a while.
                            Err(e) if e.contains("not open") => {}
                            Err(e) => on_update(Update::Info(format!("match history not read: {e}"))),
                        }
                    }
                    Internal::Insights(result) => {
                        insights_busy = false;
                        match result {
                            Ok(r) => {
                                insights_error = None;
                                if r.matches + r.clips > 0 {
                                    on_update(Update::Info(format!("added {} match(es) and {} clip(s) from Insights Capture", r.matches, r.clips)));
                                }
                                // New League matches from Insights: look them up in the match history soon.
                                if r.matches > 0 {
                                    history_missing = None;
                                }
                                on_update(Update::InsightsSynced { added: r.matches + r.clips, folders: r.folders });
                            }
                            Err(e) => {
                                if insights_error.as_deref() != Some(e.as_str()) {
                                    on_update(Update::Error(e.clone()));
                                }
                                insights_error = Some(e);
                            }
                        }
                    }
                }
            }

            // ---- game polling: twice a second in a match (so a death is
            // noticed quickly), once a second otherwise
            let interval = if overlay.phase() == Phase::InGame { 500 } else { 1000 };
            if last_poll.elapsed() >= Duration::from_millis(interval) {
                last_poll = Instant::now();
                // Listing processes is the expensive part; every two seconds is enough.
                if last_process_check.elapsed() >= Duration::from_secs(2) {
                    last_process_check = Instant::now();
                    game_running = watcher.game_pid().is_some();
                    let custom: Vec<games::CustomGame> = self
                        .engine
                        .settings()
                        .custom_games
                        .iter()
                        .filter(|g| g.enabled && !g.process.is_empty())
                        .map(|g| games::CustomGame { name: g.name.clone(), process: g.process.clone() })
                        .collect();
                    // With Insights Capture as the recorder, Riftclip records only League.
                    let insights_on = self.engine.settings().insights.enabled;
                    other_running = if game_running || insights_on { None } else { other_watcher.running(&custom) };
                }
                if !game_running {
                    match_over = false;
                    live_poller.reset();
                }

                let data = if game_running && !match_over {
                    // Only what changed since the last poll: a full read every
                    // time grows with the game and costs it frames.
                    let fetched = live_poller.poll(now(), &mut |path| live_client.get_text(path).map_err(|e| e.to_string())).map_err(|e| {
                        match e.raw {
                            // Keep the response that could not be read, for diagnosis.
                            Some(text) => {
                                let _ = std::fs::write(self.base_dir.join("allgamedata-error.json"), &text);
                                format!("{}; saved it to allgamedata-error.json", e.message)
                            }
                            None => e.message,
                        }
                    });
                    match fetched {
                        Ok(d) => {
                            if live_error.take().is_some() && overlay.phase() == Phase::InGame {
                                on_update(Update::Info("game data is coming through again".into()));
                            }
                            Some(d)
                        }
                        Err(text) => {
                            // The API is expected to fail on the loading screen; in a
                            // match a failure means events and deaths are missed.
                            if overlay.phase() == Phase::InGame && live_error.as_deref() != Some(text.as_str()) {
                                on_update(Update::Error(format!("could not read game data: {text}")));
                            }
                            live_error = Some(text);
                            None
                        }
                    }
                } else {
                    None
                };
                let mut started_now = false;
                let mut notices = self.engine.tick(game_running, data.as_ref(), now_unix());
                let other_was_active = self.engine.other_active();
                let now_ms = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0);
                let running = other_running.as_ref().map(|r| crate::RunningGame { game: r.game, name: &r.name, process: &r.process, signals: r.game.has_match_signals() });
                notices.extend(self.engine.tick_other(running, Vec::new(), now_unix(), now_ms));
                let other_now = self.engine.other_game();
                if other_now.is_none() && other_was_active {
                    replay_started = false;
                    replay::clean(&self.base_dir, None);
                    on_update(Update::OtherGame(None));
                }
                for notice in notices {
                    match notice {
                        Notice::MatchStarted { match_id, champion, recording } => {
                            if let Some(name) = self.engine.other_game_name() {
                                replay_started = false;
                                on_update(Update::OtherGame(Some(name.to_string())));
                            } else {
                                started_now = true;
                            }
                            on_update(Update::MatchStarted { match_id, champion, recording });
                        }
                        Notice::RecordingFailed(e) => on_update(Update::RecordingFailed(e)),
                        Notice::Event { rec_time, event } => {
                            let my_death = event.ty == EventType::ChampionKill && event.involvement == Involvement::Victim;
                            if my_death {
                                on_update(Update::Info(format!("death event seen at {rec_time:.1} s")));
                            }
                            if my_death && !replay_started && self.engine.settings().replay.enabled {
                                if let Some((recording, now)) = self.engine.recording_file() {
                                    replay_started = true;
                                    replays += 1;
                                    // The file starts at the recording offset when a game was rejoined.
                                    self.replay(recording, now, rec_time - self.engine.recording_offset(), replays, &tx);
                                }
                            }
                            on_update(Update::Event { rec_time, detail: event.detail, involvement: event.involvement })
                        }
                        Notice::MatchFinished(job) => {
                            match_over = game_running;
                            on_update(Update::PostStarted { duration: job.duration });
                            pending_posts += 1;
                            jobs.push(self.post(job, &tx));
                        }
                        Notice::Error(e) => on_update(Update::Error(e)),
                    }
                }

                // ---- the Trash: delete for good what has been there long enough
                if trash_checked.is_none_or(|t| t.elapsed() >= Duration::from_secs(3600)) {
                    trash_checked = Some(Instant::now());
                    let days = self.engine.settings().trash_days;
                    if days > 0 {
                        let n = crate::trash::purge_expired(self.engine.library(), days, now_unix());
                        if n > 0 {
                            on_update(Update::Info(format!("deleted {n} item(s) for good from the Trash (older than {days} days)")));
                        }
                    }
                }

                // ---- League's match history: champions and K/D/A for matches
                // missing them, while the client is open and no game runs
                if !history_busy
                    && !game_running
                    && self.engine.status() == Status::Idle
                    && !statics.champions.is_empty()
                    && history_at.is_none_or(|t| t.elapsed() >= HISTORY_EVERY || (history_missing.is_none() && t.elapsed() >= Duration::from_secs(120)))
                {
                    history_at = Some(Instant::now());
                    let lib = self.engine.library();
                    let wanted = crate::backfill::needing_history(lib).map(|v| v.len()).unwrap_or(0)
                        + crate::backfill::needing_queue(lib).map(|v| v.len()).unwrap_or(0);
                    // The same matches as last time are not in the history: no need to look again.
                    if wanted > 0 && history_missing != Some(wanted) {
                        history_busy = true;
                        fill_from_history(self.db_path.clone(), statics.champions.clone(), tx.clone());
                    }
                }

                // ---- Insights Capture's library, read between matches
                let insights = self.engine.settings().insights.clone();
                if insights.enabled
                    && !insights_busy
                    && self.engine.status() == Status::Idle
                    && insights_at.is_none_or(|t| t.elapsed() >= INSIGHTS_EVERY)
                {
                    insights_at = Some(Instant::now());
                    insights_busy = true;
                    let (db, ffmpeg, tx, base) = (self.db_path.clone(), self.ffmpeg.clone(), tx.clone(), self.base_dir.clone());
                    std::thread::spawn(move || {
                        let result = (|| {
                            let source = insights.db_path.clone().or_else(library::insights::default_db).ok_or("Insights Capture's library was not found")?;
                            if !source.is_file() {
                                return Err(format!("Insights Capture's library was not found at {}", source.display()));
                            }
                            let mut lib = Library::open(&db).map_err(|e| e.to_string())?;
                            let report = crate::insights::sync(&mut lib, &source, &insights.valorant_names)?;
                            crate::insights::make_posters(&lib, &ffmpeg, &base, &report.need_posters);
                            crate::insights::make_clip_pictures(&lib, &ffmpeg, &base);
                            Ok(report)
                        })();
                        let _ = tx.send(Internal::Insights(result));
                    });
                }
                if !insights.enabled {
                    insights_at = None;
                }

                // ---- phase
                let phase = match (game_running, self.engine.status()) {
                    (_, Status::InGame { .. }) if !self.engine.other_active() => Phase::InGame,
                    (true, Status::Idle) if !match_over && !self.engine.ignoring() => Phase::Loading,
                    _ => Phase::Idle,
                };
                if phase != overlay.phase() {
                    on_update(Update::Phase(phase));
                    overlay_out!(overlay.set_phase(phase, now()));
                    if phase == Phase::Idle {
                        client_players.clear();
                        client_requested = false;
                        respawn = RespawnWatch::default();
                        replay_started = false;
                        replay::clean(&self.base_dir, None);
                    } else if !client_requested {
                        client_requested = true;
                        fetch_client_info(tx.clone());
                    }
                }

                // ---- overlay data
                if started_now && !client_players.is_empty() {
                    // Now that the game reports champions and positions, rebuild the table.
                    let rows = ranks::join(&client_players, self.engine.live(), &statics.champions, &my_puuid);
                    overlay_out!(overlay.set_ranks(&rows, &region, now()));
                    if let Err(e) = self.engine.set_client_info(rows, queue.clone(), region.clone()) {
                        on_update(Update::Error(format!("could not store ranks: {e}")));
                    }
                }
                if phase == Phase::InGame {
                    if let Some(me) = data.as_ref().and_then(|d| d.me()) {
                        let was_dead = respawn.is_dead();
                        if respawn.update(me.is_dead) {
                            replay_started = false;
                            on_update(Update::Info("respawned".into()));
                            on_update(Update::Respawned);
                        }
                        // Backup trigger: the game says I am dead but no kill
                        // event named me (or it has not arrived yet).
                        if me.is_dead && !was_dead {
                            on_update(Update::Info("the game reports you are dead".into()));
                            if !replay_started && self.engine.settings().replay.enabled {
                                if let Some((recording, now)) = self.engine.recording_file() {
                                    replay_started = true;
                                    replays += 1;
                                    // Noticed within one poll (half a second) of the death.
                                    self.replay(recording, now, now - 0.3, replays, &tx);
                                }
                            }
                        }
                    }
                    let prices = (!statics.prices.is_empty()).then_some(&statics.prices);
                    if let Some(d) = data.as_ref() {
                        overlay_out!(overlay.set_live(crate::overlay::live_message(d, prices)));
                    }
                    if let Some(report) = data.as_ref().and_then(|d| gold_report(d, prices)) {
                        self.engine.record_gold(&report);
                        let par = data.as_ref().zip(par_table.as_ref()).and_then(|(d, t)| lane_par(d, &report, t, &statics));
                        overlay_out!(overlay.set_gold(&report, par, now()));
                    }
                }
            }
            overlay_out!(overlay.tick(now()));
        }

        stop_watchers.store(true, std::sync::atomic::Ordering::Relaxed);
        // ---- shutdown: finish the current match and wait for file work
        if let Some(job) = self.engine.stop(now_unix()) {
            on_update(Update::PostStarted { duration: job.duration });
            pending_posts += 1;
            jobs.push(self.post(job, &tx));
        }
        overlay_out!(overlay.set_phase(Phase::Idle, now()));
        on_update(Update::Phase(Phase::Idle));
        for j in jobs {
            let _ = j.join();
        }
        while pending_posts > 0 {
            match internal.try_recv() {
                Ok(Internal::Post(result)) => {
                    pending_posts -= 1;
                    on_update(Update::PostFinished(result));
                }
                Ok(_) => {}
                Err(_) => break,
            }
        }
    }
}

/// Where my lane stands against my champion's par now, for the overlay.
fn lane_par(data: &league::AllGameData, report: &league::GoldReport, table: &league::par::ParTable, statics: &StaticData) -> Option<proto::LanePar> {
    let me = data.me()?;
    let role = league::par::role_index(&me.position)?;
    let dd = statics.champions.dd_for_name(&me.champion_name)?;
    let entry = table.get(dd, role)?;
    let lane = report.lanes.iter().find(|l| l.ally_champion == me.champion_name)?;
    let minute = data.game_data.game_time / 60.0;
    Some(proto::LanePar {
        row: lane.row,
        par: entry.par_at(table.first_minute, minute).round() as i64,
        win_pct: (entry.win_chance(table.first_minute, minute, lane.diff as f64) * 100.0).round() as f32,
    })
}
