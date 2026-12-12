//! My build path: items in the order bought and skills in the order levelled,
//! with when. From the game's timeline when it has them; otherwise from what
//! the live game reported each second while it was recorded.

use crate::db::MatchTimeline;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

/// An item I bought, `t` seconds into the game.
#[derive(Debug, Clone, Copy, PartialEq, Default, Serialize, Deserialize)]
pub struct ItemBuy {
    pub t: f64,
    pub item: i64,
}

/// A skill point I spent: `slot` 1-4 is Q, W, E, R.
#[derive(Debug, Clone, Copy, PartialEq, Default, Serialize, Deserialize)]
pub struct SkillUp {
    pub t: f64,
    pub slot: i32,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct BuildLog {
    pub items: Vec<ItemBuy>,
    pub skills: Vec<SkillUp>,
}

/// A build path and where it came from ("timeline" or "live").
#[derive(Debug, Clone, PartialEq, Default, Serialize)]
pub struct BuildPath {
    pub items: Vec<ItemBuy>,
    pub skills: Vec<SkillUp>,
    pub source: &'static str,
}

/// One item in my inventory as the live game reports it.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Held {
    pub item: i64,
    pub count: u32,
    /// Potions, wards, elixirs: they are used up, which is not a sale.
    pub consumable: bool,
}

/// Turns the live game's inventory and ability levels, seen about once a
/// second, into a build log. The first look sets what I already had: at the
/// very start of a game those are my starting items; joining late (or after
/// a reconnect) they were bought earlier and are not logged again.
#[derive(Debug, Default)]
pub struct BuildTracker {
    items: Option<HashMap<i64, u32>>,
    levels: Option<[u32; 4]>,
}

/// Before this, the first look's items are the starting purchase.
const START_SECS: f64 = 60.0;

impl BuildTracker {
    /// Note what changed since the last look. Returns whether `log` changed.
    pub fn observe(&mut self, log: &mut BuildLog, t: f64, held: &[Held], levels: [u32; 4]) -> bool {
        let mut changed = false;
        let mut now: HashMap<i64, u32> = HashMap::new();
        for h in held.iter().filter(|h| h.item > 0) {
            *now.entry(h.item).or_default() += h.count.max(1);
        }
        let before = self.items.take();
        let baseline = before.clone().unwrap_or_default();
        if before.is_some() || t < START_SECS {
            let mut bought: Vec<i64> = Vec::new();
            for (&item, &n) in &now {
                let had = baseline.get(&item).copied().unwrap_or(0);
                // A consumable's count goes down as it is used and up when
                // more are bought; anything else appearing was bought (or
                // built from its parts).
                for _ in had..n {
                    bought.push(item);
                }
            }
            bought.sort_unstable();
            for item in bought {
                log.items.push(ItemBuy { t, item });
                changed = true;
            }
        }
        self.items = Some(now);

        if let Some(was) = self.levels {
            for (i, (&a, &b)) in was.iter().zip(levels.iter()).enumerate() {
                for _ in a..b {
                    log.skills.push(SkillUp { t, slot: i as i32 + 1 });
                    changed = true;
                }
            }
        } else if t < START_SECS {
            for (i, &b) in levels.iter().enumerate() {
                for _ in 0..b {
                    log.skills.push(SkillUp { t, slot: i as i32 + 1 });
                    changed = true;
                }
            }
        }
        // Levels never go down; a bad read keeps the higher ones.
        self.levels = Some(match self.levels {
            Some(was) => std::array::from_fn(|i| was[i].max(levels[i])),
            None => levels,
        });
        changed
    }
}

/// My build path in a match: from its timeline when that has my purchases,
/// else from the log kept while it was played.
pub fn for_match(lib: &crate::Library, match_id: i64) -> crate::Result<Option<BuildPath>> {
    let players = lib.players(match_id)?;
    if let Some(t) = lib.timeline(match_id)? {
        if let Some(p) = from_timeline(&players, &t) {
            return Ok(Some(p));
        }
    }
    Ok(lib.build_log(match_id)?.filter(|l| !l.items.is_empty() || !l.skills.is_empty()).map(|l| BuildPath { items: l.items, skills: l.skills, source: "live" }))
}

fn from_timeline(players: &[crate::PlayerRow], t: &MatchTimeline) -> Option<BuildPath> {
    let me_idx = players.iter().position(|p| p.is_me)? as i64;
    let pid = t.players.iter().position(|&i| i == me_idx)? as i32 + 1;
    let tl = &t.timeline;
    let items: Vec<ItemBuy> = tl.buys.iter().filter(|b| b.pid == pid).map(|b| ItemBuy { t: b.t, item: b.item }).collect();
    let skills: Vec<SkillUp> = tl.skills.iter().filter(|s| s.pid == pid).map(|s| SkillUp { t: s.t, slot: s.slot }).collect();
    (!items.is_empty() || !skills.is_empty()).then_some(BuildPath { items, skills, source: "timeline" })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn held(items: &[(i64, u32, bool)]) -> Vec<Held> {
        items.iter().map(|&(item, count, consumable)| Held { item, count, consumable }).collect()
    }

    #[test]
    fn starting_items_purchases_and_skills() {
        let mut log = BuildLog::default();
        let mut tr = BuildTracker::default();
        // Doran's Ring and two potions at the start, Q at level 1.
        assert!(tr.observe(&mut log, 2.0, &held(&[(1056, 1, false), (2003, 2, true), (3340, 1, false)]), [1, 0, 0, 0]));
        assert_eq!(log.items.iter().map(|b| b.item).collect::<Vec<_>>(), vec![1056, 2003, 2003, 3340]);
        assert_eq!(log.skills, vec![SkillUp { t: 2.0, slot: 1 }]);
        // A potion used: nothing bought. W then E.
        assert!(tr.observe(&mut log, 90.0, &held(&[(1056, 1, false), (2003, 1, true), (3340, 1, false)]), [1, 1, 0, 0]));
        assert_eq!(log.items.len(), 4);
        assert_eq!(log.skills.last(), Some(&SkillUp { t: 90.0, slot: 2 }));
        // Back to base: Lost Chapter and boots.
        tr.observe(&mut log, 480.0, &held(&[(1056, 1, false), (3802, 1, false), (1001, 1, false), (3340, 1, false)]), [2, 1, 1, 0]);
        assert_eq!(log.items[4..].iter().map(|b| (b.t, b.item)).collect::<Vec<_>>(), vec![(480.0, 1001), (480.0, 3802)]);
        assert_eq!(log.skills.len(), 4);
        // Nothing new: no change.
        assert!(!tr.observe(&mut log, 481.0, &held(&[(1056, 1, false), (3802, 1, false), (1001, 1, false), (3340, 1, false)]), [2, 1, 1, 0]));
    }

    #[test]
    fn joining_late_does_not_log_what_was_bought_before() {
        let mut log = BuildLog::default();
        let mut tr = BuildTracker::default();
        assert!(!tr.observe(&mut log, 900.0, &held(&[(3089, 1, false), (3020, 1, false)]), [3, 2, 2, 1]));
        assert!(log.items.is_empty() && log.skills.is_empty());
        tr.observe(&mut log, 1000.0, &held(&[(3089, 1, false), (3020, 1, false), (3135, 1, false)]), [3, 2, 3, 1]);
        assert_eq!((log.items.len(), log.skills.len()), (1, 1));
    }
}
