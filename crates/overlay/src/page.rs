//! The in-game page: a full view of both teams (rank, mastery and live
//! scores), opened and closed with its hotkey. Unlike the panels it takes the
//! mouse while it is open: cards open to show items, and it has a Close button.

use crate::format::*;
use crate::panels::{line, mastery_cell, portrait, rank, slot, Emblems, EDGE, MINE, ROW};
use crate::State;
use eframe::egui::{self, pos2, vec2, Color32, Rect, RichText};
use proto::{LivePlayer, RankRow};

/// One player as the page shows them: rank data, live data, or both.
struct Card<'a> {
    rank: Option<&'a RankRow>,
    live: Option<&'a LivePlayer>,
}

impl Card<'_> {
    fn champion(&self) -> &str {
        self.live.map(|l| l.champion.as_str()).filter(|c| !c.is_empty()).or(self.rank.map(|r| r.champion.as_str())).unwrap_or("")
    }
    fn name(&self) -> &str {
        self.rank.map(|r| r.name.as_str()).filter(|n| !n.is_empty()).or(self.live.map(|l| l.name.as_str())).unwrap_or("")
    }
    fn is_me(&self) -> bool {
        self.live.is_some_and(|l| l.is_me) || self.rank.is_some_and(|r| r.is_me)
    }
    fn key(&self) -> String {
        format!("{}|{}", self.champion(), self.name())
    }
}

fn position_order(p: &str) -> usize {
    ["TOP", "JUNGLE", "MIDDLE", "BOTTOM", "UTILITY"].iter().position(|x| *x == p).unwrap_or(5)
}

/// Pair each live player with their rank row (by champion, else by name), and
/// keep rank rows with no live player (the loading screen).
fn cards<'a>(state: &'a State, ally: bool) -> Vec<Card<'a>> {
    let ranks: Vec<&RankRow> = state.rows.iter().filter(|r| r.ally == ally).collect();
    let mut used = vec![false; ranks.len()];
    let mut out: Vec<Card> = Vec::new();
    let mut live: Vec<&LivePlayer> = state.live.players.iter().filter(|p| p.ally == ally).collect();
    live.sort_by_key(|p| position_order(&p.position));
    for p in live {
        let found = ranks
            .iter()
            .enumerate()
            .position(|(i, r)| !used[i] && !r.champion.is_empty() && r.champion == p.champion)
            .or_else(|| ranks.iter().enumerate().position(|(i, r)| !used[i] && !r.name.is_empty() && r.name == p.name));
        if let Some(i) = found {
            used[i] = true;
        }
        out.push(Card { rank: found.map(|i| ranks[i]), live: Some(p) });
    }
    for (i, r) in ranks.iter().enumerate() {
        if !used[i] {
            out.push(Card { rank: Some(r), live: None });
        }
    }
    out
}

fn clock(secs: f64) -> String {
    let s = secs.max(0.0) as u64;
    format!("{}:{:02}", s / 60, s % 60)
}

fn gold_k(g: u32) -> String {
    if g >= 1000 {
        format!("{}.{}k", g / 1000, g % 1000 / 100)
    } else {
        g.to_string()
    }
}

/// What the page asks of the caller after a frame.
#[derive(Default)]
pub struct Outcome {
    pub close: bool,
    /// Where the page's top-left corner is now (it can be dragged).
    pub pos: Option<egui::Pos2>,
    /// An op.gg page to open in the browser.
    pub open_url: Option<String>,
}

/// Open an op.gg link in the default browser; anything else is refused.
pub fn open_url(url: &str) {
    if !url.starts_with("https://www.op.gg/") || url.chars().any(|c| c.is_whitespace() || c == '"') {
        return;
    }
    #[cfg(windows)]
    let _ = std::process::Command::new("rundll32").args(["url.dll,FileProtocolHandler", url]).spawn();
    #[cfg(not(windows))]
    let _ = std::process::Command::new("xdg-open").arg(url).spawn();
}

fn page_width(screen: Rect) -> f32 {
    (screen.width() - 32.0).clamp(1.0, 1520.0)
}

pub fn centred_pos(ctx: &egui::Context) -> egui::Pos2 {
    let screen = ctx.viewport_rect();
    pos2(screen.center().x - page_width(screen) / 2.0, screen.height() * 0.07)
}

/// Keep the header reachable even if a short display needs to scroll the builds.
pub fn draw(
    ctx: &egui::Context,
    state: &State,
    emblems: &Emblems,
    open_cards: &mut std::collections::HashSet<String>,
    saved_pos: Option<egui::Pos2>,
) -> Outcome {
    let mut outcome = Outcome::default();
    let screen = ctx.viewport_rect();
    let width = page_width(screen);
    let id = egui::Id::unique("riftclip-page");
    egui::Area::new(id)
        .default_pos(saved_pos.unwrap_or_else(|| centred_pos(ctx)))
        .default_size(vec2(width, (screen.height() * 0.92).min(550.0)))
        .movable(true)
        .constrain(true)
        .order(egui::Order::Foreground)
        .show(ctx, |ui| {
            ui.set_width(width);
            crate::panels::panel_frame().inner_margin(egui::Margin::symmetric(14, 10)).show(ui, |ui| {
                ui.set_width(width - 30.0);
                ui.spacing_mut().item_spacing.y = 4.0;
                let height = (screen.height() * 0.92 - 78.0).max(120.0);
                ui.set_max_height(height + 50.0);
                header(ui, state, &mut outcome);
                egui::ScrollArea::vertical().id_salt("match-roster").max_height(height).auto_shrink([false, true]).show(ui, |ui| {
                    let stacked = ui.available_width() < 740.0;
                    let col = if stacked { ui.available_width() } else { (ui.available_width() - 14.0) * 0.5 };
                    let mut draw_team = |ui: &mut egui::Ui, ally| {
                        ui.vertical(|ui| {
                            ui.set_width(col);
                            team(ui, state, ally, emblems, open_cards, &mut outcome);
                        });
                    };
                    if stacked {
                        draw_team(ui, true);
                        draw_team(ui, false);
                    } else {
                        ui.horizontal_top(|ui| {
                            ui.spacing_mut().item_spacing.x = 14.0;
                            draw_team(ui, true);
                            draw_team(ui, false);
                        });
                    }
                });
            });
        });
    outcome.pos = ctx.memory(|m| m.area_rect(id)).map(|r| r.min);
    outcome
}

fn header(ui: &mut egui::Ui, state: &State, outcome: &mut Outcome) {
    let (rect, _) = ui.allocate_exact_size(vec2(ui.available_width(), 46.0), egui::Sense::hover());
    let y = rect.center().y - 3.0;
    let mut x = rect.left() + 5.0;
    let close = Rect::from_center_size(pos2(rect.right() - 39.0, y), vec2(78.0, 30.0));
    let button =
        egui::Button::new(RichText::new("Close").size(14.0).color(INK)).fill(ROW).stroke(egui::Stroke::new(1.0, EDGE)).corner_radius(7.0);
    outcome.close = ui.place(close, button).clicked();
    let live = !state.live.players.is_empty();
    let title = if live { "Match overview" } else { "Team ranks" };
    x = line(ui, slot(x, y, 180.0), title, 20.0, INK, true).right() + 16.0;
    if state.live.game_time > 0.0 {
        x = line(ui, slot(x, y, 80.0), clock(state.live.game_time), 15.0, NEUTRAL, false).right() + 22.0;
    }
    if live && x + 130.0 < close.left() {
        let kills = |ally| state.live.players.iter().filter(|p| p.ally == ally).map(|p| p.kills).sum::<u32>();
        line(ui, slot(x, y, 36.0), "Kills", 13.0, DIM, false);
        x = line(ui, slot(x + 36.0, y, 92.0), format!("{} – {}", kills(true), kills(false)), 16.0, INK, true).right() + 22.0;
    }
    if (!state.gold.lanes.is_empty() || state.gold.team_diff != 0) && x + 150.0 < close.left() {
        line(ui, slot(x, y, 78.0), "Item gold", 13.0, DIM, false);
        x = line(ui, slot(x + 69.0, y, 90.0), gold_diff(state.gold.team_diff), 16.0, diff_color(state.gold.team_diff), true).right();
    }
    if close.left() - x > 320.0 {
        line(ui, slot(close.left() - 292.0, y, 282.0), "Click a row for items  ·  Names open OP.GG", 12.5, DIM, false);
    }
    ui.painter().hline(rect.x_range(), rect.bottom(), egui::Stroke::new(1.0, EDGE));
}

fn team(
    ui: &mut egui::Ui,
    state: &State,
    ally: bool,
    emblems: &Emblems,
    open_cards: &mut std::collections::HashSet<String>,
    outcome: &mut Outcome,
) {
    let list = cards(state, ally);
    let gold: u32 = list.iter().filter_map(|c| c.live).map(|l| l.item_gold).sum();
    let (r, _) = ui.allocate_exact_size(vec2(ui.available_width(), 34.0), egui::Sense::hover());
    let y = r.center().y;
    let x = r.left() + 8.0;
    line(ui, slot(x, y, 118.0), if ally { "Your team" } else { "Enemy team" }, 15.0, INK, true);
    if gold > 0 {
        ui.painter().text(
            pos2(r.right() - 10.0, y),
            egui::Align2::RIGHT_CENTER,
            format!("{} item gold", gold_k(gold)),
            egui::FontId::proportional(13.0),
            NEUTRAL,
        );
    }
    if list.is_empty() {
        ui.label(RichText::new("Waiting for players…").color(DIM));
    }
    for c in &list {
        card(ui, c, emblems, open_cards, outcome);
    }
}

fn card(ui: &mut egui::Ui, c: &Card, emblems: &Emblems, open_cards: &mut std::collections::HashSet<String>, outcome: &mut Outcome) {
    let key = c.key();
    let open = open_cards.contains(&key);
    let me = c.is_me();
    let opgg = c.rank.map_or("", |r| r.opgg.as_str());
    let width = ui.available_width();
    let tall = ui.ctx().viewport_rect().height() >= 650.0;
    let height = if tall { 72.0 } else { 56.0 };
    let (rect, response) = ui.allocate_exact_size(vec2(width, height), egui::Sense::click());
    let fill = if me {
        MINE
    } else if open || response.hovered() {
        EDGE
    } else {
        ROW
    };
    let painter = ui.painter();
    painter.rect_filled(rect, 8.0, fill);
    if me {
        painter.rect_stroke(rect, 8.0, egui::Stroke::new(1.0, Color32::from_rgb(66, 116, 142)), egui::StrokeKind::Inside);
    }
    let y = rect.center().y;
    let small = width < 490.0;
    let wide = width >= 620.0;
    let icon = if small || !tall { 34.0 } else { 44.0 };
    let pic = Rect::from_center_size(pos2(rect.left() + 10.0 + icon / 2.0, y), vec2(icon, icon));
    portrait(ui, emblems, c.champion(), pic);
    if let Some(l) = c.live {
        if l.dead || l.level > 0 {
            let tag = if l.dead { "Dead".into() } else { l.level.to_string() };
            let badge = Rect::from_center_size(pic.right_bottom() - vec2(6.0, 3.0), vec2(if l.dead { 37.0 } else { 21.0 }, 16.0));
            painter.rect_filled(badge, 4.0, Color32::from_rgb(10, 16, 22));
            painter.text(
                badge.center(),
                egui::Align2::CENTER_CENTER,
                tag,
                egui::FontId::new(11.0, crate::panels::semibold()),
                if l.dead { BAD } else { INK },
            );
        }
    }
    let left = pic.right() + 10.0;
    let end = rect.right() - 30.0;
    let score_x = end - if small { 63.0 } else { 82.0 };
    let mastery_x = score_x
        - if wide {
            105.0
        } else if !small {
            70.0
        } else {
            0.0
        };
    let rank_x = rect.left() + width * if small { 0.414 } else { 0.365 };
    let champ = if c.champion().is_empty() { "Unknown" } else { c.champion() };
    let name = if c.name().is_empty() { "Hidden" } else { c.name() };
    let name_w = rank_x - left - 8.0;
    let champ_rect = line(ui, slot(left, y - 10.0, name_w), champ, if small { 13.0 } else { 15.5 }, if me { FROST } else { INK }, true);
    if me && rank_x - champ_rect.right() > 42.0 && name != "You" {
        line(ui, slot(champ_rect.right() + 7.0, y - 10.0, 32.0), "You", 11.5, FROST, false);
    }
    let mut name_x = left;
    if let Some(tex) = c.rank.filter(|r| wide && r.profile_icon > 0).and_then(|r| emblems.get(&format!("ICON:{}", r.profile_icon))) {
        let pic = Rect::from_center_size(pos2(left + 8.0, y + 10.0), vec2(16.0, 16.0));
        egui::Image::new((tex.id(), pic.size())).corner_radius(8).paint_at(ui, pic);
        name_x += 21.0;
    }
    let name_rect = line(ui, slot(name_x, y + 10.0, rank_x - name_x - 8.0), name, 12.5, NEUTRAL, false);
    if !opgg.is_empty() && response.hovered() && ui.rect_contains_pointer(name_rect) {
        painter.hline(name_rect.x_range(), name_rect.bottom(), egui::Stroke::new(1.0, FROST));
    }
    let cells = |x, end| Rect::from_x_y_ranges(x..=end, rect.y_range());
    rank(ui, c.rank, emblems, cells(rank_x, mastery_x - 4.0));
    if !small {
        if let Some(r) = c.rank {
            mastery_cell(ui, r, emblems, cells(mastery_x, score_x - 3.0));
        }
    }
    if let Some(l) = c.live {
        painter.text(
            pos2(end, y - 10.0),
            egui::Align2::RIGHT_CENTER,
            gold_k(l.item_gold),
            egui::FontId::new(15.0, crate::panels::semibold()),
            INK,
        );
        painter.text(pos2(end, y + 10.0), egui::Align2::RIGHT_CENTER, format!("{} CS", l.cs), egui::FontId::proportional(12.5), DIM);
    }
    let tip = pos2(rect.right() - 14.0, y);
    let sign = if open { -1.0 } else { 1.0 };
    painter.add(egui::Shape::line(
        vec![tip + vec2(-4.0, -2.0 * sign), tip + vec2(0.0, 2.0 * sign), tip + vec2(4.0, -2.0 * sign)],
        egui::Stroke::new(1.5, DIM),
    ));
    if response.hovered() {
        ui.ctx().set_cursor_icon(egui::CursorIcon::PointingHand);
    }
    if response.clicked() {
        if !opgg.is_empty() && response.interact_pointer_pos().is_some_and(|p| name_rect.contains(p)) {
            outcome.open_url = Some(opgg.into());
        } else if open {
            open_cards.remove(&key);
        } else {
            open_cards.insert(key);
        }
    }
    if open {
        egui::Frame::new().fill(Color32::from_rgb(21, 29, 39)).inner_margin(egui::Margin::symmetric(12, 8)).corner_radius(7.0).show(
            ui,
            |ui| {
                ui.set_width(width - 24.0);
                let mut facts = Vec::new();
                if let Some(l) = c.live {
                    facts.push(format!("{} / {} / {} KDA", l.kills, l.deaths, l.assists));
                }
                if let Some(r) = c.rank {
                    if r.account_level > 0 {
                        facts.push(format!("Account level {}", r.account_level));
                    }
                    if small && r.mastery_level > 0 {
                        facts.push(mastery(r.mastery_level, r.mastery_points));
                    }
                }
                if !facts.is_empty() {
                    ui.label(RichText::new(facts.join("   ·   ")).size(12.0).color(DIM));
                }
                let items = c.live.map(|l| l.items.join("  ·  ")).filter(|s| !s.is_empty()).unwrap_or_else(|| "No items yet".into());
                ui.label(RichText::new(items).size(13.0).color(INK));
            },
        );
    }
}

/// Sample live numbers for `--demo-page`, matching the demo rank rows.
pub fn demo_live() -> proto::Live {
    let p =
        |ally: bool, me: bool, name: &str, champ: &str, pos: &str, lv: u32, k: u32, d: u32, a: u32, cs: u32, gold: u32, items: &[&str]| {
            LivePlayer {
                ally,
                is_me: me,
                name: name.into(),
                champion: champ.into(),
                position: pos.into(),
                level: lv,
                kills: k,
                deaths: d,
                assists: a,
                cs,
                item_gold: gold,
                dead: false,
                items: items.iter().map(|s| s.to_string()).collect(),
            }
        };
    let mut players = vec![
        p(true, false, "TopAlly", "Garen", "TOP", 11, 2, 1, 3, 142, 5200, &["Stridebreaker", "Plated Steelcaps", "Phage"]),
        p(true, false, "JungleAlly", "Vi", "JUNGLE", 10, 3, 2, 6, 98, 4600, &["Eclipse", "Mercury's Treads"]),
        p(
            true,
            true,
            "You",
            "Ahri",
            "MIDDLE",
            12,
            5,
            1,
            3,
            160,
            6400,
            &["Luden's Companion", "Sorcerer's Shoes", "Lost Chapter", "Amplifying Tome"],
        ),
        p(true, false, "AdcAlly", "Jinx", "BOTTOM", 10, 4, 3, 2, 151, 5900, &["Kraken Slayer", "Berserker's Greaves"]),
        p(true, false, "SupAlly", "Lulu", "UTILITY", 8, 0, 2, 9, 22, 2900, &["Moonstone Renewer", "Ionian Boots of Lucidity"]),
        p(false, false, "TopFoe", "Darius", "TOP", 11, 3, 2, 1, 150, 5400, &["Trinity Force", "Plated Steelcaps"]),
        p(false, false, "JungleFoe", "Lee Sin", "JUNGLE", 10, 2, 4, 3, 90, 4100, &["Profane Hydra", "Ionian Boots of Lucidity"]),
        p(false, false, "MidFoe", "Zed", "MIDDLE", 10, 1, 4, 2, 133, 4500, &["Youmuu's Ghostblade", "Serrated Dirk"]),
        p(false, false, "", "Caitlyn", "BOTTOM", 9, 2, 2, 1, 139, 4800, &["Infinity Edge", "Berserker's Greaves"]),
        p(false, false, "SupFoe", "Thresh", "UTILITY", 8, 0, 2, 4, 25, 2600, &["Celestial Opposition", "Mobility Boots"]),
    ];
    players[8].dead = true;
    proto::Live { game_time: 1134.0, players }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn live_players_pair_with_their_rank_rows() {
        let mut state = State::default();
        for m in crate::panels::demo_messages() {
            state.apply(m);
        }
        state.live = demo_live();
        let allies = cards(&state, true);
        assert_eq!(allies.len(), 5);
        assert!(allies.iter().all(|c| c.rank.is_some() && c.live.is_some()));
        assert_eq!(allies[2].champion(), "Ahri");
        assert!(allies[2].is_me());
        // Without live numbers (loading screen) the rank rows still show.
        state.live = Default::default();
        assert_eq!(cards(&state, false).len(), 5);
    }

    #[test]
    fn page_lays_out_and_closes() {
        let ctx = egui::Context::default();
        crate::panels::install_fonts(&ctx);
        let mut state = State::default();
        for m in crate::panels::demo_messages() {
            state.apply(m);
        }
        state.live = demo_live();
        let mut open = std::collections::HashSet::new();
        open.insert("Ahri|You".to_string());
        let input = egui::RawInput {
            screen_rect: Some(egui::Rect::from_min_size(egui::Pos2::ZERO, egui::vec2(2560.0, 1440.0))),
            ..Default::default()
        };
        let mut pos = None;
        let mut out = ctx.run_ui(input.clone(), |ui| {
            let ctx = ui.ctx().clone();
            let o = draw(&ctx, &state, &Default::default(), &mut open, None);
            assert!(!o.close);
            pos = o.pos;
        });
        out.textures_delta.clear();
        let r = ctx.memory(|m| m.area_rect(egui::Id::unique("riftclip-page"))).expect("page drawn");
        assert!(r.width() <= 1901.0 && r.height() > 500.0 && r.height() < 1300.0, "page {r:?}");
        assert_eq!(pos, Some(r.min), "the page reports where it is");

        // A page dragged in an earlier game opens where it was left.
        let ctx = egui::Context::default();
        crate::panels::install_fonts(&ctx);
        let mut pos = None;
        let mut out = ctx.run_ui(input, |ui| {
            let ctx = ui.ctx().clone();
            pos = draw(&ctx, &state, &Default::default(), &mut open, Some(egui::pos2(40.0, 300.0))).pos;
        });
        out.textures_delta.clear();
        assert_eq!(pos, Some(egui::pos2(40.0, 300.0)));
    }

    #[test]
    fn row_name_and_close_have_distinct_click_targets() {
        let ctx = egui::Context::default();
        crate::panels::install_fonts(&ctx);
        let mut state = State::new();
        for m in crate::panels::demo_messages() {
            state.apply(m);
        }
        state.live = demo_live();
        let mut open = std::collections::HashSet::new();
        let screen = Rect::from_min_size(egui::Pos2::ZERO, vec2(1366.0, 768.0));
        let mut frame = |events: Vec<egui::Event>| {
            let mut outcome = Outcome::default();
            let mut out = ctx.run_ui(egui::RawInput { screen_rect: Some(screen), events, ..Default::default() }, |ui| {
                outcome = draw(ui.ctx(), &state, &Default::default(), &mut open, None);
            });
            out.textures_delta.clear();
            (outcome, open.contains("Garen|TopAlly"))
        };
        let origin = frame(vec![]).0.pos.unwrap();
        frame(vec![]);
        let mut click = |offset| {
            let pos = origin + offset;
            let button =
                |pressed| egui::Event::PointerButton { pos, button: egui::PointerButton::Primary, pressed, modifiers: Default::default() };
            frame(vec![egui::Event::PointerMoved(pos)]);
            frame(vec![button(true)]);
            frame(vec![button(false)])
        };
        assert!(click(vec2(200.0, 135.0)).1);
        let (result, expanded) = click(vec2(90.0, 145.0));
        assert!(expanded);
        assert_eq!(result.open_url.as_deref(), Some("https://www.op.gg/summoners/na/TopAlly-NA1"));
        assert!(click(vec2(1280.0, 30.0)).0.close);
    }

    #[test]
    fn page_moves_when_its_background_is_dragged() {
        let ctx = egui::Context::default();
        crate::panels::install_fonts(&ctx);
        ctx.all_styles_mut(|s| s.interaction.selectable_labels = false);
        let mut state = State::default();
        for m in crate::panels::demo_messages() {
            state.apply(m);
        }
        state.live = demo_live();
        let mut open = std::collections::HashSet::new();
        let screen = egui::Rect::from_min_size(egui::Pos2::ZERO, egui::vec2(2560.0, 1440.0));
        let start = egui::pos2(200.0, 200.0);
        let mut pos = None;
        let mut frame = |events: Vec<egui::Event>, pos: &mut Option<egui::Pos2>| {
            let input = egui::RawInput { screen_rect: Some(screen), events, ..Default::default() };
            let mut out = ctx.run_ui(input, |ui| {
                let ctx = ui.ctx().clone();
                *pos = draw(&ctx, &state, &Default::default(), &mut open, Some(start)).pos;
            });
            out.textures_delta.clear();
        };
        let press = |p: egui::Pos2, pressed: bool| egui::Event::PointerButton {
            pos: p,
            button: egui::PointerButton::Primary,
            pressed,
            modifiers: Default::default(),
        };
        // Grab the page by the margin inside its frame, drag 300 px right and 100 down.
        let grab = start + egui::vec2(8.0, 8.0);
        frame(vec![], &mut pos);
        frame(vec![egui::Event::PointerMoved(grab)], &mut pos);
        frame(vec![press(grab, true)], &mut pos);
        for step in 1..=10 {
            let p = grab + egui::vec2(30.0, 10.0) * step as f32;
            frame(vec![egui::Event::PointerMoved(p)], &mut pos);
        }
        let end = grab + egui::vec2(300.0, 100.0);
        frame(vec![press(end, false)], &mut pos);
        frame(vec![], &mut pos);
        let moved = pos.expect("page drawn") - start;
        assert!((moved - egui::vec2(300.0, 100.0)).length() < 2.0, "moved {moved:?}");
    }
}
