//! The in-game page: both teams with what the game's own scoreboard doesn't
//! say (rank, mastery, CS a minute, kill participation, when items were
//! finished, gold leads), opened and closed with its hotkey. Unlike the
//! panels it takes the mouse while it is open: rows open to show more, and it
//! has a Close button.

use crate::format::*;
use crate::panels::{line, mastery_cell, portrait, rank, slot, Emblems, EDGE, MINE, ROW};
use crate::State;
use eframe::egui::{self, pos2, vec2, Color32, Rect, RichText};
use proto::{FullItem, LivePlayer, RankRow};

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

/// "1st", "2nd", "3rd", "4th" …
fn nth(n: usize) -> String {
    let end = match (n % 10, n % 100) {
        (1, x) if x != 11 => "st",
        (2, x) if x != 12 => "nd",
        (3, x) if x != 13 => "rd",
        _ => "th",
    };
    format!("{n}{end}")
}

/// Differences in finishing times smaller than this say nothing.
const SAME_TIME: f64 = 15.0;

/// Whether the `n`th full item (from 1) was finished clearly before the lane
/// opponent's `n`th, or while they still have none.
fn finished_first(p: &LivePlayer, foe: Option<&LivePlayer>, n: usize) -> bool {
    let (Some(mine), Some(foe)) = (p.full_items.get(n - 1), foe) else { return false };
    match foe.full_items.get(n - 1) {
        None => true,
        Some(theirs) => mine.at.zip(theirs.at).is_some_and(|(a, b)| b - a >= SAME_TIME),
    }
}

/// "2nd item 1:20 before Darius", for the last item both have finished.
fn item_race(p: &LivePlayer, foe: Option<&LivePlayer>) -> Option<String> {
    let foe = foe?;
    let n = p.full_items.len().min(foe.full_items.len());
    let (a, b) = (p.full_items.get(n.checked_sub(1)?)?.at?, foe.full_items[n - 1].at?);
    Some(match b - a {
        d if d >= SAME_TIME => format!("{} item {} before {}", nth(n), clock(d), foe.champion),
        d if d <= -SAME_TIME => format!("{} item {} after {}", nth(n), clock(-d), foe.champion),
        _ => format!("{} item level with {}", nth(n), foe.champion),
    })
}

fn lane_opponent<'a>(state: &'a State, p: &LivePlayer) -> Option<&'a LivePlayer> {
    state.live.players.iter().find(|o| !p.position.is_empty() && o.ally != p.ally && o.position == p.position)
}

/// Room for one item with its time under it, and how large its picture is.
const ITEM: f32 = 38.0;
const ITEM_PIC: f32 = 28.0;

/// Where a row's columns are, from its left edge: left edges for the rank and
/// mastery, right edges for the numbers. What doesn't fit goes to the details.
#[derive(Clone, Copy)]
struct Cols {
    rank: f32,
    mastery: Option<f32>,
    cs: Option<f32>,
    kills: Option<f32>,
    items: f32,
    /// How many items there is room for; the newest are shown.
    shown: usize,
    lead: Option<f32>,
}

fn cols(width: f32) -> Cols {
    let end = width - 30.0;
    let none = Cols { rank: width * 0.36, mastery: None, cs: None, kills: None, items: end, shown: 2, lead: None };
    if width < 470.0 {
        return none;
    }
    let part = Cols { items: end - 72.0, lead: Some(end), ..none };
    if width < 540.0 {
        return part;
    }
    // Left edge of the items, then each column before them.
    let left = |shown: usize| part.items - ITEM * shown as f32;
    if width < 690.0 {
        let shown = if width < 580.0 { 2 } else { 3 };
        let cs = left(shown) - 12.0;
        return Cols { rank: (cs - 182.0).max(150.0), cs: Some(cs), shown, ..part };
    }
    // The rank's emblem shows from 171 px, once there is room for four items.
    let (shown, rank) = match width {
        w if w >= 825.0 => (5, 178.0),
        w if w >= 795.0 => (4, 178.0),
        w if w >= 735.0 => (4, 128.0),
        _ => (3, 128.0),
    };
    let kills = left(shown) - 12.0;
    let cs = kills - 62.0;
    let mastery = cs - 112.0;
    Cols { rank: mastery - rank, mastery: Some(mastery), cs: Some(cs), kills: Some(kills), shown, ..part }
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
    (screen.width() - 32.0).clamp(1.0, 1720.0)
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
    let fact = |x: f32, label: &str, width: f32, value: String, color, note: Option<String>| {
        if x + 190.0 > close.left() {
            return x;
        }
        let at = line(ui, slot(x, y, width), label, 13.0, DIM, false).right() + 8.0;
        let mut end = line(ui, slot(at, y, 90.0), value, 16.0, color, true).right();
        if let Some(note) = note.filter(|_| end + 170.0 < close.left()) {
            end = line(ui, slot(end + 8.0, y, 150.0), note, 13.0, NEUTRAL, false).right();
        }
        end + 24.0
    };
    if !state.gold.lanes.is_empty() || state.gold.team_diff != 0 {
        let swing = state.live.recent_swing.map(|g| format!("{} in 5 min", gold_diff(g)));
        x = fact(x, "Item gold", 78.0, gold_diff(state.gold.team_diff), diff_color(state.gold.team_diff), swing);
    }
    if live {
        let full = |ally| state.live.players.iter().filter(|p| p.ally == ally).map(|p| p.full_items.len()).sum::<usize>();
        x = fact(x, "Full items", 78.0, format!("{} – {}", full(true), full(false)), INK, None);
    }
    if close.left() - x > 320.0 {
        line(ui, slot(close.left() - 292.0, y, 282.0), "Click a row for more  ·  Names open OP.GG", 12.5, DIM, false);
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
    let (r, _) = ui.allocate_exact_size(vec2(ui.available_width(), 34.0), egui::Sense::hover());
    let y = r.center().y;
    let x = r.left();
    let c = cols(r.width());
    line(ui, slot(x + 8.0, y, c.rank - 14.0), if ally { "Your team" } else { "Enemy team" }, 15.0, INK, true);
    if !list.is_empty() {
        line(ui, slot(x + c.rank, y, 60.0), "Rank", 12.0, DIM, false);
        if let Some(m) = c.mastery {
            line(ui, slot(x + m, y, 60.0), "Mastery", 12.0, DIM, false);
        }
    }
    if list.iter().any(|c| c.live.is_some()) {
        let lanes = list.iter().any(|c| c.live.is_some_and(|l| l.lane_gold.is_some()));
        let names = [(c.cs, "CS / min"), (c.kills, "Kill part."), (Some(c.items), "Full items"), (c.lead, if lanes { "Gold lead" } else { "Item gold" })];
        for (at, name) in names.into_iter().filter_map(|(at, name)| Some((at?, name))) {
            right(ui, pos2(x + at, y), name, 12.0, DIM, false);
        }
    }
    if list.is_empty() {
        ui.label(RichText::new("Waiting for players…").color(DIM));
    }
    for c in &list {
        card(ui, state, c, emblems, open_cards, outcome);
    }
}

/// One line of text ending at `at`.
fn right(ui: &egui::Ui, at: egui::Pos2, text: impl ToString, size: f32, color: Color32, bold: bool) {
    let family = if bold { crate::panels::semibold() } else { egui::FontFamily::Proportional };
    ui.painter().text(at, egui::Align2::RIGHT_CENTER, text, egui::FontId::new(size, family), color);
}

fn card(ui: &mut egui::Ui, state: &State, c: &Card, emblems: &Emblems, open_cards: &mut std::collections::HashSet<String>, outcome: &mut Outcome) {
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
    let wide = width >= 690.0;
    let icon = if small || !tall { 34.0 } else { 44.0 };
    let pic = Rect::from_center_size(pos2(rect.left() + 10.0 + icon / 2.0, y), vec2(icon, icon));
    portrait(ui, emblems, c.champion(), pic);
    let left = pic.right() + 10.0;
    let at = cols(width);
    let rank_x = rect.left() + at.rank;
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
    let numbers = rect.left() + at.cs.map_or(at.items - ITEM * at.shown as f32 - 6.0, |x| x - 52.0);
    rank(ui, c.rank, emblems, cells(rank_x, at.mastery.map_or(numbers, |m| rect.left() + m) - 6.0));
    if let Some((r, x)) = c.rank.zip(at.mastery) {
        mastery_cell(ui, r, emblems, cells(rect.left() + x, numbers));
    }
    let foe = c.live.and_then(|l| lane_opponent(state, l));
    if let Some(l) = c.live {
        numbers_cells(ui, l, foe, emblems, &at, pos2(rect.left(), y));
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
                let wrapped = |ui: &mut egui::Ui, text: String, size, color| {
                    ui.add(egui::Label::new(RichText::new(text).size(size).color(color)).wrap());
                };
                if let Some(l) = c.live {
                    let done: Vec<_> =
                        l.full_items.iter().map(|i| format!("{} {}", i.name, i.at.map_or_else(|| "(earlier)".into(), clock))).collect();
                    wrapped(ui, if done.is_empty() { "No full item yet".into() } else { done.join("   ·   ") }, 13.0, INK);
                }
                let facts = facts(c, foe, &at);
                if !facts.is_empty() {
                    wrapped(ui, facts.join("   ·   "), 12.0, DIM);
                }
            },
        );
    }
}

/// An item's picture; its first letter until that has arrived.
fn item_picture(ui: &egui::Ui, emblems: &Emblems, item: &FullItem, rect: Rect) {
    if let Some(tex) = emblems.get(&format!("ITEM:{}", item.id)) {
        egui::Image::new((tex.id(), rect.size())).corner_radius(6).paint_at(ui, rect);
    } else {
        ui.painter().rect_filled(rect, 6.0, EDGE);
        let letter: String = item.name.chars().take(1).collect();
        ui.painter().text(rect.center(), egui::Align2::CENTER_CENTER, letter, egui::FontId::new(13.0, crate::panels::semibold()), NEUTRAL);
    }
}

/// A row's numbers, right-aligned under their captions. Only my team's are
/// coloured against the lane opponent, so green is always good for me.
fn numbers_cells(ui: &egui::Ui, l: &LivePlayer, foe: Option<&LivePlayer>, emblems: &Emblems, at: &Cols, origin: egui::Pos2) {
    let (top, below) = (origin.y - 9.0, origin.y + 10.0);
    let mine = |color| if l.ally { color } else { NEUTRAL };
    // CS says nothing about a support.
    let support = l.position == "UTILITY";
    if let Some(x) = at.cs.map(|x| origin.x + x) {
        let text = l.cs_min.map_or("—".into(), |v| format!("{v:.1}"));
        let lane = l.lane_cs.filter(|_| !support);
        right(ui, pos2(x, if lane.is_some() { top } else { origin.y }), text, 15.0, if support { DIM } else { INK }, true);
        if let Some(d) = lane {
            let (text, color) = match d {
                d if d >= 0.2 => (format!("+{d:.1}"), mine(GOOD)),
                d if d <= -0.2 => (format!("-{:.1}", -d), mine(BAD)),
                _ => ("even".into(), DIM),
            };
            right(ui, pos2(x, below), text, 12.5, color, false);
        }
    }
    if let Some(x) = at.kills {
        right(ui, pos2(origin.x + x, origin.y), l.kill_share.map_or("—".into(), |v| format!("{v:.0}%")), 15.0, INK, true);
    }
    // Full items in the order finished, each over its time.
    let (x, n) = (origin.x + at.items, l.full_items.len());
    if n == 0 {
        right(ui, pos2(x, origin.y), "none yet", 12.5, DIM, false);
    }
    let color = |n: usize| match foe {
        Some(_) if l.ally && finished_first(l, foe, n) => GOOD,
        Some(f) if l.ally && f.full_items.len() >= n && finished_first(f, Some(l), n) => BAD,
        _ => NEUTRAL,
    };
    for (i, item) in l.full_items.iter().enumerate().skip(n.saturating_sub(at.shown)) {
        let middle = x - ITEM * (n - 1 - i) as f32 - ITEM_PIC / 2.0;
        item_picture(ui, emblems, item, Rect::from_center_size(pos2(middle, origin.y - 8.0), vec2(ITEM_PIC, ITEM_PIC)));
        ui.painter().text(
            pos2(middle, origin.y + 16.0),
            egui::Align2::CENTER_CENTER,
            item.at.map_or_else(|| "done".into(), clock),
            egui::FontId::new(11.0, crate::panels::semibold()),
            color(i + 1),
        );
    }
    if let Some(x) = at.lead.map(|x| origin.x + x) {
        match l.lane_gold {
            Some(g) => {
                right(ui, pos2(x, top), gold_diff(g), 15.0, mine(diff_color(g)), true);
                right(ui, pos2(x, below), format!("of {}", gold_k(l.item_gold)), 12.5, DIM, false);
            }
            None => right(ui, pos2(x, origin.y), gold_k(l.item_gold), 15.0, INK, true),
        }
    }
}

/// The smaller facts of an open row, with whatever had no room as a column.
fn facts(c: &Card, foe: Option<&LivePlayer>, at: &Cols) -> Vec<String> {
    let mut out = Vec::new();
    if let Some(l) = c.live {
        out.extend(item_race(l, foe));
        if at.lead.is_none() {
            out.extend(l.lane_gold.map(|g| format!("{} item gold on their lane", gold_diff(g))));
        }
        out.extend(l.recent_gold.filter(|g| *g > 0).map(|g| format!("{} of items in 5 min", gold_diff(g))));
        if l.parts_gold > 0 {
            out.push(format!("{} in boots and parts", gold_k(l.parts_gold)));
        }
        if at.cs.is_none() {
            out.extend(l.cs_min.map(|v| format!("{v:.1} CS a minute")));
        }
        if at.kills.is_none() {
            out.extend(l.kill_share.map(|v| format!("{v:.0}% kill participation")));
        }
        out.extend(l.vision_min.map(|v| format!("{v:.1} vision a minute")));
    }
    if let Some(r) = c.rank {
        if at.mastery.is_none() && r.mastery_level > 0 {
            out.push(mastery(r.mastery_level, r.mastery_points));
        }
        if r.account_level > 0 {
            out.push(format!("Account level {}", r.account_level));
        }
    }
    out
}

/// Sample live numbers for `--demo-page`, matching the demo rank rows.
pub fn demo_live() -> proto::Live {
    // CS a minute, kill share, vision a minute, gold in parts, items (gold,
    // id, name, seconds).
    type Sample<'a> = (&'a str, &'a str, &'a str, f32, f32, f32, u32, &'a [(u32, u32, &'a str, f64)]);
    let samples: [Sample; 10] = [
        ("TopAlly", "Garen", "TOP", 7.5, 36.0, 0.5, 2200, &[(3000, 6631, "Stridebreaker", 802.0)]),
        ("JungleAlly", "Vi", "JUNGLE", 5.2, 64.0, 0.9, 1700, &[(2900, 6692, "Eclipse", 851.0)]),
        ("You", "Ahri", "MIDDLE", 8.4, 57.0, 0.8, 700, &[(2750, 6655, "Luden's Companion", 688.0), (3000, 4645, "Shadowflame", 1090.0)]),
        ("AdcAlly", "Jinx", "BOTTOM", 8.0, 43.0, 0.4, 2800, &[(3100, 6672, "Kraken Slayer", 763.0)]),
        ("SupAlly", "Lulu", "UTILITY", 1.2, 64.0, 2.1, 700, &[(2200, 6617, "Moonstone Renewer", 941.0)]),
        ("TopFoe", "Darius", "TOP", 7.9, 50.0, 0.4, 1950, &[(3333, 3078, "Trinity Force", 745.0)]),
        ("JungleFoe", "Lee Sin", "JUNGLE", 4.8, 63.0, 1.0, 1250, &[(2850, 6698, "Profane Hydra", 902.0)]),
        ("MidFoe", "Zed", "MIDDLE", 7.0, 38.0, 0.6, 1750, &[(2750, 3142, "Youmuu's Ghostblade", 801.0)]),
        ("", "Caitlyn", "BOTTOM", 7.3, 38.0, 0.5, 1400, &[(3450, 3031, "Infinity Edge", 770.0)]),
        ("SupFoe", "Thresh", "UTILITY", 1.3, 50.0, 1.8, 2600, &[]),
    ];
    let gold = |s: &Sample| s.6 + s.7.iter().map(|i| i.0).sum::<u32>();
    let players = samples
        .iter()
        .enumerate()
        .map(|(n, s)| {
            let foe = &samples[(n + 5) % 10];
            LivePlayer {
                ally: n < 5,
                is_me: n == 2,
                name: s.0.into(),
                champion: s.1.into(),
                position: s.2.into(),
                item_gold: gold(s),
                lane_gold: Some(gold(s) as i64 - gold(foe) as i64),
                recent_gold: Some(s.7.iter().filter(|i| i.3 > 834.0).map(|i| i.0 as i64 / 2).sum::<i64>() + 650),
                parts_gold: s.6,
                cs_min: Some(s.3),
                lane_cs: Some(s.3 - foe.3),
                kill_share: Some(s.4),
                vision_min: Some(s.5),
                full_items: s.7.iter().map(|i| FullItem { id: i.1, name: i.2.into(), at: Some(i.3) }).collect(),
            }
        })
        .collect();
    proto::Live { players, recent_swing: Some(1350) }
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
    fn full_items_are_compared_with_the_lane_opponents() {
        let item = |at| FullItem { id: 1, name: "X".into(), at };
        let with = |items: Vec<FullItem>| LivePlayer { champion: "Darius".into(), full_items: items, ..Default::default() };
        let me = with(vec![item(Some(700.0)), item(Some(1090.0))]);
        let foe = with(vec![item(Some(780.0))]);
        assert!(finished_first(&me, Some(&foe), 1) && finished_first(&me, Some(&foe), 2));
        assert!(!finished_first(&foe, Some(&me), 1) && !finished_first(&me, None, 1));
        assert!(!finished_first(&with(vec![item(Some(770.0))]), Some(&foe), 1), "ten seconds is no difference");
        assert!(!finished_first(&with(vec![item(None)]), Some(&foe), 1), "nothing is claimed about an unknown time");
        assert_eq!(item_race(&me, Some(&foe)).as_deref(), Some("1st item 1:20 before Darius"));
        assert_eq!(item_race(&foe, Some(&me)).as_deref(), Some("1st item 1:20 after Darius"));
        assert_eq!(item_race(&with(vec![]), Some(&foe)), None);
        assert_eq!([1, 2, 3, 4, 11, 21].map(nth), ["1st", "2nd", "3rd", "4th", "11th", "21st"]);
    }

    #[test]
    fn columns_never_overlap_at_any_width() {
        for w in 360..=860 {
            let w = w as f32;
            let c = cols(w);
            assert!(c.rank >= 118.0, "room for the name at {w}: {}", c.rank);
            let mut end = c.rank + 105.0; // the narrowest rank and record
            if let Some(m) = c.mastery {
                assert!(m >= end, "mastery at {w}");
                end = m + 60.0;
            }
            for (at, need) in [(c.cs, 50.0), (c.kills, 52.0), (Some(c.items), ITEM * c.shown as f32), (c.lead, 58.0)] {
                let Some(at) = at else { continue };
                assert!(at - need >= end - 0.01, "a column at {w} starts at {} before {end}", at - need);
                end = at;
            }
            assert!(end <= w - 30.0);
        }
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
