//! A game's timeline from the League client's match history
//! (`/lol-match-history/v1/game-timelines/{gameId}`), kept small: every
//! kill with where it happened and who took part, each player's position,
//! gold, XP, CS and level once a minute, and ward counts. Read after the game
//! only; used to look back at deaths and habits.

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// One player's state at a minute mark.
#[derive(Debug, Clone, Copy, PartialEq, Default, Serialize, Deserialize)]
pub struct Snapshot {
    pub x: i32,
    pub y: i32,
    pub gold: i32,
    pub xp: i32,
    pub cs: i32,
    pub level: i32,
}

/// A champion kill. Players are participant ids (1-10); 0 is a tower, minion
/// or monster.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct Kill {
    /// Seconds into the game.
    pub t: f64,
    pub x: i32,
    pub y: i32,
    pub killer: i32,
    pub victim: i32,
    pub assisters: Vec<i32>,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Timeline {
    /// Seconds between snapshots (60).
    pub step: f64,
    /// `frames[minute][participant id - 1]`.
    pub frames: Vec<Vec<Snapshot>>,
    pub kills: Vec<Kill>,
    /// Wards placed and destroyed, by participant id - 1.
    pub wards_placed: Vec<i32>,
    pub wards_killed: Vec<i32>,
    /// Items bought and skill points spent, when the timeline has them.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub buys: Vec<Buy>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub skills: Vec<SkillUp>,
}

/// An item bought. `t` is seconds into the game; `pid` the participant (1-10).
#[derive(Debug, Clone, Copy, PartialEq, Default, Serialize, Deserialize)]
pub struct Buy {
    pub t: f64,
    pub pid: i32,
    pub item: i64,
}

/// A skill point spent: `slot` 1-4 is Q, W, E, R.
#[derive(Debug, Clone, Copy, PartialEq, Default, Serialize, Deserialize)]
pub struct SkillUp {
    pub t: f64,
    pub pid: i32,
    pub slot: i32,
}

impl Timeline {
    /// A player's snapshot nearest to `t` seconds, if any.
    pub fn at(&self, pid: i32, t: f64) -> Option<Snapshot> {
        if self.frames.is_empty() || pid < 1 {
            return None;
        }
        let i = ((t / self.step.max(1.0)).round() as usize).min(self.frames.len() - 1);
        self.frames[i].get(pid as usize - 1).copied()
    }
}

/// Parse the client's timeline. Unknown or missing parts are left empty.
pub fn parse_timeline(v: &Value) -> Timeline {
    let int = |v: &Value, p: &str| v.pointer(p).and_then(|x| x.as_i64().or_else(|| x.as_f64().map(|f| f as i64))).unwrap_or(0);
    let frames = v.get("frames").and_then(Value::as_array).cloned().unwrap_or_default();
    let mut tl = Timeline { step: int(v, "/frameInterval") as f64 / 1000.0, wards_placed: vec![0; 10], wards_killed: vec![0; 10], ..Default::default() };
    if tl.step <= 0.0 {
        tl.step = 60.0;
    }
    for f in &frames {
        let mut snap = vec![Snapshot::default(); 10];
        if let Some(pf) = f.get("participantFrames").and_then(Value::as_object) {
            for p in pf.values() {
                let id = int(p, "/participantId");
                if (1..=10).contains(&id) {
                    snap[id as usize - 1] = Snapshot {
                        x: int(p, "/position/x") as i32,
                        y: int(p, "/position/y") as i32,
                        gold: int(p, "/totalGold") as i32,
                        xp: int(p, "/xp") as i32,
                        cs: (int(p, "/minionsKilled") + int(p, "/jungleMinionsKilled")) as i32,
                        level: int(p, "/level") as i32,
                    };
                }
            }
        }
        tl.frames.push(snap);
        for e in f.get("events").and_then(Value::as_array).into_iter().flatten() {
            let slot = |id: i64| (1..=10).contains(&id).then(|| id as usize - 1);
            match e.get("type").and_then(Value::as_str).unwrap_or("") {
                "CHAMPION_KILL" => tl.kills.push(Kill {
                    t: int(e, "/timestamp") as f64 / 1000.0,
                    x: int(e, "/position/x") as i32,
                    y: int(e, "/position/y") as i32,
                    killer: int(e, "/killerId") as i32,
                    victim: int(e, "/victimId") as i32,
                    assisters: e.get("assistingParticipantIds").and_then(Value::as_array).map(|a| a.iter().filter_map(Value::as_i64).map(|i| i as i32).collect()).unwrap_or_default(),
                }),
                "WARD_PLACED" => {
                    if let Some(i) = slot(int(e, "/creatorId")) {
                        tl.wards_placed[i] += 1;
                    }
                }
                "WARD_KILL" => {
                    if let Some(i) = slot(int(e, "/killerId")) {
                        tl.wards_killed[i] += 1;
                    }
                }
                "ITEM_PURCHASED" => tl.buys.push(Buy { t: int(e, "/timestamp") as f64 / 1000.0, pid: int(e, "/participantId") as i32, item: int(e, "/itemId") }),
                // An undone purchase takes the last matching buy back.
                "ITEM_UNDO" => {
                    let (pid, item) = (int(e, "/participantId") as i32, int(e, "/beforeId"));
                    if let Some(i) = tl.buys.iter().rposition(|b| b.pid == pid && b.item == item) {
                        tl.buys.remove(i);
                    }
                }
                "SKILL_LEVEL_UP" => {
                    let slot = int(e, "/skillSlot") as i32;
                    if (1..=4).contains(&slot) {
                        tl.skills.push(SkillUp { t: int(e, "/timestamp") as f64 / 1000.0, pid: int(e, "/participantId") as i32, slot });
                    }
                }
                _ => {}
            }
        }
    }
    tl
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_frames_kills_and_wards() {
        let v = serde_json::json!({
            "frameInterval": 60000,
            "frames": [
                {"timestamp": 0, "participantFrames": {"1": {"participantId": 1, "position": {"x": 560, "y": 580}, "totalGold": 500, "xp": 0, "minionsKilled": 0, "jungleMinionsKilled": 0, "level": 1}}, "events": []},
                {"timestamp": 60000, "participantFrames": {"1": {"participantId": 1, "position": {"x": 2000, "y": 12000}, "totalGold": 900, "xp": 300, "minionsKilled": 6, "jungleMinionsKilled": 1, "level": 2}},
                 "events": [
                    {"type": "WARD_PLACED", "creatorId": 1, "timestamp": 70000},
                    {"type": "CHAMPION_KILL", "timestamp": 95000, "position": {"x": 2100, "y": 12100}, "killerId": 6, "victimId": 1, "assistingParticipantIds": [7]},
                    {"type": "WARD_KILL", "killerId": 6, "timestamp": 96000},
                    {"type": "ITEM_PURCHASED", "participantId": 1, "itemId": 1001, "timestamp": 97000},
                    {"type": "ITEM_PURCHASED", "participantId": 1, "itemId": 2003, "timestamp": 98000},
                    {"type": "ITEM_UNDO", "participantId": 1, "beforeId": 2003, "afterId": 0, "timestamp": 99000},
                    {"type": "SKILL_LEVEL_UP", "participantId": 1, "skillSlot": 3, "levelUpType": "NORMAL", "timestamp": 100000}
                 ]}
            ]
        });
        let tl = parse_timeline(&v);
        assert_eq!(tl.step, 60.0);
        assert_eq!(tl.frames.len(), 2);
        assert_eq!(tl.at(1, 70.0).unwrap(), Snapshot { x: 2000, y: 12000, gold: 900, xp: 300, cs: 7, level: 2 });
        assert_eq!(tl.kills, vec![Kill { t: 95.0, x: 2100, y: 12100, killer: 6, victim: 1, assisters: vec![7] }]);
        assert_eq!((tl.wards_placed[0], tl.wards_killed[5]), (1, 1));
        assert_eq!(tl.buys, vec![Buy { t: 97.0, pid: 1, item: 1001 }], "the undone potion is gone");
        assert_eq!(tl.skills, vec![SkillUp { t: 100.0, pid: 1, slot: 3 }]);
    }
}
