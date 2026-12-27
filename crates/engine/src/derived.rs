//! What the in-game page works out from the live game: rates, shares, when
//! each full item was finished, and leads over the lane opponent. The raw
//! numbers (CS, items, K/D/A, level) are on the game's own scoreboard, so
//! the page doesn't repeat them.

use league::gold::{item_gold, PriceTable};
use league::live::Player;
use league::AllGameData;
use proto::{FullItem, Live, LivePlayer};
use std::collections::{HashMap, VecDeque};

/// Every finished item costs at least this and no component does (boots,
/// starting and support items cost less).
const FULL_ITEM: u32 = 1900;
/// An item gone again this soon was undone in the shop, not sold.
const UNDO_SECS: f64 = 60.0;
/// Items held at a first look later than this were finished at an unknown time.
const START_SECS: f64 = 90.0;
/// How far back "recently" goes, and how often it is sampled.
const RECENT_SECS: f64 = 300.0;
const SAMPLE_SECS: f64 = 10.0;

#[derive(Debug, Clone, PartialEq)]
struct Done {
    id: u32,
    name: String,
    price: u32,
    at: Option<f64>,
    held: bool,
}

#[derive(Debug, Default)]
struct Seen {
    cs: u32,
    /// When `cs` was reached; `None` when that was before the first look.
    cs_at: Option<f64>,
    items: Vec<Done>,
    started: bool,
}

/// Follows one game. A new one (its clock is behind) starts over.
#[derive(Debug, Default)]
pub struct Tracker {
    players: HashMap<String, Seen>,
    /// (time, item gold by player), every `SAMPLE_SECS`.
    samples: VecDeque<(f64, HashMap<String, i64>)>,
    /// The game gave a CS that is not a multiple of 10. It rounds everyone's
    /// down to one on purpose; if it ever stops, CS is taken as it is.
    exact_cs: bool,
    last: f64,
}

fn key(p: &Player) -> String {
    let name = if p.riot_id.is_empty() { &p.summoner_name } else { &p.riot_id };
    format!("{}|{}|{name}", p.team, p.champion_name)
}

fn price(id: u32, own: u32, prices: Option<&PriceTable>) -> u32 {
    prices.and_then(|p| p.get(id)).unwrap_or(own)
}

fn tenth(v: f64) -> f32 {
    ((v * 10.0).round() / 10.0) as f32
}

impl Seen {
    fn look(&mut self, p: &Player, t: f64, prices: Option<&PriceTable>) {
        let first = !std::mem::replace(&mut self.started, true);
        if first || p.scores.creep_score != self.cs {
            self.cs = p.scores.creep_score;
            self.cs_at = (!first).then_some(t);
        }
        let full: Vec<_> =
            p.items.iter().filter(|i| !i.consumable).map(|i| (i, price(i.item_id, i.price, prices))).filter(|(_, g)| *g >= FULL_ITEM).collect();
        let mut gone: Vec<usize> = Vec::new();
        for (n, d) in self.items.iter_mut().enumerate() {
            let held = full.iter().any(|(i, _)| i.item_id == d.id);
            if d.held && !held {
                gone.push(n);
            }
            d.held = held;
        }
        for (i, g) in full {
            if self.items.iter().any(|d| d.id == i.item_id) {
                continue;
            }
            // Manamune turning into Muramana and the like: the same item, at
            // the same price, under a new number.
            if let Some(at) = gone.iter().position(|&n| self.items[n].price == g) {
                let d = &mut self.items[gone.remove(at)];
                (d.id, d.name, d.held) = (i.item_id, i.display_name.clone(), true);
                continue;
            }
            let at = (!first || t < START_SECS).then_some(t);
            self.items.push(Done { id: i.item_id, name: i.display_name.clone(), price: g, at, held: true });
        }
        self.items.retain(|d| d.held || d.at.is_none_or(|at| t - at > UNDO_SECS));
    }

    /// CS a minute. The game rounds CS down to a multiple of 10, so between
    /// steps the pace up to the last one is carried on, up to the next step.
    fn cs_per_min(&self, t: f64, exact: bool) -> f64 {
        let cs = self.cs as f64;
        let real = match self.cs_at {
            _ if exact => cs,
            Some(at) if at > 0.0 => (cs + cs / at * (t - at)).min(cs + 9.0),
            _ if self.cs > 0 => cs + 4.5,
            _ => 0.0,
        };
        real / (t / 60.0)
    }
}

impl Tracker {
    pub fn look(&mut self, data: &AllGameData, prices: Option<&PriceTable>) -> Live {
        let t = data.game_data.game_time;
        if t + 5.0 < self.last {
            *self = Tracker::default();
        }
        self.last = t;
        let all = &data.all_players;
        self.exact_cs |= all.iter().any(|p| p.scores.creep_score % 10 != 0);
        for p in all {
            self.players.entry(key(p)).or_default().look(p, t, prices);
        }
        let gold = |p: &Player| item_gold(p, prices) as i64;
        if self.samples.back().is_none_or(|(at, _)| t - at >= SAMPLE_SECS) {
            self.samples.push_back((t, all.iter().map(|p| (key(p), gold(p))).collect()));
        }
        // Keep one sample that is at least `RECENT_SECS` old.
        while self.samples.len() > 1 && t - self.samples[1].0 >= RECENT_SECS {
            self.samples.pop_front();
        }
        let before = self.samples.front().filter(|(at, _)| t - at >= RECENT_SECS).map(|(_, g)| g);
        let recent = |p: &Player| before.and_then(|b| b.get(&key(p))).map(|g| gold(p) - g);

        let me = data.me();
        let my_team = me.map(|m| m.team.clone()).unwrap_or_default();
        let rate = |p: &Player| (t >= 60.0).then(|| self.players[&key(p)].cs_per_min(t, self.exact_cs));
        let players: Vec<LivePlayer> = all
            .iter()
            .map(|p| {
                let seen = &self.players[&key(p)];
                let foe = all.iter().find(|o| !p.position.is_empty() && o.team != p.team && o.position == p.position);
                let kills: u32 = all.iter().filter(|o| o.team == p.team).map(|o| o.scores.kills).sum();
                let held: u32 = seen.items.iter().filter(|d| d.held).map(|d| d.price).sum();
                LivePlayer {
                    ally: p.team == my_team,
                    is_me: me.is_some_and(|m| std::ptr::eq(m, p)),
                    name: if p.riot_id_game_name.is_empty() { p.summoner_name.clone() } else { p.riot_id_game_name.clone() },
                    champion: p.champion_name.clone(),
                    position: p.position.clone(),
                    item_gold: item_gold(p, prices),
                    lane_gold: foe.map(|o| gold(p) - gold(o)),
                    recent_gold: recent(p),
                    parts_gold: item_gold(p, prices).saturating_sub(held),
                    cs_min: rate(p).map(tenth),
                    lane_cs: foe.and_then(|o| Some(tenth(rate(p)?) - tenth(rate(o)?))).map(|d| tenth(d as f64)),
                    kill_share: (kills > 0).then(|| ((p.scores.kills + p.scores.assists) as f32 / kills as f32 * 100.0).round().min(100.0)),
                    vision_min: (t >= 60.0).then(|| tenth(p.scores.ward_score / (t / 60.0))),
                    full_items: seen.items.iter().map(|d| FullItem { id: d.id, name: d.name.clone(), at: d.at.map(f64::round) }).collect(),
                }
            })
            .collect();
        let swing = |ally: bool| -> Option<i64> { all.iter().filter(|p| (p.team == my_team) == ally).map(&recent).sum() };
        Live { recent_swing: swing(true).zip(swing(false)).filter(|_| before.is_some()).map(|(a, b)| a - b), players }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use league::live::Item;

    const PARTS: (u32, u32) = (3077, 1200);
    const FIRST: (u32, u32) = (6672, 3100);

    /// Two top laners; mine first.
    fn game(t: f64, cs: [u32; 2], items: [&[(u32, u32)]; 2]) -> AllGameData {
        let mut d = AllGameData::default();
        d.game_data.game_time = t;
        d.active_player.riot_id = "Me#EUW".into();
        for (n, (cs, items)) in cs.iter().zip(items).enumerate() {
            let mut p = Player { champion_name: ["Irelia", "Camille"][n].into(), team: ["ORDER", "CHAOS"][n].into(), position: "TOP".into(), ..Default::default() };
            p.riot_id = ["Me#EUW", "Foe#EUW"][n].into();
            p.scores.creep_score = *cs;
            p.items = items.iter().map(|&(id, price)| Item { item_id: id, price, count: 1, display_name: format!("Item {id}"), ..Default::default() }).collect();
            d.all_players.push(p);
        }
        d
    }
    fn times(l: &Live, n: usize) -> Vec<Option<f64>> {
        l.players[n].full_items.iter().map(|i| i.at).collect()
    }

    #[test]
    fn full_items_get_the_time_they_were_finished() {
        let mut t = Tracker::default();
        t.look(&game(30.0, [0, 0], [&[], &[]]), None);
        assert!(times(&t.look(&game(500.0, [60, 60], [&[PARTS], &[]]), None), 0).is_empty(), "a component is not a full item");
        t.look(&game(700.0, [80, 80], [&[FIRST], &[]]), None);
        let l = t.look(&game(900.0, [100, 100], [&[FIRST, PARTS], &[FIRST]]), None);
        assert_eq!((times(&l, 0), times(&l, 1)), (vec![Some(700.0)], vec![Some(900.0)]));
        assert_eq!(l.players[0].parts_gold, 1200);
        assert_eq!(l.players[0].lane_gold, Some(1200));
        // Sold much later: it was still my first item.
        assert_eq!(times(&t.look(&game(1500.0, [150, 150], [&[], &[FIRST]]), None), 0), vec![Some(700.0)]);
    }

    #[test]
    fn an_undone_purchase_is_forgotten_and_a_transformed_item_keeps_its_time() {
        let mut t = Tracker::default();
        t.look(&game(30.0, [0, 0], [&[], &[]]), None);
        t.look(&game(700.0, [80, 80], [&[FIRST], &[(3004, 2900)]]), None);
        let l = t.look(&game(710.0, [80, 80], [&[PARTS], &[(3004, 2900)]]), None);
        assert!(times(&l, 0).is_empty());
        let l = t.look(&game(1400.0, [140, 140], [&[FIRST], &[(3042, 2900)]]), None);
        assert_eq!((times(&l, 0), times(&l, 1)), (vec![Some(1400.0)], vec![Some(700.0)]));
        assert_eq!((l.players[1].full_items[0].name.as_str(), l.players[1].full_items[0].id), ("Item 3042", 3042));
    }

    #[test]
    fn joining_late_leaves_the_times_open_and_a_new_game_starts_over() {
        let mut t = Tracker::default();
        let l = t.look(&game(1200.0, [120, 120], [&[FIRST], &[]]), None);
        assert_eq!(times(&l, 0), vec![None]);
        assert!(times(&t.look(&game(20.0, [0, 0], [&[], &[]]), None), 0).is_empty());
    }

    #[test]
    fn cs_a_minute_allows_for_the_game_rounding_cs_down_to_tens() {
        let mut t = Tracker::default();
        t.look(&game(30.0, [0, 0], [&[], &[]]), None);
        // 8 a minute: 80 is reached at 10:00, and 87 is still shown as 80.
        t.look(&game(600.0, [80, 70], [&[], &[]]), None);
        let l = t.look(&game(652.5, [80, 70], [&[], &[]]), None);
        assert_eq!(l.players[0].cs_min, Some(8.0), "not 7.4");
        assert_eq!(l.players[0].lane_cs, Some(1.0));
        // Long without a step: never more than the 9 that could be hidden.
        let l = t.look(&game(1200.0, [80, 70], [&[], &[]]), None);
        assert_eq!(l.players[0].cs_min, Some(4.5));
        // A CS that isn't a multiple of 10 means the game stopped rounding.
        let l = t.look(&game(1200.0, [84, 70], [&[], &[]]), None);
        assert_eq!(l.players[0].cs_min, Some(4.2));
    }

    #[test]
    fn the_last_five_minutes_need_five_minutes() {
        let mut t = Tracker::default();
        for m in 0..=9 {
            let mine: &[(u32, u32)] = if m >= 6 { &[FIRST] } else { &[] };
            let l = t.look(&game(60.0 * m as f64, [0, 0], [mine, &[]]), None);
            assert_eq!(l.recent_swing.is_some(), m >= 5, "minute {m}");
            if m >= 6 {
                assert_eq!((l.recent_swing, l.players[0].recent_gold, l.players[1].recent_gold), (Some(3100), Some(3100), Some(0)));
            }
        }
    }

    #[test]
    fn the_sample_game_gives_shares_and_leads_that_add_up() {
        let data = AllGameData::parse(include_str!("../../league/tests/fixtures/allgamedata_sample.json")).unwrap();
        let l = Tracker::default().look(&data, None);
        assert_eq!((l.players.len(), l.players.iter().filter(|p| p.ally).count(), l.players.iter().filter(|p| p.is_me).count()), (10, 5, 1));
        assert!(l.players.iter().all(|p| p.kill_share.is_none_or(|s| (0.0..=100.0).contains(&s))));
        let lanes: i64 = l.players.iter().filter_map(|p| p.lane_gold).sum();
        assert_eq!(lanes, 0, "every lead is someone's deficit");
    }
}
