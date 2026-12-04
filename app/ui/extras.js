// Parts of the library window shared by both looks: trends in Match history,
// copying a clip for Discord, the Storage page and "What's new" after an
// update. They use the helpers each look's app.js defines (h, $, invoke,
// toast, fail, openModal, closeModal, confirmBox, showTab, trashDays).
/* global h, $, invoke, toast, fail, openModal, closeModal, confirmBox, showTab, trashDays, loadPref, savePref, isLeague, loadMatches, modeOf, gameName, shortDate, state, tauri, champIcon, wantIcons, openMatch, openClipPlayer, playerMenu, queueKey, hist, accountKey, renderHistory */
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
const LEAGUE_MODES = ["Ranked Solo/Duo", "Ranked Flex", "Normal Draft", "Normal Blind", "League Classic", "Swiftplay", "Quickplay", "ARAM", "ARAM: Mayhem", "Arena", "URF", "ARURF",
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

/** "W ✎" / "Set result" on a match page: set whether I won or lost by hand. */
function resultButton(m) {
  if (m.game === "custom") return null;
  return h("button", { type: "button", class: "ghost vk-btn", title: "Click to set whether you won or lost", onclick: () => setResultDialog([m]).catch(fail) },
    m.result === "win" ? "Won" : m.result === "loss" ? "Lost" : "Set result", " ✎");
}

const RESULTS = [["win", "Won"], ["loss", "Lost"], ["", "Not known"]];

async function setResultDialog(matches) {
  let pick = matches.length === 1 ? matches[0].result || "" : "win";
  const seg = h("div", { class: "seg" });
  const draw = () => seg.replaceChildren(...RESULTS.map(([v, label]) =>
    h("button", { type: "button", class: v === pick ? "active" : "", onclick: () => { pick = v; draw(); } }, label)));
  draw();
  const ticks = matches.map(() => h("input", { type: "checkbox", checked: true }));
  const rows = matches.length > 1 ? h("div", { class: "mode-games" }, ...matches.map((m, i) => h("label", { class: "mode-game" }, ticks[i],
    h("span", {}, [shortDate(m.started_at), m.champion, modeOf(m)].filter(Boolean).join(" · "))))) : null;
  const done = await new Promise((resolve) => {
    openModal(false,
      h("h3", {}, matches.length > 1 ? `Set the result of ${matches.length} games` : "Did you win?"),
      h("div", { class: "sub" }, "Saved on the game: it counts in your win rate, trends and champion stats. Fill from Riot does not change a result already set."),
      h("div", { class: "field-row" }, seg),
      rows,
      h("div", { class: "btns" }, h("button", { onclick: () => resolve(false) }, "Cancel"), h("button", { class: "primary", onclick: () => resolve(true) }, "Save")));
  });
  closeModal();
  if (!done) return;
  const ids = matches.filter((_, i) => ticks[i].checked).map((m) => m.id);
  if (!ids.length) return;
  const n = await invoke("set_match_result", { matchIds: ids, result: pick });
  toast(pick ? `Set ${n} game${n === 1 ? "" : "s"} to ${pick === "win" ? "won" : "lost"}` : `Cleared the result of ${n} game${n === 1 ? "" : "s"}`);
  await loadMatches();
  if (state.tab === "history" && typeof renderHistory === "function") renderHistory();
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
  { v: "0.2.28", items: ["Dragging the rank panel in game no longer turns the whole screen black.",
    "From the original Riftclip: the game no longer loses more frames the longer a match goes on.",
    "From the original Riftclip: drag the Ctrl+X page anywhere in game; it opens there next game.",
    "From the original Riftclip: an Insights tab (both looks) with matchups, teammates, trends, rank and habits.",
    "From the original Riftclip: Online history (Settings) uploads your matches, without videos, to your own Supabase project for the Riftclip website and phone app.",
    "From the original Riftclip: a match's More menu no longer opens underneath the video."] },
  { v: "0.2.27", items: ["Set whether you won or lost a game by hand: the Won / Lost / Set result ✎ button on a match's page."] },
  { v: "0.2.26", items: ["Match history lists every queue you played: the most played as buttons, the rest under More. Queues Insights and Riot name differently (Ranked Solo, ARAM_ Mayhem) count as one. League Classic (also shown as Classic) is one queue of its own, and in the list of modes you can set by hand."] },
  { v: "0.2.25", items: ["Champions page: win rate, KDA, CS per minute and your latest games on each champion.",
    "LP tracking: Riftclip keeps your rank while the League client is open and draws your LP in Match history, with the LP won or lost on each ranked game.",
    "Last session: games, wins and losses, KDA, LP and your best clip of your latest session, at the top of Match history.",
    "Played with most: the people on your team most often and your win rate with each (Fill from Riot now saves everyone in each game it fills in, and each game's length).",
    "Fill from Riot finds games whose Insights highlight was made up to an hour and a half after the game ended (on the same champion)."] },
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

// ================================================================ champions, LP, sessions, duos

/** How long the game lasted: the match history's, else the video's for a full recording of my own. */
const gameSecs = (m) => m.game_secs || (!m.source && m.duration > 300 ? m.duration : 0);
const kdaOf = (k, d, a) => ((k + a) / Math.max(1, d)).toFixed(2);
const winPct = (w, l) => (w + l ? Math.round(100 * w / (w + l)) : null);

/** The Champions page: win rate, KDA, CS per minute and latest games of each champion played. */
function renderChampions() {
  const box = $("champions");
  const sort = loadPref("champSort", "games");
  const ranked = loadPref("champRanked", "all");
  const open = state.openChamp || "";
  const list = state.matches.filter((m) => isLeague(m) && m.champion && (ranked === "all" || /ranked/i.test(queueKey(m))));
  const by = new Map();
  for (const m of list) {
    const e = by.get(m.champion) || { name: m.champion, games: [], w: 0, l: 0, k: 0, d: 0, a: 0, cs: 0, secs: 0 };
    e.games.push(m);
    e.w += m.result === "win"; e.l += m.result === "loss";
    e.k += m.kills; e.d += m.deaths; e.a += m.assists;
    if (m.cs && gameSecs(m)) { e.cs += m.cs; e.secs += gameSecs(m); }
    by.set(m.champion, e);
  }
  const rows = [...by.values()];
  const key = {
    games: (e) => -e.games.length,
    win: (e) => -(winPct(e.w, e.l) ?? -1) * 1000 - e.games.length,
    kda: (e) => -(e.k + e.a) / Math.max(1, e.d),
    cs: (e) => -(e.secs ? e.cs / (e.secs / 60) : -1),
    name: (e) => e.name,
  }[sort] || ((e) => -e.games.length);
  rows.sort((x, y) => { const a = key(x), b = key(y); return typeof a === "string" ? a.localeCompare(b) : a - b; });
  wantIcons(rows.map((e) => e.name));
  const seg = (items, current, pref) => h("div", { class: "seg" }, ...items.map(([v, label]) =>
    h("button", { type: "button", class: v === current ? "active" : "", onclick: () => { savePref(pref, v); renderChampions(); } }, label)));
  const head = h("div", { class: "page-head" }, h("h1", {}, "Champions"),
    seg([["all", "All queues"], ["ranked", "Ranked only"]], ranked, "champRanked"),
    seg([["games", "Most played"], ["win", "Win rate"], ["kda", "KDA"], ["cs", "CS / min"], ["name", "A–Z"]], sort, "champSort"));
  if (!rows.length) {
    box.replaceChildren(head, h("div", { class: "empty" }, "No League games with a champion yet."));
    return;
  }
  const latest = (e) => h("div", { class: "ch-latest" }, ...e.games.slice(0, 10).map((m) =>
    h("button", { type: "button", class: "ch-game" + (m.result === "win" ? " win" : m.result === "loss" ? " loss" : ""), onclick: () => openMatch(m.id) },
      h("b", { class: m.result === "win" ? "up" : m.result === "loss" ? "down" : "dim" }, m.result === "win" ? "W" : m.result === "loss" ? "L" : "–"),
      h("span", { class: "num" }, `${m.kills} / ${m.deaths} / ${m.assists}`),
      h("span", { class: "dim" }, queueKey(m)),
      h("span", { class: "dim num" }, shortDate(m.started_at)))));
  box.replaceChildren(head,
    h("div", { class: "card ch-table" },
      h("div", { class: "ch-row ch-headrow dim" }, h("span", {}, "Champion"), h("span", {}, "Games"), h("span", {}, "Win rate"), h("span", {}, "KDA"), h("span", {}, "CS / min"), h("span", {}, "Last played")),
      ...rows.flatMap((e) => {
        const wr = winPct(e.w, e.l);
        const row = h("button", { type: "button", class: "ch-row" + (open === e.name ? " open" : ""), onclick: () => { state.openChamp = open === e.name ? "" : e.name; renderChampions(); } },
          h("span", { class: "ch-name" }, champIcon(e.name), h("b", {}, e.name)),
          h("span", { class: "num" }, String(e.games.length)),
          h("span", { class: "num" }, wr === null ? "–" : h("span", { class: wr >= 50 ? "up" : "down" }, wr + "%"), h("span", { class: "dim" }, ` ${e.w}W ${e.l}L`)),
          h("span", { class: "num" }, kdaOf(e.k, e.d, e.a), h("span", { class: "dim" }, ` ${(e.k / e.games.length).toFixed(1)} / ${(e.d / e.games.length).toFixed(1)} / ${(e.a / e.games.length).toFixed(1)}`)),
          h("span", { class: "num" }, e.secs ? (e.cs / (e.secs / 60)).toFixed(1) : "–"),
          h("span", { class: "dim num" }, shortDate(e.games[0].started_at)));
        return open === e.name ? [row, latest(e)] : [row];
      })),
    h("div", { class: "dim ch-note" }, "CS per minute counts games whose length is known (your own recordings, and games Fill from Riot or the client's match history filled in)."));
}

// ---- LP

const TIERS = ["IRON", "BRONZE", "SILVER", "GOLD", "PLATINUM", "EMERALD", "DIAMOND"];
const DIVS = { IV: 0, III: 100, II: 200, I: 300 };
/** A rank as one number that goes up with LP: Iron IV 0 LP is 0, Master 0 LP is 2800. */
function ladder(r) {
  const t = TIERS.indexOf(r.tier);
  return t >= 0 ? t * 400 + (DIVS[r.division] ?? 0) + r.lp : 2800 + r.lp;
}
const tierName = (r) => r.tier ? `${r.tier[0]}${r.tier.slice(1).toLowerCase()} ${r.division || ""}`.trim() : "Unranked";
const lpText = (r) => `${tierName(r)} · ${r.lp} LP`;
const queueOfMatch = (m) => (/flex/i.test(queueKey(m)) ? "RANKED_FLEX_SR" : /ranked/i.test(queueKey(m)) && !/5s|arena|tft/i.test(queueKey(m)) ? "RANKED_SOLO_5x5" : "");

/** Ranks kept by Riftclip, loaded once (then on each visit to Match history). */
async function loadRanks() {
  try { state.ranks = await invoke("rank_history"); } catch (_) { state.ranks = state.ranks || []; }
  return state.ranks;
}

/** LP won or lost in a ranked match: the first change in games played after it started. */
function lpChange(m) {
  const q = queueOfMatch(m);
  if (!q || !state.ranks || !m.account) return null;
  const snaps = state.ranks.filter((r) => r.queue === q && r.account === m.account);
  for (let i = 1; i < snaps.length; i++) {
    const a = snaps[i - 1], b = snaps[i];
    if (b.at < m.started_at) continue;
    if (b.at > m.started_at + 3 * 3600) return null;
    if (b.wins + b.losses === a.wins + a.losses + 1 && a.at < m.started_at + 600) return ladder(b) - ladder(a);
  }
  return null;
}

/** A "+21 LP" chip for a ranked match row, when known. */
function lpChip(m) {
  const d = lpChange(m);
  return d === null ? null : h("span", { class: "num lp-chip " + (d >= 0 ? "up" : "down") }, `${d >= 0 ? "+" : ""}${d} LP`);
}

function lpCard() {
  const card = h("div", { class: "card trends lp-card" });
  const draw = () => {
    const acct = (hist && hist.acct) ? state.matches.find((m) => accountKey(m) === hist.acct)?.account : null;
    const all = (state.ranks || []).filter((r) => !acct || r.account === acct);
    const queues = ["RANKED_SOLO_5x5", "RANKED_FLEX_SR"].filter((q) => all.some((r) => r.queue === q));
    let q = loadPref("lpQueue", "RANKED_SOLO_5x5");
    if (!queues.includes(q)) q = queues[0] || "RANKED_SOLO_5x5";
    const accounts = [...new Set(all.filter((r) => r.queue === q).map((r) => r.account))];
    const account = accounts.includes(loadPref("lpAccount", "")) ? loadPref("lpAccount", "") : accounts[accounts.length - 1];
    const snaps = all.filter((r) => r.queue === q && r.account === account);
    const seg = h("div", { class: "seg" }, ...[["RANKED_SOLO_5x5", "Solo/Duo"], ["RANKED_FLEX_SR", "Flex"]].filter(([v]) => queues.includes(v)).map(([v, label]) =>
      h("button", { type: "button", class: v === q ? "active" : "", onclick: () => { savePref("lpQueue", v); draw(); } }, label)));
    const pick = accounts.length > 1 ? h("select", { onchange: (e) => { savePref("lpAccount", e.target.value); draw(); } },
      ...accounts.map((a) => h("option", { value: a, selected: a === account }, a.split("#")[0]))) : null;
    const head = h("div", { class: "tr-head" }, h("b", {}, "LP"), pick, seg);
    if (snaps.length < 2) {
      card.replaceChildren(head, h("div", { class: "dim tr-empty" }, snaps.length
        ? `${lpText(snaps[0])}. The graph starts after your next ranked game.`
        : "Riftclip keeps your rank from now on while the League client is open, and draws your LP here after your ranked games."));
      return;
    }
    const W = 640, H = 150, P = 8;
    const vals = snaps.map(ladder);
    const lo = Math.min(...vals) - 20, hi = Math.max(...vals) + 20;
    const t0 = snaps[0].at, t1 = snaps[snaps.length - 1].at;
    const x = (t) => P + ((t - t0) * (W - 2 * P)) / Math.max(1, t1 - t0);
    const y = (v) => H - P - ((v - lo) * (H - 2 * P)) / (hi - lo);
    const svgNS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(svgNS, "svg");
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    svg.setAttribute("class", "tr-chart");
    svg.setAttribute("preserveAspectRatio", "none");
    const el = (name, attrs) => { const e = document.createElementNS(svgNS, name); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); svg.append(e); return e; };
    // A faint line at each division crossed.
    for (let v = Math.ceil(lo / 100) * 100; v <= hi; v += 100) el("line", { x1: P, x2: W - P, y1: y(v), y2: y(v), class: v % 400 === 0 ? "tr-fifty" : "tr-mean" });
    el("path", { d: snaps.map((r, i) => `${i ? "L" : "M"}${x(r.at).toFixed(1)},${y(ladder(r)).toFixed(1)}`).join(" "), class: "tr-line" });
    snaps.forEach((r, i) => {
      const up = i && ladder(r) >= ladder(snaps[i - 1]);
      const dot = el("circle", { cx: x(r.at), cy: y(ladder(r)), r: 3.2, class: "tr-dot" + (i ? (up ? " w" : " l") : "") });
      const t = document.createElementNS(svgNS, "title");
      t.textContent = `${new Date(r.at * 1000).toLocaleString()} · ${lpText(r)}`;
      dot.append(t);
    });
    const first = snaps[0], last = snaps[snaps.length - 1];
    const d = ladder(last) - ladder(first);
    const weekAgo = snaps.filter((r) => r.at <= last.at - 7 * 86400).pop() || first;
    const dw = ladder(last) - ladder(weekAgo);
    card.replaceChildren(head,
      h("div", { class: "tr-sum" }, h("b", {}, lpText(last)), " · ",
        h("span", { class: dw >= 0 ? "up" : "down" }, `${dw >= 0 ? "+" : ""}${dw} LP`), " in the last 7 days · ",
        h("span", { class: d >= 0 ? "up" : "down" }, `${d >= 0 ? "+" : ""}${d} LP`), ` since ${shortDate(first.at)}`),
      svg,
      h("div", { class: "tr-axis dim" }, h("span", {}, shortDate(first.at)), h("span", {}, shortDate(last.at))));
  };
  draw();
  return card;
}

// ---- last session

/** The latest play session: matches less than two hours apart, counting back from the newest. */
function lastSession(list) {
  if (!list.length) return [];
  const out = [list[0]];
  for (let i = 1; i < list.length; i++) {
    const newer = out[out.length - 1], m = list[i];
    if (newer.started_at - (m.started_at + Math.max(gameSecs(m), m.duration)) > 2 * 3600) break;
    out.push(m);
  }
  return out;
}

function sessionRecap(list) {
  const s = lastSession(list);
  if (s.length < 2) return null;
  const w = s.filter((m) => m.result === "win").length, l = s.filter((m) => m.result === "loss").length;
  const k = s.reduce((a, m) => a + m.kills, 0), d = s.reduce((a, m) => a + m.deaths, 0), a = s.reduce((x, m) => x + m.assists, 0);
  const lps = s.map(lpChange).filter((x) => x !== null);
  const lp = lps.reduce((x, y) => x + y, 0);
  const ids = new Set(s.map((m) => m.id));
  const clips = (state.allClips || []).filter((c) => ids.has(c.match_id));
  // The best clip: a favorite, else one made by hand, else the newest.
  const best = clips.find((c) => c.favorite) || clips.find((c) => !c.auto) || clips[0];
  const start = s[s.length - 1].started_at, end = s[0].started_at + Math.max(gameSecs(s[0]), s[0].duration);
  const when = `${shortDate(start)}, ${new Date(start * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })} – ${new Date(end * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`;
  const champs = [...new Set(s.map((m) => m.champion).filter(Boolean))].slice(0, 6);
  wantIcons(champs);
  return h("div", { class: "card recap" },
    h("div", { class: "tr-head" }, h("b", {}, "Last session"), h("span", { class: "dim" }, when)),
    h("div", { class: "recap-stats" },
      h("div", {}, h("div", { class: "hs-l" }, "Games"), h("div", { class: "hs-v num" }, String(s.length))),
      h("div", {}, h("div", { class: "hs-l" }, "Result"), h("div", { class: "hs-v num" }, h("span", { class: "up" }, w + "W"), " ", h("span", { class: "down" }, l + "L"))),
      h("div", {}, h("div", { class: "hs-l" }, "KDA"), h("div", { class: "hs-v num" }, kdaOf(k, d, a))),
      lps.length ? h("div", {}, h("div", { class: "hs-l" }, "LP"), h("div", { class: "hs-v num " + (lp >= 0 ? "up" : "down") }, `${lp >= 0 ? "+" : ""}${lp}`)) : null,
      h("div", { class: "recap-champs" }, ...champs.map((c) => champIcon(c)))),
    best ? h("div", { class: "recap-clip" },
      h("span", { class: "dim" }, best.favorite ? "Your favorite clip: " : "Best clip: "), h("b", {}, best.title || "Clip"),
      h("button", { type: "button", class: "ghost", onclick: () => openClipPlayer(best) }, "Watch")) : null);
}

// ---- duos

function duoCard() {
  const card = h("div", { class: "card trends duo-card" }, h("div", { class: "tr-head" }, h("b", {}, "Played with most")), h("div", { class: "dim tr-empty" }, "Counting …"));
  invoke("teammates").then((list) => {
    const region = (state.matches.find((m) => m.region) || {}).region || "NA";
    const head = h("div", { class: "tr-head" }, h("b", {}, "Played with most"), h("span", { class: "dim" }, "on your team, 2 or more games"));
    if (!list.length) {
      card.replaceChildren(head, h("div", { class: "dim tr-empty" }, "No one yet. Riftclip knows who was in a game for your own recordings and for games Fill from Riot fills in (Settings > Riot API)."));
      return;
    }
    card.replaceChildren(head, h("div", { class: "duo-rows" }, ...list.map((t) => {
      const wr = winPct(t.wins, t.losses);
      return h("div", { class: "duo-row" },
        h("a", { href: "#", class: "hr-link", title: `Look up ${t.riot_id}`, onclick: (e) => playerMenu(e, region, t.riot_id) }, t.riot_id.split("#")[0]),
        h("span", { class: "num" }, `${t.games} games`),
        h("span", { class: "num" }, h("span", { class: "up" }, t.wins + "W"), " ", h("span", { class: "down" }, t.losses + "L")),
        h("span", { class: "num " + (wr === null ? "dim" : wr >= 50 ? "up" : "down") }, wr === null ? "–" : wr + "%"),
        h("span", { class: "dim num" }, shortDate(t.last)));
    })));
  }).catch(() => card.replaceChildren());
  return card;
}

/** The cards above the match list: last session, LP, trends, people played with. */
function historyCards(list) {
  return [sessionRecap(list), lpCard(), trendsCard(list), duoCard()].filter(Boolean);
}
