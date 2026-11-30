//! Matches of games other than League, driven with a fake recorder.

use engine::{ActiveRecording, Engine, Notice, RecorderBackend, RunningGame, Status, Stopped};
use games::{EventType, GameKind, Involvement, Kda, Moment, Outcome, Signal, When};
use library::{AppSettings, Library};
use std::cell::{Cell, RefCell};
use std::path::Path;
use std::rc::Rc;

#[derive(Clone, Default)]
struct Fake {
    clock: Rc<Cell<f64>>,
    started: Rc<RefCell<Vec<String>>>,
    /// Fail this many starts first (window not up yet).
    fail_first: Rc<Cell<u32>>,
}

struct Rec(Fake);

impl RecorderBackend for Fake {
    fn start(&mut self, _: &Path, _: &AppSettings) -> Result<Box<dyn ActiveRecording>, String> {
        panic!("League recording should not start here")
    }
    fn start_process(&mut self, process: &str, _: &Path, _: &AppSettings) -> Result<Box<dyn ActiveRecording>, String> {
        if self.fail_first.get() > 0 {
            self.fail_first.set(self.fail_first.get() - 1);
            return Err(format!("no visible window found for {process}"));
        }
        self.started.borrow_mut().push(process.to_string());
        self.clock.set(0.0);
        Ok(Box::new(Rec(self.clone())))
    }
}

impl ActiveRecording for Rec {
    fn elapsed(&self) -> f64 {
        self.0.clock.get()
    }
    fn is_running(&self) -> bool {
        true
    }
    fn stop(self: Box<Self>) -> Result<Stopped, String> {
        Ok(Stopped { duration: self.0.clock.get(), note: None })
    }
}

fn engine(fake: &Fake) -> (Engine, tempfile::TempDir) {
    let dir = tempfile::tempdir().unwrap();
    let lib = Library::open(&dir.path().join("t.db")).unwrap();
    (Engine::new(lib, Box::new(fake.clone()), dir.path().to_path_buf()).unwrap(), dir)
}

fn finished(n: &[Notice]) -> bool {
    n.iter().any(|n| matches!(n, Notice::MatchFinished(_)))
}

const R6: RunningGame = RunningGame { game: GameKind::RainbowSix, name: "Rainbow Six Siege", process: "RainbowSix.exe", signals: false };
const CS2: RunningGame = RunningGame { game: GameKind::Cs2, name: "Counter-Strike 2", process: "cs2.exe", signals: true };
const VAL: RunningGame = RunningGame { game: GameKind::Valorant, name: "Valorant", process: "VALORANT-Win64-Shipping.exe", signals: true };
const VAL_PLAIN: RunningGame = RunningGame { signals: false, ..VAL };
const PEAK: RunningGame = RunningGame { game: GameKind::Custom, name: "PEAK", process: "PEAK.exe", signals: false };

#[test]
fn rainbow_six_records_while_running() {
    let fake = Fake::default();
    fake.fail_first.set(1);
    let (mut e, _dir) = engine(&fake);
    // The window is not up yet: told once, nothing tracked.
    let n = e.tick_other(Some(R6), vec![], 1000, 1_000_000);
    assert!(matches!(n.as_slice(), [Notice::RecordingFailed(_)]));
    assert_eq!(e.status(), Status::Idle);
    // Retried a few seconds later (the retry waits 3 s of real time).
    std::thread::sleep(std::time::Duration::from_millis(3100));
    let n = e.tick_other(Some(R6), vec![], 1003, 1_003_000);
    assert!(matches!(n.as_slice(), [Notice::MatchStarted { .. }]), "{n:?}");
    assert_eq!(fake.started.borrow().as_slice(), ["RainbowSix.exe"]);
    fake.clock.set(42.0);
    assert_eq!(e.mark(), Some(42.0));
    fake.clock.set(600.0);
    let n = e.tick_other(None, vec![], 1603, 1_603_000);
    assert!(finished(&n));
    let m = e.library().latest_match().unwrap().unwrap();
    assert_eq!((m.game.as_str(), m.champion.as_str(), m.duration), ("r6", "Rainbow Six Siege", 600.0));
    let ev = e.library().events(m.id).unwrap();
    assert_eq!(ev.len(), 1);
    assert_eq!((ev[0].ty, ev[0].rec_time), (EventType::Manual, 42.0));
}

fn moment(key: i64, ty: EventType, involvement: Involvement, when: When) -> Signal {
    Signal::Moment(Moment { key, ty, involvement, when, game_time: 0.0, detail: format!("m{key}") })
}

#[test]
fn cs2_match_from_signals() {
    let fake = Fake::default();
    let (mut e, _dir) = engine(&fake);
    // CS2 open in the menu: nothing recorded.
    assert!(e.tick_other(Some(CS2), vec![], 0, 0).is_empty());
    assert!(fake.started.borrow().is_empty());
    let n = e.tick_other(Some(CS2), vec![Signal::MatchStart { game: GameKind::Cs2, title: "Mirage".into(), mode: "Competitive".into() }], 10, 10_000);
    assert!(matches!(n.as_slice(), [Notice::MatchStarted { champion, .. }] if champion == "Mirage"));
    fake.clock.set(30.0);
    let n = e.tick_other(
        Some(CS2),
        vec![
            moment(1, EventType::ChampionKill, Involvement::Killer, When::Now),
            moment(1, EventType::ChampionKill, Involvement::Killer, When::Now), // repeat
            Signal::Score(Kda { kills: 1, deaths: 0, assists: 0 }),
        ],
        40,
        40_000,
    );
    assert_eq!(n.iter().filter(|n| matches!(n, Notice::Event { .. })).count(), 1);
    fake.clock.set(1800.0);
    let n = e.tick_other(Some(CS2), vec![Signal::MatchEnd { outcome: Some(Outcome::Win) }], 1810, 1_810_000);
    assert!(!finished(&n), "keeps recording a few seconds after the end");
    fake.clock.set(1806.0);
    let n = e.tick_other(Some(CS2), vec![], 1816, 1_816_000);
    assert!(finished(&n));
    let m = e.library().latest_match().unwrap().unwrap();
    assert_eq!((m.game.as_str(), m.champion.as_str(), m.result.as_str(), m.queue.as_str()), ("cs2", "Mirage", "win", "Competitive"));
    let me = e.library().players(m.id).unwrap();
    assert_eq!((me[0].is_me, me[0].kills), (true, 1));
    // Still in CS2's menu: no new recording.
    assert!(e.tick_other(Some(CS2), vec![], 1820, 1_820_000).is_empty());
    assert_eq!(fake.started.borrow().len(), 1);
}

#[test]
fn valorant_moments_learned_after_the_match() {
    let fake = Fake::default();
    let (mut e, _dir) = engine(&fake);
    e.tick_other(Some(VAL), vec![Signal::MatchStart { game: GameKind::Valorant, title: "Ascent".into(), mode: "Competitive".into() }], 100, 100_000);
    fake.clock.set(2000.0);
    // The match details arrive after the match: a kill 90 s after recording
    // began, a death from before the recording (clamped to 0).
    let n = e.tick_other(
        Some(VAL),
        vec![
            Signal::Details { title: Some("Jett".into()), mode: None },
            moment(1, EventType::ChampionKill, Involvement::Killer, When::UnixMs(190_000)),
            moment(2, EventType::ChampionKill, Involvement::Victim, When::UnixMs(50_000)),
            Signal::MatchEnd { outcome: Some(Outcome::Loss) },
        ],
        2100,
        2_100_000,
    );
    assert!(!n.iter().any(|n| matches!(n, Notice::Event { .. })), "after-the-fact moments start no replay");
    fake.clock.set(2010.0);
    assert!(finished(&e.tick_other(Some(VAL), vec![], 2110, 2_110_000)));
    let m = e.library().latest_match().unwrap().unwrap();
    assert_eq!((m.champion.as_str(), m.result.as_str()), ("Jett", "loss"));
    let times: Vec<f64> = e.library().events(m.id).unwrap().iter().map(|e| e.rec_time).collect();
    assert_eq!(times, vec![0.0, 90.0]);
}

#[test]
fn custom_game_records_the_session_under_its_name() {
    let fake = Fake::default();
    let (mut e, _dir) = engine(&fake);
    let n = e.tick_other(Some(PEAK), vec![], 10, 10_000);
    assert!(matches!(n.as_slice(), [Notice::MatchStarted { champion, .. }] if champion == "PEAK"));
    assert_eq!(e.other_game_name(), Some("PEAK"));
    assert_eq!(fake.started.borrow().as_slice(), ["PEAK.exe"]);
    fake.clock.set(3600.0);
    assert!(finished(&e.tick_other(None, vec![], 3610, 3_610_000)));
    let m = e.library().latest_match().unwrap().unwrap();
    assert_eq!((m.game.as_str(), m.champion.as_str(), m.game_mode.as_str()), ("custom", "PEAK", "PEAK"));
}

#[test]
fn valorant_without_its_timeline_is_one_session() {
    let fake = Fake::default();
    let (mut e, _dir) = engine(&fake);
    let n = e.tick_other(Some(VAL_PLAIN), vec![], 10, 10_000);
    assert!(matches!(n.as_slice(), [Notice::MatchStarted { champion, .. }] if champion == "Valorant"));
    fake.clock.set(100.0);
    // Signals are ignored for a whole-session recording.
    let n = e.tick_other(Some(VAL_PLAIN), vec![Signal::MatchEnd { outcome: Some(Outcome::Win) }], 110, 110_000);
    assert!(!finished(&n));
    fake.clock.set(7200.0);
    assert!(finished(&e.tick_other(None, vec![], 7210, 7_210_000)));
    let m = e.library().latest_match().unwrap().unwrap();
    assert_eq!((m.game.as_str(), m.result.as_str(), m.duration), ("valorant", "", 7200.0));
}

#[test]
fn recordings_go_to_the_chosen_folder() {
    let fake = Fake::default();
    let dir = tempfile::tempdir().unwrap();
    let videos = tempfile::tempdir().unwrap();
    let lib = Library::open(&dir.path().join("t.db")).unwrap();
    let mut s = lib.settings().unwrap();
    s.recordings_dir = Some(videos.path().to_path_buf());
    lib.save_settings(&s).unwrap();
    let mut e = Engine::new(lib, Box::new(fake.clone()), dir.path().to_path_buf()).unwrap();
    e.tick_other(Some(PEAK), vec![], 10, 10_000);
    let (raw, _) = e.recording_file().unwrap();
    assert!(raw.starts_with(videos.path().join("matches")), "{}", raw.display());
    fake.clock.set(60.0);
    let n = e.tick_other(None, vec![], 70, 70_000);
    let job = n.into_iter().find_map(|n| if let Notice::MatchFinished(j) = n { Some(j) } else { None }).unwrap();
    assert_eq!(job.base_dir, videos.path());
}
