//! Draws the two panels.

use crate::format::*;
use crate::State;
use eframe::egui::{self, pos2, vec2, Color32, FontFamily, Rect};
use proto::{Gold, GoldLane, Message, RankRow};

/// Inter, regular (the default) and semibold.
const INTER: &[u8] = include_bytes!("../fonts/Inter-Regular.otf");
const INTER_SEMIBOLD: &[u8] = include_bytes!("../fonts/Inter-SemiBold.otf");

/// Use Inter like the library window. egui's own fonts stay behind it for
/// characters Inter's subset lacks (names in other scripts).
pub fn install_fonts(ctx: &egui::Context) {
    let mut fonts = egui::FontDefinitions::default();
    fonts.font_data.insert("inter".into(), std::sync::Arc::new(egui::FontData::from_static(INTER)));
    fonts.font_data.insert("inter-semibold".into(), std::sync::Arc::new(egui::FontData::from_static(INTER_SEMIBOLD)));
    let fallback = fonts.families.get(&FontFamily::Proportional).cloned().unwrap_or_default();
    fonts.families.entry(FontFamily::Proportional).or_default().insert(0, "inter".into());
    fonts.families.insert(semibold(), std::iter::once("inter-semibold".to_string()).chain(fallback).collect());
    ctx.set_fonts(fonts);
}

pub(crate) fn semibold() -> FontFamily {
    FontFamily::Name("semibold".into())
}

/// Shared surface for both views. No full-screen scrim over the game.
pub(crate) fn panel_frame() -> egui::Frame {
    egui::Frame::new()
        .fill(Color32::from_rgba_unmultiplied(16, 22, 31, 248))
        .stroke(egui::Stroke::new(1.0, EDGE))
        .corner_radius(13.0)
        .inner_margin(egui::Margin::symmetric(10, 8))
}

pub type Emblems = std::collections::HashMap<String, egui::TextureHandle>;
pub const EDGE: Color32 = Color32::from_rgb(50, 62, 76);
pub const MINE: Color32 = Color32::from_rgb(28, 54, 71);
pub const ROW: Color32 = Color32::from_rgb(25, 33, 44);

/// Paint one bounded line and return only its visible extent for link hit testing.
pub fn line(ui: &egui::Ui, bounds: Rect, text: impl Into<String>, size: f32, color: Color32, bold: bool) -> Rect {
    if bounds.width() <= 0.0 {
        return Rect::NOTHING;
    }
    let family = if bold { semibold() } else { FontFamily::Proportional };
    let mut job = egui::text::LayoutJob::simple_singleline(text.into(), egui::FontId::new(size, family), color);
    job.wrap.max_width = bounds.width();
    job.wrap.max_rows = 1;
    job.wrap.break_anywhere = true;
    let galley = ui.painter().layout_job(job);
    let pos = pos2(bounds.left(), bounds.center().y - galley.size().y / 2.0);
    let rect = Rect::from_min_size(pos, galley.size()).intersect(bounds);
    ui.painter().with_clip_rect(bounds).galley(pos, galley, color);
    rect
}

pub fn slot(x: f32, y: f32, width: f32) -> Rect {
    Rect::from_min_size(pos2(x, y - 12.0), vec2(width, 24.0))
}

pub fn emblem(ui: &egui::Ui, emblems: &Emblems, key: &str, rect: Rect) {
    if let Some(tex) = emblems.get(key) {
        let [w, h] = tex.size();
        let scale = (rect.width() / w.max(1) as f32).min(rect.height() / h.max(1) as f32);
        let size = vec2(w as f32 * scale, h as f32 * scale);
        egui::Image::new((tex.id(), size)).paint_at(ui, Rect::from_center_size(rect.center(), size));
    }
}

pub fn portrait(ui: &egui::Ui, emblems: &Emblems, champion: &str, rect: Rect) {
    let radius = (rect.width() * 0.21) as u8;
    if let Some(tex) = emblems.get(&format!("CHAMP:{champion}")) {
        egui::Image::new((tex.id(), rect.size())).corner_radius(radius).paint_at(ui, rect);
    } else {
        ui.painter().rect_filled(rect, radius, EDGE);
        let letter = champion.chars().next().unwrap_or('?').to_uppercase().to_string();
        ui.painter().text(rect.center(), egui::Align2::CENTER_CENTER, letter, egui::FontId::new(rect.width() * 0.43, semibold()), NEUTRAL);
    }
}

/// The rank and record share a column, so wins never shift the next player.
pub fn rank(ui: &egui::Ui, r: Option<&RankRow>, emblems: &Emblems, rect: Rect) {
    let tier = r.map_or("", |r| r.tier.as_str());
    let name = r.map(|r| r.rank.as_str()).filter(|s| !s.is_empty()).unwrap_or("—");
    let record = r.map(|r| win_rate(r.win_rate, r.games, r.wins)).unwrap_or_default();
    let mut x = rect.left();
    let y = rect.center().y;
    if rect.width() >= 171.0 {
        emblem(ui, emblems, tier, Rect::from_center_size(pos2(x + 16.0, y), vec2(32.0, 32.0)));
        x += 36.0;
    }
    let w = rect.right() - x;
    let size = if w < 127.0 { 12.0 } else { 13.0 };
    line(ui, slot(x, y - 8.0, w), name, size, tier_color(tier), true);
    line(
        ui,
        slot(x, y + 9.0, w),
        if record.is_empty() { "—".to_string() } else { record },
        12.0,
        win_rate_color(r.and_then(|r| r.win_rate)),
        false,
    );
}

fn ranks_panel(ui: &mut egui::Ui, rows: &[RankRow], emblems: &Emblems, width: f32) {
    let both = rows.iter().any(|r| r.ally) && rows.iter().any(|r| !r.ally);
    let col = if both { (width - 14.0) * 0.5 } else { width };
    let mut origin = ui.cursor().min;
    let count = rows.iter().filter(|r| r.ally).count();
    let height = 27.0 + 42.0 * count.max(rows.len() - count) as f32;
    ui.allocate_space(vec2(width, height));
    for ally in [true, false] {
        if !rows.iter().any(|r| r.ally == ally) {
            continue;
        }
        let x = origin.x + 8.0;
        let rank_x = origin.x + col * 0.405;
        let mastery_x = origin.x + col * 0.765;
        let y = origin.y + 11.0;
        line(ui, slot(x, y, rank_x - x), if ally { "Your team" } else { "Enemy team" }, 13.0, INK, true);
        line(ui, slot(rank_x, y, 110.0), "Rank / record", 12.0, DIM, false);
        line(ui, slot(mastery_x, y, col * 0.235), "Mastery", 12.0, DIM, false);
        for (i, r) in rows.iter().filter(|r| r.ally == ally).enumerate() {
            let y = origin.y + 47.0 + 42.0 * i as f32;
            let row = Rect::from_min_size(pos2(origin.x, y - 20.0), vec2(col, 40.0));
            ui.painter().rect_filled(row, 6.0, if r.is_me { MINE } else { ROW });
            let who = if r.champion.is_empty() { "Unknown" } else { &r.champion };
            let name = if r.name.is_empty() { "Hidden" } else { &r.name };
            let mut left = x;
            if col >= 345.0 {
                portrait(ui, emblems, &r.champion, Rect::from_center_size(pos2(x + 14.0, y), vec2(28.0, 28.0)));
                left += 36.0;
            }
            line(ui, slot(left, y - 8.0, rank_x - left - 6.0), who, 13.0, if r.is_me { FROST } else { INK }, true);
            line(ui, slot(left, y + 9.0, rank_x - left - 6.0), name, 12.0, DIM, false);
            rank(ui, Some(r), emblems, Rect::from_x_y_ranges(rank_x..=mastery_x - 6.0, row.y_range()));
            mastery_cell(ui, r, emblems, Rect::from_x_y_ranges(mastery_x..=row.right() - 3.0, row.y_range()));
        }
        origin.x += col + 14.0;
    }
}

pub fn mastery_cell(ui: &egui::Ui, r: &RankRow, emblems: &Emblems, rect: Rect) {
    let crest = format!("MASTERY{}", r.mastery_level.clamp(0, 10));
    let mut x = rect.left();
    let y = rect.center().y;
    if rect.width() >= 85.0 {
        emblem(ui, emblems, &crest, Rect::from_center_size(pos2(x + 13.0, y), vec2(26.0, 28.0)));
        x += 30.0;
    }
    let known = r.mastery_level > 0 || r.mastery_points > 0;
    let level = if known { format!("M{}", r.mastery_level) } else { "—".into() };
    let pts = if known { mastery_points(r.mastery_points) } else { String::new() };
    line(ui, slot(x, y - 8.0, rect.right() - x), level, 13.0, NEUTRAL, true);
    line(ui, slot(x, y + 9.0, rect.right() - x), pts, 12.0, DIM, false);
}

/// One small number centred at `at`.
fn gold_tag(ctx: &egui::Context, id: &str, at: egui::Pos2, label: Option<&str>, diff: i64) {
    gold_tag_par(ctx, id, at, label, diff, None, 0.0);
}

/// A gold number, with my lane's par and win chance under it when given.
fn gold_tag_par(
    ctx: &egui::Context,
    id: &str,
    at: egui::Pos2,
    label: Option<&str>,
    diff: i64,
    par: Option<&proto::LanePar>,
    row_height: f32,
) {
    // Pin the number to the configured scoreboard row, even when par arrives.
    let inline = par.is_some() && row_height < 45.0;
    let size = if inline {
        vec2(196.0, 24.0)
    } else if par.is_some() {
        vec2(144.0, 42.0)
    } else if label.is_some() {
        vec2(108.0, 26.0)
    } else {
        vec2(68.0, 24.0)
    };
    let top = if label.is_some() { 13.0 } else { 12.0 };
    egui::Area::new(egui::Id::unique(id)).fixed_pos(at - vec2(size.x / 2.0, top)).default_size(size).interactable(false).show(ctx, |ui| {
        let (rect, _) = ui.allocate_exact_size(size, egui::Sense::hover());
        let painter = ui.painter();
        painter.rect_filled(rect, 6.0, Color32::from_rgba_unmultiplied(12, 18, 26, 246));
        painter.rect_stroke(rect, 6.0, egui::Stroke::new(1.0, EDGE), egui::StrokeKind::Inside);
        let center = rect.center_top() + vec2(0.0, top);
        let mut number = center;
        if let Some(label) = label {
            painter.text(center - vec2(29.0, 0.0), egui::Align2::CENTER_CENTER, label, egui::FontId::proportional(12.0), NEUTRAL);
            number.x += 18.0;
        }
        painter.text(number, egui::Align2::CENTER_CENTER, gold_diff(diff), egui::FontId::new(14.0, semibold()), diff_color(diff));
        if let Some(p) = par {
            let font = egui::FontId::proportional(11.5);
            if inline {
                painter.text(
                    center - vec2(32.0, 0.0),
                    egui::Align2::RIGHT_CENTER,
                    format!("Par {}", gold_diff(p.par)),
                    font.clone(),
                    NEUTRAL,
                );
                painter.text(center + vec2(32.0, 0.0), egui::Align2::LEFT_CENTER, format!("{:.0}% win", p.win_pct), font, NEUTRAL);
            } else {
                let detail = format!("Par {}  ·  {:.0}% win", gold_diff(p.par), p.win_pct);
                painter.text(center + vec2(0.0, 17.0), egui::Align2::CENTER_CENTER, detail, font, NEUTRAL);
            }
        }
    });
}

/// Gold differences between each pair of lane opponents on the Tab
/// scoreboard, plus the team total above the rows.
fn gold_on_scoreboard(ctx: &egui::Context, state: &State, screen: egui::Rect) {
    let sb = state.scoreboard;
    let point = |fy: f32| egui::pos2(screen.width() * sb.x.clamp(0.0, 1.0), screen.height() * fy.clamp(0.0, 1.0));
    for lane in &state.gold.lanes {
        let id = format!("gold-row-{}", lane.row);
        let par = state.gold.par.as_ref().filter(|p| p.row == lane.row);
        gold_tag_par(ctx, &id, point(sb.first_row + sb.row_step * lane.row as f32), None, lane.diff, par, sb.row_step * screen.height());
    }
    gold_tag(ctx, "gold-team", point(sb.total_y), Some("Team"), state.gold.team_diff);
}

/// Draw the panels. Returns the rank panel's new place (fractions of the
/// screen) when a drag of it has just ended.
/// What the user did to the rank panel this frame.
#[derive(Default)]
pub struct PanelEvents {
    /// Dragged to a new place (fractions of the screen).
    pub moved: Option<(f32, f32)>,
    /// Its close button was clicked.
    pub closed: bool,
}

pub fn draw(ctx: &egui::Context, state: &mut State, emblems: &Emblems) -> PanelEvents {
    let screen = ctx.viewport_rect();
    let at = |frac: (f32, f32)| egui::pos2(screen.width() * frac.0.clamp(0.0, 0.95), screen.height() * frac.1.clamp(0.0, 0.95));
    let mut moved = None;
    let mut closed = false;

    if state.show_ranks && !state.rows.is_empty() {
        // Draggable with the mouse: the overlay only takes the mouse while
        // the pointer is on the panel (see `State::over_ranks`).
        let both = state.rows.iter().any(|r| r.ally) && state.rows.iter().any(|r| !r.ally);
        let width = (screen.width() - 18.0).clamp(1.0, if both { 1020.0 } else { 510.0 });
        let mut pos = at(state.ranks_pos);
        pos.x = pos.x.min(screen.right() - width - 9.0);
        let shown = egui::Area::new(egui::Id::unique("ranks"))
            .fixed_pos(pos)
            .sense(egui::Sense::drag())
            .show(ctx, |ui| {
                panel_frame().show(ui, |ui| {
                    ranks_panel(ui, &state.rows, emblems, width - 22.0);
                });
            });
        let r = &shown.response;
        if r.hovered() || r.dragged() {
            ctx.set_cursor_icon(if r.dragged() { egui::CursorIcon::Grabbing } else { egui::CursorIcon::Grab });
        }
        if r.dragged() {
            state.ranks_dragging = true;
            let d = r.drag_delta();
            let p = at(state.ranks_pos) + d;
            state.ranks_pos = ((p.x / screen.width()).clamp(0.0, 0.95), (p.y / screen.height()).clamp(0.0, 0.95));
        }
        if r.drag_stopped() {
            state.ranks_dragging = false;
            moved = Some(state.ranks_pos);
        }
        // A close button on the top-right corner, for when the panel stays up.
        let close = egui::Area::new(egui::Id::unique("ranks-close"))
            .fixed_pos(r.rect.right_top() + egui::vec2(-26.0, 4.0))
            .order(egui::Order::Foreground)
            .show(ctx, |ui| {
                ui.add(egui::Button::new(egui::RichText::new("✕").size(13.0).color(egui::Color32::from_gray(220))).fill(egui::Color32::from_black_alpha(140)).min_size(egui::vec2(22.0, 20.0)))
                    .on_hover_text("Hide the ranks (Tab shows them again)")
            });
        if close.inner.clicked() {
            closed = true;
            state.show_ranks = false;
            state.ranks_dragging = false;
        }
        let ppp = ctx.pixels_per_point();
        let rect = r.rect;
        state.ranks_rect = Some([rect.left() * ppp, rect.top() * ppp, rect.right() * ppp, rect.bottom() * ppp]);
    } else {
        state.ranks_rect = None;
        state.ranks_dragging = false;
    }
    if state.gold_visible() {
        gold_on_scoreboard(ctx, state, screen);
    }
    PanelEvents { moved, closed }
}

/// Sample content for `--demo`.
pub fn demo_messages() -> Vec<Message> {
    let row = |ally: bool, me: bool, name: &str, champ: &str, rank: &str, tier: &str, wr: f32, games: u32| RankRow {
        ally,
        is_me: me,
        name: name.into(),
        champion: champ.into(),
        rank: rank.into(),
        tier: tier.into(),
        // Like the real data: a win rate for me, wins only for everyone else.
        win_rate: (me && games > 0).then_some(wr),
        games,
        wins: (games as f32 * wr / 100.0) as u32,
        // Sample mastery: more games, more points.
        mastery_level: if games > 0 { (games as i64 / 40 + 1).min(10) } else { 0 },
        mastery_points: games as i64 * 1_150,
        opgg: if name.is_empty() { String::new() } else { format!("https://www.op.gg/summoners/na/{name}-NA1") },
        // Sample account level.
        account_level: if name.is_empty() { 0 } else { 30 + games * 2 },
        // Sample icon ids; their images come with --emblems as icon-<id>.png.
        profile_icon: if name.is_empty() { 0 } else { [29, 588, 4568, 5208, 785, 1665, 3505, 4884, 23, 6][(games % 10) as usize] },
    };
    let lane = |pos: &str, row: u32, diff: i64| GoldLane { position: pos.into(), diff, row, ..Default::default() };
    vec![
        Message::Ranks {
            rows: vec![
                row(true, false, "TopAlly", "Garen", "Gold II 45 LP", "GOLD", 52.0, 120),
                row(true, false, "JungleAlly", "Vi", "Platinum IV 3 LP", "PLATINUM", 57.0, 88),
                row(true, true, "You", "Ahri", "Emerald III 71 LP", "EMERALD", 61.0, 203),
                row(true, false, "AdcAlly", "Jinx", "Unranked", "", 0.0, 0),
                row(true, false, "SupAlly", "Lulu", "Silver I 90 LP", "SILVER", 43.0, 61),
                row(false, false, "TopFoe", "Darius", "Diamond IV 12 LP", "DIAMOND", 55.0, 310),
                row(false, false, "JungleFoe", "Lee Sin", "Master 312 LP", "MASTER", 58.0, 420),
                row(false, false, "MidFoe", "Zed", "Gold I 0 LP", "GOLD", 49.0, 75),
                row(false, false, "", "Caitlyn", "", "", 0.0, 0),
                row(false, false, "SupFoe", "Thresh", "Bronze II 20 LP", "BRONZE", 47.0, 34),
            ],
        },
        Message::Gold(Gold {
            par: Some(proto::LanePar { row: 2, par: 1450, win_pct: 56.0 }),
            lanes: vec![
                lane("TOP", 0, -200),
                lane("JUNGLE", 1, 500),
                lane("MIDDLE", 2, 1900),
                lane("BOTTOM", 3, 1100),
                lane("UTILITY", 4, 300),
            ],
            team_diff: 3600,
        }),
        Message::Show { ranks: true, gold: true },
    ]
}

#[cfg(test)]
mod tag_tests {
    use super::*;

    /// Lay out one gold tag on a fresh frame and return its box.
    fn tag_box(par: Option<proto::LanePar>) -> egui::Rect {
        let ctx = egui::Context::default();
        install_fonts(&ctx);
        let input = egui::RawInput {
            screen_rect: Some(egui::Rect::from_min_size(egui::Pos2::ZERO, egui::vec2(2560.0, 1440.0))),
            ..Default::default()
        };
        let mut out = ctx.run_ui(input, |ui| {
            let ctx = ui.ctx().clone();
            gold_tag_par(&ctx, "t", egui::pos2(1280.0, 500.0), None, 1250, par.as_ref(), 64.0);
        });
        out.textures_delta.clear(); // no renderer here
        ctx.memory(|m| m.area_rect(egui::Id::unique("t"))).expect("the tag was drawn")
    }

    /// Several frames in a row, as in a game: the number grows from 0 and
    /// the par line arrives later. Returns the box after each frame.
    fn tag_boxes(frames: &[(i64, Option<proto::LanePar>)], zoom: f32) -> Vec<egui::Rect> {
        let ctx = egui::Context::default();
        install_fonts(&ctx);
        ctx.set_zoom_factor(zoom);
        frames
            .iter()
            .map(|(diff, par)| {
                let input = egui::RawInput {
                    screen_rect: Some(egui::Rect::from_min_size(egui::Pos2::ZERO, egui::vec2(2560.0, 1440.0))),
                    ..Default::default()
                };
                let mut out = ctx.run_ui(input, |ui| {
                    let ctx = ui.ctx().clone();
                    gold_tag_par(&ctx, "t", egui::pos2(900.0, 500.0), None, *diff, par.as_ref(), 64.0);
                });
                out.textures_delta.clear();
                ctx.memory(|m| m.area_rect(egui::Id::unique("t"))).expect("drawn")
            })
            .collect()
    }

    #[test]
    fn par_and_scoreboard_rows_fit_at_extra_large_scale() {
        let mut state = State::new();
        for m in demo_messages() {
            state.apply(m);
        }
        state.show_ranks = false;
        state.demo = true;
        let ctx = egui::Context::default();
        install_fonts(&ctx);
        let screen = Rect::from_min_size(egui::Pos2::ZERO, vec2(853.0, 480.0));
        let input = egui::RawInput { screen_rect: Some(screen), ..Default::default() };
        for _ in 0..2 {
            let mut out = ctx.run_ui(input.clone(), |ui| { draw(ui.ctx(), &mut state, &Default::default()); });
            out.textures_delta.clear();
        }
        let mut last = ctx.memory(|m| m.area_rect(egui::Id::unique("gold-team"))).unwrap();
        for i in 0..5 {
            let row = ctx.memory(|m| m.area_rect(egui::Id::unique(format!("gold-row-{i}")))).unwrap();
            assert!(last.bottom() <= row.top(), "{last:?} overlaps {row:?}");
            assert!((row.center().x - screen.center().x).abs() <= 1.0);
            last = row;
        }
    }

    #[test]
    fn gold_numbers_stay_flat_as_they_change() {
        let par = Some(proto::LanePar { row: 2, par: 1450, win_pct: 46.0 });
        let frames = [(0, None), (0, None), (40, None), (1250, None), (1250, par.clone()), (-12_400, par.clone()), (5, None)];
        for zoom in [1.0, 1.25, 1.5] {
            for (i, r) in tag_boxes(&frames, zoom).iter().enumerate() {
                assert!(
                    r.width() > r.height() && r.height() < 60.0 * zoom,
                    "zoom {zoom}, frame {i} ({:?}): {:.0} wide, {:.0} tall",
                    frames[i].0,
                    r.width(),
                    r.height()
                );
            }
        }
    }

    #[test]
    fn gold_numbers_lie_flat_from_the_first_frame() {
        for par in [None, Some(proto::LanePar { row: 2, par: 1450, win_pct: 46.0 })] {
            let r = tag_box(par.clone());
            assert!(r.width() > r.height(), "tag is {:.0} wide and {:.0} tall (par line: {})", r.width(), r.height(), par.is_some());
            assert!(r.height() < 60.0, "one or two lines, not one per character: {:.0} tall", r.height());
        }
    }
}
