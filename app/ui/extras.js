// Parts of the library window shared by both looks: trends in Match history,
// copying a clip for Discord, the Storage page and "What's new" after an
// update. They use the helpers each look's app.js defines (h, $, invoke,
// toast, fail, openModal, closeModal, confirmBox, showTab, trashDays).
/* global h, $, invoke, toast, fail, openModal, closeModal, confirmBox, showTab, trashDays, loadPref, savePref, isLeague, loadMatches, modeOf, gameName, shortDate, state, tauri */
/* exported trendsCard, copyForDiscord, renderStorage, showWhatsNew, whatsNewDialog, accountMoveRow, modeFixRow, modeButton, riotCard, fillFromRiot */
"use strict";

// ================================================================ trends

const TREND_METRICS = [
  { id: "win", label: "Win rate", window: 10, fmt: (v) => Math.round(v) + "%",
    // Per game: 100 for a win, 0 for a loss; games without a result are skipped.
    value: (m) => (m.result === "win" ? 100 : m.result === "loss" ? 0 : null) },
  { id: "kda", label: "KDA", window: 5, fmt: (v) => v.toFixed(2),
    value: (m) => (m.kills || m.deaths || m.assists ? (m.kills + m.assists) / Math.max(1, m.deaths) : null) },
  { id: "cs", label: "CS / min", window: 5, fmt: (v) => v.toFixed(1),
    value: (m) => (m.cs > 0 && m.duration > 60 ? m.cs / (m.duration / 60) : null) },
];

/** A line chart of how a stat moved over the last games in `list` (newest first). */
function trendsCard(list) {
  const metric = TREND_METRICS.find((x) => x.id === loadPref("trendMetric", "win")) || TREND_METRICS[0];
  const range = Number(loadPref("trendRange", "20")) || 20;
  const games = list.slice(0, range).reverse().map((m) => ({ m, v: metric.value(m) })).filter((g) => g.v !== null);
  const seg = (items, current, key) => h("div", { class: "seg" }, ...items.map(([v, label]) =>
    h("button", { type: "button", class: String(v) === String(current) ? "active" : "", onclick: () => { savePref(key, String(v)); rerenderTrends(list); } }, label)));
  const head = h("div", { class: "tr-head" },
    h("b", {}, "Trends"),
    seg(TREND_METRICS.map((x) => [x.id, x.label]), metric.id, "trendMetric"),
    seg([[20, "Last 20"], [50, "Last 50"], [100, "Last 100"]], range, "trendRange"));
  if (games.length < 3) {
    return h("div", { class: "card trends", id: "trends-card" }, head,
      h("div", { class: "dim tr-empty" }, metric.id === "cs" ? "Not enough games with a CS count yet." : "Not enough games with this stat yet."));
  }
  // Rolling average, so one game does not swing the line.
  const avg = games.map((_, i) => {
    const part = games.slice(Math.max(0, i - metric.window + 1), i + 1);
    return part.reduce((a, g) => a + g.v, 0) / part.length;
  });
  const all = games.reduce((a, g) => a + g.v, 0) / games.length;
  const half = Math.floor(games.length / 2);
  const first = games.slice(0, half).reduce((a, g) => a + g.v, 0) / Math.max(1, half);
  const second = games.slice(half).reduce((a, g) => a + g.v, 0) / Math.max(1, games.length - half);
  const diff = second - first;
  const W = 640, H = 150, P = 8;
  const vals = metric.id === "win" ? [0, 100] : [Math.min(...games.map((g) => g.v), ...avg), Math.max(...games.map((g) => g.v), ...avg)];
  const lo = vals[0], hi = vals[1] === vals[0] ? vals[0] + 1 : vals[1];
  const x = (i) => P + (i * (W - 2 * P)) / Math.max(1, games.length - 1);
  const y = (v) => H - P - ((v - lo) * (H - 2 * P)) / (hi - lo);
  const path = avg.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
  const svgNS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(svgNS, "svg");
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  svg.setAttribute("class", "tr-chart");
  svg.setAttribute("preserveAspectRatio", "none");
  const el = (name, attrs) => {
    const e = document.createElementNS(svgNS, name);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
    svg.append(e);
    return e;
  };
  el("line", { x1: P, x2: W - P, y1: y(all), y2: y(all), class: "tr-mean" });
  if (metric.id === "win") el("line", { x1: P, x2: W - P, y1: y(50), y2: y(50), class: "tr-fifty" });
  games.forEach((g, i) => {
    const dot = el("circle", { cx: x(i), cy: y(metric.id === "win" ? (g.v ? hi - (hi - lo) * 0.04 : lo + (hi - lo) * 0.04) : g.v), r: 3.2,
      class: "tr-dot" + (g.m.result === "win" ? " w" : g.m.result === "loss" ? " l" : "") });
    const t = document.createElementNS(svgNS, "title");
    t.textContent = `${g.m.champion || "?"} · ${new Date(g.m.started_at * 1000).toLocaleDateString()} · ${metric.label}: ${metric.fmt(g.v)}`;
    dot.append(t);
  });
  el("path", { d: path, class: "tr-line" });
  const better = metric.id === "win" ? diff > 1 : diff > 0.05 * Math.max(1, Math.abs(first));
  const worse = metric.id === "win" ? diff < -1 : diff < -0.05 * Math.max(1, Math.abs(first));
  const word = better ? "going up" : worse ? "going down" : "about even";
  return h("div", { class: "card trends", id: "trends-card" }, head,
    h("div", { class: "tr-sum" },
      h("span", {}, `${metric.label} over these ${games.length} games: `, h("b", { class: "num" }, metric.fmt(all))),
      h("span", { class: better ? "up" : worse ? "down" : "dim" },
        ` · ${word} (${metric.fmt(first)} in the older half, ${metric.fmt(second)} in the newer)`)),
    svg,
    h("div", { class: "tr-axis dim" }, h("span", {}, "Older"), h("span", {}, `Line: average of ${metric.window} games · dots: each game`), h("span", {}, "Newer")));
}

function rerenderTrends(list) {
  const old = $("trends-card");
  if (old) old.replaceWith(trendsCard(list));
}

// ================================================================ accounts

/** Under the "You" group of the match list (games saved without an account):
 * a button to put its League games under one of your accounts, for good. */
function accountMoveRow(key, group, groups) {
  if (key !== "you" && key !== "") return null;
  const league = group.matches.filter((m) => isLeague(m));
  const accounts = [...groups.values()].map((g) => g.name).filter((n) => n.includes("#"));
  if (!league.length || !accounts.length) return null;
  return h("div", { class: "acct-move" },
    h("span", { class: "dim" }, `${league.length} League game${league.length === 1 ? "" : "s"} without an account`),
    h("button", { type: "button", class: "ghost", onclick: () => moveToAccount(league, accounts).catch(fail) }, "Move to account …"));
}

async function moveToAccount(matches, accounts) {
  const n = matches.length;
  const pick = await new Promise((resolve) => {
    openModal(false,
      h("h3", {}, `Move ${n} League game${n === 1 ? "" : "s"} to …`),
      h("div", { class: "sub" }, "They are saved under that account from now on: in this list, Match history, trends and player lookups. Games of other titles stay where they are."),
      h("div", { class: "del-opts" }, ...accounts.map((a) => h("button", { type: "button", class: "del-opt", onclick: () => { closeModal(); resolve(a); } },
        h("span", { class: "dot" }), a))),
      h("div", { class: "btns" }, h("button", { onclick: () => { closeModal(); resolve(null); } }, "Cancel")));
  });
  if (!pick) return;
  const moved = await invoke("assign_account", { riotId: pick, matchIds: matches.map((m) => m.id) });
  toast(`Moved ${moved} game${moved === 1 ? "" : "s"} to ${pick.split("#")[0]}`);
  await loadMatches();
}

// ================================================================ modes

const NO_MODE = "Mode not known";
/** Modes that say nothing: worth fixing. */
const vague = (x) => x === NO_MODE || x === "Other modes";
const LEAGUE_MODES = ["Ranked Solo/Duo", "Ranked Flex", "Normal Draft", "Normal Blind", "Swiftplay", "Quickplay", "ARAM", "ARAM: Mayhem", "Arena", "URF", "ARURF",
  "One for All", "Nexus Blitz", "Ultimate Spellbook", "Brawl", "Swarm", "Doom Bots", "Co-op vs AI", "Clash", "ARAM Clash", "Custom", "Practice Tool"];

/** Under a "Mode not known" heading: fill League modes from the client's history, or set them by hand. */
function modeFixRow(label, matches) {
  if (!(label.endsWith(NO_MODE) || label === "Other modes") || !matches.length) return null;
  const what = label === "Other modes" ? "in Other modes" : "without a mode";
  const league = matches.some((m) => isLeague(m));
  return h("div", { class: "acct-move" },
    h("span", { class: "dim" }, `${matches.length} game${matches.length === 1 ? "" : "s"} ${what}`),
    h("span", { class: "mf-btns" },
      league ? h("button", { type: "button", class: "ghost", title: "Ask the League client's match history (League must be open; it keeps your recent games)", onclick: () => fillModesNow().catch(fail) }, "Look up") : null,
      league && state.settings && state.settings.riot_api_key ? h("button", { type: "button", class: "ghost", title: "Look them up in Riot's match history, about two years back (Settings > Riot API)", onclick: () => fillFromRiot().catch(fail) }, "Fill from Riot") : null,
      h("button", { type: "button", class: "ghost", onclick: () => setModeDialog(matches).catch(fail) }, "Set mode …")));
}

/** In a match's header: its mode, with a click to change it. */
function modeButton(m) {
  const mode = modeOf(m);
  if (m.game === "custom") return null;
  return h("button", { type: "button", class: "ghost vk-btn mode-btn", title: "Click to set this game's mode", onclick: () => setModeDialog([m]).catch(fail) },
    vague(mode) ? "Set mode" : "Mode", " ✎");
}

async function fillModesNow() {
  toast("Looking in League's match history …");
  const r = await invoke("fill_modes");
  if (!r.client) { toast("Open the League client first: the modes come from its match history."); return; }
  toast(r.filled
    ? `Filled in ${r.filled} mode${r.filled === 1 ? "" : "s"}${r.remaining ? `; ${r.remaining} are older than League's history keeps, so set those by hand` : ""}.`
    : `None found: ${r.remaining} game${r.remaining === 1 ? " is" : "s are"} older than League's history keeps. Set ${r.remaining === 1 ? "it" : "them"} by hand.`);
  await loadMatches();
}

/** Pick the games (all ticked) and the mode to give them. */
async function setModeDialog(matches) {
  const known = new Set(matches.some((m) => isLeague(m)) ? LEAGUE_MODES : []);
  const games = new Set(matches.map((m) => m.game || "league"));
  for (const m of state.matches) if (games.has(m.game || "league") && modeOf(m) && !vague(modeOf(m))) known.add(modeOf(m));
  const listId = "mode-choices";
  const input = h("input", { type: "text", list: listId, placeholder: "e.g. Ranked Solo/Duo", maxlength: 60, value: matches.length === 1 && !vague(modeOf(matches[0])) ? modeOf(matches[0]) : "" });
  const ticks = matches.map((m) => h("input", { type: "checkbox", checked: true }));
  const rows = matches.length > 1 ? h("div", { class: "mode-games" }, ...matches.map((m, i) => h("label", { class: "mode-game" }, ticks[i],
    h("span", {}, [shortDate(m.started_at), isLeague(m) ? "" : gameName(m), m.champion].filter(Boolean).join(" · "))))) : null;
  const all = matches.length > 1 ? h("button", { type: "button", class: "ghost", onclick: () => {
    const on = !ticks.every((t) => t.checked);
    for (const t of ticks) t.checked = on;
  } }, "Tick all / none") : null;
  const save = h("button", { class: "primary" }, "Save");
  const done = await new Promise((resolve) => {
    save.onclick = () => resolve(true);
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") resolve(true); });
    openModal(false,
      h("h3", {}, matches.length > 1 ? `Set the mode of ${matches.length} games` : "Set the mode"),
      h("div", { class: "sub" }, "Type a mode or pick one you have used before. It is saved on the game and shows everywhere, including the Mode grouping."),
      h("datalist", { id: listId }, ...[...known].map((k) => h("option", { value: k }))),
      h("div", { class: "field-row" }, input),
      rows, all,
      h("div", { class: "btns" }, h("button", { onclick: () => resolve(false) }, "Cancel"), save));
    setTimeout(() => input.focus(), 0);
  });
  closeModal();
  if (!done) return;
  const mode = input.value.trim();
  const ids = matches.filter((_, i) => ticks[i].checked).map((m) => m.id);
  if (!mode || !ids.length) return;
  const n = await invoke("set_match_mode", { matchIds: ids, mode });
  toast(`Set ${n} game${n === 1 ? "" : "s"} to ${mode}`);
  await loadMatches();
}

// ================================================================ Riot API

/** Settings > Riot API: the key and the Fill from Riot button. */
function riotCard(card, field, s) {
  const key = h("input", { type: "password", id: "s-riot-key", value: s.riot_api_key || "", placeholder: "RGAPI-…", autocomplete: "off", spellcheck: false, style: "width:330px" });
  const show = h("button", { type: "button", class: "ghost", onclick: () => { key.type = key.type === "password" ? "text" : "password"; show.textContent = key.type === "password" ? "Show" : "Hide"; } }, "Show");
  return card("Riot API",
    h("p", { class: "dim card-note" }, "Fills in old League games (mode, result, champion, K/D/A and CS) from Riot's official match history, about two years back: further than the League client keeps. It uses your own key, read-only, and never touches the game."),
    field("Your API key", "Sign in at developer.riotgames.com with your Riot account and copy the development key on that page. It stops working after 24 hours, which is enough for one fill; get a new one next time. Keep it private: paste it only here.",
      h("span", { class: "color-pick" }, key, show,
        h("button", { type: "button", class: "ghost", onclick: () => invoke("open_opgg", { url: "https://developer.riotgames.com/" }).catch(fail) }, "Get a key"))),
    field("Fill in old games", "Save the settings first. Riot allows about one lookup a second with a development key, so a few hundred games take several minutes; you can stop and continue later.",
      h("button", { type: "button", onclick: () => fillFromRiot().catch(fail) }, "Fill from Riot")));
}

/** Look old League games up in Riot's match history, with progress and a Stop button. */
async function fillFromRiot() {
  const bar = h("div", { class: "progress-fill" });
  const step = h("div", { class: "dim progress-step" }, "Starting …");
  const title = h("h3", {}, "Filling in from Riot");
  const stop = h("button", { onclick: () => { stop.disabled = true; stop.textContent = "Stopping …"; invoke("stop_riot").catch(() => {}); } }, "Stop");
  const footer = h("div", { class: "btns" }, stop);
  openModal(false, title, h("div", { class: "progress" }, bar), step, footer);
  // The match list follows along as games are filled in (at most every few seconds).
  let shownFilled = 0, refreshing = false, lastRefresh = 0;
  const refresh = (filled) => {
    if (filled <= shownFilled || refreshing || Date.now() - lastRefresh < 3000) return;
    refreshing = true;
    lastRefresh = Date.now();
    loadMatches().catch(() => {}).finally(() => { refreshing = false; shownFilled = filled; });
  };
  const unlisten = tauri.event ? await tauri.event.listen("riot-progress", (e) => {
    const p = e.payload;
    refresh(p.filled);
    bar.style.width = (p.total ? Math.round((100 * p.done) / p.total) : 0) + "%";
    step.textContent = `Looked up ${p.done.toLocaleString()} of ${p.total.toLocaleString()} games · ${p.filled.toLocaleString()} filled in` + (p.note ? ` · ${p.note}` : "");
  }).catch(() => null) : null;
  try {
    const r = await invoke("fill_from_riot");
    title.textContent = r.stopped ? "Stopped" : "Done";
    bar.style.width = "100%";
    const parts = [`Filled in ${r.filled.toLocaleString()} of ${r.checked.toLocaleString()} games looked up.`];
    if (r.remaining) parts.push(`${r.remaining.toLocaleString()} still miss something: Riot keeps about two years, and games from before that (or played on an account not linked) can be set by hand.`);
    if (r.unknown_accounts.length) parts.push(`Riot has no account ${r.unknown_accounts.join(", ")}.`);
    if (r.no_account) parts.push(`${r.no_account} game${r.no_account === 1 ? " has" : "s have"} no account to look up: use Move to account in the match list first.`);
    if (r.failed && !r.connection_lost) parts.push(`${r.failed} game${r.failed === 1 ? " was" : "s were"} skipped because Riot did not answer; press Fill from Riot again to try ${r.failed === 1 ? "it" : "them"}.`);
    if (r.connection_lost) parts.push(r.stopped_at
      ? `Riot stopped answering for games from around ${new Date(r.stopped_at * 1000).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })} and older, so it stopped there; everything newer is saved. Riot may answer for those later.`
      : "Riot stopped answering (internet connection?), so it stopped; everything found so far is saved.");
    if (r.stopped) parts.push("Press Fill from Riot again to continue.");
    step.textContent = parts.join(" ");
  } catch (e) {
    title.textContent = "Could not fill in from Riot";
    step.textContent = String(e && e.message ? e.message : e);
    step.classList.add("down");
  }
  if (unlisten) unlisten();
  footer.replaceChildren(h("button", { class: "primary", onclick: closeModal }, "OK"));
  await loadMatches().catch(() => {});
}

// ================================================================ Discord

/** Put a clip on the clipboard as a file, to paste into Discord (made smaller when it is over the limit). */
async function copyForDiscord(clip) {
  toast("Getting the clip ready for Discord …");
  try {
    const r = await invoke("copy_clip_for_discord", { id: clip.id });
    const mb = (r.bytes / 1e6).toFixed(1);
    toast(r.shrunk
      ? `Copied (made smaller: ${mb} MB, under ${r.limit_mb} MB). Paste it in Discord with Ctrl+V.`
      : `Copied (${mb} MB). Paste it in Discord with Ctrl+V.`);
  } catch (e) { fail(e); }
}

// ================================================================ storage

const bytesText = (b) => (b >= 1e12 ? (b / 1e12).toFixed(2) + " TB" : b >= 1e9 ? (b / 1e9).toFixed(1) + " GB" : b >= 1e6 ? Math.round(b / 1e6) + " MB" : Math.round(b / 1e3) + " KB");

async function renderStorage() {
  const box = $("storage");
  box.replaceChildren(h("div", { class: "page-head" }, h("h1", {}, "Storage")), h("div", { class: "dim" }, "Adding up your files …"));
  let r;
  try { r = await invoke("storage_report"); } catch (e) { fail(e); return; }
  const total = r.recordings.bytes + r.clips.bytes + r.trash.bytes;
  const tile = (label, space, note) => h("div", { class: "card st-tile" },
    h("div", { class: "dim" }, label), h("div", { class: "st-big num" }, bytesText(space.bytes)),
    h("div", { class: "dim" }, note || `${space.files.toLocaleString()} file${space.files === 1 ? "" : "s"}`));
  const max = Math.max(1, ...r.by_game.map((g) => g.recordings.bytes + g.clips.bytes), ...r.by_month.map((g) => g.recordings.bytes + g.clips.bytes));
  const table = (title, rows) => h("div", { class: "card" },
    h("h3", {}, title),
    rows.length ? h("div", { class: "st-rows" }, ...rows.map((g) => {
      const sum = g.recordings.bytes + g.clips.bytes;
      return h("div", { class: "st-row" },
        h("span", { class: "st-key" }, g.key),
        h("span", { class: "st-bar" },
          h("i", { class: "rec", style: `width:${(100 * g.recordings.bytes) / max}%` }),
          h("i", { class: "clp", style: `width:${(100 * g.clips.bytes) / max}%` })),
        h("span", { class: "num st-val", title: `Full recordings ${bytesText(g.recordings.bytes)} · clips ${bytesText(g.clips.bytes)}` }, bytesText(sum)));
    })) : h("div", { class: "dim" }, "Nothing here yet."));
  // Clean-up: full recordings older than N days, keeping their clips and the matches.
  const days = h("select", { id: "st-days" }, ...[[14, "2 weeks"], [30, "30 days"], [60, "60 days"], [90, "90 days"], [180, "6 months"], [365, "1 year"]]
    .map(([v, l]) => h("option", { value: v, selected: v === Number(loadPref("cleanupDays", "30")) }, l)));
  const result = h("div", { class: "dim st-clean-res" });
  const run = h("button", { class: "danger", disabled: true }, "Delete them");
  const check = async () => {
    savePref("cleanupDays", days.value);
    run.disabled = true;
    result.textContent = "Looking …";
    const o = await invoke("old_recordings", { days: Number(days.value), apply: false });
    result.textContent = o.count ? `${o.count} full recording${o.count === 1 ? "" : "s"} older than that, ${bytesText(o.bytes)}.` : "No full recordings that old.";
    run.disabled = !o.count;
    run.textContent = o.count ? `Delete ${o.count} recording${o.count === 1 ? "" : "s"} (${bytesText(o.bytes)})` : "Delete them";
    run.onclick = async () => {
      const later = trashDays() > 0 ? ` They go to the Trash first; files are deleted for good after ${trashDays()} days (empty the Trash to free the space now).` : " This cannot be undone.";
      if (!(await confirmBox(`Delete ${o.count} full recording${o.count === 1 ? "" : "s"}?`,
        `The full recordings of matches older than ${days.selectedOptions[0].textContent} will be deleted. The matches, their moments and their clips stay.` + later, "Delete"))) return;
      try {
        const done = await invoke("old_recordings", { days: Number(days.value), apply: true });
        toast(`Deleted ${done.deleted} full recording${done.deleted === 1 ? "" : "s"}`);
      } catch (e) { fail(e); }
      renderStorage();
    };
  };
  days.addEventListener("change", () => check().catch(fail));
  box.replaceChildren(
    h("div", { class: "page-head" }, h("h1", {}, "Storage"), h("span", { class: "dim" }, r.folder)),
    h("div", { class: "st-tiles" },
      tile("Everything", { bytes: total, files: r.recordings.files + r.clips.files + r.trash.files }),
      tile("Full recordings", r.recordings),
      tile("Clips", r.clips),
      tile("In the Trash", r.trash, r.trash.files ? `${r.trash.files} file${r.trash.files === 1 ? "" : "s"} · deleted for good later` : "Empty"),
      r.free_bytes !== null && r.free_bytes !== undefined ? tile("Free on this drive", { bytes: r.free_bytes, files: 0 }, "Where new recordings go") : null),
    h("div", { class: "st-legend dim" }, h("i", { class: "rec" }), "Full recordings", h("i", { class: "clp" }), "Clips"),
    h("div", { class: "row2 st-tables" }, table("By game", r.by_game), table("By month", r.by_month)),
    h("div", { class: "card st-clean" },
      h("h3", {}, "Clean up"),
      h("p", { class: "dim" }, "Delete the full recordings of older matches. The matches, their moments and their clips stay, so you keep your best plays and free most of the space."),
      h("div", { class: "st-clean-row" }, h("span", {}, "Full recordings older than"), days, run),
      result,
      r.trash.files ? h("p", { class: "dim" }, "Deleted files wait in the Trash before they are gone. ",
        h("a", { href: "#", onclick: (e) => { e.preventDefault(); showTab("trash"); } }, "Open the Trash"), " to empty it now.") : null));
  check().catch(fail);
}

// ================================================================ what's new

/** Changes by version, newest first. Add an entry with every release. */
const CHANGELOG = [
  { v: "0.2.25", items: ["Fill from Riot finds games whose Insights highlight was made up to an hour and a half after the game ended (on the same champion)."] },
  { v: "0.2.24", items: ["ARAM Clash is in the list of modes you can set by hand."] },
  { v: "0.2.23", items: ["Fill from Riot fills in every recording of a game (Insights can keep a full game, a highlight and clips of the same one), not just the first.", "Games Fill from Riot could not match are written to riftclip.log with the nearest game Riot had, to see why."] },
  { v: "0.2.22", items: ["League games moved to an account stay there (an Insights full game kept going back to \"You\").", "Fill from Riot stops when Riot stops answering for older games instead of waiting a minute and a half on each, and says from which date.", "Fill from Riot fills in who won for Insights games that had no result, and the real mode for games shown as \"Other\" or \"Other Game Modes\" (taking the League client's queue names, or Riot's public list, for queues Riftclip had no name for)."] },
  { v: "0.2.21", items: ["Fill from Riot reads your game list from Riot 100 at a time instead of searching between two times (the search Riot kept timing out on), and saves what it found every 10 games."] },
  { v: "0.2.20", items: ["Match history has a game filter. Champions are listed by game, then by name, and picking a game shows only its own champions, agents or operators and its own queues.",
    "Fill from Riot and the client's match history now find Insights games: Insights dates its highlights near the end of a game, so they never lined up with the game's start before. Games shown as \"Other\" get their real mode too.",
    "A game Riot does not answer for is skipped after about a minute instead of several."] },
  { v: "0.2.19", items: ["Fill from Riot waits longer for slow answers and shows when it is waiting or trying again.", "Fill from Riot saves each game as soon as Riot answers, and the match list updates while it runs."] },
  { v: "0.2.18", items: ["Fill from Riot tries again when a request drops instead of stopping, and skips a game Riot does not answer for (press it again to retry those)."] },
  { v: "0.2.17", items: ["Fill from Riot (Settings > Riot API): fills in old League games' mode, result, champion and score from Riot's official match history, about two years back, with your own API key."] },
  { v: "0.2.16", items: ["Games with \"Mode not known\" or in \"Other modes\": look League modes up in the client's match history, or set any game's mode by hand (one game, or several at once from the Mode grouping).",
    "Every League queue has its name now (URF, ARAM: Mayhem, Brawl, Arena, One for All, Swarm, …) instead of \"Other\". Queues newer than Riot's public list, like Ranked 5s and League Classic, take the League client's own name.",
    "League Classic games are no longer shown as \"Normal\"."] },
  { v: "0.2.15", items: ["League games saved without an account (\"You\") can be moved to one of your accounts from the match list."] },
  { v: "0.2.14", items: [
    "Trends in Match history: win rate, KDA and CS per minute over your last 20, 50 or 100 games.",
    "Copy a clip for Discord: puts the clip on the clipboard to paste with Ctrl+V, made smaller if it is over your upload limit (Settings).",
    "Storage page: how much space recordings, clips and the Trash take, by game and month, and a clean-up for old full recordings.",
    "One Delete button on a match: pick what to delete (recording, recording and its clips, the whole match) and confirm.",
    "This window: what changed after each update." ] },
  { v: "0.2.13", items: ["Onetricks.gg links use its role names (top, jungle, mid, bot, supp)."] },
  { v: "0.2.11", items: ["u.gg multi-search for a team in champ select.", "Mobalytics for player profiles and champion builds, matchups and counters.", "No stray \"null\" under the teams in champ select."] },
  { v: "0.2.9", items: ["Look players up on op.gg, u.gg, League of Graphs or Porofessor, picked each time.", "Champ select guides with a site switch: op.gg, u.gg, Lolalytics, Coachless, MOBAFire, Onetricks.gg."] },
  { v: "0.2.8", items: ["Settings > Appearance: switch between the new look and the classic one; colors are there too.", "Match history and clip search in the classic look."] },
  { v: "0.2.7", items: ["Drag the rank panel in game; Settings can put it back.", "Your friend's update: new look, match history page, in-game page (Ctrl+X), champion mastery, champions recognised from video."] },
  { v: "0.2.6", items: ["Insights highlight pieces start at their own moment in the file."] },
  { v: "0.2.5", items: ["Show file opens the right folder for Insights Capture files."] },
  { v: "0.2.4", items: ["Your friend's update: lane vs par, overlay gold numbers, faster big libraries.", "Settings > Updates: check for updates."] },
  { v: "0.2.3", items: ["Select several clips and delete them at once."] },
  { v: "0.2.2", items: ["Audio: game only or whole desktop, output device, and your microphone."] },
];

const versionParts = (v) => String(v || "0").split(".").map((n) => parseInt(n, 10) || 0);
const versionNewer = (a, b) => {
  const x = versionParts(a), y = versionParts(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
};

function whatsNewDialog(entries, title) {
  openModal(false,
    h("h3", {}, title || "What's new"),
    h("div", { class: "wn-list" }, ...entries.map((e) => h("div", { class: "wn-v" },
      h("b", {}, "Version " + e.v),
      h("ul", {}, ...e.items.map((t) => h("li", {}, t)))))),
    h("div", { class: "btns" }, h("button", { class: "primary", onclick: closeModal }, "Got it")));
}

/** After an update: what changed since the version last opened (once). */
async function showWhatsNew() {
  let current;
  try { current = (await invoke("app_info")).version; } catch (_) { return; }
  if (!current) return;
  let seen = null;
  try { seen = localStorage.getItem("rc.seenVersion"); } catch (_) { /* no storage */ }
  try { localStorage.setItem("rc.seenVersion", current); } catch (_) { /* no storage */ }
  // The first time this runs, show this version's changes.
  const fresh = CHANGELOG.filter((e) => !versionNewer(e.v, current) && (seen ? versionNewer(e.v, seen) : e.v === current));
  if (fresh.length && (!seen || versionNewer(current, seen))) whatsNewDialog(fresh, `Updated to ${current}`);
}
