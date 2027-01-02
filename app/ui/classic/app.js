"use strict";
// Riftclips library window. Plain JavaScript, no build step.

const tauri = window.__TAURI__;
const invoke = (cmd, args) => tauri.core.invoke(cmd, args);
/** Files rewritten in place (audio sync) get a new address, so the window's
 * media cache cannot mix the old and new file. */
const fileVersions = new Map();
const fileUrl = (path) => {
  if (!path) return "";
  const url = tauri.core.convertFileSrc(path);
  const v = fileVersions.get(path);
  return v ? `${url}${url.includes("?") ? "&" : "?"}v=${v}` : url;
};
const $ = (id) => document.getElementById(id);

// ================================================================ helpers

/** Build an element: h("div", {class: "x", onclick: f}, child, "text", ...) */
function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === false || v === null || v === undefined) continue;
    if (k === "class") el.className = v;
    else if (k === "style") el.style.cssText = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k in el && k !== "list") el[k] = v;
    else el.setAttribute(k, v);
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c.nodeType ? c : document.createTextNode(String(c)));
  }
  return el;
}

function clock(secs) {
  secs = Math.max(0, Math.floor(secs || 0));
  const hrs = Math.floor(secs / 3600);
  const m = Math.floor((secs % 3600) / 60);
  const s = String(secs % 60).padStart(2, "0");
  return hrs ? `${hrs}:${String(m).padStart(2, "0")}:${s}` : `${String(m).padStart(2, "0")}:${s}`;
}
const dateText = (unix) => new Date(unix * 1000).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
function shortDate(unix) {
  const d = new Date(unix * 1000), today = new Date();
  const time = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const yesterday = new Date(today); yesterday.setDate(today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return "Today " + time;
  if (d.toDateString() === yesterday.toDateString()) return "Yesterday " + time;
  return d.toLocaleDateString([], { month: "short", day: "numeric" });
}
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
/** "+2,412" / "−350" */
const signed = (n) => (n > 0 ? "+" : n < 0 ? "−" : "") + Math.abs(Math.round(n)).toLocaleString("en-US");
/** "+2.4k" / "−350" */
const signedShort = (n) => Math.abs(n) >= 1000 ? (n > 0 ? "+" : "−") + (Math.abs(n) / 1000).toFixed(1) + "k" : signed(n);
const sideClass = (n) => (n > 0 ? "up" : n < 0 ? "down" : "dim");

function toast(message, isError) {
  const el = h("div", { class: "toast" + (isError ? " error" : "") }, String(message));
  $("toasts").append(el);
  setTimeout(() => el.remove(), isError ? 8000 : 3500);
}
const fail = (e) => toast(e && e.message ? e.message : e, true);

function closeModal() {
  $("modal").hidden = true;
  $("modal-box").replaceChildren();
}
function openModal(wide, ...content) {
  const box = $("modal-box");
  box.className = "modal-box" + (wide ? " wide" : "");
  box.replaceChildren(...content.filter((c) => c != null && c !== false));
  $("modal").hidden = false;
}
let modalLocked = false; // a job is running in the modal: clicking outside does not close it
$("modal").addEventListener("mousedown", (e) => { if (e.target === $("modal") && !modalLocked) closeModal(); });

function confirmBox(title, text, actionLabel) {
  return new Promise((resolve) => {
    const done = (v) => { closeModal(); resolve(v); };
    openModal(false,
      h("h3", {}, title), h("div", { class: "sub" }, text),
      h("div", { class: "btns" },
        h("button", { onclick: () => done(false) }, "Cancel"),
        h("button", { class: "danger", onclick: () => done(true) }, actionLabel)));
  });
}

function promptBox(title, initial, actionLabel, suggestions) {
  return new Promise((resolve) => {
    const input = h("input", { type: "text", value: initial || "", maxLength: 80 });
    const list = suggestions && suggestions.length ? h("datalist", { id: "prompt-suggestions" }, ...suggestions.map((s) => h("option", { value: s }))) : null;
    if (list) input.setAttribute("list", "prompt-suggestions");
    const done = (v) => { closeModal(); resolve(v); };
    const ok = () => done(input.value.trim() || null);
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") ok(); if (e.key === "Escape") done(null); });
    openModal(false, h("h3", {}, title), ...[input, list].filter(Boolean),
      h("div", { class: "btns" },
        h("button", { onclick: () => done(null) }, "Cancel"),
        h("button", { class: "primary", onclick: ok }, actionLabel)));
    input.focus();
    input.select();
  });
}

/** Move a match's sound earlier or later (recording and clips), and use the
 * same amount for new recordings. */
async function audioSyncDialog(matchId) {
  const sync = await invoke("audio_sync", { matchId });
  const start = sync.current || sync.default || 0;
  const input = h("input", { type: "number", value: Math.round(start), step: 10, min: -5000, max: 5000, style: "width:110px" });
  const apply = async () => {
    const ms = Number(input.value);
    if (!isFinite(ms)) return;
    // Let go of the files so they can be rewritten, then come back to the same moment.
    const at = video ? video.currentTime : 0;
    if (video) { video.dataset.released = "1"; video.pause(); video.removeAttribute("src"); video.load(); }

    const bar = h("div", { class: "progress-fill" });
    const step = h("div", { class: "dim progress-step" }, "Starting …");
    const pct = h("span", { class: "num" }, "0%");
    const title = h("h3", {}, "Moving the sound", h("span", { class: "r" }, pct));
    const footer = h("div", { class: "btns" });
    modalLocked = true;
    openModal(false, title, h("div", { class: "progress" }, bar), step, footer);
    const show = (p) => {
      const v = Math.round(clamp(p.fraction, 0, 1) * 100);
      bar.style.width = v + "%";
      pct.textContent = v + "%";
      step.textContent = p.files > 1 ? `${p.label} (${p.file} of ${p.files})` : p.label;
    };
    const unlisten = tauri.event ? await tauri.event.listen("audio-sync-progress", (e) => show(e.payload)).catch(() => null) : null;
    let ok = true;
    try {
      await invoke("set_audio_sync", { matchId, totalMs: ms });
      show({ fraction: 1, file: 0, files: 0, label: ms === 0 ? "Sound is back as recorded." : `Done: sound ${ms > 0 ? "earlier" : "later"} by ${Math.abs(ms)} ms. New recordings will use the same.` });
      title.firstChild.textContent = "Sound moved";
      bar.classList.add("done");
    } catch (e) {
      ok = false;
      title.firstChild.textContent = "Could not move the sound";
      step.textContent = String(e && e.message ? e.message : e);
      step.classList.add("down");
    }
    if (unlisten) unlisten();
    modalLocked = false;
    // The recording and clips were rewritten: load them fresh.
    const d = state.details;
    for (const p of [d && d.match.recording_path, ...((d && d.clips) || []).map((c) => c.path)]) {
      if (p) fileVersions.set(p, Date.now());
    }
    footer.replaceChildren(h("button", { class: "primary", onclick: closeModal }, "OK"));
    if (ok) setTimeout(() => { if (footer.isConnected) closeModal(); }, 2500);
    await loadDetails(matchId);
    renderMatchView();
    if (video) video.addEventListener("loadedmetadata", () => { video.currentTime = at; }, { once: true });
  };
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") apply(); if (e.key === "Escape") closeModal(); });
  openModal(false,
    h("h3", {}, "Audio sync"),
    h("p", { class: "dim" }, "If the sound comes after the picture, move it earlier: try 40 to 80 ms, apply, and watch a fight. Applies to this match's recording and clips only."),
    h("label", { class: "sync-row" }, "Move sound earlier by", input, "ms"),
    h("div", { class: "sync-nudge" },
      ...[-100, -10, 10, 100].map((d) => h("button", { type: "button", onclick: () => { input.value = String(Math.max(-5000, Math.min(5000, (Number(input.value) || 0) + d))); } }, (d > 0 ? "+" : "−") + Math.abs(d))),
      h("button", { type: "button", class: "ghost", title: "No move: the sound as it was recorded", onclick: () => { input.value = "0"; } }, "As recorded")),
    h("div", { class: "dim" }, "A positive number makes the sound come earlier, a negative one later."),
    h("div", { class: "btns" },
      h("button", { onclick: closeModal }, "Cancel"),
      h("button", { class: "primary", onclick: apply }, "Apply")));
  input.focus();
  input.select();
}

function showTip(text, x, y) {
  const tip = $("tip");
  tip.textContent = text;
  tip.hidden = false;
  const w = tip.offsetWidth;
  tip.style.left = clamp(x - w / 2, 6, window.innerWidth - w - 6) + "px";
  tip.style.top = y - 34 + "px";
}
const hideTip = () => { $("tip").hidden = true; };

// ================================================================ icons

const ICONS = {
  sword: "M6.2 3l7.6 7.6-2.2 2.2L4 5.2V3zm11.6 0H20v2.2l-7.6 7.6-2.2-2.2zM3.5 16.9l3.6-3.6 3.6 3.6-1.4 1.4-.7-.7-2.2 2.2.7.7L5.7 22l-3.6-3.6 1.4-1.4.7.7 2.2-2.2zm17 0-1.4 1.4-.7-.7-2.2 2.2.7.7-1.4 1.4-3.6-3.6 1.4-1.4.7.7 2.2-2.2-.7-.7 1.4-1.4z",
  chart: "M3 20h18v2H3zM5 11h3v8H5zm5.5-6h3v14h-3zM16 13h3v6h-3z",
  skull: "M12 2C7 2 3.5 5.6 3.5 10.3c0 2.7 1.2 4.9 3.3 6.3V20a1 1 0 0 0 1 1h1.7v-2h1.5v2h2v-2h1.5v2h1.7a1 1 0 0 0 1-1v-3.4c2.1-1.4 3.3-3.6 3.3-6.3C20.5 5.6 17 2 12 2zm-3.3 7.3a2 2 0 1 1 0 4 2 2 0 0 1 0-4zm6.6 0a2 2 0 1 1 0 4 2 2 0 0 1 0-4zM12 14.2l1.3 2.3h-2.6z",
  assist: "M12 3.5l2.4 5 5.4.6-4 3.7 1.1 5.3L12 15.4l-4.9 2.7 1.1-5.3-4-3.7 5.4-.6z",
  dragon: "M12 2c1 3.2 4.6 4.7 4.6 9.1A4.6 4.6 0 0 1 12 15.7a4.6 4.6 0 0 1-4.6-4.6c0-2.1 1.1-3.3 2-4.2.1 1.5.8 2.6 2 3 .3-3.3-.3-5.6.6-7.9zM6 17h12v2H6zm2 3h8v2H8z",
  baron: "M4 7l4 3.5L12 4l4 6.5L20 7l-1.6 11H5.6zm1.6 12.5h12.8V21H5.6z",
  eye: "M12 5C6.5 5 2.7 9.3 2 12c.7 2.7 4.5 7 10 7s9.3-4.3 10-7c-.7-2.7-4.5-7-10-7zm0 11.5a4.5 4.5 0 1 1 0-9 4.5 4.5 0 0 1 0 9zm0-6.8a2.3 2.3 0 1 0 0 4.6 2.3 2.3 0 0 0 0-4.6z",
  tower: "M7 2h2v2h2V2h2v2h2V2h2v5l-2 2v9l2 2v2H5v-2l2-2V9L5 7V2h2zm3 9v4h4v-4z",
  crystal: "M12 2l6 7-6 13L6 9zm0 4.2L9.2 9 12 15.3 14.8 9z",
  flag: "M5 2h2v20H5zm3 1h10.5l-2.3 4 2.3 4H8z",
  sound: "M3 9h4l5-4v14l-5-4H3zm13.5 3a4.5 4.5 0 0 0-2.5-4v8a4.5 4.5 0 0 0 2.5-4zM14 3.2v2.1a7 7 0 0 1 0 13.4v2.1a9 9 0 0 0 0-17.6z",
  dot: "M12 7a5 5 0 1 1 0 10 5 5 0 0 1 0-10z",
  play: "M8 5v14l11-7z",
  pause: "M7 5h4v14H7zm6 0h4v14h-4z",
  star: "M12 2.5l2.9 6 6.6.7-4.9 4.5 1.4 6.5L12 17l-5.9 3.2 1.4-6.5L2.6 9.2l6.6-.7z",
  film: "M4 4h16v16H4zm2 2v2h2V6zm10 0v2h2V6zM6 10v4h12v-4zm0 6v2h2v-2zm10 0v2h2v-2z",
  grid: "M4 4h7v7H4zm9 0h7v7h-7zM4 13h7v7H4zm9 0h7v7h-7z",
  cog: "M12 8.5a3.5 3.5 0 1 1 0 7 3.5 3.5 0 0 1 0-7zM10.3 2h3.4l.5 2.6 1.6.9 2.5-.9 1.7 2.9-2 1.8v1.8l2 1.8-1.7 2.9-2.5-.9-1.6.9-.5 2.6h-3.4l-.5-2.6-1.6-.9-2.5.9-1.7-2.9 2-1.8v-1.8l-2-1.8 1.7-2.9 2.5.9 1.6-.9z",
  full: "M4 4h6v2H6v4H4zm10 0h6v6h-2V6h-4zM4 14h2v4h4v2H4zm14 0h2v6h-6v-2h4z",
  larger: "M3 5h18v14H3zm2 2v10h14V7z",
  users: "M9 4a4 4 0 1 1 0 8 4 4 0 0 1 0-8zm8 1.5a3 3 0 1 1 0 6 3 3 0 0 1 0-6zM2 20c0-3.3 3.1-6 7-6s7 2.7 7 6zm15.5-6c2.8.2 4.5 2.3 4.5 6h-4.3c0-2.3-.7-4.4-2.2-5.9z",
  link: "M14 3h7v7h-2V6.4l-8.3 8.3-1.4-1.4L17.6 5H14zM5 5h6v2H7v10h10v-4h2v6H5z",
  calendar: "M7 2h2v2h6V2h2v2h3v18H4V4h3zm-1 8v10h12V10zm0-4v2h12V6z",
  chevl: "M15 5l-7 7 7 7-1.4 1.4L5.2 12l8.4-8.4z",
  chevr: "M9 5l7 7-7 7 1.4 1.4 8.4-8.4-8.4-8.4z",
  trash: "M9 3h6l1 2h4v2H4V5h4zm-3 6h12l-1 12H7zm4 2v8h1.5v-8zm3.5 0v8H15v-8z",
  drive: "M4 5h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zm0 9v4h16v-4zm13 1.2a1 1 0 1 1 0 2 1 1 0 0 1 0-2zM4 7v5h16V7z",
  scissors: "M6 3a3 3 0 1 1 0 6 3 3 0 0 1 0-6zm0 12a3 3 0 1 1 0 6 3 3 0 0 1 0-6zm2.2-6.3L20 18v2h-2l-9.3-8.3zM20 4v2l-6.3 5.6-1.4-1.3L18 4z",
};

function icon(name) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("class", "ico");
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", ICONS[name] || ICONS.dot);
  svg.append(path);
  return svg;
}

// ================================================================ events

const OBJECTIVES = ["dragon", "baron", "herald", "voidgrubs", "atakhan", "turret", "inhibitor", "bomb_plant", "bomb_defuse"];
const hiddenTypes = ["game_start", "game_end"];
const CATEGORY_NAMES = { kills: "Kill", deaths: "Death", assists: "Assist", objectives: "Objective", marks: "Marker", others: "Other" };

/** Which filter an event belongs to. */
function category(e) {
  if (e.type === "manual") return "marks";
  const mine = ["killer", "assist", "team"].includes(e.involvement);
  if (OBJECTIVES.includes(e.type)) return mine ? "objectives" : "others";
  if (e.involvement === "killer") return "kills";
  if (e.involvement === "victim") return "deaths";
  if (e.involvement === "assist") return "assists";
  return "others";
}

const FILTERS = [
  ["kills", "Kills"], ["deaths", "Deaths"], ["assists", "Assists"],
  ["objectives", "Objectives"], ["marks", "Marks"], ["others", "Others"],
];

function loadFilters() {
  try {
    const saved = JSON.parse(localStorage.getItem("riftclip.filters") || "null");
    if (Array.isArray(saved)) return new Set(saved);
  } catch (_) { /* storage unavailable */ }
  return new Set(["kills", "deaths", "assists", "objectives", "marks"]);
}
function saveFilters() {
  try { localStorage.setItem("riftclip.filters", JSON.stringify([...state.filters])); } catch (_) { /* fine */ }
}

function visibleEvents(events) {
  const league = !state.details || isLeague(state.details.match);
  return events.filter((e) => !hiddenTypes.includes(e.type) && state.filters.has(category(e))
    && (league || !["objectives", "others"].includes(category(e))));
}

function eventKind(e) {
  const c = category(e);
  if (c === "others") return OBJECTIVES.includes(e.type) || e.type === "ace" ? "k-enemy" : "k-other";
  return { kills: "k-kill", deaths: "k-death", assists: "k-assist", objectives: "k-obj", marks: "k-mark" }[c];
}

function iconName(e) {
  switch (e.type) {
    case "manual": return "flag";
    case "dragon": return "dragon";
    case "baron": case "atakhan": return "baron";
    case "herald": case "voidgrubs": return "eye";
    case "turret": return "tower";
    case "inhibitor": return "crystal";
    case "bomb_plant": case "bomb_defuse": return "crystal";
    case "round_end": return "flag";
  }
  if (e.involvement === "victim") return "skull";
  if (e.involvement === "assist") return "assist";
  if (e.involvement === "killer") return "sword";
  if (e.type === "champion_kill" || e.type === "ace" || e.type === "multikill") return e.involvement === "enemy" ? "skull" : "sword";
  return "dot";
}

function eventBadge(e, extraClass) {
  const big = e.type === "multikill" || e.type === "baron" || e.type === "atakhan";
  return h("span", { class: `badge-ev ${eventKind(e)}${big ? " big" : ""} ${extraClass || ""}` }, icon(iconName(e)));
}

/** The most notable moment inside a clip, to label its card. */
function clipEvent(c, events) {
  const rank = (e) => (e.type === "multikill" ? 6 : e.type === "baron" || e.type === "atakhan" ? 5 : category(e) === "kills" ? 4
    : category(e) === "objectives" ? 3 : category(e) === "deaths" ? 2 : category(e) === "assists" ? 1 : 0);
  return (events || []).filter((e) => !hiddenTypes.includes(e.type) && e.rec_time >= c.start - 0.5 && e.rec_time <= c.end + 0.5)
    .sort((a, b) => rank(b) - rank(a))[0] || null;
}

function rankText(p) {
  if (!p.rank_tier) return "";
  const tier = p.rank_tier[0] + p.rank_tier.slice(1).toLowerCase();
  return tier + (p.rank_division ? " " + p.rank_division : "") + " · " + p.rank_lp + " LP";
}

// ================================================================ champion icons

const champIcons = new Map(); // champion name -> image URL, or null when there is none

/** Make sure icons for these champions are known; re-render when new ones arrive. */
function wantIcons(names) {
  const missing = [...new Set(names.filter((n) => n && !champIcons.has(n)))];
  if (!missing.length) return;
  for (const n of missing) champIcons.set(n, null); // asked for; don't ask again
  // The app answers up to 64 names per call: ask in batches, so every
  // champion in a big library gets its portrait.
  for (let i = 0; i < missing.length; i += 48) {
    const batch = missing.slice(i, i + 48);
    invoke("champion_icons", { names: batch }).then((found) => {
      let any = false;
      for (const [name, path] of Object.entries(found || {})) { champIcons.set(name, fileUrl(path)); any = true; }
      if (any) {
        renderMatchList();
        if (state.tab === "champselect") renderChampSelect();
        refreshIconCards();
      }
    }).catch(() => { for (const n of batch) champIcons.delete(n); }); // try again next time
  }
}

/** Draw again the match cards that show champion portraits, once more
 *  portraits have arrived (the lobby stats, objectives and bans, the
 *  numbers card and the players table were left with letters otherwise). */
function refreshIconCards() {
  if (!state.details) return;
  const swap = (el, make) => { if (el) { const n = make(); if (n) el.replaceWith(n); } };
  swap($("players-card"), playersCard);
  swap($("scoreboard-card"), scoreboardCard);
  swap(document.querySelector("#below .objectives-card"), objectivesCard);
  swap(document.querySelector("#below .game-numbers"), gameNumbersCard);
}

/** A round champion portrait, falling back to the first letter. */
function champIcon(name, cls, game) {
  // Valorant agents and Siege operators have portraits of their own.
  const url = game && game !== "league" ? pickIconUrl(game, name) : champIcons.get(name);
  const el = h("span", { class: "champ " + (cls || "") + (url && game === "r6" ? " pick r6" : ""), title: name || "" });
  if (url) el.style.backgroundImage = `url("${url}")`;
  else el.textContent = (name || "?").slice(0, 1);
  return el;
}

// ================================================================ profile icons

const profileIcons = new Map(); // icon id -> image URL, or null when there is none

function wantProfileIcons(ids) {
  const missing = [...new Set(ids.filter((i) => i > 0 && !profileIcons.has(i)))];
  if (!missing.length) return;
  for (const i of missing) profileIcons.set(i, null);
  invoke("profile_icons", { ids: missing }).then((found) => {
    let any = false;
    for (const [id, path] of Object.entries(found || {})) { profileIcons.set(Number(id), fileUrl(path)); any = true; }
    const pc = any && $("players-card");
    if (pc && state.details) pc.replaceWith(playersCard());
  }).catch(() => {});
}

/** A player's profile icon; an empty round placeholder when unknown. */
function profileIcon(id) {
  const url = profileIcons.get(id);
  const el = h("span", { class: "picon" });
  if (url) el.style.backgroundImage = `url("${url}")`;
  return el;
}

// ================================================================ rank emblems

const rankIcons = new Map(); // tier ("GOLD") -> image URL, or null when there is none

function wantRanks(tiers) {
  const missing = [...new Set(tiers.filter((t) => t && !rankIcons.has(t)))];
  if (!missing.length) return;
  for (const t of missing) rankIcons.set(t, null);
  invoke("rank_icons", { tiers: missing }).then((found) => {
    let any = false;
    for (const [tier, path] of Object.entries(found || {})) { rankIcons.set(tier, fileUrl(path)); any = true; }
    if (any) {
      if (state.tab === "champselect") renderChampSelect();
      const pc = $("players-card");
      if (pc) pc.replaceWith(playersCard());
    }
  }).catch(() => {});
}

/** The client's ranked emblem for a tier, or nothing until it has loaded. */
function rankEmblem(tier) {
  const url = rankIcons.get(tier);
  if (!url) return null;
  const el = h("span", { class: "emblem", title: tier[0] + tier.slice(1).toLowerCase() });
  el.style.backgroundImage = `url("${url}")`;
  return el;
}

/** Emblem and rank text together. */
function rankCell(tier, text) {
  return h("span", { class: "rank-cell" }, rankEmblem(tier), h("span", { class: "tier", "data-tier": tier }, text));
}

// ================================================================ state

function loadPref(key, fallback) {
  try { const v = localStorage.getItem("riftclip." + key); return v === null ? fallback : JSON.parse(v); } catch (_) { return fallback; }
}
function savePref(key, value) {
  try { localStorage.setItem("riftclip." + key, JSON.stringify(value)); } catch (_) { /* not kept */ }
}

// ---------------------------------------------------------------- sidebar width

const NAV_MIN = 180, NAV_MAX = 560, NAV_DEFAULT = 236;
function setNavWidth(w) {
  const width = Math.round(Math.min(NAV_MAX, Math.max(NAV_MIN, w)));
  document.body.style.setProperty("--nav-w", width + "px");
  return width;
}
setNavWidth(Number(loadPref("navWidth", NAV_DEFAULT)) || NAV_DEFAULT);
{
  const handle = document.getElementById("nav-resize");
  handle.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    handle.setPointerCapture(e.pointerId);
    handle.classList.add("dragging");
    document.body.classList.add("resizing");
    const move = (ev) => setNavWidth(ev.clientX);
    const up = (ev) => {
      handle.releasePointerCapture(ev.pointerId);
      handle.classList.remove("dragging");
      document.body.classList.remove("resizing");
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", up);
      savePref("navWidth", setNavWidth(ev.clientX));
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
  });
  handle.addEventListener("dblclick", () => savePref("navWidth", setNavWidth(NAV_DEFAULT)));
}

const state = {
  tab: "matches",
  matches: [],
  selectedId: null,
  details: null,       // match_details of the selected match
  stats: null,         // match_stats of the selected match
  links: null,         // op.gg links of the selected match
  highlightsOpen: loadPref("highlightsOpen", false),
  filters: loadFilters(),
  activeClip: null,    // the clip being watched: a highlighted range of the match
  clipFile: false,     // true when that clip plays from its own file (full recording deleted)
  sel: null,           // {start, end} selection for a new clip, in match seconds
  editing: false,      // the clip-making bar is open
  clipFilter: "all",
  allClips: [],
  settings: null,
  status: { text: "", match_id: null, recording: false, since: null },
  padBefore: 12,
  padAfter: 6,
};
let video = null;      // the match player's <video>
let tl = null;         // timeline element refs
let view = "normal";   // "normal", "large" or "full"

// ================================================================ tabs & status

function showTab(tab) {
  if (state.tab === "settings" && tab !== "settings" && settingsDirty) { leaveSettings(tab); return; }
  if (view !== "normal") setView("normal");
  state.tab = tab;
  // Storage and Trash share one sidebar entry.
  for (const b of $("tabs").querySelectorAll("button[data-tab]")) b.classList.toggle("active", b.dataset.tab === (tab === "trash" ? "storage" : tab));
  const shown = tab;
  for (const t of ["matches", "history", "champselect", "clips", "trash", "storage", "insights", "champions", "settings"]) $("view-" + t).hidden = t !== shown;
  if (tab === "champselect") renderChampSelect();
  // A font picked in Settings but not saved is only a preview.
  // Leaving Settings without saving puts the saved font and colors back.
  if (tab !== "settings" && state.settings) { skinPreview = null; applyHeadingFont(state.settings.heading_font); applyTheme(state.settings.theme); }
  if (tab !== "clips") { state.selecting = false; if (state.picked) state.picked.clear(); }
  $("open-settings").classList.toggle("active", tab === "settings");
  if (tab !== "matches" && video) video.pause();
  if (tab === "matches") loadMatches().catch(fail);
  if (tab === "history") Promise.all([loadMatches(), loadRanks()]).then(renderHistory).catch(fail);
  if (tab === "insights") loadInsights().catch(fail);
  if (tab === "champions") Champions.show().catch(fail);
  if (tab === "clips") loadClips().catch(fail);
  if (tab === "settings") loadSettings().catch(fail);
  if (tab === "trash") loadTrash().catch(fail);
  if (tab === "storage") renderStorage().catch(fail);
}

// ================================================================ trash

const trashDays = () => (state.settings ? state.settings.trash_days : 30);
const gb = (b) => (b >= 1e9 ? (b / 1e9).toFixed(1) + " GB" : Math.max(1, Math.round(b / 1e6)) + " MB");

async function loadTrash() {
  if (!state.settings) state.settings = await invoke("get_settings");
  const items = await invoke("list_trash");
  $("count-trash").textContent = items.length || "";
  $("count-trash2").textContent = items.length || "";
  const days = trashDays();
  const total = items.reduce((a, t) => a + t.bytes, 0);
  $("trash-note").textContent = days > 0
    ? `Deleted matches, recordings and clips stay here for ${days} days, then their files are deleted for good. ${items.length ? gb(total) + " in the Trash." : ""} Change the number of days in Settings > Storage.`
    : "The Trash is off: deleting removes files at once. Turn it on in Settings > Storage.";
  $("trash-acts").replaceChildren(items.length ? h("button", { class: "danger", onclick: async () => {
    if (await confirmBox("Empty the Trash?", `${items.length} item(s), ${gb(total)}, will be deleted for good. This cannot be undone.`, "Empty Trash")) {
      try { await invoke("purge_trash", { id: null }); await loadTrash(); } catch (e) { fail(e); }
    }
  } }, "Empty Trash") : "");
  const kinds = { match: "Match", recording: "Full recording", clip: "Clip" };
  $("trash-list").replaceChildren(...(items.length ? items.map((t) => {
    const left = Math.max(0, Math.ceil((t.trashed_at + days * 86400 - Date.now() / 1000) / 86400));
    return h("div", { class: "trash-row" },
      h("div", { class: "m" },
        h("div", { class: "nm" }, t.title),
        h("div", { class: "d dim" }, [kinds[t.kind] || t.kind, gb(t.bytes), `${t.files.length} file${t.files.length === 1 ? "" : "s"}`,
          "deleted " + new Date(t.trashed_at * 1000).toLocaleDateString(), days > 0 ? `gone in ${left} day${left === 1 ? "" : "s"}` : ""].filter(Boolean).join(" · "))),
      h("div", { class: "acts" },
        h("button", { onclick: async () => { try { await invoke("restore_trash", { id: t.id }); toast("Restored"); await loadTrash(); } catch (e) { fail(e); } } }, "Restore"),
        h("button", { class: "danger", onclick: async () => {
          if (await confirmBox("Delete for good?", `${t.title}: ${t.files.length} file(s), ${gb(t.bytes)}, will be deleted. This cannot be undone.`, "Delete")) {
            try { await invoke("purge_trash", { id: t.id }); await loadTrash(); } catch (e) { fail(e); }
          }
        } }, "Delete now")));
  }) : [h("p", { class: "dim" }, "The Trash is empty.")]));
}
for (const b of $("tabs").querySelectorAll("button[data-tab]")) {
  b.addEventListener("click", () => {
    // During a game the live entry opens the match being played.
    if (b.dataset.tab === "champselect" && livePhase === "game" && state.status.match_id != null) { openMatch(state.status.match_id); return; }
    showTab(b.dataset.tab);
  });
  const ti = b.querySelector(".ti");
  if (ti) ti.append(icon(ti.dataset.icon));
}
for (const b of document.querySelectorAll(".page-switch button")) b.addEventListener("click", () => showTab(b.dataset.page));
$("open-settings").querySelector(".ti").append(icon("cog"));
$("open-settings").addEventListener("click", () => showTab("settings"));
$("logo-mark").append(h("img", { src: "../img/icon-64.png", alt: "" }));

function renderCounts() {
  $("count-matches").textContent = state.matches.length || "";
  $("count-clips").textContent = state.allClips.length || "";
  const favs = state.allClips.filter((c) => c.favorite).length;
  $("count-favorites").textContent = favs || "";
}

function renderStatus() {
  const s = state.status;
  const el = $("status");
  el.classList.toggle("recording", !!s.recording);
  el.classList.toggle("ingame", !!s.match_id && !s.recording);
  let text = s.text || "";
  if (text.startsWith("Idle")) text = text.replace(/^Idle/, "Ready for the next game");
  if (s.since) text += "  ·  " + clock(Date.now() / 1000 - s.since);
  $("status-text").textContent = text;
  const up = $("update-btn");
  if (up) {
    up.hidden = !s.update;
    up.textContent = s.update ? `Update ${s.update} available · Install` : "";
  }
}
$("update-btn").addEventListener("click", async () => {
  const v = state.status.update;
  if (!(await confirmBox(`Install Riftclips ${v}?`, "Riftclips closes, installs the update and starts again. Your settings, library and recordings stay as they are.", "Install"))) return;
  $("update-btn").textContent = "Downloading the update …";
  try { await invoke("install_update"); } catch (e) { fail(e); renderStatus(); }
});
async function pollStatus() {
  try {
    const before = state.status;
    state.status = await invoke("get_status");
    renderStatus();
    updateLiveEntry();
    if (before.match_id !== state.status.match_id || before.text !== state.status.text || before.library_rev !== state.status.library_rev) {
      if (state.tab === "matches") await loadMatches();
      else if (state.tab === "history") { await loadMatches(); renderHistory(); }
    }
  } catch (_) { /* the app is shutting down */ }
}
setInterval(() => { if (!document.hidden) pollStatus(); }, 2000);
setInterval(renderStatus, 1000);

// ================================================================ match list (sidebar)

async function loadMatches() {
  if (!championList) invoke("champion_names").then((l) => { if (l && l.length) { championList = l; if (groupBy === "champion") renderMatchList(); } }).catch(() => {});
  const [matches, clips] = await Promise.all([invoke("list_matches"), invoke("list_clips")]);
  state.matches = keepShown(matches);
  state.allClips = clips;
  renderMatchList();
  renderCounts();
  if (state.selectedId === null && state.matches.length) {
    await selectMatch(state.matches[0].id);
  } else if (state.selectedId !== null && !state.matches.some((m) => m.id === state.selectedId)) {
    state.selectedId = null;
    state.details = null;
    renderMatchView();
  } else if (state.selectedId !== null) {
    await refreshDetails();
  } else {
    renderMatchView();
  }
}

/** Games other than League, by the `game` column of a match. */
const GAME_NAMES = { r6: "Rainbow Six Siege", cs2: "Counter-Strike 2", valorant: "Valorant" };
const GAME_TAGS = { league: "LoL", r6: "R6", cs2: "CS2", valorant: "VAL" };
const isLeague = (m) => !m.game || m.game === "league";
/** A user-added game is stored under its own name. */
const gameName = (m) => (isLeague(m) ? "League of Legends" : m.game === "custom" ? m.champion || "Other game" : GAME_NAMES[m.game] || m.game);
/** Short tag: LoL, R6, CS2, VAL, or a user-added game's initials. */
function gameTag(m) {
  if (GAME_TAGS[m.game || "league"]) return GAME_TAGS[m.game || "league"];
  const words = (m.champion || "?").split(/[\s:_-]+/).filter(Boolean);
  return (words.length > 1 ? words.slice(0, 3).map((w) => w[0]).join("") : words[0].slice(0, 3)).toUpperCase();
}

/** What a match's video is: the whole game, a highlight reel, a clip, or none left. */
function videoKind(m) {
  const labels = { full: "Full game", highlight: "Highlights", clip: "Clip" };
  if (!m.recording_path) {
    // The full recording was deleted but clips stay: they play as the
    // match's highlights (or, if set so, are called its clips).
    const clips = m.clip_count ?? (state.details && state.details.match.id === m.id ? state.details.clips.length : 0);
    if (clips > 0) return m.video_kind === "clip" ? { key: "clips", label: "Clips" } : { key: "highlight", label: "Highlights" };
    return { key: "none", label: "No video" };
  }
  // Kept when the match was added (Insights says what each video is).
  if (labels[m.video_kind]) return { key: m.video_kind, label: labels[m.video_kind] };
  // Otherwise guess from the file: Insights' names, and no game lasts under 5 minutes.
  if (/[\\/]Highlight - [^\\/]*$/.test(m.recording_path)) return { key: "highlight", label: "Highlights" };
  if (/[\\/]Clip - [^\\/]*$/.test(m.recording_path) || (m.source && m.duration > 0 && m.duration < 300)) return { key: "clip", label: "Clip" };
  return { key: "full", label: "Full game" };
}
const kindBadge = (m) => { const k = videoKind(m); return h("span", { class: "vk vk-" + k.key, title: k.key === "full" ? "The whole game is recorded (or Insights recorded it as one)" : k.key === "highlight" ? (m.recording_path ? "Only the highlight reel is kept" : "The full recording was deleted; its clips play as highlights") : k.key === "clips" ? "The full recording was deleted; its clips remain" : k.key === "clip" ? "Only a clip is kept" : "The video was deleted; the timeline and clips remain" }, k.label); };
/** The queue or mode, without Insights' placeholders (the badge says what the video is). */
const queueText = (m) => (/^Insights( highlight| clip)?$/.test(m.queue || "") ? "" : m.queue || "");

/** A match's title: its champion (agent, map or game for other games), or
 * what it is when that is unknown. */
const matchName = (m) => m.champion || (m.game_mode === "OUTPLAYED" ? "Outplayed" : isLeague(m) && !m.source ? "Unknown" : gameName(m));

/** Which account a match was played on: the Riot ID's name part (older
 * matches may only have the in-game name), case-insensitive. */
const accountKey = (m) => (m.account || "").split("#")[0].trim().toLowerCase();

/** "Today", "Yesterday", a weekday within the last week, else a date. */
function dayLabel(unix) {
  const d = new Date(unix * 1000), today = new Date();
  const days = Math.round((new Date(today.toDateString()) - new Date(d.toDateString())) / 86400000);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days > 1 && days < 7) return d.toLocaleDateString([], { weekday: "long" });
  return d.toLocaleDateString([], { month: "short", day: "numeric", year: d.getFullYear() === today.getFullYear() ? undefined : "numeric" });
}

function matchRow(m, withDate) {
  const live = state.status.match_id === m.id;
  const av = h("span", { class: "av" }, isLeague(m) ? champIcon(m.champion, "big") : pickIconUrl(m.game, m.champion) ? champIcon(m.champion, "big pick", m.game) : h("span", { class: "game-av" }, gameTag(m)), live && h("span", { class: "live" }));
  const win = m.result === "win", loss = m.result === "loss";
  // Under day headers the time is enough; grouped otherwise, say the day too.
  const time = withDate
    ? new Date(m.started_at * 1000).toLocaleDateString([], { month: "short", day: "numeric", year: new Date(m.started_at * 1000).getFullYear() === new Date().getFullYear() ? undefined : "2-digit" })
    : new Date(m.started_at * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return h("div", { class: "wl" + (m.id === state.selectedId ? " selected" : ""), onclick: () => { if (state.tab !== "matches") showTab("matches"); selectMatch(m.id).catch(fail); }, oncontextmenu: (e) => matchActions(e, m).catch(fail) },
    av,
    h("div", { class: "who" }, h("b", {}, matchName(m), !live && kindBadge(m)), h("span", {}, live ? "Playing now" : [time, isLeague(m) || m.game === "custom" ? "" : gameTag(m), queueText(m)].filter(Boolean).join(" · "))),
    h("div", { class: "r num" },
      h("div", {}, `${m.kills}/${m.deaths}/${m.assists}`),
      h("div", { class: win ? "up" : loss ? "down" : "dim" }, win ? "▲ W" : loss ? "▼ L" : "–")));
}

// ---------------------------------------------------------------- grouping

// "game" is the All list: every match, newest first. The Date tab is gone.
let groupBy = ((g) => (g === "date" ? "game" : g))(loadPref("groupBy", "game"));
/** Game headings folded away in the Champion and Mode lists. */
const closedDividers = new Set(loadPref("closedDividers", []));
/** The order the user dragged the groups into, per grouping: { [prefix]: [key, …], [prefix + "div"]: [game, …] }. */
const groupOrder = loadPref("groupOrder", {});
let dragging = null; // { kind, key, keys, save, el, y, moved } while a group heading is held
let dragClick = false; // a drag just ended: the click that follows is not a click

/** Make a group heading draggable among the headings of the same `kind`
 *  (`keys`, in their order now); dropping saves the new order with `save`.
 *  Done with the mouse itself: the window takes over the browser's own
 *  drag and drop (for dropping files), which then never allows a drop. */
function dragToOrder(kind, key, keys, save) {
  return {
    "data-drag-kind": kind,
    "data-drag-key": key,
    onpointerdown: (e) => {
      if (e.button !== 0) return;
      dragging = { kind, key, keys, save, el: e.currentTarget, y: e.clientY, moved: false };
    },
  };
}

function dropMark(clear) {
  for (const el of document.querySelectorAll(".drop-before, .drop-after")) el.classList.remove("drop-before", "drop-after");
  return clear;
}

window.addEventListener("pointermove", (e) => {
  if (!dragging) return;
  if (!dragging.moved) {
    if (Math.abs(e.clientY - dragging.y) < 6) return;
    dragging.moved = true;
    dragging.el.classList.add("dragging");
    document.body.classList.add("reordering");
  }
  e.preventDefault();
  dropMark();
  const over = document.elementFromPoint(e.clientX, e.clientY);
  const target = over && over.closest("[data-drag-kind]");
  dragging.target = null;
  if (!target || target.dataset.dragKind !== dragging.kind || target.dataset.dragKey === dragging.key) return;
  const r = target.getBoundingClientRect();
  const after = e.clientY > r.top + r.height / 2;
  target.classList.add(after ? "drop-after" : "drop-before");
  dragging.target = { key: target.dataset.dragKey, after };
  // Near the top or bottom of the list: scroll it.
  const list = target.closest(".recent");
  if (list) {
    const lr = list.getBoundingClientRect();
    if (e.clientY < lr.top + 30) list.scrollTop -= 12; else if (e.clientY > lr.bottom - 30) list.scrollTop += 12;
  }
});

// The click that ends a drag does not open or close the group.
window.addEventListener("click", (e) => {
  if (dragClick) { dragClick = false; e.stopImmediatePropagation(); e.preventDefault(); }
}, true);

window.addEventListener("pointerup", () => {
  const d = dragging;
  dragging = null;
  if (!d || !d.moved) return;
  dragClick = true;
  setTimeout(() => { dragClick = false; }, 0);
  d.el.classList.remove("dragging");
  document.body.classList.remove("reordering");
  dropMark();
  if (!d.target) return;
  const list = d.keys.filter((k) => k !== d.key);
  list.splice(list.indexOf(d.target.key) + (d.target.after ? 1 : 0), 0, d.key);
  d.save(list);
  savePref("groupOrder", groupOrder);
  renderMatchList();
});
const openGroups = new Set(loadPref("openGroups", []));

/** Totals for a set of matches: games, wins, losses, KDA ratio. */
function totals(matches) {
  // A clip's K/D/A counts only the clip, so it stays out of the KDA ratio.
  const games = matches.filter((m) => videoKind(m).key !== "clip");
  const kda = games.reduce((a, m) => ({ k: a.k + m.kills, d: a.d + m.deaths, a: a.a + m.assists }), { k: 0, d: 0, a: 0 });
  const t = matches.reduce((a, m) => ({ k: a.k + m.kills, d: a.d + m.deaths, a: a.a + m.assists, w: a.w + (m.result === "win"), l: a.l + (m.result === "loss") }), { k: 0, d: 0, a: 0, w: 0, l: 0 });
  return { ...t, n: matches.length, kda: (kda.k + kda.a) / Math.max(1, kda.d) };
}

/** Matches in collapsible sections by `keyOf`, biggest first. */
/** The game mode of a match, without the map, in one spelling per mode:
 * "Bind · Competitive" -> "Competitive", "Ranked Solo" -> "Ranked Solo/Duo". */
function modeOf(m) {
  const q = queueText(m) || (m.source ? "" : m.game_mode) || "";
  const parts = q.split(" · ").map((p) => p.trim()).filter(Boolean);
  // Valorant and Siege names say map · mode: keep the mode.
  let mode = (m.game === "valorant" || m.game === "r6") && parts.length > 1 ? parts[parts.length - 1] : parts.join(" · ");
  mode = mode.replace(/_ /g, ": ").replace(/\s+/g, " ").trim();
  const same = { "ranked solo": "Ranked Solo/Duo", "ranked solo/duo": "Ranked Solo/Duo", "other": "Other modes", "other game modes": "Other modes",
    classic: "Normal", aram: "ARAM", bomb: "Bomb", competitive: "Competitive", unrated: "Unrated", swiftplay: "Swiftplay" };
  // "Classic" is League's name for every Summoner's Rift game (game mode
  // CLASSIC): "Normal" only when no queue says more; a queue named Classic
  // (League Classic) keeps its name.
  if (!(mode.toLowerCase() === "classic" && queueText(m))) mode = same[mode.toLowerCase()] || mode;
  if (m.game === "custom") return "";
  return mode || "Mode not known";
}

/** Every League champion's name, once loaded (for spellings and the ✎ list). */
let championList = null;

/** Champion sections, per game: who I played, in one spelling. */
const PICK_GROUPS = ["league", "valorant", "r6", "other"];
const PICK_HEADINGS = { league: "League of Legends · Champions", valorant: "Valorant · Agents", r6: "Rainbow Six Siege · Operators", other: "Other games" };
const pickGroup = (m) => (isLeague(m) ? "league" : m.game === "valorant" || m.game === "r6" ? m.game : "other");
function pickOf(m) {
  const g = pickGroup(m);
  if (g === "other") return gameName(m);
  const name = (m.champion || "").trim();
  if (!name || name === gameName(m)) return { league: "Champion not known", valorant: "Agent not known", r6: "Operator not known" }[g];
  if (g === "league" && championList) {
    // "FiddleSticks" and "Fiddlesticks" are one champion.
    const plain = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
    const c = championList.find((x) => plain(x) === plain(name));
    if (c) return c;
  }
  return g === "league" ? name : name.replace(/_/g, "/");
}

/** Games in a fixed order for the Mode list: League first. */
const GAME_ORDER = ["league", "valorant", "r6", "cs2", "custom"];

/** Sections of matches. `opts.labelOf(key)` is what a section shows (the key
 * by default); `opts.dividerOf(key)` puts a heading above each run of
 * sections that share it (e.g. one per game). */
function bySection(matches, keyOf, iconOf, prefix, order, opts = {}) {
  const groups = new Map();
  for (const m of matches) {
    const k = keyOf(m);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(m);
  }
  const selected = state.matches.find((m) => m.id === state.selectedId);
  const out = [];
  const sorted = [...groups].sort(order || ((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0])));
  // Then the order the user dragged them into: games first, groups within each game.
  const divOf = (k) => (opts.dividerOf ? opts.dividerOf(k) : "");
  const saved = groupOrder[prefix] || [], savedDivs = groupOrder[prefix + "div"] || [];
  const firstAt = new Map(), was = new Map();
  sorted.forEach(([k], i) => { was.set(k, i); if (!firstAt.has(divOf(k))) firstAt.set(divOf(k), i); });
  const place = (list, k, fallback) => { const i = list.indexOf(k); return i < 0 ? 1e6 + fallback : i; };
  sorted.sort((a, b) => place(savedDivs, divOf(a[0]), firstAt.get(divOf(a[0]))) - place(savedDivs, divOf(b[0]), firstAt.get(divOf(b[0])))
    || place(saved, a[0], was.get(a[0])) - place(saved, b[0], was.get(b[0])));
  const divs = [...new Set(sorted.map(([k]) => divOf(k)))];
  const keysIn = (d) => sorted.filter(([k]) => divOf(k) === d).map(([k]) => k);
  let divider = null;
  let hidden = false;
  for (const [k, ms] of sorted) {
    if (opts.dividerOf && opts.dividerOf(k) !== divider) {
      // A heading per game that folds away all its sections.
      divider = opts.dividerOf(k);
      const did = prefix + "div:" + divider;
      const under = sorted.filter(([key]) => opts.dividerOf(key) === divider);
      const games = under.reduce((n, [, list]) => n + list.length, 0);
      hidden = closedDividers.has(did);
      out.push(h("button", { class: "grp-div" + (hidden ? "" : " open"), "aria-expanded": String(!hidden), title: "Drag to move this game up or down",
        ...dragToOrder(prefix + "div", divider, divs, (list) => { groupOrder[prefix + "div"] = list; }), onclick: () => {
        if (closedDividers.has(did)) closedDividers.delete(did); else closedDividers.add(did);
        savePref("closedDividers", [...closedDividers]);
        renderMatchList();
      } }, h("span", { class: "chev" }, "›"), h("span", { class: "nm" }, divider),
        h("span", { class: "ct num" }, `${under.length} · ${games} game${games === 1 ? "" : "s"}`)));
    }
    if (hidden) continue;
    const id = prefix + k;
    // Open when chosen, or when it holds the match on screen (unless closed since).
    const holdsSelected = !!selected && ms.includes(selected);
    const open = openGroups.has(id) || (holdsSelected && state.closedSelected !== id);
    const t = totals(ms);
    const record = t.w || t.l ? ` · ${t.w}W ${t.l}L` : "";
    const detail = `${t.n} game${t.n === 1 ? "" : "s"}${t.w || t.l ? `, ${t.w} won, ${t.l} lost` : ""}; ${t.k}/${t.d}/${t.a} in all (KDA ${t.kda.toFixed(2)})`;
    const here = divOf(k);
    out.push(h("button", { class: "grp" + (open ? " open" : ""), "aria-expanded": String(!!open), title: detail + "\nDrag to move it up or down.",
      ...dragToOrder(prefix + "|" + here, k, keysIn(here), (list) => { groupOrder[prefix] = divs.flatMap((d) => (d === here ? list : keysIn(d))); }), onclick: () => {
      if (open) {
        openGroups.delete(id);
        if (holdsSelected) state.closedSelected = id;
      } else {
        openGroups.add(id);
        if (state.closedSelected === id) state.closedSelected = null;
      }
      savePref("openGroups", [...openGroups]);
      renderMatchList();
    } },
      h("span", { class: "chev" }, "›"), iconOf(k), h("span", { class: "nm" }, opts.labelOf ? opts.labelOf(k) : k),
      h("span", { class: "ct num" }, `${t.n}${record} · ${t.kda.toFixed(1)} KDA`)));
    if (prefix === "mode:") { const fix = modeFixRow(opts.labelOf ? opts.labelOf(k) : k, ms); if (fix) out.push(fix); }
    if (open) {
      const { rows, more } = firstRows(id, ms);
      out.push(...rows.map((m) => matchRow(m, true)));
      if (more > 0) out.push(moreRow(id, more));
    }
  }
  return out;
}

/** The list for the chosen grouping. */
function grouped(matches, listId = "days") {
  if (groupBy === "champion") {
    // One heading per game: League's champions, Valorant's agents, Siege's operators, then other games.
    const key = (m) => `${pickGroup(m)}|${pickOf(m)}`;
    const group = (k) => k.slice(0, k.indexOf("|"));
    const label = (k) => k.slice(k.indexOf("|") + 1);
    const known = (k) => !/ not known$/.test(label(k));
    return bySection(matches, key, (k) => champIcon(known(k) ? label(k) : "?", group(k) === "league" ? "" : "pick", known(k) ? group(k) : null), "champ:",
      (a, b) => (PICK_GROUPS.indexOf(group(a[0])) - PICK_GROUPS.indexOf(group(b[0]))) || (known(b[0]) - known(a[0])) || b[1].length - a[1].length || label(a[0]).localeCompare(label(b[0])),
      { labelOf: label, dividerOf: (k) => PICK_HEADINGS[group(k)] });
  }
  if (groupBy === "mode") {
    // One heading per game, its modes below, biggest first.
    const key = (m) => `${m.game || "league"}|${modeOf(m) || gameName(m)}`;
    const game = (k) => k.slice(0, k.indexOf("|"));
    const names = new Map(matches.map((m) => [m.game || "league", gameName(m)]));
    return bySection(matches, key, () => null, "mode:",
      (a, b) => (GAME_ORDER.indexOf(game(a[0])) - GAME_ORDER.indexOf(game(b[0]))) || b[1].length - a[1].length || a[0].localeCompare(b[0]),
      { labelOf: (k) => k.slice(k.indexOf("|") + 1), dividerOf: (k) => (game(k) === "custom" ? "Other games" : names.get(game(k)) || game(k)) });
  }
  // All: every match, newest first, with its date on the row.
  const { rows, more } = firstRows("all", matches);
  const out = rows.map((m) => matchRow(m, true));
  if (more > 0) out.push(moreRow("all", more));
  return out;
}

for (const b of $("group-by").children) {
  b.classList.toggle("active", b.dataset.group === groupBy);
  b.addEventListener("click", () => {
    groupBy = b.dataset.group;
    savePref("groupBy", groupBy);
    for (const x of $("group-by").children) x.classList.toggle("active", x === b);
    state.closedSelected = null;
    renderMatchList();
  });
}

/** Local calendar day of a time, "2026-11-30". */
function dayKey(unix) {
  const d = new Date(unix * 1000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

// ---------------------------------------------------------------- calendar

const cal = { open: loadPref("calendarOpen", true), month: null }; // month: Date at the 1st

function renderCalendar() {
  const box = $("calendar");
  $("cal-toggle").classList.toggle("on", cal.open);
  $("cal-toggle").hidden = groupBy !== "game";
  if (!cal.open || !state.matches.length || groupBy !== "game") { box.replaceChildren(); return; }
  // Games per day, with wins and losses.
  const days = new Map();
  for (const m of state.matches) {
    const k = dayKey(m.started_at);
    const d = days.get(k) || { n: 0, w: 0, l: 0 };
    d.n++; if (m.result === "win") d.w++; else if (m.result === "loss") d.l++;
    days.set(k, d);
  }
  if (!cal.month) {
    const sel = state.matches.find((m) => m.id === state.selectedId) || state.matches[0];
    const d = new Date(sel.started_at * 1000);
    cal.month = new Date(d.getFullYear(), d.getMonth(), 1);
  }
  const y = cal.month.getFullYear(), mo = cal.month.getMonth();
  const step = (n) => { cal.month = new Date(y, mo + n, 1); renderCalendar(); };
  const monthGames = [...days.entries()].filter(([k]) => k.startsWith(`${y}-${String(mo + 1).padStart(2, "0")}`)).reduce((a, [, d]) => a + d.n, 0);
  const lead = (new Date(y, mo, 1).getDay() + 6) % 7; // Monday first
  const count = new Date(y, mo + 1, 0).getDate();
  const today = dayKey(Date.now() / 1000);
  const selDay = (() => { const m = state.matches.find((x) => x.id === state.selectedId); return m ? dayKey(m.started_at) : null; })();
  const cells = [];
  for (let i = 0; i < lead; i++) cells.push(h("span", { class: "cd blank" }));
  for (let d = 1; d <= count; d++) {
    const k = `${y}-${String(mo + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    const g = days.get(k);
    const cls = ["cd", g ? "has" : "", g && g.w > g.l ? "up" : g && g.l > g.w ? "down" : "", k === today ? "today" : "", k === selDay ? "sel" : ""].filter(Boolean).join(" ");
    cells.push(g
      ? h("button", { class: cls, title: `${g.n} game${g.n === 1 ? "" : "s"}${g.w || g.l ? ` · ${g.w}W ${g.l}L` : ""}`, onclick: () => goToDay(k) }, String(d))
      : h("span", { class: cls }, String(d)));
  }
  box.replaceChildren(h("div", { class: "cal" },
    h("div", { class: "cal-head" },
      h("button", { class: "ghost", title: "Previous month", onclick: () => step(-1) }, icon("chevl")),
      h("span", {}, cal.month.toLocaleDateString([], { month: "long", year: "numeric" }), h("small", { class: "num" }, monthGames ? ` ${monthGames}` : "")),
      h("button", { class: "ghost", title: "Next month", onclick: () => step(1) }, icon("chevr"))),
    h("div", { class: "cal-grid" }, ...["M", "T", "W", "T", "F", "S", "S"].map((d) => h("span", { class: "cw" }, d)), ...cells)));
}

/** Show a day's games: scroll the list to it and open its latest match. */
function goToDay(key) {
  const first = state.matches.find((m) => dayKey(m.started_at) === key);
  if (!first) return;
  if (groupBy !== "game") $("group-by").querySelector('[data-group="game"]').click();
  ensureDrawn("all", state.matches, first.id);
  ensureDrawn("acct:" + accountKey(first), state.matches.filter((m) => accountKey(m) === accountKey(first)), first.id);
  // A collapsed account section hides the day: open it.
  const acct = accountKey(first);
  if (collapsedAccounts.has(acct)) { collapsedAccounts.delete(acct); savePref("collapsedAccounts", [...collapsedAccounts]); }
  if (state.tab !== "matches") showTab("matches");
  selectMatch(first.id).then(() => {
    const row = document.querySelector("#match-list .wl.selected");
    if (row) row.scrollIntoView({ block: "center", behavior: "smooth" });
    renderCalendar();
  }).catch(fail);
}

$("cal-toggle").addEventListener("click", () => { cal.open = !cal.open; savePref("calendarOpen", cal.open); renderCalendar(); });
$("cal-toggle").querySelector(".ti").append(icon("calendar"));

/** Matches under day headers, each with that day's wins and losses. */
// ---------------------------------------------------------------- long lists in batches

/** How many rows of each list are drawn (by list id); more are added near the bottom. */
const listLimits = new Map();
const FIRST_ROWS = 150, MORE_ROWS = 300;

/** The first rows of `matches` for list `id`, ending at a day boundary, and
 * whether there are more. */
function firstRows(id, matches) {
  let n = Math.min(matches.length, listLimits.get(id) || FIRST_ROWS);
  // Finish the day, so a day is never split.
  while (n < matches.length && n > 0 && dayKey(matches[n].started_at) === dayKey(matches[n - 1].started_at)) n++;
  return { rows: matches.slice(0, n), more: matches.length - n };
}

/** A row at the end of a cut list: drawing more when it comes into view. */
function moreRow(id, more) {
  const el = h("button", { class: "more-rows", onclick: () => grow() }, `Show older (${more.toLocaleString()} more)`);
  const grow = () => {
    listLimits.set(id, (listLimits.get(id) || FIRST_ROWS) + MORE_ROWS);
    renderMatchList();
  };
  if ("IntersectionObserver" in window) {
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) { io.disconnect(); grow(); }
    }, { root: $("match-list"), rootMargin: "300px" });
    requestAnimationFrame(() => { if (el.isConnected) io.observe(el); });
  }
  return el;
}

/** Make sure match `id` is drawn in list `listId` (whose matches are `matches`). */
function ensureDrawn(listId, matches, matchId) {
  const i = matches.findIndex((m) => m.id === matchId);
  if (i >= (listLimits.get(listId) || FIRST_ROWS)) listLimits.set(listId, i + 50);
}

function byDay(all, listId = "days") {
  const { rows: matches, more } = firstRows(listId, all);
  const out = [];
  let day = null, head = null, w = 0, l = 0;
  const close = () => { if (head) head.lastChild.textContent = w || l ? `${w}W ${l}L` : ""; };
  for (const m of matches) {
    const label = dayLabel(m.started_at);
    if (label !== day) {
      close();
      day = label; w = 0; l = 0;
      head = h("div", { class: "day", "data-day": dayKey(m.started_at) }, h("span", {}, label), h("span", { class: "num" }));
      out.push(head);
    }
    if (m.result === "win") w++; else if (m.result === "loss") l++;
    out.push(matchRow(m));
  }
  close();
  if (more > 0) out.push(moreRow(listId, more));
  return out;
}

const collapsedAccounts = new Set(loadPref("collapsedAccounts", []));

function renderMatchList() {
  renderCalendar();
  const list = $("match-list");
  // The match on screen is always drawn, however far down it is.
  const sel = state.matches.find((m) => m.id === state.selectedId);
  if (sel) {
    ensureDrawn("all", state.matches, sel.id);
    ensureDrawn("days", state.matches, sel.id);
    ensureDrawn("acct:" + accountKey(sel), state.matches.filter((m) => accountKey(m) === accountKey(sel)), sel.id);
  }
  wantIcons(state.matches.filter(isLeague).map((m) => m.champion));
  if (!state.matches.length) {
    list.replaceChildren(h("div", { class: "empty", style: "padding:14px;font-size:12.5px" }, "Matches appear here after you play with Riftclips running."));
    return;
  }
  // Accounts in order of their latest match; matches without player
  // information go with the account of the match before them.
  const groups = new Map();
  for (const m of state.matches) {
    const key = accountKey(m);
    if (!groups.has(key)) groups.set(key, { name: "", matches: [] });
    const g = groups.get(key);
    if (!g.name || (!g.name.includes("#") && (m.account || "").includes("#"))) g.name = m.account || "";
    g.matches.push(m);
  }
  const named = [...groups.keys()].filter(Boolean);
  if (named.length <= 1 || groupBy === "game") {
    list.replaceChildren(...grouped(state.matches));
    return;
  }
  const parts = [];
  for (const [key, g] of groups) {
    const open = !collapsedAccounts.has(key);
    const [name, tag] = (g.name || "Unknown account").split("#");
    const w = g.matches.filter((m) => m.result === "win").length, l = g.matches.filter((m) => m.result === "loss").length;
    parts.push(h("button", { class: "acct" + (open ? " open" : ""), "aria-expanded": String(open), title: g.name, onclick: () => {
      if (open) collapsedAccounts.add(key); else collapsedAccounts.delete(key);
      savePref("collapsedAccounts", [...collapsedAccounts]);
      renderMatchList();
    } }, h("span", { class: "chev" }, "›"), h("span", { class: "nm" }, name, tag ? h("i", {}, "#" + tag) : null),
      h("span", { class: "ct num" }, `${w}W ${l}L`)));
    const move = accountMoveRow(key, g, groups);
    if (move) parts.push(move);
    if (open) parts.push(...grouped(g.matches, "acct:" + key));
  }
  list.replaceChildren(...parts);
}

async function loadDetails(id) {
  const [details, stats, links, par] = await Promise.all([
    invoke("match_details", { id }),
    invoke("match_stats", { matchId: id }).catch(() => null),
    invoke("opgg_links", { matchId: id }).catch(() => null),
    invoke("match_par", { matchId: id }).catch(() => null),
  ]);
  state.details = details;
  state.stats = stats;
  state.links = links;
  state.par = par;
  // The game's timeline (gold earned, build path): fills in when it's read.
  state.goldline = null;
  state.buildPath = null;
  Promise.all([
    invoke("match_goldline", { matchId: id }).catch(() => null),
    invoke("match_build_path", { matchId: id }).catch(() => null),
  ]).then(([gl, bp]) => {
    if (state.details?.match.id !== id || (!gl && !bp)) return;
    state.goldline = gl;
    state.buildPath = bp;
    renderBelow();
  });
}

async function selectMatch(id) {
  state.selectedId = id;
  state.closedSelected = null;
  state.activeClip = null;
  state.clipFile = false;
  state.sel = null;
  state.editing = false;
  await loadDetails(id);
  renderMatchList();
  renderMatchView();
}

/** Re-read the selected match without rebuilding the player (keeps playback going). */
async function refreshDetails() {
  if (state.selectedId === null) return;
  const before = state.details;
  await loadDetails(state.selectedId);
  if (state.activeClip) {
    state.activeClip = state.details.clips.find((c) => c.id === state.activeClip.id) || null;
    if (!state.activeClip) state.clipFile = false;
  }
  const sameVideo = before && video && before.match.recording_path === state.details.match.recording_path && (state.activeClip || !state.clipFile)
    && state.status.match_id !== state.details.match.id;
  if (sameVideo) {
    renderHeroInfo();
    renderClipBanner();
    renderTimeline();
    renderBelow();
  } else {
    renderMatchView();
  }
}

// ================================================================ time base
//
// Everything on the timeline is in match time (seconds into the full
// recording). Normally the player shows the full recording, so a clip is just
// a highlighted range. When the full recording has been deleted, the timeline
// still covers the whole match, but only the clips can be played: each plays
// from its own file, one after another, and the gaps between them are skipped.

function domain() {
  if (state.clipFile) {
    const lastEnd = Math.max(0, ...state.details.clips.map((c) => c.end));
    return [0, Math.max(state.details.match.duration || 0, lastEnd)];
  }
  const len = video && isFinite(video.duration) && video.duration > 0 ? video.duration : state.details ? state.details.match.duration : 0;
  return [0, len];
}
function duration() { const [a, b] = domain(); return b - a; }
/** The part of the recording the timeline shows: all of it, or while
 *  making a clip, the zoomed-in stretch around the clip. */
function tlWindow() {
  const [lo, hi] = domain();
  const z = state.zoom;
  if (!z || state.clipFile || !state.editing) return [lo, hi];
  return [Math.max(lo, z[0]), Math.min(hi, z[1])];
}
/** Zoom the timeline in (factor < 1) or out around time `at`. */
function zoomTimeline(factor, at) {
  const [lo, hi] = domain();
  const [a, b] = tlWindow();
  const len = clamp((b - a) * factor, 10, hi - lo);
  if (len >= hi - lo - 0.5) { state.zoom = null; } else {
    const f = (at - a) / (b - a || 1);
    let start = clamp(at - f * len, lo, hi - len);
    state.zoom = [start, start + len];
  }
  renderTimeline();
  renderClipBar();
}
function zoomToClip() {
  if (state.zoom) { state.zoom = null; } else if (state.sel) {
    const pad = Math.max(5, (state.sel.end - state.sel.start) * 0.4);
    const [lo, hi] = domain();
    state.zoom = [Math.max(lo, state.sel.start - pad), Math.min(hi, state.sel.end + pad)];
  }
  renderTimeline();
  renderClipBar();
}

/** Match time at the start of the clip file now loaded (cuts land on a keyframe a little early). */
function clipBase() {
  const c = state.activeClip;
  if (!c) return 0;
  // A piece of a longer file (an Insights highlight): its spot in the file is known.
  if (c.file_offset != null) return c.start - c.file_offset;
  const len = video && isFinite(video.duration) && video.duration > 0 ? video.duration : c.end - c.start;
  return Math.max(0, c.end - len);
}
function now() {
  if (!video) return 0;
  return state.clipFile ? clipBase() + video.currentTime : video.currentTime;
}

/** Clips in time order. */
function clipsInOrder() { return [...state.details.clips].sort((a, b) => a.start - b.start || a.end - b.end); }
/** The clip that shows match time `t`, preferring the one playing now. */
function clipAt(t) {
  const a = state.activeClip;
  if (a && t >= a.start - 0.5 && t <= a.end) return a;
  return clipsInOrder().find((c) => t >= c.start - 0.5 && t <= c.end) || null;
}

/** Can match time `t` be shown? Always with the full recording; only inside a clip without it. */
function playable(t) { return !!video && (!state.clipFile || !!clipAt(t)); }

function seek(t, play, clip) {
  if (!video) return;
  if (state.clipFile) {
    const c = clip || clipAt(t) || clipsInOrder().find((x) => x.start > t);
    if (!c) return;
    const at = Math.max(t, c.start);
    if (state.activeClip && state.activeClip.id === c.id) {
      video.currentTime = clamp(at - clipBase(), 0, Math.max(0, video.duration - 0.05));
      if (play) video.play().catch(() => {});
    } else {
      loadClipFile(c, at, play);
    }
    return;
  }
  const [a, b] = domain();
  video.currentTime = clamp(t - a, 0, Math.max(0, b - a - 0.05));
  if (play) video.play().catch(() => {});
}

/** Jump to a few seconds before a moment (without the full recording, not before its clip starts). */
function seekToEvent(e) {
  if (!playable(e.rec_time)) return;
  goTo(e.rec_time, 5);
}

/**
 * The timeline is for watching clips first: a moment or a spot inside a
 * clip opens that clip, `lead` seconds before it; anywhere else plays the
 * full recording there (leaving the clip).
 */
function goTo(t, lead = 0) {
  if (!video) return;
  const c = clipAt(t);
  const at = t - lead;
  const show = () => { renderClipBanner(); renderTimeline(); renderBelow(); };
  if (state.clipFile) { seek(c ? Math.max(at, c.start) : at, true, c); return; }
  if (c) {
    if (!state.activeClip || state.activeClip.id !== c.id) { state.activeClip = c; show(); }
    seek(Math.max(at, c.start), true);
    return;
  }
  if (state.activeClip) { state.activeClip = null; show(); }
  seek(at, true);
}

/** Without the full recording: switch the player to clip `c`, at match time `at`. */
function loadClipFile(c, at, play) {
  const wasPlaying = !video.paused;
  // Another piece of the file already playing: just move to it.
  if (c.file_offset != null && state.activeClip && state.activeClip.path === c.path && video.readyState >= 1) {
    state.activeClip = c;
    video.currentTime = clamp(at - clipBase(), 0, Math.max(0, video.duration - 0.05));
    if (play || wasPlaying) video.play().catch(() => {});
    updatePlayhead();
    renderClipBanner();
    renderTimeline();
    markActiveCard();
    return;
  }
  state.activeClip = c;
  video.src = fileUrl(c.path);
  video.addEventListener("loadedmetadata", function go() {
    video.removeEventListener("loadedmetadata", go);
    video.currentTime = clamp(at - clipBase(), 0, Math.max(0, video.duration - 0.05));
    if (play || wasPlaying) video.play().catch(() => {});
    updatePlayhead();
  });
  renderClipBanner();
  renderTimeline();
  markActiveCard();
}

/** Without the full recording: when a clip ends, the next one starts. */
function playNextClip() {
  if (!state.clipFile || !state.activeClip) return;
  const cur = state.activeClip;
  // The end of a file of pieces: go on to clips from other files only.
  const next = clipsInOrder().find((c) => c.id !== cur.id && (c.start > cur.start || (c.start === cur.start && c.end > cur.end)) && !(cur.file_offset != null && c.path === cur.path));
  if (next) loadClipFile(next, next.start, true);
}

function markActiveCard() {
  document.querySelectorAll("#below .cc[data-clip]").forEach((el) => el.classList.toggle("on", !!state.activeClip && Number(el.dataset.clip) === state.activeClip.id));
}

// ================================================================ match view

function myPlayer() {
  return state.details ? state.details.players.find((p) => p.is_me) : null;
}

function renderMatchView() {
  const box = $("match-view");
  const d = state.details;
  video = null;
  tl = null;
  if (!d) {
    box.replaceChildren(h("div", { class: "empty" }, state.matches.length ? "Select a match." : "No matches yet. Play a game with Riftclips running and it will show up here."));
    return;
  }
  const m = d.match;
  const live = state.status.match_id === m.id;

  const player = h("div", { class: "player", id: "player" });
  if (typeof playerGrip === "function") player.append(playerGrip(player));
  const hero = h("div", { class: "hero", id: "hero" },
    h("div", { class: "hero-bg", style: m.thumbnail_path ? `background-image:url("${fileUrl(m.thumbnail_path)}")` : "" }),
    player,
    h("div", { class: "shade" }),
    h("div", { class: "hero-info", id: "hero-info" }),
    h("div", { class: "hero-acts" },
      // Sound: what you're listening to, and the clip's (or new clips') sound.
      !live && h("span", { id: "sound-ctl", hidden: true }),
      !live && (m.recording_path || d.clips.length) && h("button", { onclick: () => audioSyncDialog(m.id).catch(fail) }, "Audio sync"),
      h("button", { class: "more", title: "More: fix drift, show file, delete", "aria-haspopup": "menu", onclick: (e) => actionMenu(e, "Video", [
        !live && m.recording_path && !m.source ? { label: "Fix drift …", title: "For older recordings where the sound gets further behind as the game goes on", run: () => driftDialog(m.id) } : null,
        m.recording_path ? { label: "Show file", run: () => invoke("show_in_folder", { path: m.recording_path }) } : null,
        !live ? "-" : null,
        !live ? { label: "Delete …", danger: true, run: () => deleteDialog() } : null,
      ]) }, "⋯")),
    h("div", { id: "clip-banner" }));
  const parts = [hero];

  const firstClip = !m.recording_path && !live ? d.clips[0] : null;
  if (live) {
    player.append(h("div", { class: "poster", style: m.thumbnail_path ? `background-image:url("${fileUrl(m.thumbnail_path)}")` : "" }),
      h("div", { class: "notice" }, "This match is being played right now. The recording will be here when it ends."));
  } else if (m.recording_path || firstClip) {
    if (firstClip) { state.activeClip = firstClip; state.clipFile = true; }
    video = h("video", { src: fileUrl(m.recording_path || firstClip.path), preload: "metadata", controls: false });
    keepVolume(video);
    if (m.thumbnail_path) video.poster = fileUrl(m.thumbnail_path);
    video.addEventListener("click", togglePlay);
    video.addEventListener("dblclick", () => setView(view === "full" ? "normal" : "full"));
    video.addEventListener("timeupdate", () => { followPiece(); updatePlayhead(); stopAtClipEnd(); });
    video.addEventListener("loadedmetadata", () => { renderTimeline(); updatePlayhead(); });
    video.addEventListener("play", updatePlaying);
    video.addEventListener("ended", playNextClip);
    video.addEventListener("pause", updatePlaying);
    video.addEventListener("error", (e) => {
      // Emptied on purpose (audio sync lets go of the file): not a problem.
      if (e.target.dataset.released || !e.target.getAttribute("src")) return;
      if (!player.querySelector(".notice")) player.append(h("div", { class: "notice" }, "This video could not be loaded. The file may have been moved or deleted."));
    });
    player.append(video);
    if (firstClip) parts.push(h("div", { class: "notice-line" }, "The full recording of this match is no longer kept. Its clips play here in order; the time between them is skipped."));
    parts.push(h("div", { class: "scrub" },
      h("div", { class: "timeline", id: "timeline" }),
      h("div", { class: "transport", id: "transport" }),
      h("div", { class: "clipbar", id: "clipbar", hidden: true })));
  } else {
    player.append(h("div", { class: "poster" }), h("div", { class: "notice" }, "The full recording of this match is no longer kept. Its moments and players are below."));
  }
  parts.push(h("div", { class: "below", id: "below" }));
  box.replaceChildren(...parts);
  box.parentElement.scrollTop = 0;
  renderHeroInfo();
  if (video) {
    renderTransport();
    renderTimeline();
    renderClipBar();
  }
  renderClipBanner();
  renderBelow();
}

/** Set my kills, deaths and assists in a match by hand. */
function editKda(m) {
  const me = myPlayer() || { kills: 0, deaths: 0, assists: 0 };
  return new Promise((resolve) => {
    const box = (id, label, v) => h("label", { class: "kda-field" }, h("small", {}, label), h("input", { type: "number", id, value: v, min: 0, max: 999, style: "width:70px" }));
    const done = () => { closeModal(); resolve(); };
    const save = async () => {
      const n = (id) => Math.max(0, Math.round(Number($(id).value) || 0));
      try {
        await invoke("set_match_kda", { matchId: m.id, kills: n("kda-k"), deaths: n("kda-d"), assists: n("kda-a") });
        done();
        await selectMatch(m.id);
        state.matches = keepShown(await invoke("list_matches"));
        renderMatchList();
      } catch (e) { fail(e); }
    };
    openModal(false, h("h3", {}, "Your K/D/A in this match"),
      h("p", { class: "dim" }, "Kept from now on: the game's events, Insights and match history no longer change it."),
      h("div", { class: "kda-row" }, box("kda-k", "Kills", me.kills), box("kda-d", "Deaths", me.deaths), box("kda-a", "Assists", me.assists)),
      h("div", { class: "btns" }, h("button", { onclick: done }, "Cancel"), h("button", { class: "primary", onclick: save }, "Save")));
    $("kda-k").focus();
    $("kda-k").select();
  });
}

/** Tell Riftclips what a match's video is (full game, highlights or a clip). */
function editVideoKind(m) {
  return new Promise((resolve) => {
    const done = () => { closeModal(); resolve(); };
    const pick = async (kind) => {
      try {
        await invoke("set_video_kind", { matchId: m.id, kind });
        done();
        await selectMatch(m.id);
        state.matches = keepShown(await invoke("list_matches"));
        renderMatchList();
      } catch (e) { fail(e); }
    };
    const current = videoKind(m).key === "clips" ? "clip" : videoKind(m).key;
    const onlyClips = !m.recording_path;
    const option = (kind, label, hint) => h("button", { class: kind === current ? "primary" : "", style: "display:block;width:100%;text-align:left;margin:6px 0", onclick: () => pick(kind) },
      h("b", {}, label), h("span", { class: "dim" }, " · " + hint));
    openModal(false, h("h3", {}, "What is this video?"),
      onlyClips ? null : option("full", "Full game", "the whole game is recorded"),
      option("highlight", "Highlights", onlyClips ? "its clips, played in order as the game's highlights" : "a highlight reel of the game"),
      option("clip", onlyClips ? "Clips" : "Clip", onlyClips ? "just the clips that were kept" : "a short part of the game"),
      h("div", { class: "btns" }, h("button", { onclick: done }, "Cancel")));
  });
}

/** What a match's pick is called in its game. */
const pickLabel = (m) => (isLeague(m) ? "Champion" : m.game === "valorant" ? "Agent" : m.game === "r6" ? "Operator" : m.game === "custom" ? "Game" : "Played as");


/** Tell Riftclips which champion (or agent, operator, game) a match is. */
async function editMatchTitle(m) {
  if (isLeague(m) && !championList) championList = await invoke("champion_names").catch(() => []);
  const what = isLeague(m) ? "champion" : "agent, operator or name";
  const title = await promptBox(`Which ${what} is this match?`, m.champion, "Save", isLeague(m) ? championList : null);
  if (title === null || title === m.champion) return;
  if (isLeague(m) && championList && championList.length && !championList.some((c) => c.toLowerCase() === title.toLowerCase())) {
    if (!(await confirmBox("Not a champion name", `"${title}" is not a League champion Riftclips knows. Use it anyway?`, "Use it"))) return;
  }
  const exact = (championList || []).find((c) => c.toLowerCase() === title.toLowerCase()) || title;
  await invoke("set_match_title", { matchId: m.id, title: exact });
  await selectMatch(m.id);
  state.matches = keepShown(await invoke("list_matches"));
  renderMatchList();
}

function renderHeroInfo() {
  const box = $("hero-info");
  if (!box || !state.details) return;
  const m = state.details.match;
  const me = myPlayer();
  const s = state.stats && state.stats.stats;
  const live = state.status.match_id === m.id;
  const result = m.result === "win" ? "Victory" : m.result === "loss" ? "Defeat" : live ? "Playing now" : "";
  const gold = s && s.gold_final !== null && s.gold_final !== undefined ? s.gold_final : null;
  const stat = (value, label, cls) => h("div", {}, h("span", { class: "v num " + (cls || "") }, value), h("small", {}, label));
  const clipCount = state.details.clips.length;
  box.replaceChildren(
    h("div", { class: "kicker" },
      result && h("span", { class: m.result === "win" ? "up" : m.result === "loss" ? "down" : "" }, result),
      result && (queueText(m) || m.game_mode) ? " · " : "", queueText(m) || (m.source ? "" : m.game_mode) || "", " ",
      !live && (m.recording_path || state.details.clips.length) && h("button", { class: "ghost vk-btn", title: "What this video is: click to change it", onclick: () => editVideoKind(m).catch(fail) }, kindBadge(m), " ✎"),
      !live && modeButton(m),
        !live && resultButton(m)),
    h("h1", {}, matchName(m)),
    h("div", { class: "meta" }, ...[shortDate(m.started_at), clock(m.duration), `${clipCount} clip${clipCount === 1 ? "" : "s"}`]
      .flatMap((t, i) => (i ? [h("span", {}, "·"), h("span", {}, t)] : [h("span", {}, t)]))),
    h("div", { class: "hstats" },
      !live && h("div", { class: "kda-edit", title: `Click to set the ${pickLabel(m).toLowerCase()}`, onclick: () => editMatchTitle(m).catch(fail) },
        h("span", { class: "v pick-v" }, m.champion || "Unknown"),
        h("small", {}, pickLabel(m) + " ✎")),
      !live && h("div", { class: "kda-edit", title: "Click to set your kills, deaths and assists", onclick: () => editKda(m).catch(fail) },
        h("span", { class: "v num" }, me && (me.kills || me.deaths || me.assists || m.kda_manual) ? `${me.kills}/${me.deaths}/${me.assists}` : "–/–/–"),
        h("small", {}, "KDA ✎")),
      live && me && stat(`${me.kills}/${me.deaths}/${me.assists}`, "KDA"),
      s && s.cs_per_min !== null && s.cs_per_min !== undefined && stat(s.cs_per_min.toFixed(1), "CS / min"),
      gold !== null && stat(signed(gold), "Gold lead", sideClass(gold)),
      lpStat(state.details.lp),
      myScore() ? h("div", {}, scoreChip(myScore(), true), h("small", {}, myScore().badge ? `Score · ${myScore().badge}` : "Score")) : null),
    video && h("div", { class: "hbtns" },
      h("button", { class: "white", id: "hero-play", onclick: () => { clearClipIfFull(); video.play().catch(() => {}); } }, icon("play"), state.clipFile ? "Play clips" : "Play match"),
      !state.clipFile && h("button", { class: "primary", id: "make-clip", onclick: startEditing }, icon("scissors"), "Make a clip"),
      h("button", { class: "glass", title: "Full screen (F)", onclick: () => setView("full") }, icon("full"))));
}

function clearClipIfFull() {
  if (state.activeClip && !state.clipFile) clearClip();
}

// ================================================================ player size

function setView(next) {
  const wasFull = view === "full";
  view = next;
  document.body.classList.toggle("large", next !== "normal");
  document.body.classList.toggle("full", next === "full");
  if (wasFull !== (next === "full")) invoke("set_fullscreen", { fullscreen: next === "full" }).catch(() => {});
  const large = $("large-btn"), full = $("full-btn");
  if (large) large.lastChild.textContent = next === "large" ? "Smaller" : "Larger";
  if (full) full.lastChild.textContent = next === "full" ? "Exit full screen" : "Full screen";
}

function togglePlay() {
  if (!video) return;
  if (video.paused) video.play().catch(() => {}); else video.pause();
}
function updatePlaying() {
  const playing = video && !video.paused;
  const hero = $("hero");
  if (hero) hero.classList.toggle("playing", !!playing);
  const b = $("play-btn");
  if (b) b.replaceChildren(icon(playing ? "pause" : "play"), playing ? "Pause" : "Play");
}

/** One volume for every video: a new video starts at the last level set
 * (50% at first), and changing it in any player is remembered. */
function keepVolume(v) {
  const saved = loadPref("volume", { level: 0.5, muted: false });
  v.volume = Math.min(1, Math.max(0, Number(saved.level) || 0));
  v.muted = !!saved.muted;
  v.addEventListener("volumechange", () => savePref("volume", { level: v.volume, muted: v.muted }));
}

function renderTransport() {
  const box = $("transport");
  if (!box || !video) return;
  const volume = h("input", { type: "range", min: 0, max: 1, step: 0.05, value: video.volume, title: "Volume" });
  volume.addEventListener("input", () => { video.volume = Number(volume.value); video.muted = false; });
  video.addEventListener("volumechange", () => { volume.value = video.muted ? 0 : video.volume; });
  const speed = h("select", { title: "Playback speed" }, ...[0.25, 0.5, 1, 1.5, 2].map((s) => h("option", { value: s, selected: s === 1 }, s + "x")));
  speed.addEventListener("change", () => { video.playbackRate = Number(speed.value); });

  const counts = {};
  for (const e of state.details.events) if (!hiddenTypes.includes(e.type)) counts[category(e)] = (counts[category(e)] || 0) + 1;
  // Other games: just kills, deaths and assists (and marks you made).
  const league = isLeague(state.details.match);
  const shown = FILTERS.filter(([id]) => league || ["kills", "deaths", "assists"].includes(id) || (id === "marks" && counts.marks));
  const chips = h("div", { class: "chips" }, ...shown.map(([id, label]) =>
    h("button", { class: "chip " + (state.filters.has(id) ? "on" : ""), "data-filter": id, onclick: () => {
      if (state.filters.has(id)) state.filters.delete(id); else state.filters.add(id);
      saveFilters(); renderTransport(); renderTimeline(); renderBelow();
    } }, label, h("span", { class: "n" }, String(counts[id] || 0)))));

  box.replaceChildren(...[
    h("button", { id: "play-btn", onclick: togglePlay }, icon("play"), "Play"),
    h("span", { class: "time num", id: "time-label" }, "00:00 / 00:00"),
    volume, speed,
    league && h("button", { id: "faces-btn", class: "ghost" + (timelineFaces ? " on" : ""), "aria-pressed": String(timelineFaces), title: "Show champions and monsters on the timeline",
      onclick: (e) => {
        timelineFaces = !timelineFaces;
        savePref("timelineFaces", timelineFaces);
        e.currentTarget.classList.toggle("on", timelineFaces);
        e.currentTarget.setAttribute("aria-pressed", String(timelineFaces));
        hideTip();
        renderTimeline();
      } }, icon("users"), "Portraits"),
    h("button", { id: "large-btn", class: "ghost", onclick: () => setView(view === "large" ? "normal" : "large"), title: "Larger player (L)" }, icon("larger"), view === "large" ? "Smaller" : "Larger"),
    h("button", { id: "full-btn", class: "ghost", onclick: () => setView(view === "full" ? "normal" : "full"), title: "Full screen (F, Esc to leave)" }, icon("full"), view === "full" ? "Exit full screen" : "Full screen"),
    h("span", { class: "gap" }),
    chips].filter(Boolean));
  updatePlaying();
  updatePlayhead();
}

// ================================================================ timeline

// ---- portraits on the timeline (League): champions for kills and deaths,
// monsters for objectives, in place of the badges.
let timelineFaces = loadPref("timelineFaces", false);
/** The other champion in a kill, death or assist, when it was a player of
 *  this match (a turret or minion has no portrait). */
function eventChampion(e) {
  if (e.type !== "champion_kill") return null;
  const [killer, victim] = (e.detail || "").split(" killed ");
  const who = e.involvement === "victim" ? killer : victim;
  const players = state.details.players || [];
  const known = players.length ? players.some((p) => p.champion === who) : !!who && !/turret|minion|tower|monster|dragon|baron|herald|unknown/i.test(who);
  return known ? who : null;
}
/** The monster an objective is about, as its portrait's name (League names
 *  the dragons by element); towers and inhibitors have none. */
const DRAGONS = { fire: "fire", infernal: "fire", water: "water", ocean: "water", earth: "earth", mountain: "earth", air: "air", cloud: "air", chemtech: "chemtech", hextech: "hextech", elder: "elder" };
function eventMonster(e) {
  if (e.type === "dragon") return "dragon-" + (DRAGONS[(e.detail || "").toLowerCase().split(" ")[0]] || "any");
  return ["baron", "herald", "voidgrubs", "atakhan"].includes(e.type) ? e.type : null;
}
const monsterIcons = new Map(); // portrait name -> image URL, or null while asked for
function wantMonsters(names) {
  const missing = [...new Set(names)].filter((n) => !monsterIcons.has(n));
  if (!missing.length) return;
  for (const n of missing) monsterIcons.set(n, null);
  invoke("monster_icons", { names: missing }).then((found) => {
    // Not found (no connection): asked for again the next time.
    for (const n of missing) if (found?.[n]) monsterIcons.set(n, fileUrl(found[n])); else monsterIcons.delete(n);
    if (found && Object.keys(found).length && timelineFaces) renderTimeline();
  }).catch(() => { for (const n of missing) monsterIcons.delete(n); });
}
/** Voidgrubs one team took together are one marker: each group by its first event. */
function grubGroups(events) {
  const groups = [];
  for (const e of events.filter((x) => x.type === "voidgrubs").sort((a, b) => a.rec_time - b.rec_time)) {
    const g = groups.find((x) => (x[0].involvement === "enemy") === (e.involvement === "enemy") && e.rec_time - x[x.length - 1].rec_time <= 30);
    if (g) g.push(e); else groups.push([e]);
  }
  return groups;
}
/** A champion portrait ringed by what happened; a multikill's victims share one circle. */
function faceMarker(e, who, victims, cls) {
  const kind = { killer: "kill", victim: "death", assist: "assist" }[e.involvement] || "other";
  return h("span", { class: `tl-marker tl-face ${kind}${victims.length > 1 ? " multi" : ""} ${cls}` },
    victims.length > 1 ? RiftInsights.splitFace(victims.map((c) => champIcon(c, ""))) : champIcon(who, ""),
    victims.length > 1 ? h("b", { class: "mk-n" }, "×" + victims.length) : eventBadge(e));
}
/** An objective as the monster: gold ring when my team took it, drained of colour when the enemy did. */
function monsterMarker(e, url, n, cls) {
  const face = h("span", { class: "champ" });
  face.style.backgroundImage = `url("${url}")`;
  return h("span", { class: `tl-marker tl-face ${e.involvement === "enemy" ? "theirs" : "ours"} ${cls}` }, face, n > 1 ? h("b", { class: "mk-n" }, "×" + n) : null);
}

function renderTimeline() {
  const box = $("timeline");
  if (!box || !state.details) return;
  const [lo, hi] = tlWindow();
  const total = hi - lo;
  const track = h("div", { class: "tl-track" + (state.clipFile ? " gaps" : "") });
  const progress = h("div", { class: "tl-progress" });
  const sel = h("div", { class: "tl-sel", hidden: true });
  track.append(progress, sel);
  box.classList.toggle("zoomed", !!state.zoom && state.editing && !state.clipFile);

  const pct = (t) => (total > 0 ? clamp((t - lo) / total, 0, 1) * 100 : 0) + "%";
  const stars = [];
  for (const c of state.details.clips) {
    if (c.end < lo || c.start > hi) continue;
    const active = state.activeClip && state.activeClip.id === c.id;
    const band = h("div", { class: "tl-clip" + (active ? " active" : "") });
    band.style.left = pct(Math.max(c.start, lo));
    band.style.width = (total > 0 ? clamp((Math.min(c.end, hi) - Math.max(c.start, lo)) / total, 0, 1) * 100 : 0) + "%";
    track.append(band);
    // A star under each clip: favorite it right from the timeline.
    const star = h("button", { class: "tl-star" + (c.favorite ? " on" : ""), "aria-label": (c.favorite ? "Remove from favorites: " : "Add to favorites: ") + (c.title || "Clip"),
      onclick: (ev) => { ev.stopPropagation(); hideTip(); toggleFavorite(c, refreshAfterClipChange); } }, icon("star"));
    star.style.left = pct((Math.max(c.start, lo) + Math.min(c.end, hi)) / 2);
    star.addEventListener("mouseenter", () => {
      const r = star.getBoundingClientRect();
      showTip(`${c.title || "Clip"}  ${clock(c.start)}–${clock(c.end)}  ·  ${c.favorite ? "click to remove from favorites" : "click to add to favorites"}`, r.left + r.width / 2, r.top);
    });
    star.addEventListener("mouseleave", hideTip);
    stars.push(star);
  }

  const shown = visibleEvents(state.details.events).filter((e) => e.rec_time >= lo - 0.5 && e.rec_time <= hi + 0.5);
  // With portraits (League only): a multikill is one circle split between the
  // champions killed, and voidgrubs taken together are one marker.
  const faces = timelineFaces && (state.details.match.game || "league") === "league";
  const multis = faces ? multikillGroups(shown).groups.filter((g) => g.kills.every((k) => eventChampion(k))) : [];
  const merged = new Set(multis.flatMap((g) => [...g.kills, ...g.steps]));
  const grubs = new Map(faces ? grubGroups(shown).map((g) => [g[0], g]) : []);
  const multiMarkers = multis.map((g) => {
    const first = g.kills[0], victims = g.kills.map((k) => eventChampion(k));
    const mk = faceMarker(g.multi, victims[0], victims, playable(first.rec_time) ? "" : "off");
    mk.style.left = pct(first.rec_time);
    const words = `${clock(first.rec_time)}  ${g.multi.detail.split(" by ")[0]}: ${victims.join(", ")}`;
    mk.addEventListener("mouseenter", () => { const r = mk.getBoundingClientRect(); showTip(words, r.left + r.width / 2, r.top); });
    mk.addEventListener("mouseleave", hideTip);
    mk.addEventListener("click", (ev) => { ev.stopPropagation(); seekToEvent(first); });
    return mk;
  });
  if (faces) {
    wantIcons(shown.map(eventChampion).filter(Boolean));
    wantMonsters(shown.map(eventMonster).filter(Boolean));
  }
  const markers = shown.filter((e) => !merged.has(e) && !(faces && e.type === "voidgrubs" && !grubs.has(e))).map((e) => {
    const off = playable(e.rec_time) ? "" : " off", who = faces && eventChampion(e);
    const monster = faces && monsterIcons.get(eventMonster(e)), n = grubs.get(e)?.length || 1;
    const mk = who ? faceMarker(e, who, [], off) : monster ? monsterMarker(e, monster, n, off) : eventBadge(e, "tl-marker" + off);
    mk.style.left = pct(e.rec_time);
    const note = (playable(e.rec_time) ? "" : "  (not in a clip)") + (monster && e.involvement === "enemy" ? "  · taken by the enemy" : "");
    const detail = n > 1 ? `${n} Voidgrubs` : e.detail;
    mk.addEventListener("mouseenter", () => { const r = mk.getBoundingClientRect(); showTip(`${clock(e.rec_time)}  ${detail}${note}`, r.left + r.width / 2, r.top); });
    mk.addEventListener("mouseleave", hideTip);
    mk.addEventListener("click", (ev) => { ev.stopPropagation(); seekToEvent(e); });
    // A moment found by sound or the grey screen can be wrong: right-click removes it.
    if (isFoundMoment(e)) {
      mk.classList.add("found");
      mk.addEventListener("contextmenu", (ev) => { ev.preventDefault(); ev.stopPropagation(); hideTip(); foundMomentMenu(ev, e); });
    }
    return mk;
  });

  const playhead = h("div", { class: "tl-playhead" });
  const hStart = h("div", { class: "tl-handle", hidden: true, title: "Drag to move the clip start" });
  const hEnd = h("div", { class: "tl-handle", hidden: true, title: "Drag to move the clip end" });
  box.replaceChildren(track, ...markers, ...multiMarkers, ...stars, playhead, hStart, hEnd);
  box.classList.toggle("faces", faces);
  tl = { box, track, progress, sel, playhead, hStart, hEnd };

  const timeAt = (clientX) => {
    const r = track.getBoundingClientRect();
    return lo + clamp((clientX - r.left) / (r.width || 1), 0, 1) * total;
  };
  // While making a clip: the mouse wheel zooms in and out where it points.
  // Shift + wheel (or a sideways scroll) moves along while zoomed in.
  box.onwheel = (e) => {
    if (!state.editing || state.clipFile) return;
    e.preventDefault();
    const side = e.shiftKey ? e.deltaY : e.deltaX;
    if (state.zoom && Math.abs(side) > Math.abs(e.shiftKey ? 0 : e.deltaY)) {
      const [dlo, dhi] = domain();
      const step = Math.sign(side) * total * 0.15;
      const start = clamp(lo + step, dlo, dhi - total);
      state.zoom = [start, start + total];
      renderTimeline();
      return;
    }
    zoomTimeline(e.deltaY < 0 ? 0.7 : 1 / 0.7, timeAt(e.clientX));
  };
  track.addEventListener("pointerdown", (e) => {
    const t0 = timeAt(e.clientX);
    // A clip there: open it. Leaving a clip: play the recording there. Otherwise scrub.
    if (state.clipFile || clipAt(t0) || state.activeClip) { goTo(t0); return; }
    track.setPointerCapture(e.pointerId);
    const move = (ev) => seek(timeAt(ev.clientX), false);
    move(e);
    const up = () => { track.removeEventListener("pointermove", move); track.removeEventListener("pointerup", up); };
    track.addEventListener("pointermove", move);
    track.addEventListener("pointerup", up);
  });
  for (const [handle, edge] of [[hStart, "start"], [hEnd, "end"]]) {
    handle.addEventListener("pointerdown", (e) => {
      e.stopPropagation();
      handle.setPointerCapture(e.pointerId);
      const move = (ev) => {
        if (!state.sel) return;
        const t = timeAt(ev.clientX);
        if (edge === "start") state.sel.start = clamp(t, 0, state.sel.end - 1);
        else state.sel.end = clamp(t, state.sel.start + 1, duration());
        seek(edge === "start" ? state.sel.start : state.sel.end, false);
        renderSelection();
      };
      const up = () => { handle.removeEventListener("pointermove", move); handle.removeEventListener("pointerup", up); };
      handle.addEventListener("pointermove", move);
      handle.addEventListener("pointerup", up);
    });
  }
  renderSelection();
  updatePlayhead();
}

function updatePlayhead() {
  if (!video) return;
  const [dlo, dhi] = domain();
  const label = $("time-label");
  if (label) label.replaceChildren(h("b", {}, clock(now())), ` / ${clock(dhi - dlo)}`);
  const [lo, hi] = tlWindow();
  const total = hi - lo;
  const cursor = $("chart-cursor");
  if (cursor && state.details) {
    const len = state.details.match.duration || total;
    const x = clamp(now() / (len || 1), 0, 1) * 400;
    cursor.setAttribute("x1", x);
    cursor.setAttribute("x2", x);
  }
  if (!tl) return;
  const p = (total > 0 ? clamp((now() - lo) / total, 0, 1) * 100 : 0) + "%";
  tl.playhead.style.left = p;
  tl.progress.style.width = p;
}

// ================================================================ making a clip

function startEditing() {
  if (!video || state.clipFile) return;
  clearClipIfFull();
  if (!state.editing) state.zoom = null;
  state.editing = true;
  if (!state.sel) {
    const t = now();
    state.sel = { start: Math.max(0, t - state.padBefore), end: Math.min(duration() || Infinity, t + state.padAfter) };
  }
  renderClipBar();
  renderSelection();
  const title = $("clip-title");
  if (title) title.focus();
}

function stopEditing() {
  state.replaceClip = null;
  state.editing = false;
  state.sel = null;
  if (state.zoom) { state.zoom = null; renderTimeline(); }
  renderClipBar();
  renderSelection();
}

function renderClipBar() {
  const bar = $("clipbar");
  if (!bar) return;
  const open = state.editing || !!state.sel;
  bar.hidden = !open || state.clipFile;
  if (bar.hidden) return;
  const previous = bar.querySelector("#clip-title");
  const titleInput = h("input", { type: "text", id: "clip-title", placeholder: "Clip name", maxLength: 80, value: previous ? previous.value : "" });
  titleInput.addEventListener("keydown", (e) => { e.stopPropagation(); if (e.key === "Enter") saveClip(); if (e.key === "Escape") stopEditing(); });
  // Recorded with Discord, a microphone or the whole computer: pick the clip's sound.
  const tracks = state.details && state.details.match.audio_tracks;
  const presets = audioPresets(tracks);
  const prevAudio = bar.querySelector("#clip-audio");
  const wanted = prevAudio ? prevAudio.value : (state.settings && state.settings.audio && state.settings.audio.clip_default) || defaultPreset(tracks);
  const audioSel = presets.length ? h("select", { id: "clip-audio", title: "The clip's sound" },
    ...presets.map((k) => h("option", { value: k, selected: k === (presets.includes(wanted) ? wanted : defaultPreset(tracks)) }, audioLabel(k)))) : null;
  bar.replaceChildren(
    h("span", { class: "lbl" }, "New clip"),
    h("button", { onclick: () => setSel("start"), title: "Start the clip at the current time (I)" }, "Set start"),
    h("button", { onclick: () => setSel("end"), title: "End the clip at the current time (O)" }, "Set end"),
    h("span", { class: "sel num", id: "sel-label" }),
    titleInput,
    audioSel,
    h("button", { class: "ghost", id: "zoom-clip", onclick: zoomToClip, title: "Zoom the timeline in on the clip to place the handles exactly (or scroll the mouse wheel on the timeline)" }, state.zoom ? "Zoom out" : "Zoom in"),
    h("button", { class: "primary", id: "save-clip", onclick: saveClip, disabled: true }, icon("scissors"), "Save clip"),
    h("button", { class: "ghost", id: "clear-sel", onclick: stopEditing }, "Cancel"),
    h("span", { class: "hint" }, "Drag the handles to adjust; scroll on the timeline to zoom."));
  renderSelection();
}

function setSel(edge) {
  if (!video || state.clipFile) return;
  const t = now();
  const total = duration();
  if (!state.sel) {
    state.sel = edge === "start" ? { start: t, end: Math.min(total, t + state.padBefore + state.padAfter) } : { start: Math.max(0, t - state.padBefore - state.padAfter), end: t };
  } else if (edge === "start") {
    state.sel.start = t;
    if (state.sel.end < t + 1) state.sel.end = Math.min(total, t + 10);
  } else {
    state.sel.end = t;
    if (state.sel.start > t - 1) state.sel.start = Math.max(0, t - 10);
  }
  const wasOpen = state.editing;
  if (!wasOpen) state.zoom = null;
  state.editing = true;
  if (!wasOpen) renderClipBar();
  renderSelection();
}

function renderSelection() {
  const s = state.sel;
  const [lo, hi] = tlWindow();
  const total = hi - lo;
  const valid = !!s && !state.clipFile && s.end - s.start >= 1;
  const save = $("save-clip");
  if (save) save.disabled = !valid;
  const label = $("sel-label");
  if (label) label.textContent = s ? `${clock(s.start)} – ${clock(s.end)}  (${Math.round(s.end - s.start)} s)` : "";
  if (!tl) return;
  const show = !!s && !state.clipFile && total > 0;
  tl.sel.hidden = tl.hStart.hidden = tl.hEnd.hidden = !show;
  if (show) {
    const a = clamp((s.start - lo) / total, 0, 1) * 100, b = clamp((s.end - lo) / total, 0, 1) * 100;
    tl.sel.style.left = a + "%";
    tl.sel.style.width = b - a + "%";
    tl.hStart.style.left = a + "%";
    tl.hEnd.style.left = b + "%";
  }
}

function selectAround(e) {
  if (!video || state.clipFile) return;
  clearClipIfFull();
  const total = duration();
  state.sel = { start: Math.max(0, e.rec_time - state.padBefore), end: Math.min(total || Infinity, e.rec_time + state.padAfter) };
  if (!state.editing) state.zoom = null;
  state.editing = true;
  renderClipBar();
  const title = $("clip-title");
  if (title) title.value = e.detail;
  renderSelection();
  seek(state.sel.start, true);
}

async function saveClip() {
  const s = state.sel;
  if (!s || !state.details) return;
  const save = $("save-clip");
  const title = ($("clip-title").value || "").trim() || "Clip";
  save.disabled = true;
  save.lastChild.textContent = "Saving …";
  try {
    const audio = $("clip-audio") ? $("clip-audio").value : null;
    await invoke("create_clip", { matchId: state.details.match.id, start: s.start, end: s.end, title, audio });
    // Changing a clip's start and end: the new cut replaces it.
    const old = state.replaceClip;
    state.replaceClip = null;
    if (old) await invoke("delete_clip", { id: old.id, deleteFile: true, keepMoments: true }).catch(fail);
    toast(old ? `Updated clip "${title}"` : `Saved clip "${title}"`);
    state.sel = null;
    state.editing = false;
    state.zoom = null;
    $("clip-title").value = "";
    await refreshAfterClipChange();
    renderClipBar();
    renderSelection();
  } catch (e) {
    fail(e);
    save.lastChild.textContent = "Save clip";
    renderSelection();
  }
}

// ================================================================ watching a clip

function playClip(clip) {
  if (!video) return;
  const fromFile = !state.details.match.recording_path;
  state.clipFile = fromFile;
  if (fromFile) {
    loadClipFile(clip, clip.start, true);
  } else {
    state.activeClip = clip;
    seek(clip.start, true);
  }
  renderClipBanner();
  renderTimeline();
  renderBelow();
  $("match-view").parentElement.scrollTo({ top: 0, behavior: "smooth" });
}

function clearClip() {
  if (state.clipFile) return;
  state.activeClip = null;
  renderClipBanner();
  renderTimeline();
  renderBelow();
}

/** Playing on through a file of several pieces: follow along to the piece now showing. */
function followPiece() {
  const c = state.activeClip;
  if (!c || !state.clipFile || c.file_offset == null) return;
  const t = video.currentTime;
  if (t >= c.file_offset - 0.25 && t < c.file_offset + (c.end - c.start)) return;
  const next = state.details.clips.find((x) => x.path === c.path && x.file_offset != null && t >= x.file_offset - 0.25 && t < x.file_offset + (x.end - x.start));
  if (!next || next.id === c.id) return;
  state.activeClip = next;
  renderClipBanner();
  renderTimeline();
  markActiveCard();
}

function stopAtClipEnd() {
  const c = state.activeClip;
  if (!c || state.clipFile || video.paused) return;
  const t = now();
  if (t >= c.end) video.pause();
  else if (t < c.start - 2) clearClip();
}

// ---------------------------------------------------------------- clip sound control

/** A dialog that stays up while slow work runs (it can't be clicked away). */
function busyBox(title, text) {
  const line = h("div", { class: "sub num" }, text);
  const bar = h("div", { class: "busy-bar indeterminate" }, h("i"));
  const secs = h("div", { class: "dim num busy-secs" }, "This can take a little while; it keeps going until it's done.");
  const started = Date.now();
  const tick = setInterval(() => { secs.textContent = `${Math.round((Date.now() - started) / 1000)} s so far · keeps going until it's done`; }, 1000);
  modalLocked = true;
  openModal(false, h("h3", {}, title), line, bar, secs);
  return { close() { clearInterval(tick); modalLocked = false; closeModal(); } };
}

/** Give every clip of the open match (Riftclips' own) the sound `pick`,
 *  one after another. */
async function changeAllClipsSound(pick, confirmed) {
  if (soundBusy) { toast("Still changing a clip's sound: one moment"); return; }
  const list = state.details.clips.filter((x) => !x.source && x.file_offset == null && x.audio_tracks && x.audio_tracks.length > 1
    && (defaultPreset(x.audio_tracks) || x.audio) !== pick);
  if (!list.length) { toast(`Every clip already has "${audioLabel(pick)}"`); return; }
  if (!confirmed && !(await confirmBox(`Give ${list.length} clip${list.length === 1 ? "" : "s"} "${audioLabel(pick)}"?`,
    "Each clip's sound is made again from its tracks. Nothing else about the clips changes.", "Change all"))) return;
  if (state.clipFile && video) { video.pause(); video.removeAttribute("src"); video.load(); }
  soundBusy = { clipId: null, preset: pick };
  renderSoundControl();
  const busy = busyBox("Changing the clips' sound", `0 of ${list.length} …`);
  const line = $("modal").querySelector(".sub");
  let done = 0;
  const failed = [];
  for (const x of list) {
    if (line) line.textContent = `${done + 1} of ${list.length}: ${x.title || "Clip"} → "${audioLabel(pick)}"`;
    try { await invoke("set_clip_audio", { clipId: x.id, audio: pick }); fileVersions.set(x.path, Date.now()); done++; } catch (e) { failed.push(`${x.title || "Clip"}: ${e}`); }
  }
  busy.close();
  soundBusy = null;
  toast(failed.length ? `${done} changed; ${failed.length} failed: ${failed[0]}` : `${done} clip${done === 1 ? "" : "s"}: ${audioLabel(pick)}`, failed.length > 0);
  await refreshAfterClipChange();
  if (state.clipFile && state.activeClip && video) loadClipFile(state.activeClip, state.activeClip.start, false);
  renderSoundControl();
}

/** The clip sound change under way ({ clipId, preset }); one at a time. */
let soundBusy = null;

/** Dim the player with a note while a clip's sound is made. */
function setPlayerBusy(text) {
  const hero = $("hero");
  if (!hero) return;
  let veil = hero.querySelector(".sound-veil");
  if (!text) { if (veil) veil.remove(); hero.classList.remove("sound-busy"); return; }
  if (!veil) { veil = h("div", { class: "sound-veil", role: "status", "aria-live": "polite" }); hero.append(veil); }
  veil.replaceChildren(h("span", { class: "spinner", "aria-hidden": "true" }), h("b", {}, text), h("span", { class: "dim" }, "The clip plays again when it's ready."));
  hero.classList.add("sound-busy");
}

/** Give a clip another sound, shown until it's done; a clip playing from
 *  its own file lets go of it first (Windows can't replace a file in use)
 *  and carries on from the same moment. */
async function changeClipSound(c, pick, after, fromPlayer) {
  if (soundBusy) { toast("Still changing a clip's sound: one moment"); return; }
  soundBusy = { clipId: c.id, preset: pick };
  const active = video && state.activeClip && state.activeClip.id === c.id;
  const resume = active ? { at: now(), playing: !video.paused } : null;
  const holding = active && state.clipFile;
  if (holding) { video.pause(); video.removeAttribute("src"); video.load(); }
  renderSoundControl();
  if (holding) setPlayerBusy(`Changing the clip's sound to ${audioLabel(pick)} …`);
  const busy = fromPlayer && holding ? null : busyBox("Changing the clip's sound", `${c.title || "Clip"}: making it "${audioLabel(pick)}" …`);
  if (holding) await new Promise((r) => setTimeout(r, 300));
  try {
    await invoke("set_clip_audio", { clipId: c.id, audio: pick });
    fileVersions.set(c.path, Date.now());
    if (busy) busy.close();
    soundBusy = null;
    setPlayerBusy(null);
    toast(`Clip sound: ${audioLabel(pick)}`);
    await after();
    if (holding && state.details && video) {
      const fresh = state.details.clips.find((x) => x.id === c.id);
      if (fresh) { state.activeClip = fresh; loadClipFile(fresh, resume.at, resume.playing); }
    }
  } catch (e) {
    if (busy) busy.close();
    fail(e);
    if (holding && video && state.activeClip) loadClipFile(state.activeClip, resume.at, resume.playing);
  } finally {
    soundBusy = null;
    setPlayerBusy(null);
    renderSoundControl();
  }
}

/** The Sound button beside Audio sync. Its menu has what you're listening
 *  to (the playing file's tracks, just while watching) and the clip's sound
 *  (with a clip selected) or the sound new clips get. Hidden when there is
 *  nothing to choose. */
function renderSoundControl() {
  const box = $("sound-ctl");
  if (!box) return;
  const m = state.details && state.details.match;
  const c = state.activeClip;
  // What the player is playing: a clip's own file, or the full recording.
  const file = !m ? null : state.clipFile ? (c ? { path: c.path, tracks: c.audio_tracks } : null) : m.recording_path ? { path: m.recording_path, tracks: m.audio_tracks } : null;
  if (file && listening.path !== file.path) { stopTrack(); listening.path = file.path; listening.value = "0"; }
  const tracks = !m ? null : c ? (!c.source && !c.file_offset ? clipTracks(c, m.audio_tracks, !!m.recording_path) : null) : audioPresets(m.audio_tracks).length ? m.audio_tracks : null;
  const presets = tracks ? audioPresets(tracks) : [];
  if (!presets.length) { box.replaceChildren(); box.hidden = true; return; }
  box.hidden = false;
  // One list: Game, Game + Discord + my voice, Whole computer + my voice.
  // On a clip, picking one makes the clip's sound again. On the full
  // recording, it plays that sound while watching and becomes the sound
  // for new clips.
  const valueFor = (k) => {
    if (!file || !file.tracks) return null;
    const names = presetSources(k, trackSources(file.tracks));
    const mix = (file.tracks[0] || "").startsWith("mix:") ? file.tracks[0].slice(4).split(",").sort().join(",") : file.tracks[0];
    if (names.slice().sort().join(",") === mix) return "0";
    const idx = names.map((n) => file.tracks.indexOf(n));
    return names.length && idx.every((x) => x >= 0) ? idx.join(",") : null;
  };
  const current = !presets.length ? null : c
    ? (c.audio_tracks && c.audio_tracks.length ? defaultPreset(c.audio_tracks) : "") || c.audio || defaultPreset(m.audio_tracks)
    : presets.find((k) => valueFor(k) === listening.value) || null;
  const choose = async (k) => {
    if (soundBusy) return;
    if (c) { if (k !== current) await changeClipSound(c, k, refreshAfterClipChange, true); return; }
    const v = valueFor(k);
    if (v !== null && v !== listening.value) {
      const b = box.querySelector("button"); if (b) b.classList.add("loading");
      listenTo(file.path, v, () => video, renderSoundControl).catch(fail);
    }
    if (state.settings && state.settings.audio && state.settings.audio.clip_default === k) return;
    try {
      const settings = state.settings || await invoke("get_settings");
      const next = { ...settings, audio: { ...(settings.audio || {}), clip_default: k } };
      await invoke("save_settings", { settings: next });
      state.settings = next;
      toast(`New clips: ${audioLabel(k)}`);
      renderSoundControl();
    } catch (e) { fail(e); }
  };
  const solo = !c && listening.value !== "0" && current;
  // This match's clips Riftclips made (an Insights clip's file isn't ours to change)
  // that don't have sound `k` yet.
  const others = (k) => (state.details ? state.details.clips : []).filter((x) => !x.source && x.file_offset == null
    && x.audio_tracks && x.audio_tracks.length > 1 && (!c || x.id !== c.id) && (defaultPreset(x.audio_tracks) || x.audio) !== k);
  const open = (e) => actionMenu(e, null, [
    { header: c ? "This clip's sound" : "Sound (also for new clips)" },
    // Single sounds first, then two together, then three.
    ...presets.filter((k) => k !== "game_discord" || k === current)
      .map((k, i) => [k, i, presetSources(k, trackSources(tracks)).length]).sort((a, b) => a[2] - b[2] || a[1] - b[1]).map(([k]) => k).map((k) => ({ label: audioLabel(k), checked: k === current,
      title: c ? "Makes the clip's sound again from its tracks" : "Plays this sound now, and new clips get it", run: () => choose(k) })),
    ...(current && others(current).length ? [{ header: "Every clip of this match" },
      { label: `Give ${others(current).length === 1 ? "the" : "all " + others(current).length}${c ? " other" : ""} clip${others(current).length === 1 ? "" : "s"} "${audioLabel(current)}"`, run: () => changeAllClipsSound(current) }] : []),
  ]);
  const working = soundBusy && c && soundBusy.clipId === c.id;
  box.replaceChildren(h("button", { class: "sound-btn" + (solo ? " solo" : ""), disabled: !!soundBusy, "aria-haspopup": "menu",
    title: "Choose the sound", onclick: open },
    ...(working ? [h("span", { class: "spinner", "aria-hidden": "true" }), `Making ${audioLabel(soundBusy.preset)} …`]
      : [icon("sound"), solo ? audioLabel(current) : "Sound", h("span", { class: "caret", "aria-hidden": "true" }, "▾")])));
}

/** A clip played inside the full recording: the recording's main sound
 *  isn't the clip's when the clip's sound was changed (say to Whole
 *  computer + my voice). Play the clip's sound from the recording's tracks
 *  while the clip is on; back to the recording's own sound after. */
let clipSoundAuto = false;
function syncClipSound() {
  const c = state.activeClip, m = state.details && state.details.match;
  const tracks = m && m.audio_tracks;
  const want = c && !state.clipFile && m && m.recording_path && tracks && tracks.length > 1 && c.audio_tracks && c.audio_tracks[0];
  let value = null;
  if (want && want !== tracks[0] && want.startsWith("mix:")) {
    const idx = want.slice(4).split(",").map((n) => tracks.indexOf(n));
    if (idx.length && idx.every((i) => i >= 1)) value = idx.join(",");
  }
  if (value) {
    if (listening.path === m.recording_path && listening.value === value) return;
    clipSoundAuto = true;
    listenTo(m.recording_path, value, () => video, renderSoundControl).catch(fail);
  } else if (clipSoundAuto) {
    clipSoundAuto = false;
    if (video) listenTo(listening.path, "0", () => video, renderSoundControl).catch(fail);
  }
}

function renderClipBanner() {
  syncClipSound();
  renderSoundControl();
  const box = $("clip-banner");
  if (!box) return;
  const c = state.activeClip;
  if (!c) { box.replaceChildren(); return; }
  box.replaceChildren(h("div", { class: "clip-banner clip-pill" },
    starButton(c, refreshAfterClipChange, true),
    h("span", {}, "Clip: ", h("b", {}, c.title || "Clip"), h("span", { class: "dim num" }, `  ${clock(c.start)} – ${clock(c.end)}`)),
    h("button", { onclick: () => playClip(c) }, "Replay clip"),
    // The rest of the clip's actions (its sound is in the player's Sound menu).
    h("button", { class: "ghost more", title: "Audio sync, website, Discord, show file", "aria-haspopup": "menu", onclick: (e) => actionMenu(e, c.title || "Clip", [
      state.clipFile && !c.source && !c.file_offset ? { label: "Audio sync …", title: "Move this clip's sound earlier or later (this clip only)", run: () => clipSyncDialog(c, async () => { await selectMatch(state.details.match.id); playClip(c); }) } : null,
      { label: `On the website: ${c.web === 1 ? "always" : c.web === -1 ? "never" : "by the rules"} …`, run: () => clipWebDialog(c, async () => { await selectMatch(state.details.match.id); }) },
      { label: "Copy for Discord", run: () => copyForDiscord(c) },
      { label: "Show file", run: () => invoke("show_in_folder", { path: c.path }) },
    ]) }, "⋯"),
    !state.clipFile && h("button", { class: "ghost", onclick: clearClip }, "Back to full match")));
}

function starButton(c, after, inline) {
  return h("button", { class: "star" + (inline ? " inline" : "") + (c.favorite ? " on" : ""), title: c.favorite ? "Remove from favorites" : "Add to favorites",
    onclick: (ev) => { ev.stopPropagation(); toggleFavorite(c, after); } }, icon("star"));
}

async function toggleFavorite(c, after) {
  try {
    await invoke("set_favorite", { id: c.id, favorite: !c.favorite });
    c.favorite = !c.favorite;
    if (state.activeClip && state.activeClip.id === c.id) state.activeClip.favorite = c.favorite;
    const shared = state.allClips.find((x) => x.id === c.id);
    if (shared) shared.favorite = c.favorite;
    renderCounts();
    await after();
  } catch (e) { fail(e); }
}

// ================================================================ below the hero

/** Gold lead at a moment, from the samples (linear between them). */
function leadAt(t) {
  const g = state.stats && state.stats.stats.gold;
  if (!g || !g.length || t < g[0].t - 10) return null;
  if (t >= g[g.length - 1].t) return g[g.length - 1].diff;
  if (t <= g[0].t) return g[0].diff;
  for (let i = 1; i < g.length; i++) {
    if (g[i].t >= t) {
      const a = g[i - 1], b = g[i];
      return a.diff + (b.diff - a.diff) * ((t - a.t) / Math.max(0.001, b.t - a.t));
    }
  }
  return null;
}

function renderBelow() {
  const box = $("below");
  if (!box || !state.details) return;
  box.replaceChildren(...[performanceRow(), scoreCard(), leadCard(), parCard(), playersCard(), deathsReview(), gameNumbersCard(), scoreboardCard(), objectivesCard(), buildPathCard(), highlights(), moments()].filter(Boolean));
}

/** How each of my deaths happened (from the game's timeline, read from the
 *  League client after the game), with a minimap and habits. */
const deathReports = new Map(); // match id -> report (only once there is one)
function deathsReview() {
  const d = state.details;
  if (!d || !window.RiftInsights || !RiftInsights.deathsCard || !isLeague(d.match)) return null;
  const id = d.match.id;
  const holder = h("div", { id: "deaths-card" });
  const draw = (report) => {
    if (!report) { holder.replaceChildren(); return; }
    // The timeline counts game time; the player plays recording time.
    const toRec = (t) => {
      const near = d.events.filter((e) => e.game_time !== null && e.game_time !== undefined)
        .sort((a, b) => Math.abs(a.game_time - t) - Math.abs(b.game_time - t))[0];
      return near ? t + (near.rec_time - near.game_time) : t;
    };
    const watch = (t, before) => { goTo(toRec(t), before); $("match-view").parentElement.scrollTo({ top: 0, behavior: "smooth" }); };
    // Fights won after laning, and what came of each (when there were any).
    const fights = RiftInsights.fightsCard ? RiftInsights.fightsCard(report, { timeOf: toRec, available: () => !!video, onWatch: (f) => watch(f.t, 8) }) : null;
    holder.replaceChildren(...[RiftInsights.deathsCard(report, {
      onWatch: video ? (death) => watch(death.t, 6) : null,
    }), fights].filter(Boolean));
  };
  // Until the timeline is read: where reading it stands, with Check now.
  const drawPending = (info) => {
    const [text, working] = DETAILS_TEXT[info.state] || DETAILS_TEXT.waiting;
    const retry = info.state !== "unavailable" && info.state !== "reading"
      ? h("button", { class: "ghost", type: "button", onclick: (e) => { e.currentTarget.disabled = true; invoke("fetch_details").catch(() => {}); } }, "Check now")
      : null;
    holder.replaceChildren(RiftInsights.deathsCard(null, {
      pending: h("div", { class: "details-wait" },
        working ? h("span", { class: "spinner", "aria-hidden": "true" }) : null,
        h("p", { class: "dim note" }, text, info.error ? h("span", {}, ` (${info.error})`) : null),
        retry),
    }));
  };
  const load = () => invoke("match_deaths", { matchId: id }).then((info) => {
    if (info && info.report) { deathReports.set(id, info.report); holder._reload = null; draw(info.report); }
    else drawPending(info || { state: "waiting" });
  }).catch(() => drawPending({ state: "waiting" }));
  if (deathReports.has(id)) draw(deathReports.get(id));
  else { holder._reload = load; load(); }
  return holder;
}
const DETAILS_TEXT = {
  reading: ["Reading this game from the League client …", true],
  waiting: ["Waiting for the League client to list this game. It usually takes a minute or two after the game ends; Riftclips keeps checking.", true],
  client_closed: ["Open the League client and Riftclips will read this game's timeline by itself.", false],
  unavailable: ["Not available for this game: the League client doesn't keep a timeline for it (Practice Tool, custom games, or older than its recent history).", false],
};
// The background reader reports progress: refresh a waiting deaths card.
if (tauri.event) tauri.event.listen("details-changed", (e) => {
  if (!e?.payload?.busy) refreshRows().catch(() => {});
  const card = document.getElementById("deaths-card");
  if (card && card._reload) card._reload();
}).catch(() => {});

function sparkline(values, current, goodWhenHigher) {
  const pts = [...values, current].filter((v) => v !== null && v !== undefined && isFinite(v));
  if (pts.length < 3) return null;
  const lo = Math.min(...pts), hi = Math.max(...pts);
  const span = hi - lo || 1;
  const xy = pts.map((v, i) => [i * 100 / (pts.length - 1), 22 - ((v - lo) / span) * 20]);
  const avg = values.reduce((a, b) => a + b, 0) / values.length;
  const good = goodWhenHigher ? current >= avg : current <= avg;
  const color = good ? "#00d395" : "#ff5b6e";
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 100 24");
  svg.setAttribute("preserveAspectRatio", "none");
  svg.setAttribute("class", "spark");
  const line = document.createElementNS(ns, "polyline");
  line.setAttribute("points", xy.map((p) => p.join(",")).join(" "));
  line.setAttribute("fill", "none");
  line.setAttribute("stroke", color);
  line.setAttribute("stroke-width", "1.6");
  line.setAttribute("vector-effect", "non-scaling-stroke");
  svg.append(line);
  return svg;
}

function kpi(label, valueText, current, history, goodWhenHigher, fmtDelta) {
  const vals = history.filter((v) => v !== null && v !== undefined && isFinite(v));
  let delta = null;
  if (vals.length && current !== null && current !== undefined) {
    const avg = vals.reduce((a, b) => a + b, 0) / vals.length;
    const diff = current - avg;
    const good = goodWhenHigher ? diff >= 0 : diff <= 0;
    delta = h("div", { class: "d num " + (Math.abs(diff) < 1e-9 ? "dim" : good ? "up" : "down") }, (diff >= 0 ? "▲ " : "▼ ") + fmtDelta(Math.abs(diff)) + " vs avg");
  }
  return h("div", { class: "kpi" },
    h("div", { class: "l" }, label),
    h("div", { class: "v num" }, valueText),
    delta || h("div", { class: "d dim" }, vals.length ? "" : "no earlier games yet"),
    current !== null && current !== undefined && sparkline(vals, current, goodWhenHigher));
}

function performanceRow() {
  const st = state.stats;
  if (!st) return null;
  const s = st.stats, hist = st.history || [];
  const pct = (v) => (v === null || v === undefined ? "—" : Math.round(v * 100) + "%");
  // CS, kill share and gold are League's; other games get KDA and deaths.
  const league = isLeague(state.details.match);
  const perf = h("div", { class: "card" },
    h("h3", {}, "Performance", h("span", { class: "r" }, hist.length ? `vs your last ${hist.length} game${hist.length === 1 ? "" : "s"}` : "first tracked game")),
    h("div", { class: "kpis" },
      // Other games: kills, deaths and assists, then the KDA ratio.
      league ? null : kpi("Kills", String(s.kills), s.kills, hist.map((x) => x.kills ?? 0), true, (d) => d.toFixed(1)),
      league ? null : kpi("Deaths", String(s.deaths), s.deaths, hist.map((x) => x.deaths), false, (d) => d.toFixed(1)),
      league ? null : kpi("Assists", String(s.assists), s.assists, hist.map((x) => x.assists ?? 0), true, (d) => d.toFixed(1)),
      kpi("KDA ratio", s.kda_ratio.toFixed(2), s.kda_ratio, hist.map((x) => x.kda_ratio), true, (d) => d.toFixed(2)),
      league ? kpi("CS / min", s.cs_per_min === null ? "—" : s.cs_per_min.toFixed(1), s.cs_per_min, hist.map((x) => x.cs_per_min), true, (d) => d.toFixed(1)) : null,
      league ? kpi("Kill share", pct(s.kill_share), s.kill_share, hist.map((x) => x.kill_share), true, (d) => Math.round(d * 100) + " pts") : null,
      league ? kpi("Deaths", String(s.deaths), s.deaths, hist.map((x) => x.deaths), false, (d) => d.toFixed(1)) : null));
  // Gold earned from the game's timeline when it has been read; item gold otherwise.
  if (!league) return perf;
  return h("div", {}, gameCard(), h("div", { class: "row2" }, perf, state.goldline?.points?.length > 1 ? earnedGoldChart(state.goldline) : goldChart()));
}

const MULTI_COUNT = { "Double kill": 2, "Triple kill": 3, "Quadra kill": 4, "Penta kill": 5 };
/** A multikill's kills, grouped (a triple that grew from a double is one). */
function multikillGroups(events) {
  const groups = [];
  const kills = events.filter((e) => e.type === "champion_kill");
  for (const m of events.filter((e) => e.type === "multikill").sort((a, b) => a.rec_time - b.rec_time)) {
    const [word, killer] = m.detail.split(" by ");
    const n = MULTI_COUNT[word];
    if (!n || !killer) continue;
    const mine = kills.filter((k) => k.detail.startsWith(killer + " killed ") && k.rec_time <= m.rec_time + 1 && k.rec_time >= m.rec_time - 40)
      .sort((a, b) => a.rec_time - b.rec_time).slice(-n);
    if (mine.length < 2) continue;
    const grewFrom = groups.findIndex((g) => g.kills.some((k) => mine.includes(k)));
    const group = { multi: m, kills: mine, steps: [m] };
    if (grewFrom >= 0) { group.steps = [...groups[grewFrom].steps, m]; groups.splice(grewFrom, 1); }
    groups.push(group);
  }
  return { groups, merged: new Set(groups.flatMap((g) => [...g.kills, ...g.steps])) };
}

/** My kills, multikills and deaths in a match, as moments to jump to. */
function keyMoments(events) {
  const mine = events.filter((e) => (e.type === "champion_kill" && ["killer", "victim"].includes(e.involvement)) || (e.type === "multikill" && e.involvement === "killer"));
  const { groups, merged } = multikillGroups(mine);
  const out = groups.map((g) => ({ at: g.kills[0], label: g.multi.detail.split(" by ")[0], ev: g.multi, n: g.kills.length, who: g.kills[0].detail.split(" killed ")[1], all: g.kills.map((k) => k.detail.split(" killed ")[1]) }));
  for (const e of mine) {
    if (merged.has(e) || e.type !== "champion_kill") continue;
    const other = e.involvement === "killer" ? e.detail.split(" killed ")[1] : e.detail.split(" killed ")[0];
    out.push({ at: e, label: e.involvement === "killer" ? `Killed ${other || "a champion"}` : `Died to ${other || "an enemy"}`, ev: e, n: 0, who: other });
  }
  return out.sort((a, b) => a.at.rec_time - b.at.rec_time);
}

/** The game as a picture: the gold lead with my kills, multikills and
 *  deaths as champions at their time, and the objectives. Click the line,
 *  or a champion, to watch from there. */
function gameCard() {
  const d = state.details, gl = state.goldline, s = state.stats?.stats;
  if (!window.RiftInsights || !RiftInsights.gameStrip) return null;
  const earned = (gl?.points || []).filter((p) => Number.isFinite(p.team)), game = earned.length > 1;
  const points = game ? earned.map((p) => ({ t: p.t, v: p.team, p })) : (s?.gold || []).map((p) => ({ t: p.t, v: p.diff }));
  const at = (e) => (game && Number.isFinite(e.game_time) ? e.game_time : e.rec_time);
  const moments = keyMoments(d.events).map((x) => ({ ...x, t: at(x.at), death: x.ev.involvement === "victim" }));
  if (points.length < 2 && !moments.length) return null;
  const rec = (t) => (game ? Footage.recordingTime(d.events, t) : t);
  const marks = d.events.filter((e) => OBJECTIVES.includes(e.type) && e.type !== "turret")
    .map((e) => ({ t: at(e), ours: e.involvement !== "enemy", label: `${clock(e.rec_time)} · ${e.detail}` }));
  const line = { points, moments, marks, rec, game, length: Math.max(d.match.duration || 0, points.at(-1)?.t || 0, moments.at(-1)?.t || 0) };
  wantIcons(moments.flatMap((x) => x.all || [x.who]).filter(Boolean));
  const covered = (x) => playable(x.at.rec_time);
  const words = (x) => `${clock(x.at.rec_time)} · ${x.label}${x.all ? ": " + x.all.join(", ") : ""}`;
  const strip = RiftInsights.gameStrip({ ...line,
    tick: (t) => clock(rec(t)), label: words, disabled: (x) => !covered(x),
    face: (x) => [x.all?.length > 1 ? RiftInsights.splitFace(x.all.map((c) => champIcon(c, ""))) : champIcon(x.who, ""), x.n ? h("b", { class: "gs-n num" }, "×" + x.n) : eventBadge(x.ev)],
    onFace: (x, el) => { if (!x) return hideTip(); const r = el.getBoundingClientRect(); showTip(`${words(x)}${covered(x) ? "" : " · no footage"}`, r.left + r.width / 2, r.top); },
    onHover: (p, x, y) => (p ? showTip(`${clock(rec(p.t))} · team ${signed(p.v)} gold`, x, y) : hideTip()),
    onPick: (x) => watchReview(x.at.rec_time, 5), onSeek: (t) => watchReview(rec(t)) });
  const end = points.at(-1)?.v, drawn = points.length > 1;
  return h("section", { class: "card review-gold game-card" },
    h("h3", { title: game ? "Gold earned, from the League client's timeline, a point a minute" : "The value of both teams' items." },
      !drawn ? "Your moments" : !moments.length ? "Gold lead" : "Gold lead and your moments",
      drawn ? h("span", { class: "r num " + sideClass(end) }, `End ${signedShort(end)} ${game ? "gold" : "in items"}`) : null),
    strip);
}

function goldChart() {
  const s = state.stats.stats;
  const g = s.gold || [];
  const head = h("h3", {}, "Gold lead over the game",
    g.length ? h("span", { class: "r num " + sideClass(s.gold_final) }, `peak ${signedShort(s.gold_peak)} · end ${signedShort(s.gold_final)}`) : null);
  if (g.length < 2) {
    return h("div", { class: "card" }, head, h("div", { class: "chart-empty" },
      "The gold lead is recorded during games with opponents. It will show here for matches played from now on."));
  }
  const W = 400, H = 112;
  const len = state.details.match.duration || g[g.length - 1].t || 1;
  const lo = Math.min(0, ...g.map((p) => p.diff)), hi = Math.max(0, ...g.map((p) => p.diff));
  const pad = (hi - lo) * 0.12 || 500;
  const Y = (v) => H - ((v - (lo - pad)) / ((hi + pad) - (lo - pad))) * H;
  const X = (t) => clamp(t / len, 0, 1) * W;
  const zero = Y(0);
  const line = g.map((p) => `${X(p.t).toFixed(1)},${Y(p.diff).toFixed(1)}`).join(" ");
  const area = `${X(g[0].t).toFixed(1)},${zero.toFixed(1)} ${line} ${X(g[g.length - 1].t).toFixed(1)},${zero.toFixed(1)}`;
  const box = h("div", { class: "chartbox", title: "Click to jump to that moment" });
  box.innerHTML = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" class="chart">
    <defs><clipPath id="ab"><rect x="0" y="0" width="${W}" height="${zero}"/></clipPath><clipPath id="be"><rect x="0" y="${zero}" width="${W}" height="${H}"/></clipPath>
    <linearGradient id="gp" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#00d395" stop-opacity=".45"/><stop offset="1" stop-color="#00d395" stop-opacity="0"/></linearGradient>
    <linearGradient id="gn" x1="0" y1="1" x2="0" y2="0"><stop offset="0" stop-color="#ff5b6e" stop-opacity=".45"/><stop offset="1" stop-color="#ff5b6e" stop-opacity="0"/></linearGradient></defs>
    ${[1, 2, 3].map((k) => `<line x1="0" x2="${W}" y1="${H * k / 4}" y2="${H * k / 4}" stroke="rgba(255,255,255,.05)" vector-effect="non-scaling-stroke"/>`).join("")}
    <line x1="0" x2="${W}" y1="${zero}" y2="${zero}" stroke="rgba(255,255,255,.25)" stroke-dasharray="3 4" vector-effect="non-scaling-stroke"/>
    <polygon points="${area}" fill="url(#gp)" clip-path="url(#ab)"/><polygon points="${area}" fill="url(#gn)" clip-path="url(#be)"/>
    <polyline points="${line}" fill="none" stroke="#00d395" stroke-width="2" clip-path="url(#ab)" vector-effect="non-scaling-stroke"/>
    <polyline points="${line}" fill="none" stroke="#ff5b6e" stroke-width="2" clip-path="url(#be)" vector-effect="non-scaling-stroke"/>
    <line id="chart-cursor" x1="0" x2="0" y1="0" y2="${H}" stroke="rgba(255,255,255,.55)" vector-effect="non-scaling-stroke"/></svg>`;
  box.addEventListener("click", (e) => {
    if (!video) return;
    const r = box.getBoundingClientRect();
    clearClipIfFull();
    seek(clamp((e.clientX - r.left) / r.width, 0, 1) * len, true);
  });
  box.addEventListener("mousemove", (e) => {
    const r = box.getBoundingClientRect();
    const t = clamp((e.clientX - r.left) / r.width, 0, 1) * len;
    const v = leadAt(t);
    if (v !== null) showTip(`${clock(t)}  lead ${signed(v)}`, e.clientX, r.top + 6);
  });
  box.addEventListener("mouseleave", hideTip);
  const q = (f) => clock(len * f);
  return h("div", { class: "card" }, head, box, h("div", { class: "axis num" }, h("span", {}, "00:00"), h("span", {}, q(1 / 3)), h("span", {}, q(2 / 3)), h("span", {}, clock(len))));
}

function highlights() {
  const clips = state.details.clips;
  const cards = clips.length
    ? h("div", { class: "cards" }, ...clips.map((c) => clipCard(c, {
        events: state.details.events,
        active: state.activeClip && state.activeClip.id === c.id,
        open: () => playClip(c),
        after: refreshAfterClipChange,
        sub: [clock(c.start), state.details.match.champion].filter(Boolean).join(" · "),
      })))
    : h("div", { class: "empty", style: "padding:20px" }, video && !state.clipFile ? "No clips yet. Press Make a clip, or Clip on a moment below." : "No clips for this match.");
  const box = h("div", { class: "fold" + (state.highlightsOpen ? " open" : "") });
  const head = h("button", { class: "sec fold-head", "aria-expanded": String(state.highlightsOpen), onclick: () => {
    state.highlightsOpen = !state.highlightsOpen;
    savePref("highlightsOpen", state.highlightsOpen);
    box.classList.toggle("open", state.highlightsOpen);
    head.setAttribute("aria-expanded", String(state.highlightsOpen));
    cards.hidden = !state.highlightsOpen;
  } }, h("span", { class: "chev" }, "›"), h("h2", {}, "Highlights"), h("small", {}, `${clips.length} clip${clips.length === 1 ? "" : "s"} from this match`));
  cards.hidden = !state.highlightsOpen;
  box.append(head, cards);
  return box;
}

/** A clip card for Highlights, Clips and Favorites. */
function clipCard(c, o) {
  const ev = clipEvent(c, o.events);
  const th = h("div", { class: "th" },
    o.pickable && h("span", { class: "pick" }),
    ev ? h("span", { class: "ty" }, eventBadge(ev)) : null,
    starButton(c, o.after),
    c.auto && h("span", { class: "auto" }, "auto"),
    h("span", { class: "len num" }, Math.round(c.end - c.start) + " s"));
  if (c.thumbnail_path) th.style.backgroundImage = `url("${fileUrl(c.thumbnail_path)}")`;
  const stop = (fn) => (e) => { e.stopPropagation(); fn(); };
  return h("div", { class: "cc" + (o.active ? " on" : ""), "data-clip": c.id, onclick: o.open },
    th,
    h("div", { class: "m" }, h("div", { class: "nm" }, c.title || "Clip"), h("div", { class: "d num" }, o.sub)),
    h("div", { class: "acts" },
      h("button", { class: "more", title: "Rename, sound, website, Discord, file, delete", "aria-haspopup": "menu", onclick: (e) => { e.stopPropagation(); clipMenu(e, c, o); } }, "⋯")));
}

/** A clip card's actions, in one menu. */
function clipMenu(e, c, o) {
  const m = state.details && state.details.match;
  const tracks = m && !c.source && !c.file_offset ? clipTracks(c, m.audio_tracks, !!m.recording_path) : null;
  const del = async () => {
    const pieces = c.source ? (state.allClips || []).filter((x) => x.source && x.path === c.path).length : 1;
    const later = trashDays() > 0 ? ` It goes to the Trash; the file is deleted for good after ${trashDays()} days.` : " This cannot be undone.";
    const ok = await confirmBox("Delete this clip?",
      (pieces > 1 ? `This clip is one of ${pieces} pieces of an Insights highlight, which is one file: deleting it deletes the whole highlight and all ${pieces} pieces.`
        : `"${c.title || "Clip"}" and its file will be deleted.`) + later, "Delete clip");
    if (!ok) return;
    try {
      if (state.activeClip && (state.activeClip.id === c.id || (c.source && state.activeClip.path === c.path))) { state.clipFile = false; state.activeClip = null; }
      await invoke("delete_clip", { id: c.id, deleteFile: true });
      await o.after();
    } catch (err) { fail(err); }
  };
  actionMenu(e, c.title || "Clip", [
    { label: "Rename …", run: async () => {
      const name = await promptBox("Rename clip", c.title, "Rename");
      if (name) { try { await invoke("rename_clip", { id: c.id, title: name }); await o.after(); } catch (err) { fail(err); } }
    } },
    !c.source && !c.file_offset && c.match_id != null ? { label: "Change start and end …", title: "Move the clip's start and end on the timeline, then save it again", run: () => editClipRange(c).catch(fail) } : null,
    tracks ? { label: `Sound: ${clipAudioLabel(c, m.audio_tracks) || "as recorded"} …`, run: () => clipAudioDialog(c, tracks, o.after) } : null,
    !c.source && !c.file_offset ? { label: "Audio sync …", run: () => clipSyncDialog(c, o.after) } : null,
    { label: `On the website: ${c.web === 1 ? "always" : c.web === -1 ? "never" : "by the rules"} …`, run: () => clipWebDialog(c, o.after) },
    { label: "Copy for Discord", run: () => copyForDiscord(c) },
    { label: "Show file", run: () => invoke("show_in_folder", { path: c.path }).catch(fail) },
    c.source ? { label: "Remove from Riftclips (Insights keeps the file)", run: async () => {
      if (await confirmBox("Remove this clip from Riftclips?", "Insights Capture keeps its file; Riftclips will not show it again.", "Remove")) {
        try {
          if (state.activeClip && state.activeClip.id === c.id) { state.clipFile = false; state.activeClip = null; }
          await invoke("delete_clip", { id: c.id, deleteFile: false });
          await o.after();
        } catch (err) { fail(err); }
      }
    } } : null,
    { label: "Delete …", danger: true, run: del },
  ].filter(Boolean));
}

function moments() {
  const d = state.details;
  const canSeek = !!video;
  const reachable = (e) => canSeek && playable(e.rec_time);
  const hasGold = state.stats && state.stats.stats.gold.length > 1;
  const events = visibleEvents(d.events);
  const rows = events.map((e) => {
    const lead = hasGold ? leadAt(e.rec_time) : null;
    const before = hasGold ? leadAt(e.rec_time - 5) : null, after = hasGold ? leadAt(e.rec_time + 15) : null;
    const swing = before !== null && after !== null ? after - before : null;
    return h("div", { class: "tx" + (reachable(e) ? " click" : " dim"), onclick: reachable(e) ? () => { seekToEvent(e); $("match-view").parentElement.scrollTo({ top: 0, behavior: "smooth" }); } : null },
      h("span", { class: "t num" }, clock(e.rec_time)),
      eventBadge(e),
      h("div", { style: "min-width:0" }, h("div", { class: "nm" }, e.detail), h("div", { class: "sub" }, CATEGORY_NAMES[category(e)])),
      h("span", { class: "lead num " + (lead === null ? "dim" : sideClass(lead)) }, lead === null ? "" : "lead " + signed(lead)),
      swing === null || Math.abs(swing) < 50
        ? h("span", { class: "pill" }, CATEGORY_NAMES[category(e)])
        : h("span", { class: "pill num " + sideClass(swing), title: "Change in the gold lead over the next 15 seconds" }, signed(swing) + " g"),
      h("span", { class: "acts" }, canSeek && !state.clipFile && h("button", { class: "ghost", title: "Make a clip of this moment", onclick: (ev) => { ev.stopPropagation(); selectAround(e); } }, "Clip")));
  });
  return h("div", { class: "card" },
    h("div", { class: "ledger-head" }, h("h3", {}, "Moments"), h("span", { class: "r" }, hasGold ? "gold lead at each moment · swing over the next 15 s" : "choose what shows with the filters under the timeline")),
    ...(rows.length ? rows : [h("div", { class: "empty", style: "padding:16px" }, "Nothing to show. Turn on more categories with the filters.")]));
}

// ---------------------------------------------------------------- par

/** A per-minute list at `m` (from minute `first`), straight between minutes. */
function perMinute(list, first, m) {
  if (!list || !list.length) return 0;
  const x = clamp(m, first, first + list.length - 1) - first, i = Math.floor(x), f = x - i;
  return list[i] + ((list[Math.min(i + 1, list.length - 1)]) - list[i]) * f;
}
function parWin(p, m, lead) {
  const worth = perMinute(p.worth, p.first_minute, m) / 1e6;
  return 1 / (1 + Math.exp(-worth * (lead - perMinute(p.par, p.first_minute, m))));
}

/** My lane lead against my champion's par, minute by minute (Summoner Select). */
function parCard() {
  const p = state.par;
  if (!p || p.reason || !p.lane.length) return null;
  const first = p.first_minute, last = first + p.par.length - 1;
  const lane = p.lane.filter(([m]) => m >= first - 0.5 && m <= last + 0.5);
  const W = 400, H = 120;
  const values = [...p.low, ...p.high, ...p.par, ...lane.map(([, d]) => d), 0];
  const lo = Math.min(...values), hi = Math.max(...values), pad = (hi - lo) * 0.08 || 300;
  const Y = (v) => H - ((v - (lo - pad)) / ((hi + pad) - (lo - pad))) * H;
  const X = (m) => ((clamp(m, first, last) - first) / (last - first)) * W;
  const line = (list) => list.map((v, i) => `${X(first + i).toFixed(1)},${Y(v).toFixed(1)}`).join(" ");
  const band = [...p.high.map((v, i) => `${X(first + i).toFixed(1)},${Y(v).toFixed(1)}`), ...p.low.map((v, i) => `${X(first + i).toFixed(1)},${Y(v).toFixed(1)}`).reverse()].join(" ");
  const mine = lane.map(([m, d]) => `${X(m).toFixed(1)},${Y(d).toFixed(1)}`).join(" ");
  const box = h("div", { class: "chartbox par-chart" });
  box.innerHTML = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" class="chart">
    <polygon points="${band}" fill="rgba(255,255,255,.06)"/>
    <line x1="0" x2="${W}" y1="${Y(0)}" y2="${Y(0)}" stroke="rgba(255,255,255,.18)" stroke-dasharray="2 4" vector-effect="non-scaling-stroke"/>
    <polyline points="${line(p.par)}" fill="none" stroke="rgba(255,255,255,.75)" stroke-width="1.5" stroke-dasharray="6 4" vector-effect="non-scaling-stroke"/>
    <polyline points="${mine}" fill="none" stroke="#00d395" stroke-width="2" vector-effect="non-scaling-stroke"/>
    ${p.points.map((q) => `<line x1="${X(q.minute)}" x2="${X(q.minute)}" y1="${Y(q.lead)}" y2="${Y(q.lead) + 0.01}" stroke="${q.win_pct >= 50 ? "#00d395" : "#ff5b6e"}" stroke-width="8" stroke-linecap="round" vector-effect="non-scaling-stroke"/>`).join("")}</svg>`;
  box.addEventListener("mousemove", (e) => {
    const r = box.getBoundingClientRect();
    const m = first + clamp((e.clientX - r.left) / r.width, 0, 1) * (last - first);
    const near = lane.reduce((a, b) => (Math.abs(b[0] - m) < Math.abs(a[0] - m) ? b : a), lane[0]);
    const lead = near[1], par = perMinute(p.par, first, m);
    showTip(`${clock(m * 60)}  lane ${signed(lead)} · par ${signed(par)} · ${Math.round(parWin(p, m, lead) * 100)}% win chance`, e.clientX, r.top + 6);
  });
  box.addEventListener("mouseleave", hideTip);
  const chips = p.points.map((q) => h("div", { class: "par-pt" },
    h("div", { class: "l" }, `At ${q.minute}:00`),
    h("div", { class: "v num " + (q.lead >= q.par ? "up" : "down") }, `${q.win_pct.toFixed(0)}%`),
    h("div", { class: "d num" }, `lane ${signed(q.lead)} · par ${signed(q.par)}`)));
  return h("div", { class: "card" },
    h("h3", {}, "Lane vs par", h("span", { class: "r" }, `${p.champion} ${p.role}`)),
    chips.length ? h("div", { class: "par-pts" }, ...chips) : null,
    box,
    h("div", { class: "axis num" }, ...[first, (first + last) / 2, last].map((m) => h("span", {}, clock(m * 60)))),
    h("p", { class: "dim par-note" },
      "Par is the lane gold lead at which ", p.champion, " wins half its games (dashed line; the shaded band is where half its games stand). Percentages are the win chance for your lane lead with the rest of the team even. Lane lead here is item gold. Data: ",
      h("a", { href: "#", onclick: (e) => { e.preventDefault(); invoke("open_opgg", { url: p.source }).catch(fail); } }, "Summoner Select"),
      `, patch ${p.patch}, ${p.games.toLocaleString()} games.`));
}

function playersCard() {
  if (state.details && !isLeague(state.details.match)) return null; // League only
  const scoreOf = (p) => (state.details.scores ? state.details.scores[state.details.players.indexOf(p)] : null);
  const anyScore = state.details.players.some((p) => scoreOf(p));
  const d = state.details;
  wantIcons(d.players.map((p) => p.champion));
  wantProfileIcons(d.players.map((p) => p.profile_icon || 0));
  wantRanks(d.players.map((p) => p.rank_tier));
  if (!d.players.length) return h("div", { class: "card", id: "players-card" }, h("h3", {}, "Players"), h("div", { class: "empty" }, "No player information for this match."));
  const myTeam = (d.players.find((p) => p.is_me) || d.players[0]).team;
  const links = (state.links && state.links.players) || [];
  d.players.forEach((p, i) => { p.opgg = links[i] || null; });
  const ordered = [...d.players.filter((p) => p.team === myTeam), ...d.players.filter((p) => p.team !== myTeam)];
  const firstEnemy = ordered.findIndex((p) => p.team !== myTeam);
  const mins = (d.match.duration || 0) / 60;
  const anyIcon = d.players.some((p) => p.profile_icon > 0);
  const rows = ordered.map((p, i) => h("tr", { class: i === firstEnemy && i > 0 ? "sep" : "" },
    h("td", { class: p.is_me ? "me" : "" }, h("span", { class: "champ-cell" }, champIcon(p.champion), p.champion || "?")),
    h("td", {}, h("span", { class: "player-cell" }, anyIcon ? profileIcon(p.profile_icon || 0) : null, p.opgg
      ? h("a", { href: "#", class: "opgg", title: "Open on op.gg", onclick: (e) => { e.preventDefault(); invoke("open_opgg", { url: p.opgg }).catch(fail); } }, p.name)
      : p.name)),
    h("td", {}, p.rank_tier ? rankCell(p.rank_tier, rankText(p)) : h("span", { class: "dim" }, "—")),
    h("td", { class: "numc" }, `${p.kills}/${p.deaths}/${p.assists}`),
    h("td", { class: "numc" }, String(p.cs), mins > 0 ? h("span", { class: "dim cspm" }, (p.cs / mins).toFixed(1)) : null),
    anyScore ? h("td", { class: "scorec" }, scoreChip(scoreOf(p))) : null));
  const team = (url, label) => url && h("button", { class: "ghost", onclick: () => invoke("open_opgg", { url }).catch(fail) }, label);
  return h("div", { class: "card", id: "players-card" },
    h("h3", {}, "Players", h("span", { class: "r", style: "display:flex;gap:4px" },
      team(state.links && state.links.allies, "Your team on op.gg"),
      team(state.links && state.links.enemies, "Enemy team on op.gg"))),
    h("table", { class: "players" },
      h("tr", {}, h("th", {}, "Champion"), h("th", {}, "Player"), h("th", {}, "Rank"), h("th", { style: "text-align:right" }, "K/D/A"), h("th", { style: "text-align:right" }, "CS", h("span", { class: "dim cspm" }, "/min")),
        anyScore ? h("th", { title: "Riftclips score: 0 to 10 against the rest of the lobby" }, "Score") : null),
      ...rows));
}

async function refreshAfterClipChange() {
  await refreshDetails();
  const [matches, clips] = await Promise.all([invoke("list_matches"), invoke("list_clips")]);
  state.matches = keepShown(matches);
  state.allClips = clips;
  renderMatchList();
  renderCounts();
}

/** An Insights match whose video is still the full recording (not its highlight or a clip). */
const isFullInsightsVideo = (m) => !!m.recording_path && !/[\\/](Highlight|Clip) - [^\\/]*$/.test(m.recording_path);

/** What can be deleted for the open match: the choices of the Delete box. */
function deleteChoices(m, clips) {
  const later = trashDays() > 0 ? ` Everything goes to the Trash first and is deleted for good after ${trashDays()} days.` : " This cannot be undone.";
  const n = clips.length;
  const clipWord = `${n} clip${n === 1 ? "" : "s"}`;
  const fullRecording = m.recording_path && (!m.source || isFullInsightsVideo(m));
  return [
    fullRecording && { id: "recording", label: "Full recording only",
      text: (m.source
        ? "Deletes the full recording. The match stays: if Insights made a highlight of it, the highlight becomes its video."
        : `Deletes the full recording. The match, its moments and its ${clipWord} stay; you can no longer cut new clips from it.`) + later },
    fullRecording && n > 0 && { id: "recording-clips", label: `Full recording and its ${clipWord}`,
      text: `Deletes the full recording and every clip of this match (${clipWord}, with their files). The match stays in the list with its stats and moments.` + later },
    n > 0 && { id: "clips", label: `Just its ${clipWord}`,
      text: `Deletes the ${clipWord} of this match, with their files. The match stays in the list, Match history and Insights with its stats and moments.` + later },
    { id: "match", label: m.source ? "Whole match and its files" : "Whole match",
      text: (m.source
        ? "Removes the match and deletes its video files from disk (the recording and Insights' highlights and clips of it), also from Insights Capture's folder. Clips you cut in Riftclips are kept."
        : "Removes the match: its recording and moments. Clips you already have are kept in the Clips tab.") + later },
    !m.source && n > 0 && { id: "match-clips", label: `Whole match and its ${clipWord}`,
      text: `Removes the match, its recording, its moments and all ${clipWord}, with their files.` + later },
  ].filter(Boolean);
}

/** The match's one Delete button: pick what to delete (hover to read what each does), then confirm. */
async function deleteDialog() {
  const d = state.details, m = d.match;
  const choices = deleteChoices(m, d.clips);
  let chosen = null;
  // Every explanation sits in the same spot, only the current one shown: the
  // box keeps the height of the longest, so pointing at a choice never moves
  // the choices (which made the pointer leave it, and so on).
  const hint = { text: "Pick what to delete. Point at a choice to see what it does." };
  const texts = new Map([hint, ...choices].map((c) => [c, h("span", { class: "del-text" }, c.text)]));
  const info = h("div", { class: "sub del-info" }, ...texts.values());
  const go = h("button", { class: "danger", disabled: true }, "Delete");
  const show = (c) => { for (const [k, el] of texts) el.classList.toggle("on", k === c); };
  show(hint);
  const rows = choices.map((c) => {
    const row = h("button", { type: "button", class: "del-opt", title: c.text,
      onmouseenter: () => show(c), onfocus: () => show(c),
      onmouseleave: () => show(chosen || hint),
      onclick: () => {
        chosen = c;
        for (const r of rows) r.classList.toggle("on", r === row);
        show(c);
        go.disabled = false;
        go.textContent = `Delete: ${c.label.toLowerCase()}`;
      } }, h("span", { class: "dot" }), c.label);
    return row;
  });
  const answer = await new Promise((resolve) => {
    go.onclick = () => { closeModal(); resolve(chosen); };
    openModal(false,
      h("h3", {}, "Delete …"),
      h("div", { class: "del-opts" }, ...rows),
      info,
      h("div", { class: "btns" }, h("button", { onclick: () => { closeModal(); resolve(null); } }, "Cancel"), go));
  });
  if (answer) await runDelete(answer.id).catch(fail);
}

async function runDelete(kind) {
  const d = state.details, m = d.match;
  if (video) { video.pause(); video.removeAttribute("src"); video.load(); }
  const ids = d.clips.map((c) => c.id);
  if ((kind === "clips" || kind === "recording-clips" || kind === "match-clips") && ids.length) await invoke("delete_clips", { ids });
  if (kind === "clips") {
    await selectMatch(m.id);
    await refreshAfterClipChange();
    return;
  }
  if (kind === "recording" || kind === "recording-clips") {
    await invoke("delete_recording", { matchId: m.id });
    await selectMatch(m.id);
    state.matches = keepShown(await invoke("list_matches"));
    renderMatchList();
    return;
  }
  await invoke("delete_match", { matchId: m.id, deleteFiles: kind === "match" && !!m.source });
  state.selectedId = null;
  state.details = null;
  await loadMatches();
}

// ================================================================ keyboard

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !$("modal").hidden) { closeModal(); return; }
  if (e.key === "Escape" && view !== "normal") { setView("normal"); return; }
  if (state.tab !== "matches" || !video || !$("modal").hidden) return;
  if (["INPUT", "SELECT", "TEXTAREA"].includes(document.activeElement.tagName)) return;
  const k = e.key.toLowerCase();
  if (k === " ") { e.preventDefault(); togglePlay(); }
  else if (k === "arrowleft") { e.preventDefault(); video.currentTime = Math.max(0, video.currentTime - (e.shiftKey ? 1 : 5)); }
  else if (k === "arrowright") { e.preventDefault(); video.currentTime = Math.min(video.duration || 0, video.currentTime + (e.shiftKey ? 1 : 5)); }
  else if (k === "f") setView(view === "full" ? "normal" : "full");
  else if (k === "l") setView(view === "large" ? "normal" : "large");
  else if (k === "i") setSel("start");
  else if (k === "o") setSel("end");
});

// ================================================================ match history

const hist = { queue: loadPref("histQueue", "all"), game: loadPref("histGame", "all"), champ: "", acct: "", shown: 0, players: new Map() };
const HIST_BATCH = 30;
/** One name per queue: Insights and Riot spell some differently ("Ranked Solo", "ARAM_ Mayhem"). */
const QUEUE_ALIASES = { "Ranked Solo": "Ranked Solo/Duo", "Ranked Solo/Duo 5v5": "Ranked Solo/Duo", "Ranked Flex 5v5": "Ranked Flex", "ARAM Mayhem": "ARAM: Mayhem", "Classic": "League Classic", "CLASSIC": "League Classic", "classic": "League Classic", "Other Game Modes": "Other" };
const tidyQueue = (q) => { const t = q.replace(/_ /g, ": ").trim(); return QUEUE_ALIASES[t] || t; };
const queueKey = (m) => (m.queue ? tidyQueue(m.queue) : m.game_mode === "ARAM" ? "ARAM" : m.game_mode === "CLASSIC" ? "League Classic" : m.game_mode === "OUTPLAYED" ? "Imported" : "Other");

function histMatches() {
  return state.matches.filter((m) =>
    (hist.game === "all" || gameName(m) === hist.game) &&
    (hist.queue === "all" || queueKey(m) === hist.queue) &&
    (!hist.champ || m.champion === hist.champ) &&
    (!hist.acct || accountKey(m) === hist.acct));
}

/** A game's champions, agents or operators; custom games have none. */
const champOf = (m) => (m.game === "custom" ? "" : m.champion || "");
const champWord = (g) => (g === "League of Legends" ? "champions" : g === "Valorant" ? "agents" : g === "Rainbow Six Siege" ? "operators" : "characters");

/** The filters above the list: the game first, then its queues by how often they were played and its champions by name. */
function renderHistoryFilters() {
  const count = (list, key) => list.reduce((n, m) => (n.set(key(m), (n.get(key(m)) || 0) + 1), n), new Map());
  const games = [...count(state.matches, gameName)].sort((x, y) => y[1] - x[1]);
  if (hist.game !== "all" && !games.some(([g]) => g === hist.game)) { hist.game = "all"; savePref("histGame", "all"); }
  $("hist-game").hidden = games.length < 2;
  $("hist-game").replaceChildren(h("option", { value: "all" }, "All games"),
    ...games.map(([g, n]) => h("option", { value: g, selected: g === hist.game }, `${g} (${n})`)));
  const inGame = state.matches.filter((m) => hist.game === "all" || gameName(m) === hist.game);
  // The most played queues as buttons; every other one in a "More" list.
  const allQueues = [...count(inGame, queueKey)].sort((x, y) => y[1] - x[1]);
  if (hist.queue !== "all" && !inGame.some((m) => queueKey(m) === hist.queue)) { hist.queue = "all"; savePref("histQueue", "all"); }
  const queues = allQueues.slice(0, 4).map(([q]) => q);
  const more = allQueues.slice(4);
  const pickQueue = (q) => { hist.queue = q; savePref("histQueue", q); renderHistory(); };
  $("hist-queue").replaceChildren(...["all", ...queues].map((q) => h("button", { class: q === hist.queue ? "active" : "", onclick: () => pickQueue(q) },
    q === "all" ? "All queues" : q)),
  ...(more.length ? [h("select", { class: "hist-more" + (more.some(([q]) => q === hist.queue) ? " active" : ""), "aria-label": "More queues", onchange: (e) => pickQueue(e.target.value || "all") },
    h("option", { value: "" }, `More (${more.length})`),
    ...more.map(([q, n]) => h("option", { value: q, selected: q === hist.queue }, `${q} (${n})`)))] : []));
  // Champions sorted by game, then by name; one game chosen shows only its own.
  const byGame = new Map();
  for (const m of inGame) {
    const c = champOf(m);
    if (!c) continue;
    const g = byGame.get(gameName(m)) || new Map();
    g.set(c, (g.get(c) || 0) + 1);
    byGame.set(gameName(m), g);
  }
  if (hist.champ && ![...byGame.values()].some((g) => g.has(hist.champ))) hist.champ = "";
  const opts = (g) => [...g].sort((x, y) => x[0].localeCompare(y[0])).map(([c, n]) => h("option", { value: c, selected: c === hist.champ }, `${c} (${n})`));
  const names = [...byGame.keys()].sort((x, y) => x.localeCompare(y));
  $("hist-champ").hidden = !names.length;
  $("hist-champ").replaceChildren(
    h("option", { value: "" }, hist.game === "all" ? "All champions" : `All ${champWord(hist.game)}`),
    ...(hist.game === "all" && names.length > 1
      ? names.map((g) => h("optgroup", { label: g }, ...opts(byGame.get(g))))
      : names.flatMap((g) => opts(byGame.get(g)))));
  const accts = [...count(state.matches, accountKey)].filter(([k]) => k);
  $("hist-acct").hidden = accts.length < 2;
  $("hist-acct").replaceChildren(h("option", { value: "" }, "All accounts"),
    ...accts.map(([k, n]) => h("option", { value: k, selected: k === hist.acct }, `${state.matches.find((m) => accountKey(m) === k).account.split("#")[0]} (${n})`)));
}
$("hist-game").addEventListener("change", (e) => { hist.game = e.target.value; savePref("histGame", hist.game); hist.champ = ""; renderHistory(); });
$("hist-champ").addEventListener("change", (e) => { hist.champ = e.target.value; renderHistory(); });


/** "My profile" above the list: the chosen account, else the latest match's. */
function renderProfileButton() {
  const btn = $("hist-profile");
  const m = state.matches.find((x) => (!hist.acct || accountKey(x) === hist.acct) && (x.account || "").includes("#"));
  btn.hidden = !m;
  if (!m) return;
  btn.replaceChildren(icon("link"), `Look up ${m.account.split("#")[0]}`);
  btn.title = `Open ${m.account} on op.gg, u.gg, League of Graphs or Porofessor`;
  btn.onclick = (e) => playerMenu(e, m.region, m.account);
}
$("hist-acct").addEventListener("change", (e) => { hist.acct = e.target.value; renderHistory(); });

/** Win/loss, KDA and the most played champions of the last 20 matches shown. */
function historySummary(list) {
  const recent = list.slice(0, 20);
  if (!recent.length) return null;
  const t = totals(recent);
  const decided = t.w + t.l;
  const pct = decided ? Math.round(100 * t.w / decided) : null;
  const n = recent.length;
  const ring = (() => {
    const r = 26, c = 2 * Math.PI * r, f = decided ? t.w / decided : 0;
    return `<svg viewBox="0 0 64 64" class="ring" aria-hidden="true"><circle cx="32" cy="32" r="${r}" class="ring-track"/>` +
      (decided ? `<circle cx="32" cy="32" r="${r}" class="ring-loss" /><circle cx="32" cy="32" r="${r}" class="ring-win" stroke-dasharray="${(f * c).toFixed(1)} ${c.toFixed(1)}" transform="rotate(-90 32 32)"/>` : "") + `</svg>`;
  })();
  const byChamp = new Map();
  for (const m of recent) {
    if (!m.champion) continue;
    const e = byChamp.get(m.champion) || { n: 0, w: 0, l: 0, k: 0, d: 0, a: 0 };
    e.n++; e.w += m.result === "win"; e.l += m.result === "loss"; e.k += m.kills; e.d += m.deaths; e.a += m.assists;
    byChamp.set(m.champion, e);
  }
  const top = [...byChamp].sort((x, y) => y[1].n - x[1].n).slice(0, 3);
  wantIcons(top.map(([c]) => c));
  const kda = (k, d, a) => ((k + a) / Math.max(1, d)).toFixed(2);
  const ringBox = h("div", { class: "hs-ring" });
  ringBox.innerHTML = ring;
  ringBox.append(h("b", { class: "num" }, pct === null ? "–" : pct + "%"));
  return h("div", { class: "card hist-summary" },
    h("div", { class: "hs-block" },
      ringBox,
      h("div", {},
        h("div", { class: "hs-l" }, `Last ${n} game${n === 1 ? "" : "s"}`),
        h("div", { class: "hs-v num" }, h("span", { class: "up" }, t.w + "W"), " ", h("span", { class: "down" }, t.l + "L")),
        h("div", { class: "hs-s num" }, pct === null ? "" : `${pct}% win rate`))),
    h("div", { class: "hs-block hs-kda" },
      h("div", { class: "hs-l" }, "Average K / D / A"),
      h("div", { class: "hs-v num" }, `${(t.k / n).toFixed(1)} / `, h("span", { class: "down" }, (t.d / n).toFixed(1)), ` / ${(t.a / n).toFixed(1)}`),
      h("div", { class: "hs-s num" }, `${kda(t.k, t.d, t.a)} KDA`)),
    h("div", { class: "hs-block hs-champs" },
      h("div", { class: "hs-l" }, "Most played"),
      top.length ? h("div", { class: "hs-top" }, ...top.map(([c, e]) => h("div", { class: "hs-champ" },
        champIcon(c, "big"),
        h("div", {}, h("b", {}, c),
          h("span", { class: "num" }, h("span", { class: e.w >= e.l ? "up" : "down" }, `${Math.round(100 * e.w / Math.max(1, e.w + e.l))}%`), ` · ${e.n} game${e.n === 1 ? "" : "s"} · ${kda(e.k, e.d, e.a)} KDA`)))))
        : h("div", { class: "hs-s" }, "No champions recorded yet")));
}

function renderHistory() {
  renderHistoryFilters();
  if (!state.settings) invoke("get_settings").then((s) => { state.settings = state.settings || s; renderProfileButton(); }).catch(() => {});
  renderProfileButton();
  const list = histMatches();
  $("hist-summary").replaceChildren(...[historySummary(list)].filter(Boolean));
  const box = $("hist-list");
  hist.shown = 0;
  if (!list.length) {
    box.replaceChildren(h("div", { class: "empty" }, state.matches.length ? "No matches with these filters." : "No matches yet. Play a game and it shows up here."));
    return;
  }
  const more = h("button", { class: "more-clips", onclick: () => addBatch() });
  const addBatch = () => {
    const next = list.slice(hist.shown, hist.shown + HIST_BATCH);
    hist.shown += next.length;
    const rows = next.map(historyRow);
    more.before(...rows);
    more.hidden = hist.shown >= list.length;
    more.textContent = `Show more (${(list.length - hist.shown).toLocaleString()} left)`;
    fillPlayers(next, rows);
  };
  box.replaceChildren(more);
  addBatch();
}

/** Ask for the players of the rows just drawn, then add teams, CS and kill share to them. */
/** Whether a row has all it will get: until the game's record has been
 *  read, its players have no score or items, and are asked for again. */
const rowComplete = (id) => !!hist.players.get(id)?.some((p) => p.build);

/** A game's record was just read: fill in the rows on screen drawn without it. */
async function refreshRows() {
  const before = new Map(state.matches.map((m) => [m.id, m]));
  // Only League games get a score and items (not Practice Tool or other games).
  const rows = [...document.querySelectorAll(`#view-${state.tab} .hrow`)].filter((el) => {
    const m = before.get(Number(el.dataset.match));
    return m && (m.game || "league") === "league" && !isPractice(m) && !rowComplete(m.id);
  });
  if (!rows.length) return;
  await loadMatches();
  const known = new Map(state.matches.map((m) => [m.id, m]));
  const keep = rows.filter((el) => known.has(Number(el.dataset.match)));
  if (keep.length) await fillPlayers(keep.map((el) => known.get(Number(el.dataset.match))), keep);
}

async function fillPlayers(matches, rows) {
  const want = matches.filter((m) => !rowComplete(m.id)).map((m) => m.id);
  if (want.length) {
    for (const id of want) if (!hist.players.has(id)) hist.players.set(id, []);
    try { for (const [id, players] of await invoke("match_players", { ids: want })) hist.players.set(id, players); } catch (e) { fail(e); }
  }
  wantIcons(matches.flatMap((m) => hist.players.get(m.id).map((p) => p.champion)));
  matches.forEach((m, i) => { const r = historyRow(m); rows[i].replaceWith(r); rows[i] = r; });
}

function historyRow(m) {
  const players = hist.players.get(m.id) || [];
  const me = players.find((p) => p.is_me);
  const win = m.result === "win", loss = m.result === "loss";
  const mins = (gameSecs(m) || m.duration) / 60;
  const kda = ((m.kills + m.assists) / Math.max(1, m.deaths)).toFixed(2);
  const teamKills = me ? players.filter((p) => p.team === me.team).reduce((a, p) => a + p.kills, 0) : 0;
  const kp = me && teamKills ? Math.round(100 * (m.kills + m.assists) / teamKills) : null;
  const ago = (() => {
    const s = Date.now() / 1000 - m.started_at;
    if (s < 3600) return Math.max(1, Math.round(s / 60)) + " min ago";
    if (s < 86400) return Math.round(s / 3600) + " h ago";
    return dayLabel(m.started_at);
  })();
  const team = (side) => h("div", { class: "hr-team" }, ...players.filter((p) => p.team === side).map((p) =>
    h("div", { class: "hr-p" + (p.is_me ? " me" : "") }, champIcon(p.champion),
      (p.riot_id || "").includes("#")
        ? h("a", { href: "#", class: "hr-link", title: `Look up ${p.riot_id}`, onclick: (e) => playerMenu(e, m.region, p.riot_id) }, p.riot_id.split("#")[0])
        : h("span", {}, (p.riot_id || p.name || p.champion || "").split("#")[0]))));
  const sides = [...new Set(players.map((p) => p.team))];
  const live = state.status.match_id === m.id;
  return h("div", { class: "hrow" + (win ? " win" : loss ? " loss" : ""), role: "button", tabindex: 0, "data-match": m.id,
    onclick: () => openMatch(m.id), onkeydown: (e) => { if (e.key === "Enter") openMatch(m.id); } },
    h("div", { class: "hr-res" },
      h("b", { class: win ? "up" : loss ? "down" : "" }, live ? "Playing" : win ? "Victory" : loss ? "Defeat" : "No result"),
      h("span", {}, queueKey(m), " ", lpChip(m)),
      h("span", { class: "num" }, ago),
      h("span", { class: "num" }, clock(m.duration))),
    h("div", { class: "hr-champ" }, champIcon(m.champion, "hr", isLeague(m) ? null : m.game), h("b", {}, matchName(m))),
    h("div", { class: "hr-kda" },
      h("div", { class: "num hr-k" }, `${m.kills} / `, h("span", { class: "down" }, String(m.deaths)), ` / ${m.assists}`),
      h("span", { class: "num" }, kda + " KDA"),
      me && me.score ? scoreChip(me.score) : null),
    h("div", { class: "hr-stats" },
      me && me.cs ? h("span", { class: "num" }, `${me.cs} CS (${(me.cs / Math.max(1, mins)).toFixed(1)})`) : null,
      kp !== null ? h("span", { class: "num" }, `${kp}% kill share`) : null,
      m.clip_count ? h("span", { class: "num" }, `${m.clip_count} clip${m.clip_count === 1 ? "" : "s"}`) : null),
    h("div", { class: "hr-teams" }, ...(sides.length === 2 ? sides.map(team) : [])));
}

function openMatch(id) {
  showTab("matches");
  selectMatch(id).catch(fail);
}

// ================================================================ clips & favorites tabs

async function loadClips() {
  state.allClips = await invoke("list_clips");
  renderCounts();
  renderClips();
}
for (const b of $("clip-filter").children) {
  b.addEventListener("click", () => {
    state.clipFilter = b.dataset.filter;
    for (const x of $("clip-filter").children) x.classList.toggle("active", x === b);
    state.picked.clear();
    renderClips();
  });
}

// Selecting several clips to delete at once.
state.selecting = false;
state.picked = new Set();
let lastPicked = null;

function setSelecting(on) {
  state.selecting = on;
  state.picked.clear();
  lastPicked = null;
  renderClips();
}

function updateSelectBar() {
  $("clip-grid").classList.toggle("selecting", state.selecting);
  $("clip-select-bar").hidden = !state.selecting;
  $("clip-select").hidden = state.selecting;
  const n = state.picked.size;
  $("clip-select-count").textContent = `${n} selected`;
  $("clip-select-delete").disabled = !n;
  $("clip-select-delete").textContent = n ? `Delete ${n}` : "Delete";
  const shown = visibleClips();
  $("clip-select-all").textContent = shown.length && shown.every((c) => state.picked.has(c.id)) ? "Select none" : `Select all (${shown.length})`;
  for (const el of $("clip-grid").querySelectorAll(".cc")) el.classList.toggle("picked", state.picked.has(Number(el.dataset.clip)));
}

function pickClip(c, e) {
  const shown = visibleClips();
  if (e.shiftKey && lastPicked !== null) {
    const a = shown.findIndex((x) => x.id === lastPicked), b = shown.findIndex((x) => x.id === c.id);
    if (a >= 0 && b >= 0) {
      const on = !state.picked.has(c.id) || state.picked.has(lastPicked);
      for (const x of shown.slice(Math.min(a, b), Math.max(a, b) + 1)) on ? state.picked.add(x.id) : state.picked.delete(x.id);
    }
  } else if (state.picked.has(c.id)) state.picked.delete(c.id);
  else state.picked.add(c.id);
  lastPicked = c.id;
  updateSelectBar();
}

async function deletePicked() {
  const ids = [...state.picked];
  if (!ids.length) return;
  const byId = new Map(state.allClips.map((c) => [c.id, c]));
  const picked = ids.map((id) => byId.get(id)).filter(Boolean);
  // Insights highlights are one file holding several clips: they go together.
  const files = new Set(picked.filter((c) => c.source).map((c) => c.path));
  const extra = state.allClips.filter((c) => c.source && files.has(c.path) && !state.picked.has(c.id)).length;
  const later = trashDays() > 0 ? ` They go to the Trash; the files are deleted for good after ${trashDays()} days.` : " This cannot be undone.";
  const ok = await confirmBox(`Delete ${ids.length} clip${ids.length === 1 ? "" : "s"}?`,
    `The selected clips and their files will be deleted.` +
    (extra ? ` ${extra} more clip${extra === 1 ? "" : "s"} share${extra === 1 ? "s" : ""} an Insights highlight file with them and will be deleted too.` : "") + later,
    `Delete ${ids.length}`);
  if (!ok) return;
  try {
    const n = await invoke("delete_clips", { ids });
    toast(`Deleted ${n} clip${n === 1 ? "" : "s"}`);
  } catch (e) { fail(e); }
  state.selecting = false;
  state.picked.clear();
  await loadClips();
}

$("clip-select").addEventListener("click", () => setSelecting(true));
$("clip-select-cancel").addEventListener("click", () => setSelecting(false));
$("clip-select-delete").addEventListener("click", () => deletePicked().catch(fail));
$("clip-select-all").addEventListener("click", () => {
  const shown = visibleClips();
  if (shown.length && shown.every((c) => state.picked.has(c.id))) state.picked.clear();
  else for (const c of shown) state.picked.add(c.id);
  updateSelectBar();
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && state.selecting && !$("view-clips").hidden && $("modal").hidden) setSelecting(false);
});

let searchTimer = 0;
$("clip-search").addEventListener("input", (e) => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => { state.clipSearch = e.target.value; renderClips(); }, 120);
});

/** The clips the page shows now (tab, filter and search applied). */
function visibleClips() {
  const q = (state.clipSearch || "").trim().toLowerCase();
  const champ = Object.fromEntries(state.matches.map((m) => [m.id, m.champion]));
  return state.allClips
    .filter((c) => state.clipFilter !== "fav" || c.favorite)
    .filter((c) => state.clipFilter === "all" || state.clipFilter === "fav" || (state.clipFilter === "auto") === !!c.auto)
    .filter((c) => !q || ((c.title || "") + " " + (champ[c.match_id] || "")).toLowerCase().includes(q));
}

function renderClips() {
  const grid = $("clip-grid");
  const all = state.allClips;
  const clips = visibleClips();
  const ids = new Set(all.map((c) => c.id));
  for (const id of state.picked) if (!ids.has(id)) state.picked.delete(id);
  updateSelectBar();
  if (!clips.length) {
    const msg = state.clipFilter === "fav" && !all.some((c) => c.favorite)
      ? "No favorites yet. Star a clip to keep it here."
      : (state.clipSearch || "").trim() ? `No clips match “${state.clipSearch.trim()}”.`
      : all.length ? "No clips match this filter." : "No clips yet. They appear here after a match, or when you save one from a recording.";
    grid.replaceChildren(h("div", { class: "empty", style: "grid-column:1/-1" }, msg));
    return;
  }
  const champ = Object.fromEntries(state.matches.map((m) => [m.id, m.champion]));
  // Drawn in batches: thousands of cards at once would make the tab sluggish.
  const card = (c) => clipCard(c, {
    events: null,
    pickable: true,
    open: (e) => (state.selecting ? pickClip(c, e) : openClipPlayer(c)),
    after: async () => { await loadClips(); },
    sub: [champ[c.match_id], shortDate(c.created_at)].filter(Boolean).join(" · "),
  });
  const BATCH = 120;
  let shown = 0;
  const more = h("button", { class: "more-clips", onclick: () => addBatch() });
  const addBatch = () => {
    const next = clips.slice(shown, shown + BATCH);
    shown += next.length;
    more.before(...next.map(card));
    more.hidden = shown >= clips.length;
    more.textContent = `Show more (${(clips.length - shown).toLocaleString()} left)`;
  };
  grid.replaceChildren(more);
  addBatch();
}

async function openInMatch(c) {
  showTab("matches");
  await selectMatch(c.match_id);
  const clip = state.details && state.details.clips.find((x) => x.id === c.id);
  if (clip && video) {
    if (video.readyState >= 1) playClip(clip);
    else video.addEventListener("loadedmetadata", function go() { video.removeEventListener("loadedmetadata", go); playClip(clip); });
  }
}

function openClipPlayer(c) {
  const v = h("video", { src: fileUrl(c.path), controls: true, autoplay: true });
  // A piece of an Insights highlight: start where this piece is in the file.
  if (c.file_offset) v.addEventListener("loadedmetadata", () => { v.currentTime = Math.min(c.file_offset, Math.max(0, v.duration - 0.1)); }, { once: true });
  keepVolume(v);
  openModal(true, v,
    h("div", { style: "display:flex;align-items:center;gap:10px;padding:0 4px" },
      starButton(c, async () => { await loadClips(); }, true),
      h("div", { style: "flex:1;min-width:0" }, h("div", { style: "font-weight:650" }, c.title || "Clip"), h("div", { class: "sub" }, dateText(c.created_at))),
      c.match_id !== null && state.matches.some((m) => m.id === c.match_id) && h("button", { title: "Watch it on the match's timeline", onclick: async () => { closeModal(); await openInMatch(c); } }, "Open in match"),
      h("button", { title: "Copy the clip to paste into Discord", onclick: () => copyForDiscord(c) }, "Copy for Discord"),
      !c.source && !c.file_offset && c.match_id !== null && h("button", { title: "Cut this clip again from its match's full recording, so its sound is in step with the picture", onclick: () => { closeModal(); recutOne({ clipId: c.id }, async () => { state.allClips = await invoke("list_clips"); openClipPlayer(state.allClips.find((x) => x.id === c.id) || c); }).catch(fail); } }, "Re-cut"),
      !c.source && !c.file_offset && h("button", { title: "Move this clip's sound earlier or later", onclick: () => { closeModal(); clipSyncDialog(c, async () => openClipPlayer(c)).catch(fail); } }, "Audio sync"),
      (() => {
        const m = state.matches.find((x) => x.id === c.match_id);
        const tracks = m && m.audio_tracks;
        const from = !c.source && !c.file_offset && clipTracks(c, tracks, m && m.recording_path);
        return from
          ? h("button", { title: "Change its sound: game only, with Discord, with your voice", onclick: () => { closeModal(); clipAudioDialog(c, from, async () => { state.allClips = await invoke("list_clips"); }); } }, "Sound") : null;
      })(),
      h("button", { title: "On the website: by the rules, always or never", onclick: () => { closeModal(); clipWebDialog(c, async () => { state.allClips = await invoke("list_clips"); }); } }, c.web === 1 ? "Web ✓" : c.web === -1 ? "Web ✕" : "Web"),
      h("button", { onclick: () => invoke("show_in_folder", { path: c.path }).catch(fail) }, "File"),
      h("button", { onclick: closeModal }, "Close")));
}

// ================================================================ champ select

const POSITION_NAMES = { top: "Top", jungle: "Jungle", middle: "Mid", bottom: "Bot", utility: "Support" };
let champSelect = null;

// ---------------------------------------------------------------- live game
// The sidebar's live entry follows the game: Champ select, then Game loading
// (the final picks stay up), then Live game, which opens the match being
// played. Someone watching champ select is taken to the match when it starts.
let lastChampSelect = null;
let livePhase = null;
function gamePhase() {
  if (champSelect) return "cs";
  if (state.status && state.status.match_id != null) return "game";
  if (/^Game loading/.test((state.status && state.status.text) || "")) return "loading";
  return null;
}
function updateLiveEntry() {
  const phase = gamePhase();
  const before = livePhase;
  livePhase = phase;
  const label = { cs: "Champ select", loading: "Game loading", game: "Live game" }[phase] || "Champ select";
  if ($("live-label").textContent !== label) {
    $("live-label").textContent = label;
    $("tab-champselect").title = phase === "game" ? "Open the game being played" : label;
    $("live-icon").replaceChildren(icon(phase === "game" ? "play" : "users"));
  }
  $("cs-live").hidden = !phase;
  if (phase === "game" && before !== "game" && state.tab === "champselect") openMatch(state.status.match_id);
  else if (phase !== before && state.tab === "champselect") renderChampSelect();
}

async function pollChampSelect() {
  try {
    const next = await invoke("get_champ_select");
    const changed = JSON.stringify(next) !== JSON.stringify(champSelect);
    if (next) lastChampSelect = next;
    champSelect = next;
    updateLiveEntry();
    if (changed && state.tab === "champselect") renderChampSelect();
  } catch (_) { /* shutting down */ }
}
setInterval(() => { if (!document.hidden) pollChampSelect(); }, 1500);

function linkButton(url, label, cls) {
  return url && h("button", { class: cls || "ghost", onclick: () => invoke("open_opgg", { url }).catch(fail) }, icon("link"), label);
}

// ================================================================ site links

/** Open a stats or guide site in the browser. */
function openSite(url) { if (url) invoke("open_opgg", { url }).catch(fail); }

/** A small menu of links at the pointer; the last one used is marked. */
function siteMenu(e, title, items, prefKey) {
  e.preventDefault(); e.stopPropagation();
  closeSiteMenu();
  const last = prefKey ? loadPref(prefKey, "") : "";
  const menu = h("div", { class: "site-menu", id: "site-menu", role: "menu" },
    title ? h("div", { class: "sm-title" }, title) : null,
    ...items.map((it) => h("button", { type: "button", class: it.id === last ? "last" : "", disabled: !it.url, title: it.url ? "" : it.why || "",
      onclick: () => { if (prefKey) savePref(prefKey, it.id); closeSiteMenu(); openSite(it.url); } }, it.label, it.id === last ? h("span", { class: "dim" }, " · last used") : null)));
  document.body.append(menu);
  const r = menu.getBoundingClientRect();
  menu.style.left = Math.min(e.clientX, window.innerWidth - r.width - 8) + "px";
  menu.style.top = Math.min(e.clientY, window.innerHeight - r.height - 8) + "px";
  setTimeout(() => document.addEventListener("pointerdown", closeSiteMenuOutside, true), 0);
}
function closeSiteMenuOutside(e) { const m = $("site-menu"); if (m && !m.contains(e.target)) closeSiteMenu(); }
function closeSiteMenu() {
  const m = document.getElementById("site-menu");
  if (m) m.remove();
  document.removeEventListener("pointerdown", closeSiteMenuOutside, true);
}
document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeSiteMenu(); });

/** Look a player up: op.gg, u.gg, League of Graphs or Porofessor. */
function playerMenu(e, region, riotId) {
  siteMenu(e, `Look up ${riotId.split("#")[0]} on`, RC_LINKS.PLAYER_SITES.map((s) => ({ id: s.id, label: s.name, url: RC_LINKS.profile(s.id, region, riotId) })), "playerSite");
}

/** Look a whole team up at once. */
function teamMenu(e, region, riotIds, label) {
  const known = riotIds.filter((r) => RC_LINKS.split(r));
  siteMenu(e, label, [
    { id: "opgg-multi", label: `op.gg multi-search (${known.length} player${known.length === 1 ? "" : "s"})`, url: RC_LINKS.team("opgg", region, known), why: "No player names are shown." },
    { id: "ugg-multi", label: `u.gg multi-search (${known.length} player${known.length === 1 ? "" : "s"})`, url: RC_LINKS.team("ugg", region, known), why: "No player names are shown." },
    { id: "poro-live", label: "Porofessor live game (once the game starts)", url: known.length ? RC_LINKS.profile("poro", region, known[0]) : null, why: "No player names are shown." },
  ], "teamSite");
}

/** A player's name that opens the lookup menu, or plain text without a Riot ID. */
function playerName(region, riotId, text, cls) {
  return RC_LINKS.split(riotId || "")
    ? h("a", { href: "#", class: cls || "opgg", title: `Look up ${riotId}`, onclick: (e) => playerMenu(e, region, riotId) }, text)
    : h("span", { class: "dim" }, text);
}

/** The guide site chosen in champ select (one at a time). */
const guideSite = () => loadPref("guideSite", "opgg");
const guideSiteName = () => (RC_LINKS.CHAMP_SITES.find((s) => s.id === guideSite()) || RC_LINKS.CHAMP_SITES[0]).name;

/** Builds, the matchup and counters for my champion, on the chosen site, with a switch between sites. */
function guidesPanel(cs) {
  const site = guideSite();
  const opp = cs.enemies.find((s) => s.lane_opponent && s.champion);
  const link = (kind, label) => {
    const url = RC_LINKS.champ(site, kind, { name: cs.my_champion, key: cs.my_champion_key }, opp && { name: opp.champion, key: opp.champion_key }, cs.my_position);
    return url ? h("button", { type: "button", class: kind === "matchup" ? "primary" : "", onclick: () => openSite(url) }, label) : null;
  };
  const noMatchup = opp && !RC_LINKS.champ(site, "matchup", "x", "y", "");
  return h("div", { class: "cs-guides" },
    h("div", { class: "seg cs-sites" }, ...RC_LINKS.CHAMP_SITES.map((s) => h("button", { type: "button", class: s.id === site ? "active" : "",
      onclick: () => { savePref("guideSite", s.id); renderChampSelect(); } }, s.name))),
    cs.my_champion
      ? h("div", { class: "cs-guide-links" },
        link("build", `${cs.my_champion} build`),
        opp ? link("matchup", `${cs.my_champion} vs ${opp.champion}`) : null,
        link("counters", "Counters"),
        noMatchup ? h("span", { class: "dim" }, `${guideSiteName()} has no matchup page; its build page is the closest.`) : null,
        !opp ? h("span", { class: "dim" }, "The matchup shows once your lane opponent picks.") : null)
      : h("div", { class: "dim" }, "Hover or pick a champion to see its guides."));
}

function seatRow(seat, enemy) {
  const pos = POSITION_NAMES[seat.position] || "";
  const who = seat.hidden
    ? h("span", { class: "dim" }, "Hidden by Riot")
    : seat.name
      ? playerName(champSelect && champSelect.region, seat.name, seat.name)
      : h("span", { class: "dim" }, "—");
  const portrait = champIcon(seat.champion, "cs");
  if (!seat.locked) portrait.classList.add("hover");
  return h("div", { class: "seat" + (seat.is_me ? " me" : "") + (seat.lane_opponent ? " lane" : "") },
    portrait,
    h("div", { class: "who" },
      h("div", { class: "champ-name" }, seat.champion || (enemy ? "Not picked yet" : "Picking …"), !seat.locked && seat.champion ? h("span", { class: "dim" }, " · hovering") : null),
      h("div", { class: "sub" }, [pos, seat.is_me ? "You" : null].filter(Boolean).join(" · "), pos || seat.is_me ? " · " : "", who)),
    h("div", { class: "rank" }, seat.rank ? rankCell(seat.tier, seat.rank) : h("span", { class: "dim" }, seat.hidden ? "" : "Unranked"),
      seat.rank && seat.wins ? h("div", { class: "sub num" }, seat.losses ? `${seat.wins}W ${seat.losses}L` : `${seat.wins} wins`) : null),
    h("div", { class: "links" },
      seat.lane_opponent ? h("span", { class: "pill up" }, "Lane opponent") : null,
      enemy
        ? guideButton(RC_LINKS.champ(guideSite(), "matchup", champSelect && { name: champSelect.my_champion, key: champSelect.my_champion_key }, { name: seat.champion, key: seat.champion_key }, champSelect && champSelect.my_position)
          || RC_LINKS.champ(guideSite(), "build", { name: seat.champion, key: seat.champion_key }, null, seat.position), "Matchup")
        : guideButton(RC_LINKS.champ(guideSite(), "build", { name: seat.champion, key: seat.champion_key }, null, seat.position), "Build"),
      enemy && uggCounters(seat.champion) ? h("button", { class: "ghost", title: "Champions that beat this one, on u.gg", onclick: () => openSite(uggCounters(seat.champion)) }, icon("link"), "Counters") : null));
}

/** u.gg's page of champions that counter `champion`. */
function uggCounters(champion) {
  if (!champion) return null;
  const SPECIAL = { "Nunu & Willump": "nunu", "Renata Glasc": "renata" };
  const slug = SPECIAL[champion] || champion.toLowerCase().replace(/[^a-z0-9]/g, "");
  return slug ? `https://u.gg/lol/champions/${slug}/counter` : null;
}

function guideButton(url, label) {
  return url ? h("button", { class: "ghost", title: `On ${guideSiteName()}`, onclick: () => openSite(url) }, icon("link"), label) : null;
}

function renderChampSelect() {
  const box = $("champselect");
  // Through the loading screen the final picks stay up.
  const loading = !champSelect && gamePhase() === "loading";
  const cs = champSelect || (loading ? lastChampSelect : null);
  if (!cs) {
    box.replaceChildren(
      h("div", { class: "page-head" }, h("h1", {}, "Champ select")),
      h("div", { class: "card cs-empty" },
        h("p", {}, "Not in champ select right now."),
        h("p", { class: "dim" }, "When a champ select starts, this page fills in with both teams' picks, the ranks and op.gg profiles of every player the League client shows, and build and matchup links for your champion against each enemy pick."),
        h("p", { class: "dim" }, "Riftclips can open on this page automatically when champ select starts (Settings > Champ select).")));
    return;
  }
  wantIcons([...cs.allies, ...cs.enemies].map((s) => s.champion));
  wantRanks([...cs.allies, ...cs.enemies].map((s) => s.tier));
  const phase = loading ? "Game loading" : { PLANNING: "Declaring picks", BAN_PICK: "Bans and picks", FINALIZATION: "Final moments" }[cs.phase] || cs.phase;
  const mine = h("div", { class: "card cs-mine" },
    champIcon(cs.my_champion, "xl"),
    h("div", { class: "who" },
      h("div", { class: "kicker" }, [POSITION_NAMES[cs.my_position], "Your pick"].filter(Boolean).join(" · ")),
      h("h2", {}, cs.my_champion || "Pick a champion")),
    guidesPanel(cs));
  const team = (title, seats, enemy, multi) => h("div", { class: "card cs-team" + (enemy ? " enemy" : "") },
    h("h3", {}, title, h("span", { class: "r" }, seats.some((s) => RC_LINKS.split(s.name || ""))
      ? h("button", { class: "ghost", onclick: (e) => teamMenu(e, cs.region, seats.filter((s) => !s.is_me).map((s) => s.name), enemy ? "Look up the enemy team" : "Look up your team") }, icon("link"), "Look up team")
      : null)),
    ...seats.map((s) => seatRow(s, enemy)));
  const anyHidden = [...cs.allies, ...cs.enemies].some((s) => s.hidden);
  box.replaceChildren(
    h("div", { class: "page-head" }, h("h1", {}, "Champ select"), h("span", { class: "pill up" }, phase)),
    mine,
    h("div", { class: "row2 cs-teams" },
      team("Your team", cs.allies, false, cs.allies_opgg),
      team("Enemy team", cs.enemies, true, cs.enemies_opgg)),
    ...(anyHidden ? [h("p", { class: "dim cs-note" }, "Riot hides some players' names in this champ select, so their profiles can't be shown. Enemy picks still appear as they're made, with matchup links.")] : []));
}

// ================================================================ settings

/** Heading fonts offered in Settings > Appearance; their faces are in style.css. */
const HEADING_FONTS = [
  ["inter", "Inter (default)"],
  ["barlow", "Barlow Semi Condensed"],
  ["oswald", "Oswald"],
  ["saira", "Saira Semi Condensed"],
  ["rajdhani", "Rajdhani"],
  ["chakra", "Chakra Petch"],
  ["archivo", "Archivo Narrow"],
  ["manrope", "Manrope"],
  ["exo", "Exo 2"],
  ["titillium", "Titillium Web"],
  ["kanit", "Kanit"],
  ["bricolage", "Bricolage Grotesque"],
  ["schibsted", "Schibsted Grotesk"],
  ["redhat", "Red Hat Display"],
  ["plex", "IBM Plex Sans Condensed"],
  ["fraunces", "Fraunces"],
];

// ---------------------------------------------------------------- colors

/** Built-in color sets: [name, background, accent]. */
const THEMES = [
  ["Midnight", "#090b10", "#00d395"],
  ["Slate", "#0f1115", "#7aa2f7"],
  ["Ocean", "#07121c", "#2ec5ff"],
  ["Forest", "#0a120d", "#7bd88f"],
  ["Crimson", "#140a0d", "#ff4d6d"],
  ["Amethyst", "#100b18", "#b48cff"],
];
const DEFAULT_THEME = { background: THEMES[0][1], accent: THEMES[0][2] };

const hexRgb = (hex) => { const n = parseInt(hex.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };
const rgbHex = (c) => "#" + c.map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, "0")).join("");
/** a mixed toward b by t (0..1). */
const mix = (a, b, t) => rgbHex(hexRgb(a).map((v, i) => v + (hexRgb(b)[i] - v) * t));
const luminance = (hex) => { const [r, g, b] = hexRgb(hex).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const validHex = (s) => /^#[0-9a-fA-F]{6}$/.test(s || "");

/** Color the window: panels, lines and text are made from the background
 * (light backgrounds get dark text), buttons and highlights from the accent. */
/** The classic look's theme: "nightrelay" (Night Relay, nightrelay.css) or
 *  "classic" (its own palette, or the colors set below). Kept in
 *  localStorage too so index.html can set it before the first paint. */
let skinPreview = null; // chosen in Settings, not saved yet
const OWN_COLOR_SKINS = ["nightrelay", "keycap", "coverdash"];
const classicSkin = () => skinPreview || (state.settings && state.settings.classic_theme) || "nightrelay";
function applySkin(skin) {
  document.documentElement.dataset.theme = skin;
  try { localStorage.setItem("riftclip.classicTheme", skin); } catch (_) { /* no storage */ }
}

function applyTheme(theme) {
  applySkin(classicSkin());
  // Night Relay, Keycap and Coverdash have their own colors: the picked
  // ones wait until it is off.
  if (OWN_COLOR_SKINS.includes(classicSkin())) {
    for (const k of ["--bg", "--nav", "--s1", "--s2", "--s3", "--line", "--line2", "--text", "--dim", "--faint", "--mark", "--accent", "--accent-hi", "--accent-ink", "--accent-soft"]) document.documentElement.style.removeProperty(k);
    document.documentElement.dataset.light = "";
    return;
  }
  const t = theme && validHex(theme.background) && validHex(theme.accent) ? theme : DEFAULT_THEME;
  const bg = t.background.toLowerCase(), accent = t.accent.toLowerCase();
  const light = luminance(bg) > 0.4;
  const toward = light ? "#000000" : "#ffffff";
  const vars = {
    "--bg": bg,
    "--nav": mix(bg, light ? "#ffffff" : "#000000", light ? 0.35 : 0.25),
    "--s1": mix(bg, toward, 0.035), "--s2": mix(bg, toward, 0.07), "--s3": mix(bg, toward, 0.11),
    "--line": mix(bg, toward, 0.085), "--line2": mix(bg, toward, 0.15),
    "--text": light ? "#14171f" : "#eef1f6", "--dim": light ? "#596274" : "#848da0", "--faint": light ? "#959cab" : "#4e5668",
    "--mark": light ? "#14171f" : "#eef1f6",
    "--accent": accent,
    "--accent-hi": mix(accent, "#ffffff", 0.15),
    "--accent-ink": luminance(accent) > 0.35 ? "#0b0f14" : "#ffffff",
    "--accent-soft": `rgba(${hexRgb(accent).join(", ")}, .18)`,
  };
  const root = document.documentElement.style;
  // The default set is the original hand-picked palette in style.css.
  const isDefault = bg === DEFAULT_THEME.background && accent === DEFAULT_THEME.accent;
  for (const [k, v] of Object.entries(vars)) {
    if (isDefault) root.removeProperty(k);
    else root.setProperty(k, v);
  }
  document.documentElement.dataset.light = light ? "1" : "";
}

/** Settings card: pick a color set, or any background and accent by hex code. */
/** The color fields of Settings > Appearance. */
function colorFields(field) {
  const t = { ...DEFAULT_THEME, ...(state.settings.theme || {}) };
  state.theme = t;
  const picker = (key, label, hint) => {
    const color = h("input", { type: "color", id: `s-theme-${key}-c`, value: t[key] });
    const text = h("input", { type: "text", id: `s-theme-${key}`, value: t[key], maxLength: 7, spellcheck: false });
    const set = (v) => {
      if (!validHex(v)) return false;
      state.theme[key] = v.toLowerCase();
      color.value = state.theme[key];
      text.value = state.theme[key];
      applyTheme(state.theme);
      markTheme();
      return true;
    };
    color.addEventListener("input", () => set(color.value));
    text.addEventListener("input", () => { const v = text.value.trim(); set(v.startsWith("#") ? v : "#" + v); });
    text.addEventListener("blur", () => { text.value = state.theme[key]; });
    return field(label, hint, h("span", { class: "color-pick" }, color, text));
  };
  const swatches = THEMES.map(([name, bg, accent]) => h("button", { type: "button", class: "theme-sw", "data-bg": bg, "data-accent": accent, onclick: () => {
    state.theme = { background: bg, accent };
    for (const k of ["background", "accent"]) { $(`s-theme-${k}`).value = state.theme[k]; $(`s-theme-${k}-c`).value = state.theme[k]; }
    applyTheme(state.theme);
    markTheme();
  } }, h("i", { style: `background:${bg}` }, h("b", { style: `background:${accent}` })), name));
  return [
    field("Color sets", "Pick one, then adjust below if you like.", h("div", { class: "theme-row", id: "theme-row" }, ...swatches)),
    picker("background", "Window color", "The background; panels, lines and text follow it (a light color gets dark text)."),
    picker("accent", "Accent color", "Buttons, highlights, the timeline and checkboxes. Wins and kills stay green, losses and deaths red."),
    h("p", { class: "dim card-note" }, "Colors show right away; press Save settings to keep them.")];
}

/** Outline the color set that matches the current colors. */
function markTheme() {
  for (const b of document.querySelectorAll("#theme-row .theme-sw")) {
    b.classList.toggle("on", b.dataset.bg === state.theme.background && b.dataset.accent === state.theme.accent);
  }
}

function applyHeadingFont(id) {
  const known = HEADING_FONTS.some(([f]) => f === id);
  if (!known || id === "inter") delete document.documentElement.dataset.font;
  else document.documentElement.dataset.font = id;
}

async function loadSettings() {
  const [settings, info] = await Promise.all([invoke("get_settings"), invoke("app_info")]);
  state.settings = settings;
  skinPreview = null;
  applyHeadingFont(settings.heading_font);
  applyTheme(settings.theme);
  state.padBefore = settings.auto_clips.pad_before;
  state.padAfter = settings.auto_clips.pad_after;
  renderSettings(info);
}

function renderSettings(info) {
  const s = state.settings;
  const a = s.auto_clips;
  const check = (id, checked) => h("input", { type: "checkbox", id, checked });
  const num = (id, value, min, max, step) => h("input", { type: "number", id, value, min, max, step: step || 1 });
  const field = (label, hint, control, indent) => h("div", { class: "field" + (indent ? " indent" : "") },
    h("label", { class: "name", htmlFor: control.id }, label, hint && h("span", { class: "hint" }, hint)), control);
  const card = (title, ...fields) => h("div", { class: "card" }, h("h3", {}, title), ...fields);

  const fps = h("select", { id: "s-fps" }, h("option", { value: 60, selected: s.fps === 60 }, "60 fps"), h("option", { value: 30, selected: s.fps === 30 }, "30 fps"));
  $("settings-form").replaceChildren(h("div", { class: "settings-grid" },
    card("Recording",
      field("Start Riftclips when I sign in to Windows", "It waits in the tray, so games are recorded without opening it.", check("s-autostart", s.start_with_windows)),
      field("Record matches automatically", "Starts when the game has loaded and stops when it ends.", check("s-record", s.record_enabled)),
      field("League of Legends", "Off: League matches are still added with their moments and the overlay works, but without video.", check("s-rec-league", s.record_games.league), true),
      field("Frame rate", null, fps),
      field("Video quality (Mbps)", "Higher looks better and uses more disk. 20 Mbps is about 9 GB per hour.", num("s-bitrate", s.bitrate_kbps / 1000, 1, 100, 1))),
    audioCard(s, field, check, card),
    card("Appearance",
      field("Look", "Classic is the only look for now.",
        h("select", { id: "s-look", onchange: (e) => invoke("set_look", { look: e.target.value }).catch(fail) },
          h("option", { value: "classic", selected: true }, "Classic"))),
      field("Theme", "Night Relay: black. Keycap: grey keys, lime accent (light or dark follows Windows). Coverdash: cream and teal. Classic: original or your own colors.",
        h("select", { id: "s-classic-theme", onchange: (e) => { skinPreview = e.target.value; applyTheme(state.theme || s.theme); const box = $("classic-colors"); if (box) box.hidden = OWN_COLOR_SKINS.includes(skinPreview); } },
          h("option", { value: "nightrelay", selected: classicSkin() === "nightrelay" }, "Night Relay"),
          h("option", { value: "keycap", selected: classicSkin() === "keycap" }, "Keycap"),
          h("option", { value: "coverdash", selected: classicSkin() === "coverdash" }, "Coverdash"),
          h("option", { value: "classic", selected: classicSkin() === "classic" }, "Classic colors"))),
      field("Heading font", "Used for the champion name, page titles and section headings. Shown right away; Save keeps it.",
        h("select", { id: "s-font", onchange: (e) => applyHeadingFont(e.target.value) },
          ...HEADING_FONTS.map(([v, l]) => h("option", { value: v, selected: (s.heading_font || "inter") === v }, l)))),
      h("div", { id: "classic-colors", hidden: OWN_COLOR_SKINS.includes(classicSkin()) }, ...colorFields(field))),
    insightsCard(card, field, check),
    otherGamesCard(card, field, check),
    card("Discord",
      field("Upload limit", "Clips copied for Discord are made smaller than this when they are bigger.",
        h("select", { id: "s-discord" }, ...[[10, "10 MB (free)"], [50, "50 MB (Nitro Basic)"], [500, "500 MB (Nitro)"]]
          .map(([v, l]) => h("option", { value: v, selected: (s.discord_limit_mb || 10) === v }, l))))),
    card("Online history",
      h("p", { class: "dim card-note" }, "Uploads your match history (no videos) to your own Supabase project, so the Riftclips website can show it on your phone or any browser while this PC is off. See web/SETUP.md for setting up the project."),
      field("Project URL", "From Supabase: Project Settings > API.", h("input", { type: "text", id: "s-cloud-url", value: s.cloud?.url || "", placeholder: "https://abcd.supabase.co", style: "width:260px" })),
      field("Public key", "The anon or publishable key from Project Settings > API Keys (never the service role or secret key).", h("input", { type: "text", id: "s-cloud-key", value: s.cloud?.anon_key || "", style: "width:260px" })),
      field("Upload new matches automatically", "After each match, and every 15 minutes if anything changed. Never during a game.", check("s-cloud-auto", s.cloud?.auto_upload !== false)),
      field("Put favorite clips online", "As 720p60 copies (about 7 MB for 15 seconds) that play on your phone. Un-starring a clip takes it down again.", check("s-cloud-favs", s.cloud?.clips_favorites !== false)),
      field("Also clips from the last … days", "Every clip made in these days, whether starred or not; older ones come down by themselves. 0 turns this off. Supabase's free plan holds about 1 GB.", num("s-cloud-days", s.cloud?.clips_recent_days ?? 7, 0, 365)),
      field("Space for clips online (MB)", "Supabase's free plan holds 1 GB; going over is billed or blocked. Clips you keep online come first, then favorites, then the newest, until this is full; the rest stay off. 0 means no limit.", num("s-cloud-budget", s.cloud?.clips_budget_mb ?? 900, 0, 100000, 50)),
      h("div", { id: "cloud-box", class: "cloud-box", "data-nosave": "" })),
    card("Champ select",
      field("Open Riftclips on the champ select page when champ select starts", "Shows both teams, ranks and op.gg profiles the client reveals, and build and matchup links.", check("s-cs-open", s.open_on_champ_select))),
    card("Automatic clips",
      field("Make clips automatically after each match", null, check("s-auto", a.enabled)),
      field("My kills", "Multikills become one clip.", check("s-kills", a.kills), true),
      field("My deaths", null, check("s-deaths", a.deaths), true),
      field("My assists", null, check("s-assists", a.assists), true),
      field("Objectives my team takes", "Dragon, Baron, Herald, turrets, inhibitors.", check("s-objectives", a.objectives), true),
      field("Seconds before the moment", null, num("s-before", a.pad_before, 0, 120)),
      field("Seconds after the moment", null, num("s-after", a.pad_after, 0, 120)),
      field("Games without clips", "Older games with a full recording and moments but no clips: makes their highlight clips by the rules above.",
        h("span", { "data-nosave": "" }, h("button", { type: "button", onclick: () => makeClipsFromMoments(null).catch(fail) }, "Make clips"))),
      field("Old League recordings", "Recordings made before Riftclips knew their moments: finds kills and turrets by their sound and deaths by the screen going grey, then makes clips by the rules above. Assists can't be told apart from your team's kills, so those count as assists.",
        h("span", { "data-nosave": "" }, h("button", { type: "button", onclick: () => scanRecordings(null).catch(fail) }, "Find moments")))),
    card("Instant replay",
      field("Show a replay when I die", "Plays muted over the game, without taking focus. The game must be in Borderless mode.", check("s-replay", s.replay.enabled)),
      field("Replay length (seconds)", "Ends 2 seconds after the death. 3 to 30.", num("s-replay-len", s.replay.length_secs, 3, 30)),
      field("Corner", null, h("select", { id: "s-replay-corner" }, ...[["top-left", "Top left"], ["top-right", "Top right"], ["bottom-left", "Bottom left"], ["bottom-right", "Bottom right"]].map(([v, l]) =>
        h("option", { value: v, selected: s.replay.corner === v }, l)))),
      field("Size", null, h("select", { id: "s-replay-size" }, ...[[22, "Small"], [30, "Medium"], [40, "Large"]].map(([v, l]) =>
        h("option", { value: v, selected: s.replay.size_pct === v }, l)))),
      field("Full screen / corner hotkey", "During a match; with no replay showing it plays the last one again.", h("input", { type: "text", id: "s-replay-full", value: s.hotkeys.replay_fullscreen })),
      field("Close replay hotkey", null, h("input", { type: "text", id: "s-replay-close", value: s.hotkeys.replay_close }))),
    card("In-game overlay",
      field("Rank panel", "Everyone's rank and wins, on the loading screen and while the key below is held. Drag it with the mouse in game to move it.", check("s-ov-ranks", s.overlay.ranks_enabled)),
      field("Rank panel place", null, h("button", { type: "button", onclick: () => invoke("reset_rank_panel").then(() => toast("The rank panel goes back to its first place")).catch(fail) }, "Put it back where it started"), true),
      field("Hold to show ranks", null, h("input", { type: "text", id: "s-ov-ranks-key", value: s.hotkeys.show_ranks }), true),
      field("Gold difference on the scoreboard", "While you hold Tab: item gold difference between each pair of lane opponents, and the team total.", check("s-ov-gold", s.overlay.gold_enabled)),
      field("Full in-game page", "What Tab doesn't show for both teams: rank, mastery, CS a minute, kill participation and gold leads, with item times when you open a player. Opens and closes with the key below during a match; you can click around it while it's open.", check("s-ov-page", s.overlay.page_enabled !== false)),
      field("Show in screen shares", "Lets Discord, OBS and other screen sharing show the overlay when you share your whole screen (sharing just the League window never includes it). Off: only you see it. Takes effect from the next game.", check("s-ov-captures", !!s.overlay.show_in_captures)),
      field("Open or close the page", null, h("input", { type: "text", id: "s-ov-page-key", value: s.hotkeys.toggle_page || "Ctrl+X" }), true),
      field("Panel size", null, h("select", { id: "s-ov-scale" }, ...[[0.85, "Small"], [1, "Normal"], [1.25, "Large"], [1.5, "Extra large"]].map(([v, l]) =>
        h("option", { value: v, selected: Math.abs(s.overlay.scale - v) < 0.01 }, l)))),
      h("details", { class: "more" }, h("summary", {}, "Gold number positions"),
        field("Across (%)", "Horizontal centre between the two teams.", num("s-sb-x", +(s.overlay.scoreboard.x * 100).toFixed(1), 0, 100, 0.1)),
        field("First row (%)", "Height of the top-lane row, from the top of the screen.", num("s-sb-first", +(s.overlay.scoreboard.first_row * 100).toFixed(1), 0, 100, 0.1)),
        field("Row spacing (%)", null, num("s-sb-step", +(s.overlay.scoreboard.row_step * 100).toFixed(2), 0, 30, 0.01)),
        field("Team total (%)", "Height of the team total.", num("s-sb-total", +(s.overlay.scoreboard.total_y * 100).toFixed(1), 0, 100, 0.1)))),
    card("Import from Outplayed",
      h("p", { class: "dim card-note" }, "Finds every League clip Outplayed saved, on any drive, through Outplayed's own records, and moves them all into one archive folder, one match per game, so you can uninstall Outplayed. Clips imported earlier are moved there too. Other games' clips are left where they are."),
      field("Archive folder", "Where imported clips are kept, e.g. E:\\RiftclipArchive. Leave empty to keep them in Riftclips' data folder.",
        h("input", { type: "text", id: "s-archive", value: s.archive_dir || "", placeholder: (info.data_folder || "") + "\\clips", style: "width:260px" })),
      field("Also look in", "Optional: a folder with Outplayed clips its records may not know about (Outplayed's usual folder is always searched).", h("input", { type: "text", id: "s-op-folder", placeholder: "e.g. D:\\Old clips", style: "width:260px" })),
      h("div", { class: "import-row" }, h("button", { type: "button", id: "op-scan", onclick: () => outplayedScan().catch(fail) }, "Look for clips"), h("span", { id: "op-summary", class: "dim" })),
      field("Champions for imported matches", "Fills in the champion, K/D/A and the kills, deaths and assists on each timeline from Outplayed's own records (keep Outplayed installed until this is done). Anything Outplayed has no record of is looked up in your League match history if the client is open.",
        h("button", { type: "button", id: "op-fill", onclick: () => fillChampions().catch(fail) }, "Fill in champions")),
      h("div", { class: "card-note", id: "op-fill-result" }),
      field("Recognise champions from video", "For imported matches still without a champion: looks at a few frames of each match's clips and recognises the champion from its ability icons. The first run spends a minute finding where your HUD shows them. Uses the whole processor, so run it when you are not playing.",
        h("button", { type: "button", id: "op-detect", onclick: () => detectChampions().catch(fail) }, "Recognise from video"))),
    card("Updates",
      field("Version", info.version ? `Riftclips ${info.version}. New versions are looked for when Riftclips starts.` : null,
        h("button", { type: "button", id: "upd-check", onclick: () => checkUpdates().catch(fail) }, "Check for updates"),
        h("button", { type: "button", onclick: () => whatsNewDialog(CHANGELOG) }, "What's new")),
      h("div", { class: "card-note", id: "upd-result" })),
    card("Storage",
      field("Recordings folder", "Where new recordings and clips are saved, e.g. D:\\Riftclips Videos. Leave empty for " + info.data_folder + ". Recordings already made stay where they are.",
        h("div", { class: "cg-add" },
          h("input", { type: "text", id: "s-recdir", value: s.recordings_dir || "", placeholder: info.data_folder, style: "width:240px" }),
          h("button", { type: "button", id: "s-folder", onclick: () => invoke("open_recordings_folder").catch(fail) }, "Open"))),
      field("Data folder", "The library, settings and logs. " + info.data_folder, h("button", { type: "button", onclick: () => invoke("open_data_folder").catch(fail) }, "Open")),
      field("Ignore Practice Tool games", "Not recorded or kept at all, and earlier ones are left out of Matches and Insights. Their clips stay in Clips.", check("s-ignore-practice", !!s.ignore_practice_tool)),
      field("Keep deleted items in the Trash for (days)", "Deleted matches, recordings and clips can be restored from the Trash until then. 0 deletes at once.", num("s-trash", s.trash_days ?? 30, 0, 365)),
      field("Keep full recordings of the last … matches", "Older full recordings are deleted; their clips, moments and players stay. 0 keeps every recording.", num("s-keep", s.keep_recent_recordings, 0, 1000)),
      field("Also delete full recordings after (days)", "0 turns this off.", num("s-days", s.retention_days, 0, 3650)),
      field("Also keep at most (GB) of full recordings", "0 means no limit. The oldest go first.", num("s-gb", s.max_recordings_gb, 0, 100000)),
      field("Re-cut clips in sync", "Clips made before the December 2026 update can have their sound up to a second ahead of the picture. This cuts them again from their match's full recording (fixing drift in it first); clips whose recording is no longer kept, and clips from Insights, stay as they are.",
        h("button", { type: "button", id: "recut", onclick: () => recutDialog().catch(fail) }, "Re-cut clips …")),
      h("div", { class: "card-note", id: "recut-result" })),
    card("Hotkey and tools",
      field("Mark a moment while playing", "Adds a marker to the timeline. Examples: F9, Ctrl+F8, Alt+M.", h("input", { type: "text", id: "s-mark", value: s.hotkeys.mark })),
      field("ffmpeg location", info.ffmpeg_found ? "ffmpeg was found. Leave empty to find it automatically." : "ffmpeg was NOT found: recordings cannot be finalized or cut. Install it or enter the path to ffmpeg.exe.",
        h("input", { type: "text", id: "s-ffmpeg", value: s.ffmpeg_path || "", placeholder: "automatic" }))),
    h("div", { class: "save-bar", id: "save-bar" },
      h("span", { class: "dim", id: "save-note" }, "Recording settings apply from the next match."),
      h("button", { type: "button", id: "save-discard", hidden: true, onclick: () => loadSettings().catch(fail) }, "Discard"),
      h("button", { class: "primary", type: "submit" }, "Save settings"))));
  setSettingsDirty(false);
  renderCustomGames();
  loadWindows().catch(() => {});
  loadAudioDevices().catch(() => {});
  markTheme();
  cloudRefresh();
}

// ================================================================ Audio settings


// Unsaved changes: the save bar floats in the bottom right corner
// until they are saved or discarded, and leaving Settings asks first.
let settingsDirty = false;
function setSettingsDirty(on) {
  settingsDirty = on;
  const bar = $("save-bar");
  if (!bar) return;
  bar.classList.toggle("dirty", on);
  $("save-note").textContent = on ? "You have unsaved changes." : "Recording settings apply from the next match.";
  $("save-discard").hidden = !on;
}
for (const ev of ["input", "change"]) {
  $("settings-form").addEventListener(ev, (e) => {
    const t = e.target;
    if (!t || !t.matches("input, select, textarea") || t.closest("[data-nosave]")) return;
    setSettingsDirty(true);
  });
}
function leaveSettings(tab) {
  const done = (v) => { closeModal(); after(v); };
  const after = async (v) => {
    if (v === "save") { if (await saveSettingsForm()) showTab(tab); }
    else if (v === "discard") { setSettingsDirty(false); showTab(tab); loadSettings().catch(fail); }
  };
  openModal(false,
    h("h3", {}, "Save your settings?"), h("div", { class: "sub" }, "You changed settings without saving them."),
    h("div", { class: "btns" },
      h("button", { onclick: () => done(null) }, "Stay"),
      h("button", { onclick: () => done("discard") }, "Don't save"),
      h("button", { class: "primary", onclick: () => done("save") }, "Save")));
}

$("settings-form").addEventListener("submit", (e) => { e.preventDefault(); saveSettingsForm(); });
async function saveSettingsForm() {
  const s = structuredClone(state.settings); // keeps fields this screen does not show
  const n = (id) => Number($(id).value);
  s.record_enabled = $("s-record").checked;
  s.record_games = { ...s.record_games, league: $("s-rec-league").checked };
  s.start_with_windows = $("s-autostart").checked;
  s.open_on_champ_select = $("s-cs-open").checked;
  s.discord_limit_mb = Number($("s-discord").value) || 10;
  s.riot_api_key = ""; // the Riot API section is gone; no key is kept
  s.heading_font = $("s-font").value;
  if ($("s-classic-theme")) s.classic_theme = $("s-classic-theme").value;
  s.theme = { ...state.theme };
  s.archive_dir = $("s-archive").value.trim().replace(/^"|"$/g, "") || null;
  s.fps = n("s-fps");
  s.bitrate_kbps = Math.round(n("s-bitrate") * 1000);
  s.auto_clips = { ...s.auto_clips, enabled: $("s-auto").checked, kills: $("s-kills").checked, deaths: $("s-deaths").checked, assists: $("s-assists").checked, objectives: $("s-objectives").checked, pad_before: n("s-before"), pad_after: n("s-after") };
  s.recordings_dir = $("s-recdir").value.trim().replace(/^"|"$/g, "") || null;
  s.keep_recent_recordings = Math.round(n("s-keep"));
  s.trash_days = Math.max(0, Math.round(n("s-trash")));
  s.ignore_practice_tool = $("s-ignore-practice").checked;
  s.retention_days = Math.round(n("s-days"));
  s.max_recordings_gb = Math.round(n("s-gb"));
  s.hotkeys = { ...s.hotkeys, mark: $("s-mark").value.trim() || "F9",
    replay_fullscreen: $("s-replay-full").value.trim() || "F10", replay_close: $("s-replay-close").value.trim() || "F11" };
  s.hotkeys.show_ranks = $("s-ov-ranks-key").value.trim() || "F7";
  s.hotkeys.toggle_page = $("s-ov-page-key").value.trim() || "Ctrl+X";
  s.overlay = { ...s.overlay, ranks_enabled: $("s-ov-ranks").checked, gold_enabled: $("s-ov-gold").checked, page_enabled: $("s-ov-page").checked, show_in_captures: $("s-ov-captures").checked, scale: n("s-ov-scale"),
    scoreboard: { x: n("s-sb-x") / 100, first_row: n("s-sb-first") / 100, row_step: n("s-sb-step") / 100, total_y: n("s-sb-total") / 100 } };
  s.replay = { ...s.replay, enabled: $("s-replay").checked, length_secs: n("s-replay-len"), corner: $("s-replay-corner").value, size_pct: n("s-replay-size") };
  s.ffmpeg_path = $("s-ffmpeg").value.trim() || null;
  s.cloud = { ...s.cloud, url: $("s-cloud-url").value.trim(), anon_key: $("s-cloud-key").value.trim(), auto_upload: $("s-cloud-auto").checked,
    clips_favorites: $("s-cloud-favs").checked, clips_recent_days: Math.max(0, Math.round(n("s-cloud-days"))), clips_budget_mb: Math.max(0, Math.round(n("s-cloud-budget"))) };
  s.insights = { ...(s.insights || {}), enabled: $("s-ins-on").checked, valorant_names: $("s-ins-val").value.split(/[\n,]/).map((x) => x.trim()).filter(Boolean),
    db_path: $("s-ins-db").value.trim().replace(/^"|"$/g, "") || null };
  if ($("s-audio-game-vol")) s.audio = readAudioCard(s.audio);
  s.custom_games = state.customGames.map((g, i) => ({ ...g, name: ($(`s-cg-name-${i}`)?.value ?? g.name).trim(), enabled: $(`s-cg-on-${i}`)?.checked ?? g.enabled }));
  try {
    const warning = await invoke("save_settings", { settings: s });
    if (warning) toast(warning, true); else toast("Settings saved");
    setSettingsDirty(false);
    await loadSettings();
    return true;
  } catch (err) { fail(err); return false; }
}

// ================================================================ online history

let cloudStep = "email";
let cloudEmail = "";
let cloudTimer = null;

async function cloudRefresh() {
  const box = $("cloud-box");
  clearTimeout(cloudTimer);
  if (!box || !document.contains(box)) return;
  let st;
  try { st = await invoke("cloud_status"); } catch (e) { box.textContent = String(e); return; }
  // Signed out, nothing changed: keep what is being typed.
  const key = st.signed_in ? null : `${cloudStep}|${st.last_error || ""}`;
  if (!key || box.dataset.state !== key) {
    box.dataset.state = key || "";
    renderCloud(box, st);
  }
  // Follow an upload closely; otherwise look again now and then.
  cloudTimer = setTimeout(cloudRefresh, st.busy ? 1000 : 10000);
}

function renderCloud(box, st) {
  const n = (x) => x.toLocaleString();
  const act = (label, fn, cls) => h("button", { type: "button", class: cls || "", onclick: () => fn().catch(fail) }, label);
  if (!st.signed_in) {
    const err = st.last_error ? [h("div", { class: "card-note" }, st.last_error)] : [];
    if (cloudStep === "code") {
      box.replaceChildren(
        h("div", { class: "card-note" }, `A sign-in email went to ${cloudEmail}. Enter the code from it here (the link in it signs you in on the website instead).`),
        h("div", { class: "import-row" },
          h("input", { type: "text", id: "cloud-code", inputmode: "numeric", autocomplete: "one-time-code", placeholder: "Code", style: "width:120px" }),
          act("Sign in", async () => {
            await invoke("cloud_verify", { email: cloudEmail, code: $("cloud-code").value });
            cloudStep = "email";
            toast("Signed in. Uploading your matches …");
            cloudRefresh();
          }, "primary"),
          act("Use another email", async () => { cloudStep = "email"; cloudRefresh(); })),
        ...err);
      return;
    }
    const signIn = async () => {
      const email = $("cloud-email").value.trim();
      cloudEmail = email;
      await invoke("cloud_sign_in", { url: $("s-cloud-url").value, anonKey: $("s-cloud-key").value, email, password: $("cloud-password").value });
      toast("Signed in. Uploading your matches …");
      cloudRefresh();
    };
    box.replaceChildren(
      h("div", { class: "card-note" }, "Sign in with your email and the password you set on the Riftclips website (Me > App password). The password is not kept on this PC."),
      h("div", { class: "import-row" },
        h("input", { type: "email", id: "cloud-email", value: cloudEmail, placeholder: "Your email", autocomplete: "username", style: "width:220px" }),
        h("input", { type: "password", id: "cloud-password", placeholder: "Password", autocomplete: "current-password", style: "width:160px",
          onkeydown: (e) => { if (e.key === "Enter") { e.preventDefault(); signIn().catch(fail); } } }),
        act("Sign in", signIn, "primary")),
      h("div", { class: "import-row" },
        act("Email me a code instead", async () => {
          const email = $("cloud-email").value.trim();
          await invoke("cloud_send_code", { url: $("s-cloud-url").value, anonKey: $("s-cloud-key").value, email });
          cloudEmail = email;
          cloudStep = "code";
          cloudRefresh();
        }, "ghost"),
        h("span", { class: "dim" }, "Only if your Supabase email shows a code.")),
      ...err);
    return;
  }
  let line;
  if (st.busy) line = st.total ? `Uploading … ${n(st.done)} of ${n(st.total)}` : "Looking for changes …";
  else if (st.last_error) line = st.last_error;
  else if (st.last_sync) line = `${st.last_result}, ${new Date(st.last_sync * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}.`;
  else line = "";
  box.replaceChildren(
    h("div", { class: "card-note" }, `Signed in as ${st.email}. ${n(st.uploaded)} match${st.uploaded === 1 ? "" : "es"} online.`),
    ...(line ? [h("div", { class: "card-note dim" }, line)] : []),
    h("div", { class: "import-row" },
      ...(st.busy
        ? [act("Stop", async () => { await invoke("cloud_stop"); cloudRefresh(); })]
        : [act("Upload now", async () => { await invoke("cloud_upload", { full: false }); setTimeout(cloudRefresh, 1500); }, "primary"),
          act("Upload everything again", async () => { await invoke("cloud_upload", { full: true }); setTimeout(cloudRefresh, 1500); })]),
      act("Sign out", async () => {
        await invoke("cloud_sign_out");
        toast("Signed out. Your matches stay online.");
        cloudRefresh();
      })));
}

/** The analytics page: the same script as the website, fed from the local library. */
async function loadInsights() {
  const root = $("insights-root");
  const [all, opts] = await Promise.all([invoke("insight_matches"), insightsOptions()]);
  const kept = state.settings?.ignore_practice_tool ? all.filter((m) => !isPractice({ game_mode: m.gm, queue: m.q })) : all;
  opts.queueName = tidyQueue;
  // One game at a time (League by default), so other games' matches don't
  // count in League's win rate, champions and findings.
  const gameOf = new Map(state.matches.map((m) => [m.id, isLeague(m) ? "league" : m.game]));
  const counts = new Map();
  for (const m of kept) { const g = gameOf.get(m.id) || "league"; counts.set(g, (counts.get(g) || 0) + 1); }
  let pick = loadPref("insightsGame", "league");
  if (pick !== "all" && !counts.has(pick)) pick = counts.has("league") ? "league" : [...counts.keys()][0] || "all";
  const label = (g) => (g === "league" ? "League of Legends" : GAME_NAMES[g] || (g === "custom" ? "Other games" : g));
  const games = [...counts].sort((a, b) => (a[0] === "league" ? -1 : b[0] === "league" ? 1 : b[1] - a[1]));
  $("insights-game").replaceChildren(games.length > 1
    ? h("select", { "aria-label": "Game", onchange: (e) => { savePref("insightsGame", e.target.value); loadInsights().catch(fail); } },
      ...games.map(([g, n]) => h("option", { value: g, selected: g === pick }, `${label(g)} (${n})`)),
      h("option", { value: "all", selected: pick === "all" }, `All games (${kept.length})`))
    : "");
  const matches = pick === "all" ? kept : kept.filter((m) => (gameOf.get(m.id) || "league") === pick);
  if (!matches.length) {
    root.replaceChildren(h("div", { class: "empty" }, "No matches yet. Play a game and its stats show up here."));
    return;
  }
  RiftInsights.render(root, matches, opts);
}

// ================================================================ Outplayed import

async function outplayedScan() {
  const box = $("op-summary");
  box.textContent = "Looking …";
  let sum;
  try {
    sum = await invoke("outplayed_scan", { folder: $("s-op-folder").value || null, archive: $("s-archive").value || null });
    if (state.settings) state.settings.archive_dir = $("s-archive").value.trim() || state.settings.archive_dir;
  } catch (e) { box.textContent = ""; throw e; }
  const n = (x) => x.toLocaleString();
  const total = sum.clips + sum.relocate;
  if (!total) {
    box.textContent = sum.records ? "Nothing left to import: every clip in Outplayed's records is already in the archive." : "No League clips found (and no Outplayed records).";
    return;
  }
  const day = (u) => new Date(u * 1000).toLocaleDateString([], { year: "numeric", month: "short", day: "numeric" });
  const lines = [];
  if (sum.clips) lines.push(`${n(sum.clips)} clips in ${n(sum.games)} games, ${day(sum.first)} – ${day(sum.last)}, ${sum.gigabytes.toFixed(1)} GB` + (sum.drives.length ? ` on ${sum.drives.join(", ")}` : "") + (sum.records ? ", found through Outplayed's records." : "."));
  if (sum.relocate) lines.push(`${n(sum.relocate)} clips imported earlier (${sum.relocate_gigabytes.toFixed(1)} GB) will move there too.`);
  if (sum.missing) lines.push(`${n(sum.missing)} clips in Outplayed's records were not found anywhere (deleted, or on a drive that is not connected; "Also look in" can point at them).`);
  if (sum.skipped) lines.push(`${n(sum.skipped)} files could not be read and will stay.`);
  box.replaceChildren(...lines.map((l) => h("div", {}, l)),
    h("button", { type: "button", class: "primary", onclick: () => outplayedImport({ clips: total }).catch(fail) }, `Move ${n(total)} clips to ${sum.archive}`));
}

async function fillChampions() {
  const btn = $("op-fill"), out = $("op-fill-result");
  if (btn) btn.disabled = true;
  if (out) out.textContent = "Reading your match history from the League client …";
  try {
    const r = await invoke("fill_champions");
    const n = (x, one, many) => `${x.toLocaleString()} ${x === 1 ? one : many}`;
    const parts = [];
    if (r.from_outplayed) parts.push(`Filled in ${n(r.from_outplayed, "match", "matches")} from Outplayed's records (${n(r.moments, "moment", "moments")} added to timelines).`);
    if (r.filled) parts.push(`Filled in ${n(r.filled, "more match", "more matches")} from your League match history.`);
    if (r.remaining) {
      const since = r.oldest ? ` (it goes back to ${new Date(r.oldest * 1000).toLocaleDateString([], { year: "numeric", month: "short", day: "numeric" })})` : "";
      parts.push(r.client
        ? `${n(r.remaining, "match still has", "matches still have")} no champion: Outplayed has no record of them and they are older than your match history${since} or were played on another account.`
        : `${n(r.remaining, "match still has", "matches still have")} no champion. Outplayed has no record of them; open the League client and press Fill in champions to look them up in your match history.`);
    }
    const text = parts.length ? parts.join(" ") : "Every match already has its champion.";
    if (out) out.textContent = text;
    toast(text);
    await loadMatches().catch(() => {});
  } catch (e) {
    if (out) out.textContent = "";
    throw e;
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function detectChampions() {
  const bar = h("div", { class: "progress-fill" });
  const step = h("div", { class: "dim progress-step" }, "Starting …");
  const pct = h("span", { class: "num" }, "");
  const title = h("h3", {}, "Recognising champions", h("span", { class: "r" }, pct));
  const stop = h("button", { onclick: () => { stop.disabled = true; stop.textContent = "Stopping …"; invoke("stop_detect").catch(() => {}); } }, "Stop");
  const footer = h("div", { class: "btns" }, stop);
  modalLocked = true;
  openModal(false, title, h("div", { class: "progress" }, bar), step, footer);
  const show = (p) => {
    const v = p.total ? Math.round(100 * p.done / p.total) : 0;
    bar.style.width = v + "%";
    pct.textContent = p.total > 1 ? v + "%" : "";
    const what = {
      "Getting the ability icons": "Getting the ability icons from Riot (first time only) …",
      "Finding the ability bar": `Finding where your HUD shows the abilities: ${p.done} of ${p.total} frames`,
    }[p.stage] || `Checking matches: ${p.done.toLocaleString()} of ${p.total.toLocaleString()}` +
      (p.game_start ? ` · game of ${new Date(p.game_start * 1000).toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" })}` : "");
    step.textContent = what;
  };
  const unlisten = tauri.event ? await tauri.event.listen("detect-progress", (e) => show(e.payload)).catch(() => null) : null;
  try {
    const r = await invoke("detect_champions");
    title.firstChild.textContent = r.stopped ? "Stopped" : "Done";
    const left = r.needed - r.filled;
    step.textContent = r.needed === 0
      ? "Every imported match already has its champion."
      : `Recognised the champion in ${r.filled.toLocaleString()} of ${r.needed.toLocaleString()} matches.` +
        (r.reason ? ` ${r.reason} Run it again after the game to continue.` : r.stopped ? " Run it again to continue." :
          left ? ` ${left.toLocaleString()} could not be told for sure (for example clips where you were dead or spectating) and were left empty.` : "");
    bar.style.width = "100%";
    pct.textContent = "";
  } catch (e) {
    title.firstChild.textContent = "Could not recognise champions";
    step.textContent = String(e && e.message ? e.message : e);
    step.classList.add("down");
  }
  if (unlisten) unlisten();
  modalLocked = false;
  footer.replaceChildren(h("button", { class: "primary", onclick: closeModal }, "OK"));
  await loadMatches().catch(() => {});
}

async function outplayedImport(sum) {
  const bar = h("div", { class: "progress-fill" });
  const step = h("div", { class: "dim progress-step" }, "Starting …");
  const pct = h("span", { class: "num" }, "0%");
  const title = h("h3", {}, "Importing from Outplayed", h("span", { class: "r" }, pct));
  const footer = h("div", { class: "btns" });
  modalLocked = true;
  openModal(false, title, h("div", { class: "progress" }, bar), step, footer);
  const show = (p) => {
    const v = p.total ? Math.round(100 * p.done / p.total) : 100;
    bar.style.width = v + "%";
    pct.textContent = v + "%";
    step.textContent = `${p.done.toLocaleString()} of ${p.total.toLocaleString()} clips` + (p.game_start ? ` · game of ${new Date(p.game_start * 1000).toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" })}` : "");
  };
  const unlisten = tauri.event ? await tauri.event.listen("import-progress", (e) => show(e.payload)).catch(() => null) : null;
  try {
    const r = await invoke("outplayed_import");
    show({ done: sum.clips, total: sum.clips, game_start: 0 });
    title.firstChild.textContent = "Import finished";
    step.textContent = `Done: ${r.clips.toLocaleString()} clips imported into ${r.matches.toLocaleString()} new matches, and everything is in the archive folder.` +
      (r.failed.length ? ` Some could not be moved and were left where they were (see riftclip.log).` : "");
  } catch (e) {
    title.firstChild.textContent = "Import stopped";
    step.textContent = String(e && e.message ? e.message : e) + " Run it again to continue; finished clips are not moved twice.";
    step.classList.add("down");
  }
  if (unlisten) unlisten();
  modalLocked = false;
  footer.replaceChildren(h("button", { class: "primary", onclick: closeModal }, "OK"));
  $("op-summary").textContent = "";
  await loadMatches().catch(() => {});
  if (state.allClips) await loadClips().catch(() => {});
  // Fill in champions straight away if the League client is open.
  fillChampions().catch(() => { const out = $("op-fill-result"); if (out) out.textContent = "Open the League client and press Fill in champions to add the champion to each imported match."; });
}

// ================================================================ updates

/** Settings > Updates: look for a newer release now. */
async function checkUpdates() {
  const box = $("upd-result");
  box.textContent = "Checking …";
  try {
    const v = await invoke("check_updates");
    if (!v) { box.textContent = `Up to date (checked ${new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}).`; return; }
    box.replaceChildren(h("span", {}, `Version ${v} is available. `),
      h("button", { type: "button", class: "primary", onclick: () => $("update-btn").click() }, "Install"));
    if (state.status) { state.status.update = v; renderStatus(); }
  } catch (e) { box.replaceChildren(h("span", { class: "down" }, String(e && e.message ? e.message : e))); }
}

// ================================================================ start

window.addEventListener("focus", () => {
  if (state.tab === "matches") loadMatches().catch(fail);
  if (state.tab === "clips") loadClips().catch(fail);
});

(async () => {
  try {
    const settings = await invoke("get_settings");
    state.settings = state.settings || settings;
    applyHeadingFont(settings.heading_font);
    applyTheme(settings.theme);
    state.padBefore = settings.auto_clips.pad_before;
    state.padAfter = settings.auto_clips.pad_after;
  } catch (_) { /* defaults are fine */ }
  await pollStatus();
  await loadMatches().catch(fail);
  await pollChampSelect();
  showWhatsNew().catch(() => {}).finally(() => {
    // After the What's new window is closed.
    const wait = setInterval(() => { if (!$("modal") || $("modal").hidden) { clearInterval(wait); offerRemoveHighlightCopies(); } }, 1000);
  });
  // Opened for champ select, or switched to it while open.
  try {
    const tab = await invoke("take_start_tab");
    if (tab) showTab(tab);
  } catch (_) { /* fine */ }
  if (tauri.event) tauri.event.listen("show-tab", (e) => showTab(e.payload)).catch(() => {});
})();

// ================================================================ postgame review
// Ported from the Home look: gold actually earned (from the League client's
// timeline), the end-of-game numbers, objectives and bans, and the build path.

const gameData = { v: null, items: new Map(), spells: new Map(), runes: new Map() };
const DD = "https://ddragon.leagueoflegends.com";
async function loadGameData() {
  try {
    const v = (await (await fetch(`${DD}/api/versions.json`)).json())[0];
    let d = null;
    try { const c = JSON.parse(localStorage.getItem("riftclip.gamedata") || "null"); if (c && c.v === v) d = c; } catch (_) { /* none */ }
    if (!d) {
      const base = `${DD}/cdn/${v}/data/en_US`;
      const [items, spells, runes] = await Promise.all(["item.json", "summoner.json", "runesReforged.json"].map((f) => fetch(`${base}/${f}`).then((r) => r.json())));
      d = {
        v,
        items: Object.entries(items.data).map(([id, it]) => [Number(id), it.name]),
        spells: Object.values(spells.data).map((sp) => [Number(sp.key), sp.id, sp.name]),
        runes: runes.flatMap((st) => [[st.id, st.icon, st.name], ...st.slots.flatMap((sl) => sl.runes.map((r) => [r.id, r.icon, r.name]))]),
      };
      try { localStorage.setItem("riftclip.gamedata", JSON.stringify(d)); } catch (_) { /* full */ }
    }
    gameData.v = v;
    for (const [id, name] of d.items) gameData.items.set(id, name);
    for (const [id, key, name] of d.spells) gameData.spells.set(id, { key, name });
    for (const [id, icon, name] of d.runes) gameData.runes.set(id, { icon, name });
    for (const el of document.querySelectorAll("span.gi[data-id]")) paintGI(el);
    for (const el of document.querySelectorAll("[data-gname]")) el.textContent = giName(el.dataset.k, Number(el.dataset.gname)) || el.textContent;
  } catch (_) { /* offline: empty squares */ }
}
function giName(kind, id) {
  if (kind === "item") return gameData.items.get(id) || "";
  if (kind === "spell") return (gameData.spells.get(id) || {}).name || "";
  return (gameData.runes.get(id) || {}).name || "";
}
function paintGI(el) {
  const id = Number(el.dataset.id), kind = el.dataset.k, v = gameData.v;
  if (!id || !v) return;
  let url = null;
  if (kind === "item") url = `${DD}/cdn/${v}/img/item/${id}.png`;
  else if (kind === "spell") { const sp = gameData.spells.get(id); if (sp) url = `${DD}/cdn/${v}/img/spell/${sp.key}.png`; }
  else { const r = gameData.runes.get(id); if (r) url = `${DD}/cdn/img/${r.icon}`; }
  if (url) el.style.backgroundImage = `url("${url}")`;
  const name = giName(kind, id);
  if (name) { el.title = name; el.setAttribute("aria-label", name); el.setAttribute("role", "img"); }
}
/** An item, summoner spell or rune; an empty square for an empty slot. */
function gi(kind, id, cls) {
  const el = h("span", { class: `gi ${kind}${cls ? " " + cls : ""}${id ? "" : " gi-empty"}`, "data-k": kind, "data-id": String(id || 0) });
  paintGI(el);
  return el;
}

const GOLD_VIEWS = [["team", "Team gold"], ["gold", "Lane gold"], ["xp", "Lane XP"], ["cs", "Lane CS"]];
let goldView = loadPref("goldView", "team");
/** Play from a moment of the review. */
function watchReview(t, lead = 0) { hideTip(); goTo(t, lead); }

/** What happened between two game times, in a few words: kills by side,
 *  my deaths and objectives. */
function swingCauses(t0, t1) {
  const evs = state.details.events.filter((e) => Number.isFinite(e.game_time) && e.game_time > t0 && e.game_time <= t1);
  const out = [];
  const kills = (who) => evs.filter((e) => e.type === "champion_kill" && who.includes(e.involvement)).length;
  const mine = kills(["killer"]), died = kills(["victim"]), ours = kills(["killer", "assist", "team"]), theirs = kills(["victim", "enemy"]);
  if (mine) out.push(mine === 1 ? "you got a kill" : `you got ${mine} kills`);
  if (died) out.push("you died");
  if (ours - mine > 0) out.push(`${ours - mine} more kill${ours - mine === 1 ? "" : "s"} for your team`);
  if (theirs - died > 0) out.push(`${theirs - died} kill${theirs - died === 1 ? "" : "s"} for them`);
  const names = { dragon: "dragon", baron: "Baron", herald: "Herald", voidgrubs: "grubs", atakhan: "Atakhan", turret: "tower", inhibitor: "inhibitor" };
  for (const e of evs.filter((x) => names[x.type])) out.push(`${names[e.type]} ${e.involvement === "enemy" ? "for them" : "for you"}`);
  return out.length ? out.slice(0, 4).join(", ") : "no fights: farm, plates or passive gold";
}

/** Gold actually earned (and XP and CS) over the game, from the League
 *  client's timeline: the team's lead, or mine over my lane opponent. */
function earnedGoldChart(gl) {
  const lane = !!gl.opponent;
  if (!lane || !GOLD_VIEWS.some(([k]) => k === goldView)) goldView = "team";
  const view = lane ? goldView : "team";
  const pts = gl.points.filter((p) => p[view] !== undefined && p[view] !== null);
  const val = (p) => p[view];
  const unit = { team: "gold", gold: "gold", xp: "XP", cs: "CS" }[view];
  const fmt = (n) => (view === "cs" ? signed(n) : signedShort(n));
  const rec = (t) => Footage.recordingTime(state.details.events, t);
  const W = 400, H = 112;
  const len = Math.max(pts.at(-1).t, 1);
  const lo = Math.min(0, ...pts.map(val)), hi = Math.max(0, ...pts.map(val));
  const pad = (hi - lo) * 0.12 || (view === "cs" ? 5 : 500);
  const Y = (v) => H - ((v - (lo - pad)) / ((hi + pad) - (lo - pad))) * H;
  const X = (t) => (t / len) * W;
  const zero = Y(0);
  const line = pts.map((p) => `${X(p.t).toFixed(1)},${Y(val(p)).toFixed(1)}`).join(" ");
  const area = `${X(pts[0].t).toFixed(1)},${zero.toFixed(1)} ${line} ${X(pts.at(-1).t).toFixed(1)},${zero.toFixed(1)}`;
  const box = h("div", { class: "chartbox", title: "Select a point to watch" });
  box.innerHTML = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" class="chart">
    <defs><clipPath id="eab"><rect x="0" y="0" width="${W}" height="${zero}"/></clipPath><clipPath id="ebe"><rect x="0" y="${zero}" width="${W}" height="${H}"/></clipPath>
    <linearGradient id="egp" x1="0" y1="0" x2="0" y2="1"><stop offset="0" style="stop-color:var(--up)" stop-opacity=".45"/><stop offset="1" style="stop-color:var(--up)" stop-opacity="0"/></linearGradient>
    <linearGradient id="egn" x1="0" y1="1" x2="0" y2="0"><stop offset="0" style="stop-color:var(--down)" stop-opacity=".45"/><stop offset="1" style="stop-color:var(--down)" stop-opacity="0"/></linearGradient></defs>
    <line x1="0" x2="${W}" y1="${zero}" y2="${zero}" style="stroke:var(--line2)" vector-effect="non-scaling-stroke"/>
    <polygon points="${area}" fill="url(#egp)" clip-path="url(#eab)"/><polygon points="${area}" fill="url(#egn)" clip-path="url(#ebe)"/>
    <polyline points="${line}" fill="none" style="stroke:var(--up)" stroke-width="2" clip-path="url(#eab)" vector-effect="non-scaling-stroke"/>
    <polyline points="${line}" fill="none" style="stroke:var(--down)" stroke-width="2" clip-path="url(#ebe)" vector-effect="non-scaling-stroke"/></svg>`;
  // My kills and deaths, and objectives, along the bottom.
  const marks = h("div", { class: "eg-marks" });
  for (const e of state.details.events) {
    if (!Number.isFinite(e.game_time) || e.game_time > len) continue;
    const kind = e.type === "champion_kill" ? { killer: "kill", victim: "death" }[e.involvement] : OBJECTIVES.includes(e.type) && e.type !== "turret" ? (e.involvement === "enemy" ? "obj-theirs" : "obj-ours") : null;
    if (!kind) continue;
    const m = h("i", { class: "eg-mark " + kind, title: `${clock(rec(e.game_time))} · ${e.detail}` });
    m.style.left = (100 * e.game_time / len) + "%";
    marks.append(m);
  }
  const at = (t) => pts.reduce((best, p) => (Math.abs(p.t - t) < Math.abs(best.t - t) ? p : best), pts[0]);
  box.addEventListener("click", (e) => {
    const r = box.getBoundingClientRect();
    watchReview(rec(clamp((e.clientX - r.left) / r.width, 0, 1) * len));
  });
  box.addEventListener("mousemove", (e) => {
    const r = box.getBoundingClientRect();
    const p = at(clamp((e.clientX - r.left) / r.width, 0, 1) * len);
    const laneText = p.gold !== undefined ? `\nvs ${gl.opponent}: ${signed(p.gold)} gold · ${signed(p.xp)} XP · ${signed(p.cs)} CS` : "";
    showTip(`${clock(rec(p.t))} · team ${signed(p.team)} gold${laneText}`, e.clientX, r.top);
  });
  box.addEventListener("mouseleave", hideTip);

  // The biggest one-minute gain and drop, with what happened in that minute.
  const steps = pts.slice(1).map((p, i) => ({ t0: pts[i].t, t1: p.t, delta: val(p) - val(pts[i]) }));
  const best = steps.reduce((a, b) => (b.delta > (a?.delta ?? 0) ? b : a), null);
  const worst = steps.reduce((a, b) => (b.delta < (a?.delta ?? 0) ? b : a), null);
  const swing = (sw, label) => sw && h("button", { class: "swing eg-swing", type: "button", title: "Watch this minute",
    onclick: () => watchReview(rec(sw.t0)) },
    h("span", {}, label, h("small", { class: "num" }, `${clock(rec(sw.t0))} – ${clock(rec(sw.t1))} · ${swingCauses(sw.t0, sw.t1)}`)),
    h("b", { class: "num " + sideClass(sw.delta) }, fmt(sw.delta) + " " + unit), icon("play"));

  // Where the lead last changed hands, when it ended clearly one way.
  const end = val(pts.at(-1));
  let turned = null;
  if (Math.abs(end) >= (view === "cs" ? 10 : view === "xp" ? 500 : 1000)) {
    for (let i = pts.length - 1; i > 0; i--) if (Math.sign(val(pts[i - 1])) !== Math.sign(end) && val(pts[i - 1]) !== 0) { turned = pts[i]; break; }
  }
  const lead = (min) => { const p = gl.points.find((x) => x.t >= min * 60); return p && p.gold !== undefined ? p : null; };
  const atMin = [10, 15].map((min) => [min, lead(min)]).filter(([, p]) => p);

  const tabs = lane ? h("div", { class: "seg eg-views" }, ...GOLD_VIEWS.map(([k, label]) => h("button", { type: "button", class: k === view ? "active" : "",
    onclick: () => { goldView = k; savePref("goldView", k); const old = box.closest(".review-gold"); old.replaceWith(earnedGoldChart(gl)); } }, label))) : null;
  return h("section", { class: "card review-gold earned" },
    h("h3", {}, view === "team" ? "Team gold lead" : `${GOLD_VIEWS.find(([k]) => k === view)[1]} vs ${gl.opponent}`,
      h("span", { class: "r num " + sideClass(end) }, "End " + fmt(end) + " " + unit)),
    tabs, box, marks,
    h("div", { class: "axis num" }, h("span", {}, clock(rec(0))), h("span", {}, clock(rec(len / 3))), h("span", {}, clock(rec(len * 2 / 3))), h("span", {}, clock(rec(len)))),
    turned ? h("p", { class: "eg-turn" }, `The ${view === "team" ? "game" : "lane"} turned ${end > 0 ? "your way" : "against you"} for good at `, h("b", { class: "num" }, clock(rec(turned.t))), ".") : null,
    h("div", { class: "swing-options" }, swing(best, "Biggest gain"), swing(worst, "Biggest drop")),
    lane && atMin.length ? h("div", { class: "eg-at" }, ...atMin.map(([min, p]) => h("span", {}, h("b", {}, `At ${min} min`),
      h("span", { class: "num " + sideClass(p.gold) }, signed(p.gold) + " gold"), h("span", { class: "num " + sideClass(p.xp) }, signed(p.xp) + " XP"), h("span", { class: "num " + sideClass(p.cs) }, signed(p.cs) + " CS")))) : null,
    h("small", {}, "Gold earned (kills, CS, plates, objectives, passive income) from the League client's timeline, a point a minute. Recording time."));
}

/** The game's end-of-game numbers for me, against my lane opponent: damage
 *  by kind and to objectives, what I survived, vision, economy. */
function gameNumbersCard() {
  const d = state.details;
  const me = d.players.find((p) => p.is_me);
  if (!me || !me.build || !(me.build.stats_v >= 2)) return null;
  const opp = d.players.find((p) => p.team !== me.team && me.position && p.position === me.position && p.build);
  const b = me.build, o = opp ? opp.build : null;
  const mins = Math.max(1, (d.match.duration || 0) / 60);
  const n = (v) => (v || 0).toLocaleString("en-US");
  const row = (label, mine, theirs, better = "high", fmt = n) => {
    const cmp = theirs === undefined || theirs === null || mine === theirs ? "" : (mine > theirs) === (better === "high") ? "up" : "down";
    return h("div", { class: "gn-row" }, h("span", {}, label), h("b", { class: "num " + cmp }, fmt(mine)), o ? h("span", { class: "num dim" }, fmt(theirs)) : null);
  };
  const split = b.damage ? h("div", { class: "gn-split", title: `Physical ${n(b.physical)} · Magic ${n(b.magic)} · True ${n(b.true_damage)}` },
    ...[["phys", b.physical], ["magic", b.magic], ["true", b.true_damage]].map(([k, v]) => { const i = h("i", { class: k }); i.style.width = (100 * (v || 0) / b.damage) + "%"; return i; })) : null;
  const group = (title, ...rows) => h("div", { class: "gn-group" }, h("h4", {}, title), ...rows);
  return h("section", { class: "card game-numbers" },
    h("h3", {}, "Your game in numbers", h("span", { class: "r dim" }, o ? `You · ${opp.champion}` : "")),
    h("div", { class: "gn-grid" },
      group("Damage",
        row("To champions", b.damage, o?.damage), split,
        h("div", { class: "gn-legend dim" }, h("span", {}, h("i", { class: "phys" }), "Physical"), h("span", {}, h("i", { class: "magic" }), "Magic"), h("span", {}, h("i", { class: "true" }), "True")),
        row("Per minute", Math.round(b.damage / mins), o ? Math.round(o.damage / mins) : null),
        row("To objectives", b.objectives, o?.objectives),
        row("To towers", b.towers, o?.towers),
        row("Largest crit", b.largest_crit, o?.largest_crit)),
      group("Surviving",
        row("Damage taken", b.taken, o?.taken, "low"),
        row("Damage blocked", b.mitigated, o?.mitigated),
        row("Healing", b.healing, o?.healing),
        row("Shields on allies", b.shielding, o?.shielding),
        row("Crowd control (s)", b.cc, o?.cc)),
      group("Vision",
        row("Vision score", b.vision, o?.vision),
        row("Wards placed", b.wards, o?.wards),
        row("Wards killed", b.wards_killed, o?.wards_killed),
        row("Control wards bought", b.control_wards, o?.control_wards)),
      group("Economy",
        row("Gold earned", b.gold, o?.gold),
        row("Gold per minute", Math.round(b.gold / mins), o ? Math.round(o.gold / mins) : null),
        row("Gold unspent", b.gold - b.gold_spent, o ? o.gold - o.gold_spent : null, "low"),
        row("Jungle monsters", b.jungle_cs, o?.jungle_cs),
        row("Taken from their jungle", b.enemy_jungle_cs, o?.enemy_jungle_cs),
        row("Largest killing spree", b.largest_spree, o?.largest_spree))));
}

/** Both teams' objectives, firsts and bans, from the game's record. */
function objectivesCard() {
  const d = state.details;
  const teams = d.teams || [];
  if (teams.length !== 2) return null;
  const me = d.players.find((p) => p.is_me);
  const ordered = me ? [...teams].sort((x, y) => (y.team === me.team) - (x.team === me.team)) : teams;
  wantIcons(teams.flatMap((t) => t.ban_names || []));
  const firsts = (t) => [t.first_blood && "First blood", t.first_tower && "First tower", t.first_dragon && "First dragon", t.first_baron && "First Baron"].filter(Boolean);
  const stat = (v, label) => h("span", { class: "ob-stat" }, h("b", { class: "num" }, String(v || 0)), label);
  return h("section", { class: "card objectives-card" },
    h("h3", {}, "Objectives and bans"),
    ...ordered.map((t, i) => h("div", { class: "ob-team" },
      h("div", { class: "ob-name" }, h("b", {}, me ? (i === 0 ? "Your team" : "Enemy team") : t.team === "ORDER" ? "Blue team" : "Red team"),
        h("span", { class: t.win ? "up" : "down" }, t.win ? "Victory" : "Defeat")),
      h("div", { class: "ob-stats" }, stat(t.towers, "towers"), stat(t.dragons, "dragons"), stat(t.barons, "Barons"), stat(t.heralds, "Heralds"), stat(t.inhibitors, "inhibitors")),
      h("div", { class: "ob-firsts" }, ...firsts(t).map((f) => h("span", { class: "pill" }, f))),
      h("div", { class: "ob-bans" }, h("span", { class: "dim" }, "Bans"),
        ...(t.ban_names && t.ban_names.length ? t.ban_names.map((c) => champIcon(c, "ban")) : [h("span", { class: "dim" }, "none")])))));
}

/** My build path: items grouped into trips to the shop, in order, and the
 *  order I levelled my skills, with when. */
function buildPathCard() {
  const bp = state.buildPath;
  if (!bp || (!bp.items.length && !bp.skills.length)) return null;
  const rec = (t) => Footage.recordingTime(state.details.events, t);
  // Purchases less than 45 s apart are one trip to the shop.
  const trips = [];
  for (const b of bp.items) {
    const last = trips[trips.length - 1];
    if (last && b.t - last.end <= 45) { last.items.push(b.item); last.end = b.t; } else trips.push({ t: b.t, end: b.t, items: [b.item] });
  }
  const tripsEl = trips.length ? h("div", { class: "bp-trips" }, ...trips.map((tr, i) => h("div", { class: "bp-trip" },
    h("span", { class: "num dim", title: "Recording time" }, i === 0 && tr.t < 60 ? "Start" : clock(rec(tr.t))),
    h("div", { class: "bp-items" }, ...tr.items.map((id) => gi("item", id)))))) : null;

  // Skill order: a column per skill point; which ability got it.
  const keys = ["Q", "W", "E", "R"];
  const pts = bp.skills.slice(0, 18);
  const maxAt = [1, 2, 3].map((slot) => {
    let n = 0;
    for (const [i, s] of pts.entries()) if (s.slot === slot && ++n === 5) return [slot, i];
    return [slot, Infinity];
  }).sort((a, b) => a[1] - b[1]);
  const order = maxAt.filter(([, i]) => Number.isFinite(i)).map(([slot]) => keys[slot - 1]);
  const grid = pts.length ? h("div", { class: "bp-skills", style: `--n:${pts.length}` },
    ...keys.flatMap((k, r) => [h("b", { class: "bp-key" }, k),
      ...pts.map((s, c) => h("span", { class: "bp-cell" + (s.slot === r + 1 ? " on" : ""), title: s.slot === r + 1 ? `${k} at level ${c + 1} · ${clock(rec(s.t))}` : "" }, s.slot === r + 1 ? String(c + 1) : ""))])) : null;
  return h("section", { class: "card build-path" },
    h("h3", {}, "Build path", h("span", { class: "r dim" }, bp.source === "timeline" ? "From the game's timeline" : "Logged during the game")),
    tripsEl ? h("div", {}, h("h4", {}, "Items, in order bought"), tripsEl) : null,
    grid ? h("div", {}, h("h4", {}, "Skill order", order.length ? h("span", { class: "dim" }, " · maxed " + order.join(" › ")) : null), grid) : null);
}
loadGameData();

// ================================================================ ranked LP, Practice Tool
const isPractice = (m) => m.game_mode === "PRACTICETOOL" || /practice/i.test(m.queue || "");
/** Matches to list: Practice Tool games left out when that's set. */
function keepShown(list) {
  return state.settings?.ignore_practice_tool ? list.filter((m) => !isPractice(m)) : list;
}
/** "+21 LP" for a ranked game whose change was recorded (says so on a
 *  promotion or demotion). */
function lpStat(c) {
  if (!c || c.delta === undefined || c.delta === null) return null;
  const name = (r) => [r.tier ? r.tier[0] + r.tier.slice(1).toLowerCase() : "", r.division].filter(Boolean).join(" ");
  const moved = name(c.before) !== name(c.after);
  const text = `${c.delta > 0 ? "+" : c.delta < 0 ? "−" : "±"}${Math.abs(c.delta)}`;
  const stat = (value, label, cls) => h("div", {}, h("span", { class: "v num " + (cls || "") }, value), h("small", {}, label));
  const el = stat(text, moved ? (c.delta > 0 ? `LP · up to ${name(c.after)}` : `LP · down to ${name(c.after)}`) : "LP", c.delta > 0 ? "up" : c.delta < 0 ? "down" : "");
  el.title = `${name(c.before)} ${c.before.lp} LP → ${name(c.after)} ${c.after.lp} LP`;
  return el;
}

// ================================================================ scoreboard
// Ported from the Home look: every player's end-of-game numbers, as a table
// or as lobby charts (damage dealt and taken against gold).
const shortNum = (n) => (n >= 1000 ? (n / 1000).toFixed(n >= 10000 ? 0 : 1) + "k" : String(n || 0));
let scoreView = loadPref("scoreView", "charts");
let scatterView = loadPref("scatterView", "taken");

/** Least squares for z = c0 + c1 x + c2 y over [x, y, z] rows; a flat
 *  plane at the mean when there aren't enough distinct points. */
function fitPlane(rows) {
  const n = rows.length;
  const meanZ = n ? rows.reduce((a, r) => a + r[2], 0) / n : 0;
  if (n < 4) return [meanZ, 0, 0];
  // Normal equations (3 x 3), solved by elimination.
  const A = [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]];
  for (const [x, y, z] of rows) {
    const v = [1, x, y];
    for (let i = 0; i < 3; i++) { for (let j = 0; j < 3; j++) A[i][j] += v[i] * v[j]; A[i][3] += v[i] * z; }
  }
  for (let c = 0; c < 3; c++) {
    let best = c;
    for (let r = c + 1; r < 3; r++) if (Math.abs(A[r][c]) > Math.abs(A[best][c])) best = r;
    if (Math.abs(A[best][c]) < 1e-9 * (Math.abs(A[0][0]) + 1)) return [meanZ, 0, 0];
    [A[c], A[best]] = [A[best], A[c]];
    for (let r = 0; r < 3; r++) {
      if (r === c) continue;
      const f = A[r][c] / A[c][c];
      for (let k = c; k < 4; k++) A[r][k] -= f * A[c][k];
    }
  }
  const out = [A[0][3] / A[0][0], A[1][3] / A[1][1], A[2][3] / A[2][2]];
  return out.every(Number.isFinite) ? out : [meanZ, 0, 0];
}

/** A polygon cut to -1 <= y <= 1 (points [x, y, z]). */
function clipY(poly) {
  const cut = (pts, inside, at) => {
    const out = [];
    pts.forEach((p, i) => {
      const q = pts[(i + 1) % pts.length];
      if (inside(p)) out.push(p);
      if (inside(p) !== inside(q)) { const t = (at - p[1]) / (q[1] - p[1]); out.push([p[0] + t * (q[0] - p[0]), at, p[2] + t * (q[2] - p[2])]); }
    });
    return out;
  };
  return cut(cut(poly, (p) => p[1] <= 1, 1), (p) => p[1] >= -1, -1);
}

/** A segment cut to -1 <= y <= 1, or null when it's all outside. */
function clipYSeg(a, b) {
  let t0 = 0, t1 = 1;
  const dy = b[1] - a[1];
  for (const [lim, sign] of [[1, 1], [-1, -1]]) {
    // Keep sign * y <= sign * lim.
    const da = sign * (a[1] - lim), dd = sign * dy;
    if (Math.abs(dd) < 1e-12) { if (da > 0) return null; continue; }
    const t = -da / dd;
    if (dd > 0) t1 = Math.min(t1, t); else t0 = Math.max(t0, t);
  }
  if (t0 >= t1) return null;
  const at = (t) => a.map((v, i) => v + t * (b[i] - v));
  return [at(t0), at(t1)];
}

/** An experimental 3D scatter: damage dealt (x), gold (up), damage taken
 *  (depth), one portrait per player, and the lobby's fitted plane of the
 *  gold that damage dealt and taken go with. Drawn by hand (no library): the box,
 *  floor grid and drop lines in SVG, portraits as positioned elements;
 *  dragging turns it, the wheel zooms, a double-click resets. */
function scatter3d(pts, o) {
  // x, y (up), z.
  const AX = [
    { key: "dealt", name: "Damage dealt", max: o.axis(Math.max(1, ...pts.map((q) => q.dealt))) },
    { key: "gold", name: "Gold", max: o.axis(Math.max(1, ...pts.map((q) => q.gold))) },
    { key: "taken", name: o.takenName, max: o.axis(Math.max(1, ...pts.map((q) => q.taken))) },
  ];
  // Data to the cube [-1, 1]^3.
  const norm = (q) => AX.map((a) => (2 * q[a.key]) / a.max - 1);
  // The plane: gold = c0 + c1 dealt + c2 taken, fitted to the lobby (least
  // squares); flat at the average when the numbers can't settle it.
  const fit = fitPlane(pts.map((q) => [q.dealt, q.taken, q.gold]));
  const expected = (dealt, taken) => fit[0] + fit[1] * dealt + fit[2] * taken;
  const START = { yaw: -0.6, pitch: 0.42, zoom: 1 };
  const view = { ...START };
  const svgNS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(svgNS, "svg");
  svg.setAttribute("class", "s3-svg");
  const dotsLayer = h("div", { class: "s3-dots" });
  const box = h("div", { class: "s3", tabIndex: 0, role: "img", "aria-label": "3D chart of each player's gold (up) against damage dealt and taken, with the lobby's fitted plane. Drag or use the arrow keys to turn it." }, svg, dotsLayer);
  // A bigger view: the chart over the whole window until closed.
  const expandBtn = h("button", { type: "button", class: "ghost s3-expand", title: "Bigger view (Esc closes it)" }, "Expand");
  const backdrop = h("div", { class: "s3-backdrop", hidden: true });
  const setFull = (on) => {
    box.classList.toggle("s3-full", on);
    backdrop.hidden = !on;
    expandBtn.textContent = on ? "Close" : "Expand";
    hideTip();
    if (on) { document.body.append(backdrop); box.focus(); } else backdrop.remove();
    draw();
  };
  expandBtn.addEventListener("pointerdown", (e) => e.stopPropagation());
  expandBtn.addEventListener("click", (e) => { e.stopPropagation(); setFull(!box.classList.contains("s3-full")); });
  backdrop.addEventListener("click", () => setFull(false));
  box.append(expandBtn);
  const dots = pts.map((q) => {
    const el = h("span", { class: "s3-dot " + (q.us ? "us" : "them") + (q.p.is_me ? " me" : "") }, champIcon(q.p.champion));
    const off = Math.round(q.gold - expected(q.dealt, q.taken));
    o.tipOn(el, `${o.who(q.p)}\n${q.gold.toLocaleString()} gold · ${q.dealt.toLocaleString()} dealt · ${q.taken.toLocaleString()} taken\n`
      + (Math.abs(off) < 100 ? "About on the plane" : off > 0 ? `${off.toLocaleString()} gold above the plane: less fighting for the gold` : `${(-off).toLocaleString()} gold below the plane: more fighting for the gold`));
    dotsLayer.append(el);
    return { q, el, v: norm(q) };
  });
  const project = ([x, y, z], W, H) => {
    const cy = Math.cos(view.yaw), sy = Math.sin(view.yaw), cp = Math.cos(view.pitch), sp = Math.sin(view.pitch);
    const x1 = x * cy - z * sy, z1 = x * sy + z * cy;
    // Tilted so the camera looks down on the floor.
    const y2 = y * cp + z1 * sp, z2 = -y * sp + z1 * cp;
    const f = 6, k = f / (f + z2); // perspective
    const r = Math.min(W * 0.22, H * 0.27) * view.zoom;
    return { x: W / 2 + x1 * k * r, y: H * 0.46 - y2 * k * r, z: z2, k };
  };
  const el = (tag, attrs) => { const n = document.createElementNS(svgNS, tag); for (const [a, v] of Object.entries(attrs)) n.setAttribute(a, v); return n; };
  const draw = () => {
    const W = box.clientWidth || 600, H = box.clientHeight || 340;
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    const P = (v) => project(v, W, H);
    const parts = [];
    const line = (a, b, cls) => { const p = P(a), q = P(b); parts.push(el("line", { x1: p.x, y1: p.y, x2: q.x, y2: q.y, class: cls })); };
    const text = (v, str, cls, dx = 0, dy = 0) => { const p = P(v); const t = el("text", { x: p.x + dx, y: p.y + dy, class: cls }); t.textContent = str; parts.push(t); };
    // Floor grid (y = -1) and the back walls' ticks.
    for (const t of o.ticks(AX[0].max)) { const x = (2 * t) / AX[0].max - 1; line([x, -1, -1], [x, -1, 1], "s3-grid"); }
    for (const t of o.ticks(AX[2].max)) { const z = (2 * t) / AX[2].max - 1; line([-1, -1, z], [1, -1, z], "s3-grid"); }
    for (const t of o.ticks(AX[1].max)) { const y = (2 * t) / AX[1].max - 1; line([-1, y, -1], [-1, y, 1], "s3-grid faint"); line([-1, y, -1], [1, y, -1], "s3-grid faint"); }
    // Box edges.
    const c = [-1, 1];
    for (const a of c) for (const b of c) { line([-1, a, b], [1, a, b], "s3-edge"); line([a, -1, b], [a, 1, b], "s3-edge"); line([a, b, -1], [a, b, 1], "s3-edge"); }
    // Tick labels on the edges facing the viewer (they change as it turns),
    // just outside the box, and the axis names beyond them.
    const zf = P([0, -1, 1]).z < P([0, -1, -1]).z ? 1 : -1; // front edge for damage dealt
    const xf = P([1, -1, 0]).z < P([-1, -1, 0]).z ? 1 : -1; // front edge for damage taken
    for (const t of o.ticks(AX[0].max)) if (t) text([(2 * t) / AX[0].max - 1, -1, zf * 1.16], shortNum(t), "s3-tick");
    for (const t of o.ticks(AX[2].max)) if (t) text([xf * 1.16, -1, (2 * t) / AX[2].max - 1], shortNum(t), "s3-tick");
    text([0, -1, zf * 1.6], AX[0].name, "s3-axis");
    text([xf * 1.6, -1, 0], AX[2].name, "s3-axis");
    // The vertical axis on the leftmost upright edge.
    const [vx, vz] = [[-1, -1], [-1, 1], [1, -1], [1, 1]].reduce((a, c) => (P([c[0], 0, c[1]]).x < P([a[0], 0, a[1]]).x ? c : a));
    for (const t of o.ticks(AX[1].max)) if (t) text([vx, (2 * t) / AX[1].max - 1, vz], shortNum(t), "s3-tick", -18);
    text([vx, 1.2, vz], AX[1].name, "s3-axis");
    // The plane, cut to the box, with a few lines across it.
    const planeY = (x, z) => (2 * expected(((x + 1) / 2) * AX[0].max, ((z + 1) / 2) * AX[2].max)) / AX[1].max - 1;
    const poly = clipY([[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, z]) => [x, planeY(x, z), z]));
    if (poly.length >= 3) {
      parts.push(el("polygon", { points: poly.map((v) => { const p = P(v); return `${p.x},${p.y}`; }).join(" "), class: "s3-plane" }));
      for (const f of [-0.5, 0, 0.5]) {
        for (const seg of [clipYSeg([f, planeY(f, -1), -1], [f, planeY(f, 1), 1]), clipYSeg([-1, planeY(-1, f), f], [1, planeY(1, f), f])]) if (seg) line(seg[0], seg[1], "s3-plane-line");
      }
    }
    // Drop lines and floor marks.
    for (const d of dots) {
      const [x, y, z] = d.v;
      line([x, y, z], [x, -1, z], "s3-drop " + (d.q.us ? "us" : "them"));
      const f = P([x, -1, z]);
      parts.push(el("circle", { cx: f.x, cy: f.y, r: 3, class: "s3-foot " + (d.q.us ? "us" : "them") }));
    }
    svg.replaceChildren(...parts);
    // Portraits: nearer is bigger and on top.
    for (const d of dots) {
      const p = P(d.v);
      // Portraits grow with the view (bigger when expanded).
      const scale = Math.max(0.9, Math.min(1.7, Math.min(W * 0.22, H * 0.27) / 120));
      const size = Math.round((d.q.p.is_me ? 34 : 28) * p.k * scale);
      d.el.style.cssText = `left:${p.x}px; top:${p.y}px; width:${size}px; height:${size}px; z-index:${Math.round(1000 - p.z * 100)}`;
      // Seen through the plane when under it (the camera is above it).
      d.el.classList.toggle("s3-under", view.pitch > 0.05 && d.v[1] < planeY(d.v[0], d.v[2]));
    }
  };
  // Turning: drag, arrow keys; a slow drift until the first touch.
  let drift = true, frame = 0, dragging = null;
  const clampPitch = () => { view.pitch = Math.max(-0.2, Math.min(1.45, view.pitch)); };
  const tick = () => {
    if (!box.isConnected && frame > 1) return; // left the page
    frame++;
    if (drift) view.yaw += 0.0025;
    draw();
    if (drift || frame < 3) requestAnimationFrame(tick);
  };
  const stopDrift = () => { drift = false; };
  box.addEventListener("pointerdown", (e) => { stopDrift(); dragging = { x: e.clientX, y: e.clientY }; box.setPointerCapture(e.pointerId); box.classList.add("grabbing"); hideTip(); });
  box.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    view.yaw += (e.clientX - dragging.x) * 0.008;
    view.pitch += (e.clientY - dragging.y) * 0.008;
    clampPitch();
    dragging = { x: e.clientX, y: e.clientY };
    draw();
  });
  const endDrag = () => { dragging = null; box.classList.remove("grabbing"); };
  box.addEventListener("pointerup", endDrag);
  box.addEventListener("pointercancel", endDrag);
  box.addEventListener("wheel", (e) => { e.preventDefault(); stopDrift(); view.zoom = Math.max(0.6, Math.min(2.2, view.zoom * (e.deltaY < 0 ? 1.08 : 1 / 1.08))); draw(); }, { passive: false });
  box.addEventListener("dblclick", () => { stopDrift(); Object.assign(view, START); draw(); });
  box.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && box.classList.contains("s3-full")) { e.preventDefault(); e.stopPropagation(); setFull(false); return; }
    const turn = { ArrowLeft: [-0.12, 0], ArrowRight: [0.12, 0], ArrowUp: [0, -0.1], ArrowDown: [0, 0.1] }[e.key];
    if (!turn) return;
    e.preventDefault(); stopDrift();
    view.yaw += turn[0]; view.pitch += turn[1]; clampPitch(); draw();
  });
  if (window.ResizeObserver) new ResizeObserver(() => draw()).observe(box);
  requestAnimationFrame(tick);
  return box;
}

/** Every end-of-game number for all ten players, side by side: champions
 *  across, stats down (grouped), the best in each row marked. Rates and
 *  shares are worked out here from the totals. */
function scoreTable() {
  const d = state.details;
  const players = d.players;
  const me = players.find((p) => p.is_me);
  const sides = [...new Set(players.map((p) => p.team))];
  if (me) sides.sort((x, y) => (y === me.team) - (x === me.team));
  const cols = sides.flatMap((t) => players.filter((p) => p.team === t));
  const full = players.some((p) => p.build && p.build.stats_v >= 2);
  const mins = Math.max(1, (d.match.duration || 0) / 60);
  const b = (p) => p.build || {};
  const teamSum = (p, f) => players.filter((q) => q.team === p.team).reduce((n, q) => n + f(q), 0);
  const pct = (x, of) => (of ? Math.round((100 * x) / of) : 0);
  const n = (v) => Math.round(v).toLocaleString();
  const dec = (v) => v.toFixed(1);
  // [label, value(p), format, "full" when only in fuller records, lower-is-better]
  const GROUPS = [
    ["Combat", [
      ["K / D / A", (p) => p.kills + (p.assists || 0) / 2 - p.deaths / 2, (_, p) => `${p.kills}/${p.deaths}/${p.assists}`],
      ["Kill participation", (p) => pct(p.kills + p.assists, teamSum(p, (q) => q.kills)), (v) => v + "%"],
      ["Damage to champions", (p) => b(p).damage || 0, n],
      ["Share of team damage", (p) => pct(b(p).damage || 0, teamSum(p, (q) => b(q).damage || 0)), (v) => v + "%"],
      ["Damage per minute", (p) => (b(p).damage || 0) / mins, n],
      ["Physical", (p) => b(p).physical || 0, n, "full"],
      ["Magic", (p) => b(p).magic || 0, n, "full"],
      ["True", (p) => b(p).true_damage || 0, n, "full"],
      ["Largest killing spree", (p) => b(p).largest_spree || 0, n, "full"],
      ["Largest critical strike", (p) => b(p).largest_crit || 0, n, "full"],
    ]],
    ["Survival & support", [
      ["Damage taken", (p) => b(p).taken || 0, n],
      ["Damage blocked", (p) => b(p).mitigated || 0, n, "full"],
      ["Healing", (p) => b(p).healing || 0, n, "full"],
      ["Shields on allies", (p) => b(p).shielding || 0, n, "full"],
      ["Crowd control (s)", (p) => b(p).cc || 0, n, "full"],
    ]],
    ["Economy", [
      ["Gold earned", (p) => b(p).gold || 0, n],
      ["Gold per minute", (p) => (b(p).gold || 0) / mins, n],
      ["Damage per 1k gold", (p) => (b(p).gold ? (1000 * (b(p).damage || 0)) / b(p).gold : 0), n],
      ["CS", (p) => p.cs || 0, n],
      ["CS per minute", (p) => (p.cs || 0) / mins, dec],
      ["Jungle monsters", (p) => b(p).jungle_cs || 0, n, "full"],
      ["Stolen from enemy jungle", (p) => b(p).enemy_jungle_cs || 0, n, "full"],
    ]],
    ["Vision", [
      ["Vision score", (p) => b(p).vision || 0, n],
      ["Vision per minute", (p) => (b(p).vision || 0) / mins, dec],
      ["Wards placed", (p) => b(p).wards || 0, n],
      ["Control wards bought", (p) => b(p).control_wards || 0, n, "full"],
      ["Wards killed", (p) => b(p).wards_killed || 0, n, "full"],
    ]],
    ["Objectives", [
      ["Damage to objectives", (p) => b(p).objectives || 0, n, "full"],
      ["Damage to towers", (p) => b(p).towers || 0, n, "full"],
      ["Towers destroyed", (p) => b(p).tower_kills || 0, n, "full"],
    ]],
  ];
  wantIcons(cols.map((p) => p.champion));
  const head = h("tr", {}, h("th", {}),
    ...cols.map((p, i) => h("th", { class: ["sb-p", me && p.team === me.team ? "us" : "them", p.is_me ? "me" : "", i === 5 ? "sb-split" : ""].filter(Boolean).join(" "),
      title: `${p.champion} · ${(p.riot_id || p.name || "").split("#")[0]}` }, champIcon(p.champion))));
  const body = [];
  for (const [group, rows] of GROUPS) {
    const shown = rows.filter((r) => r[3] !== "full" || full);
    if (!shown.length) continue;
    body.push(h("tr", { class: "sb-group" }, h("th", { colSpan: cols.length + 1 }, group)));
    for (const [label, f, fmt] of shown) {
      const vals = cols.map(f);
      const best = Math.max(...vals);
      // Marked only when it stands out (not a tie across most of the lobby).
      const lead = best > 0 && vals.filter((v) => v === best).length <= 2;
      body.push(h("tr", {}, h("th", { class: "sb-l" }, label),
        ...cols.map((p, i) => h("td", { class: ["num", p.is_me ? "me" : "", i === 5 ? "sb-split" : "", lead && vals[i] === best ? "best" : ""].filter(Boolean).join(" ") }, fmt(vals[i], p)))));
    }
  }
  return [
    h("div", { class: "table-scroll", tabIndex: 0, "aria-label": "Every player's end-of-game numbers" },
      h("table", { class: "scoreboard" }, head, ...body)),
    full ? null : h("p", { class: "dim note" }, "More rows (damage by type, healing, crowd control, objectives) appear once Riftclips re-reads this game from the League client."),
  ];
}

/** The lobby's end-of-game numbers as charts (or the full table). */
function scoreboardCard() {
  const d = state.details;
  const players = d.players;
  const sides = [...new Set(players.map((p) => p.team))];
  if (sides.length !== 2 || !players.some((p) => p.build)) return null;
  const card = h("div", { class: "card", id: "scoreboard-card" });
  const redraw = () => card.replaceWith(scoreboardCard());
  const views = h("div", { class: "seg" }, ...[["charts", "Charts"], ["table", "Table"]].map(([k, label]) =>
    h("button", { type: "button", class: k === scoreView ? "active" : "", "aria-pressed": String(k === scoreView),
      onclick: () => { scoreView = k; savePref("scoreView", k); redraw(); } }, label)));
  card.append(
    h("h3", {}, "Lobby stats", h("span", { class: "r sb-head" }, h("span", { class: "legend" }, h("i", { class: "us" }), "Your team", h("i", { class: "them" }), "Enemy team"), views)),
    ...(scoreView === "table" ? scoreTable() : lobbyCharts(redraw)).filter(Boolean));
  return card;
}

/** Charts of the lobby: who did the damage, damage against what it cost,
 *  lane against lane, and damage by kind. */
function lobbyCharts(redraw) {
  const d = state.details;
  const players = d.players;
  const me = players.find((p) => p.is_me);
  const sides = [...new Set(players.map((p) => p.team))];
  if (me) sides.sort((x, y) => (y === me.team) - (x === me.team));
  const us = (p) => (me ? p.team === me.team : p.team === sides[0]);
  const b = (p) => p.build || {};
  const full = players.some((p) => p.build && p.build.stats_v >= 2);
  const who = (p) => `${p.champion}${p.is_me ? " (you)" : ""}`;
  const tipOn = (el, text) => {
    el.addEventListener("mouseenter", () => { const r = el.getBoundingClientRect(); showTip(text, r.left + r.width / 2, r.top); });
    el.addEventListener("mouseleave", hideTip);
    return el;
  };
  wantIcons(players.map((p) => p.champion));
  const out = [];

  // 1. Each team's damage, split by player.
  const shareRows = sides.map((t) => {
    const team = players.filter((p) => p.team === t).sort((x, y) => (b(y).damage || 0) - (b(x).damage || 0));
    const total = team.reduce((n, p) => n + (b(p).damage || 0), 0);
    const side = us(team[0]) ? "us" : "them";
    return h("div", { class: "ds-row" },
      h("span", { class: "ds-name dim" }, side === "us" ? "Your team" : "Enemy team", h("b", { class: "num" }, shortNum(total))),
      h("div", { class: "ds-bar " + side }, ...team.map((p, i) => {
        const v = b(p).damage || 0, share = total ? (100 * v) / total : 0;
        const seg = h("span", { class: "ds-seg" + (p.is_me ? " me" : ""), style: `flex:${Math.max(share, 0.01)} 1 0; --o:${1 - i * 0.1}` },
          share >= 9 ? champIcon(p.champion) : null, share >= 13 ? h("span", { class: "num" }, Math.round(share) + "%") : null);
        return tipOn(seg, `${who(p)}\n${v.toLocaleString()} damage · ${Math.round(share)}% of the team's`);
      })));
  });
  out.push(h("section", { class: "lc" }, h("h4", {}, "Who did the damage"), ...shareRows));

  // 2. Damage against what it cost (damage taken, or gold).
  const dealt = (p) => b(p).damage || 0;
  const taken = (p) => (b(p).taken || 0) + (b(p).mitigated || 0);
  const takenName = full ? "Damage taken + blocked" : "Damage taken";
  const SCATTERS = {
    taken: { tab: "Dealt vs taken", x: taken, xName: takenName, y: dealt, yName: "Damage to champions",
      note: "Up and left: dealt a lot, took little. Right: soaked up the fight." },
    gold: { tab: "Damage vs gold", x: (p) => b(p).gold || 0, xName: "Gold earned", y: dealt, yName: "Damage to champions", perGold: true,
      note: "The dashed line is the lobby's damage per gold: above it got more out of their gold." },
    both: { tab: "Dealt + taken vs gold", x: (p) => b(p).gold || 0, xName: "Gold earned", y: (p) => dealt(p) + taken(p), yName: `Damage dealt + ${full ? "taken + blocked" : "taken"}`, perGold: true,
      note: "Everything each player put into fights, dealing it or soaking it, for their gold: carries and tanks on one scale. Above the dashed line (the lobby's average) did more with their gold." },
    d3: { tab: "3D", x: (p) => b(p).gold || 0, xName: "Gold earned", y: dealt, yName: "Damage to champions", three: true,
      note: "Experimental. Gold goes up; damage dealt and taken lie on the floor. The plane is the gold the lobby's damage dealt and taken usually go with: below it did more fighting for their gold, above it less. Drag to turn, scroll to zoom, double-click to reset." },
  };
  const sc = SCATTERS[scatterView] || SCATTERS.taken;
  const pts = players.filter((p) => p.build).map((p) => ({ p, x: sc.x(p), y: sc.y(p) }));
  // Four round steps up to just past the biggest value.
  const axis = (v) => { const raw = Math.max(v * 1.06, 4) / 4, e = Math.pow(10, Math.floor(Math.log10(raw))); const step = [1, 2, 5, 10].map((m) => m * e).find((m) => m >= raw); return Math.ceil((v * 1.06) / step) * step || step * 4; };
  const xMax = axis(Math.max(1, ...pts.map((q) => q.x))), yMax = axis(Math.max(1, ...pts.map((q) => q.y)));
  const stepOf = (max) => { const e = Math.pow(10, Math.floor(Math.log10(max / 4))); return [1, 2, 5, 10].map((m) => m * e).find((m) => max / (m) <= 6 && Number.isInteger(+(max / m).toFixed(6))); };
  const ticks = (max) => { const st = stepOf(max) || max / 4; const t = []; for (let v = 0; v <= max + 1e-6; v += st) t.push(v); return t; };
  const plot = h("div", { class: "sc-plot", role: "img", "aria-label": `${sc.yName} against ${sc.xName.toLowerCase()} for each player` },
    ...ticks(yMax).map((v) => h("i", { class: "sc-gy", style: `bottom:${(100 * v) / yMax}%` }, h("span", { class: "num" }, shortNum(v)))),
    ...ticks(xMax).map((v) => h("i", { class: "sc-gx", style: `left:${(100 * v) / xMax}%` }, h("span", { class: "num" }, shortNum(v)))));
  if (sc.perGold) {
    const gold = pts.reduce((n, q) => n + q.x, 0), dmg = pts.reduce((n, q) => n + q.y, 0);
    if (gold > 0) {
      const k = dmg / gold; // y = k x, clipped to the plot
      const x2 = Math.min(xMax, yMax / k), y2 = k * x2;
      const line = h("div", { class: "sc-avg" });
      line.innerHTML = `<svg viewBox="0 0 100 100" preserveAspectRatio="none"><line x1="0" y1="100" x2="${(100 * x2) / xMax}" y2="${100 - (100 * y2) / yMax}" vector-effect="non-scaling-stroke"/></svg>`;
      plot.append(line);
    }
  }
  // The player's own dot last, so it sits on top.
  for (const q of [...pts].sort((a, c) => a.p.is_me - c.p.is_me)) {
    const extra = sc.perGold && q.x ? ` · ${Math.round((1000 * q.y) / q.x).toLocaleString()} per 1k gold` : "";
    const yText = scatterView === "both" ? `${q.y.toLocaleString()} dealt + taken (${dealt(q.p).toLocaleString()} dealt, ${taken(q.p).toLocaleString()} taken)` : `${q.y.toLocaleString()} damage`;
    plot.append(tipOn(h("span", { class: "sc-dot " + (us(q.p) ? "us" : "them") + (q.p.is_me ? " me" : ""), style: `left:${(100 * q.x) / xMax}%; bottom:${(100 * q.y) / yMax}%` }, champIcon(q.p.champion)),
      `${who(q.p)}\n${yText} · ${q.x.toLocaleString()} ${sc.xName.toLowerCase()}${extra}`));
  }
  const scTabs = h("div", { class: "seg" }, ...Object.entries(SCATTERS).map(([k, v]) => h("button", { type: "button", class: k === scatterView ? "active" : "",
    onclick: () => { scatterView = k; savePref("scatterView", k); redraw(); } }, v.tab)));
  out.push(h("section", { class: "lc" }, h("h4", {}, "Damage for what it cost", h("span", { class: "r" }, scTabs)),
    sc.three
      ? scatter3d(pts.map((q) => ({ p: q.p, us: us(q.p), gold: b(q.p).gold || 0, dealt: dealt(q.p), taken: taken(q.p) })), { takenName, axis, ticks, tipOn, who })
      : h("div", { class: "sc" }, h("span", { class: "sc-y dim" }, sc.yName), plot, h("span", { class: "sc-x dim" }, sc.xName)),
    h("p", { class: "dim note" }, sc.note)));

  // 3. Lane against lane.
  const ROLES = [["TOP", "Top"], ["JUNGLE", "Jungle"], ["MIDDLE", "Mid"], ["BOTTOM", "Bot"], ["UTILITY", "Support"]];
  const mins = Math.max(1, (d.match.duration || 0) / 60);
  const LANE_STATS = [["Damage", (p) => b(p).damage || 0, shortNum], ["Gold", (p) => b(p).gold || 0, shortNum], ["CS", (p) => p.cs || 0, String], ["Vision", (p) => b(p).vision || 0, String]];
  const pos = (p) => (p.position || "").toUpperCase();
  const pairs = ROLES.map(([k, name]) => [name, players.find((p) => us(p) && pos(p) === k), players.find((p) => !us(p) && pos(p) === k)]).filter(([, a, c]) => a && c);
  if (pairs.length) {
    const head = h("div", { class: "lane-row lane-h dim" }, h("span", {}), ...LANE_STATS.map(([n]) => h("span", {}, n)), h("span", {}));
    const rows = pairs.map(([role, a, c]) => h("div", { class: "lane-row" + (a.is_me ? " me" : "") },
      h("span", { class: "lane-who" }, champIcon(a.champion), h("span", {}, h("b", {}, a.champion), h("small", { class: "dim" }, role))),
      ...LANE_STATS.map(([name, f, fmt]) => {
        const x = f(a), y = f(c), top = Math.max(x, y, 1);
        const w = (50 * Math.abs(x - y)) / top;
        const cell = h("span", { class: "lane-cell" },
          h("span", { class: "lane-v num" + (x > y ? " win" : "") }, fmt(x)),
          h("span", { class: "lane-bar" }, h("i", { class: x >= y ? "us" : "them", style: x >= y ? `right:50%;width:${w}%` : `left:50%;width:${w}%` })),
          h("span", { class: "lane-v num" + (y > x ? " win" : "") }, fmt(y)));
        return tipOn(cell, `${role} ${name.toLowerCase()}: ${a.champion} ${x.toLocaleString()} · ${c.champion} ${y.toLocaleString()}` + (name === "CS" ? ` (${(x / mins).toFixed(1)} vs ${(y / mins).toFixed(1)} a minute)` : ""));
      }),
      h("span", { class: "lane-who them" }, h("span", {}, h("b", {}, c.champion), h("small", { class: "dim" }, role)), champIcon(c.champion))));
    out.push(h("section", { class: "lc" }, h("h4", {}, "Lane against lane", h("span", { class: "r dim lane-key" }, "Bar points to whoever was ahead")), head, ...rows));
  }

  // 4. Damage by kind, every player on one scale.
  if (full) {
    const ordered = sides.flatMap((t) => players.filter((p) => p.team === t && p.build));
    const peak = Math.max(1, ...ordered.map((p) => b(p).damage || 0));
    const KINDS = [["phys", "Physical", "physical"], ["magic", "Magic", "magic"], ["true", "True", "true_damage"]];
    const rows = ordered.map((p, i) => h("div", { class: "dk-row" + (p.is_me ? " me" : "") + (i && us(p) !== us(ordered[i - 1]) ? " gap" : "") },
      h("span", { class: "dk-who " + (us(p) ? "us" : "them") }, champIcon(p.champion), h("span", {}, p.champion)),
      h("span", { class: "dk-bar" }, ...KINDS.map(([cls, name, key]) => {
        const v = b(p)[key] || 0;
        return v ? tipOn(h("i", { class: cls, style: `width:${(100 * v) / peak}%` }), `${who(p)}\n${name} ${v.toLocaleString()} (${Math.round((100 * v) / Math.max(1, b(p).damage))}%)`) : null;
      })),
      h("b", { class: "num" }, shortNum(b(p).damage || 0))));
    out.push(h("section", { class: "lc" }, h("h4", {}, "Damage by kind", h("span", { class: "r gn-legend dk-legend dim" }, ...KINDS.flatMap(([cls, name]) => [h("i", { class: cls }), name]))), ...rows));
  }
  return out;
}

// ================================================================ Riftclips score (ported from the Home look)
/** A player's 0-10 score as a small chip, with MVP / ACE. */
function scoreChip(sc, big) {
  if (!sc) return null;
  const tier = sc.score >= 7.5 ? "hi" : sc.score >= 5 ? "mid" : "lo";
  return h("span", { class: `score-chip ${tier}${big ? " big" : ""}`, title: `Riftclips score ${sc.score.toFixed(1)} of 10 · ${ordinal(sc.place)} of the lobby` },
    h("b", { class: "num" }, sc.score.toFixed(1)), sc.badge ? h("i", { class: sc.badge.toLowerCase() }, sc.badge) : null);
}
const ordinal = (n) => n + (n % 100 >= 11 && n % 100 <= 13 ? "th" : ["th", "st", "nd", "rd"][n % 10] || "th");
/** My score in this match, when it could be worked out. */
function myScore() {
  const d = state.details;
  if (!d || !d.scores) return null;
  const i = d.players.findIndex((p) => p.is_me);
  return i >= 0 ? d.scores[i] : null;
}

/** My score, my place in the lobby, and what lifted or held it back. */
function scoreCard() {
  const sc = myScore();
  if (!sc) return null;
  const parts = [...sc.parts].sort((a, b) => b.weight * b.z - a.weight * a.z);
  const peak = 2.5;
  const row = (x) => h("div", { class: "scp-row" },
    h("span", { class: "scp-l" }, x.label, h("small", { class: "dim num" }, ` ${Math.round(x.weight * 100)}%`)),
    h("span", { class: "scp-bar" }, h("i", { class: x.z >= 0 ? "up" : "down", style: x.z >= 0 ? `left:50%;width:${(50 * x.z) / peak}%` : `right:50%;width:${(50 * -x.z) / peak}%` })),
    h("span", { class: "scp-v num " + (x.z >= 0.25 ? "up" : x.z <= -0.25 ? "down" : "dim") }, (x.z >= 0 ? "+" : "−") + Math.abs(x.z).toFixed(1)));
  const best = parts.filter((x) => x.z >= 0.5).slice(0, 2).map((x) => x.label.toLowerCase());
  const worst = parts.filter((x) => x.z <= -0.5).slice(-2).reverse().map((x) => x.label.toLowerCase());
  const said = [best.length ? `Lifted by ${best.join(" and ")}.` : "", worst.length ? `Held back by ${worst.join(" and ")}.` : ""].filter(Boolean).join(" ");
  return h("div", { class: "card", id: "score-card" },
    h("h3", {}, "Your score", h("span", { class: "r dim" }, `${ordinal(sc.place)} of ${state.details.players.length} in the lobby`)),
    h("div", { class: "scp" },
      h("div", { class: "scp-main" }, scoreChip(sc, true), said ? h("p", { class: "scp-said" }, said) : null),
      h("div", { class: "scp-parts" },
        h("div", { class: "scp-row scp-h dim" }, h("span", {}, "Against the lobby (weight for your role)"), h("span", { class: "scp-axis" }, h("span", {}, "below"), h("span", {}, "average"), h("span", {}, "above")), h("span", {})),
        ...parts.map(row))),
    h("p", { class: "dim note" }, "0 to 10. Each number is measured against the other nine players (in standard deviations), weighed for your role, averaged, and put around 5.5; winning adds a little, losing takes a little. The best on the winning side is the MVP, on the losing side the ACE."));
}

// ================================================================ lead & follow-through (ported from the Home look)
/** What I did with a lead (or deficit) on my lane opponent: the gold gap
 *  minute by minute, how laning ended, and what followed. */
const LEAD_VERDICTS = {
  pressed: ["Pressed the lead", "up", "You built a lead and kept growing it."],
  held: ["Held some of the lead", "mid", "You built a lead and kept part of it, but it shrank after its peak."],
  gave_back: ["Gave the lead back", "down", "You were well ahead at one point, but the lead slipped away."],
  came_back: ["Came back from behind", "up", "You fell well behind, then caught up or pulled ahead."],
  stayed_behind: ["Stayed behind", "down", "You fell well behind and didn't catch up."],
  even: ["An even lane", "mid", "Neither of you got more than a small lead."],
};
function leadCard() {
  const l = state.details && state.details.lead;
  if (!l || !l.series || l.series.length < 2) return null;
  const [title, tone, what] = LEAD_VERDICTS[l.verdict] || LEAD_VERDICTS.even;
  const n = l.series.length - 1, step = 60;
  const W = 600, H = 120;
  const top = Math.max(500, ...l.series.map(Math.abs)) * 1.1;
  const X = (i) => (i / n) * W, Y = (v) => H / 2 - (v / top) * (H / 2);
  const line = l.series.map((v, i) => `${X(i).toFixed(1)},${Y(v).toFixed(1)}`).join(" ");
  const area = `0,${H / 2} ${line} ${W},${H / 2}`;
  const lane = Math.min(n, 14);
  const peakI = Math.round(l.peak_t / step), lowI = Math.round(l.low_t / step);
  const svg = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" class="ld-svg" aria-hidden="true">
    <defs><clipPath id="ld-up"><rect x="0" y="0" width="${W}" height="${H / 2}"/></clipPath><clipPath id="ld-dn"><rect x="0" y="${H / 2}" width="${W}" height="${H / 2}"/></clipPath></defs>
    <polygon points="${area}" class="ld-a up" clip-path="url(#ld-up)"/><polygon points="${area}" class="ld-a down" clip-path="url(#ld-dn)"/>
    <line x1="0" x2="${W}" y1="${H / 2}" y2="${H / 2}" class="ld-zero" vector-effect="non-scaling-stroke"/>
    <line x1="${X(lane)}" x2="${X(lane)}" y1="0" y2="${H}" class="ld-lane" vector-effect="non-scaling-stroke"/>
    <polyline points="${line}" class="ld-l" vector-effect="non-scaling-stroke"/></svg>`;
  const plot = h("div", { class: "ld-plot" });
  plot.innerHTML = svg;
  const mark = (i, v, cls, label) => h("span", { class: "ld-mark " + cls, style: `left:${(100 * i) / n}%; top:${(100 * Y(v)) / H}%`, title: label });
  if (l.peak > 0) plot.append(mark(peakI, l.peak, "up", `Biggest lead: ${signed(l.peak)} at ${clock(l.peak_t)}`));
  if (l.low < 0) plot.append(mark(lowI, l.low, "down", `Biggest deficit: ${signed(l.low)} at ${clock(l.low_t)}`));
  plot.append(h("span", { class: "ld-lane-l dim", style: `left:${(100 * lane) / n}%` }, "laning ends"));
  const hover = h("i", { class: "ld-x" });
  plot.append(hover);
  plot.addEventListener("mousemove", (e) => {
    const r = plot.getBoundingClientRect();
    const i = Math.max(0, Math.min(n, Math.round(((e.clientX - r.left) / r.width) * n)));
    hover.style.left = `${(100 * i) / n}%`; hover.style.display = "block";
    showTip(`${clock(i * step)}  ${signed(l.series[i])} gold vs ${l.opponent}`, r.left + (r.width * i) / n, r.top);
  });
  plot.addEventListener("mouseleave", () => { hover.style.display = "none"; hideTip(); });
  const tile = (value, label, cls, tip) => h("div", { class: "ld-tile", title: tip || "" }, h("b", { class: "num " + (cls || "") }, value), h("span", {}, label));
  const gap = (v) => (v === null || v === undefined ? "—" : signed(v));
  const side = (v) => (v > 0 ? "up" : v < 0 ? "down" : "");
  const story = [
    l.at10 !== null && l.at10 !== undefined ? `${gap(l.at10)} at 10 min` : null,
    `${gap(l.at14)} when laning ended`,
    l.peak >= 1200 && l.verdict !== "pressed" ? `peak ${gap(l.peak)} at ${clock(l.peak_t)}` : null,
    l.low <= -1200 && l.verdict !== "stayed_behind" ? `low ${gap(l.low)} at ${clock(l.low_t)}` : null,
    `${gap(l.end)} at the end`,
  ].filter(Boolean).join(", ");
  return h("div", { class: "card", id: "lead-card" },
    h("h3", {}, "Lead & follow-through", h("span", { class: "r dim" }, `Gold against ${l.opponent}`)),
    h("div", { class: "ld-head" }, h("b", { class: "ld-verdict " + tone }, title), h("span", { class: "dim" }, `${what} ${story.charAt(0).toUpperCase() + story.slice(1)}.`)),
    plot,
    h("div", { class: "axis num" }, h("span", {}, "0:00"), h("span", {}, clock(lane * step)), h("span", {}, clock(n * step))),
    h("div", { class: "ld-tiles" },
      tile(gap(l.at14), "Gold lead at 14 min", side(l.at14)),
      tile(gap(l.end - l.at14), "Lead change after laning", side(l.end - l.at14), "Your lead at the end minus your lead at 14 minutes"),
      tile(l.kp_after === null || l.kp_after === undefined ? "—" : Math.round(l.kp_after * 100) + "%", "Kill participation after laning", "", "Your team's kills from 14 minutes on that you took part in"),
      tile(String(l.deaths_ahead), "Deaths while 1k+ ahead", l.deaths_ahead > 1 ? "down" : "", "Each one gives away a shutdown bounty and tempo"),
      tile(l.used === null || l.used === undefined ? "—" : l.used.toFixed(2) + "×", "Damage for your gold", l.used >= 1.1 ? "up" : l.used <= 0.85 ? "down" : "", "Your share of the team's damage divided by your share of its gold: above 1 means more damage than your gold would suggest")));
}

// ================================================================ moments by sound
/** Find moments in old League recordings (`ids`, or all without moments)
 *  by their sound and picture, then make their clips. */
async function scanRecordings(ids) {
  const list = ids || await invoke("scan_candidates");
  if (!list.length) { toast("Every League recording already has its moments"); return; }
  if (!ids && !(await confirmBox(`Find moments in ${list.length} old League recording${list.length === 1 ? "" : "s"}?`,
    "Kills and turrets are found by their sound, deaths by the screen going grey, then clips are made. It takes about a minute a game; you can keep using Riftclips.", "Find moments"))) return;
  const busy = busyBox("Finding moments", "Learning League's sounds from your clips …");
  const line = $("modal").querySelector(".sub");
  const tauri = window.__TAURI__;
  const off = tauri.event ? await tauri.event.listen("scan-progress", (e) => {
    const [done, total] = e.payload;
    if (line && total) line.textContent = `Game ${Math.min(done + 1, total)} of ${total} …`;
  }) : null;
  try {
    const r = await invoke("scan_recordings", { matchIds: ids, relearn: false });
    busy.close();
    const parts = [`${r.kills} kill${r.kills === 1 ? "" : "s"}`, `${r.team_kills} team kill${r.team_kills === 1 ? "" : "s"}`, `${r.deaths} death${r.deaths === 1 ? "" : "s"}`, `${r.turrets} turret${r.turrets === 1 ? "" : "s"}`];
    toast(`${r.scanned} game${r.scanned === 1 ? "" : "s"}: ${parts.join(", ")}; ${r.clips} clip${r.clips === 1 ? "" : "s"} made`, r.warnings.length > 0);
    await loadMatches();
    if (state.details) await refreshAfterClipChange();
  } catch (e) { busy.close(); fail(e); } finally { if (off) off(); }
}

/** Change a clip's start and end: the clip's stretch is selected on its
 *  match's timeline (zoomed in), and saving cuts it again in its place. */
async function editClipRange(c) {
  if (!state.details || state.details.match.id !== c.match_id) {
    showTab("matches");
    await selectMatch(c.match_id);
  }
  if (!state.details.match.recording_path) { toast("The full recording of this match is gone, so the clip can't be cut again.", true); return; }
  state.activeClip = null;
  state.clipFile = false;
  state.replaceClip = c;
  state.zoom = null;
  state.editing = true;
  state.sel = { start: c.start, end: c.end };
  seek(c.start, false);
  renderClipBanner();
  renderClipBar();
  const title = $("clip-title");
  if (title) title.value = c.title || "";
  // Keep the clip's sound.
  const sound = (c.audio_tracks && c.audio_tracks.length ? defaultPreset(c.audio_tracks) : "") || c.audio;
  const pick = $("clip-audio");
  if (pick && sound && [...pick.options].some((o) => o.value === sound)) pick.value = sound;
  zoomToClip();
  renderSelection();
  toast("Drag the handles, then Save clip to replace it");
}

/** A moment Riftclips guessed (Find moments by sound), not one the game reported. */
function isFoundMoment(e) {
  return e.game_event_id == null && /\((found by its sound|the screen went grey)\)$/.test(e.detail || "");
}
function foundMomentMenu(ev, e) {
  const d = state.details;
  const clip = d.clips.find((c) => c.auto && !c.source && e.rec_time >= c.start && e.rec_time <= c.end);
  actionMenu(ev, e.detail, [
    { label: "Remove this moment", danger: true, run: async () => {
      try { await invoke("delete_found_moment", { eventId: e.id }); await selectMatch(d.match.id); } catch (err) { fail(err); }
    } },
    clip ? { label: `Remove it and its clip "${clip.title || "Clip"}"`, danger: true, run: async () => {
      try {
        await invoke("delete_found_moment", { eventId: e.id });
        await invoke("delete_clip", { id: clip.id, deleteFile: true });
        await selectMatch(d.match.id);
      } catch (err) { fail(err); }
    } } : null,
    "-",
    { label: "Undo all found moments of this game …", run: () => undoFoundMoments(d.match.id).catch(fail) },
  ].filter(Boolean));
}
async function undoFoundMoments(id) {
  if (!(await confirmBox("Undo the found moments?", "The moments found by sound or the grey screen are removed, with the clips made only from them. Moments the game reported and your own clips stay.", "Undo"))) return;
  const [moments, clips] = await invoke("undo_found_moments", { matchId: id });
  toast(`Removed ${moments} moment${moments === 1 ? "" : "s"} and ${clips} clip${clips === 1 ? "" : "s"}`);
  await loadMatches();
  if (state.details && state.details.match.id === id) await selectMatch(id);
}

/** Make highlight clips from the moments of games (`ids`), or of every game
 *  with a recording and moments but no clips. */
async function makeClipsFromMoments(ids) {
  const list = ids || await invoke("clipless_matches");
  if (!list.length) { toast("Every game with moments already has its clips"); return; }
  if (!ids && !(await confirmBox(`Make clips for ${list.length} game${list.length === 1 ? "" : "s"}?`,
    "Each game's moments become clips by your Automatic clips rules. It takes a few seconds a clip; you can keep using Riftclips.", "Make clips"))) return;
  const busy = busyBox("Making clips", list.length > 1 ? `Game 1 of ${list.length} …` : "Cutting the highlights …");
  const line = $("modal").querySelector(".sub");
  const tauri = window.__TAURI__;
  const off = tauri.event ? await tauri.event.listen("clips-progress", (e) => {
    const [done, total] = e.payload;
    if (line && total > 1) line.textContent = `Game ${Math.min(done + 1, total)} of ${total} …`;
  }) : null;
  try {
    const n = await invoke("make_clips_from_moments", { matchIds: list });
    busy.close();
    toast(n ? `Made ${n} clip${n === 1 ? "" : "s"}` : "No new clips: the moments don't match your Automatic clips rules (Settings)", !n);
    await loadMatches();
    if (state.details && list.includes(state.details.match.id)) await selectMatch(state.details.match.id);
  } catch (e) { busy.close(); fail(e); } finally { if (off) off(); }
}

/** 0.2.91's "Make clips" also cut Insights highlight and clip videos, making
 *  a copy of each. Offer once to delete those copies (the originals stay). */
async function offerRemoveHighlightCopies() {
  let ids;
  try { ids = await invoke("highlight_copies"); } catch { return; }
  if (!ids || !ids.length) return;
  if (!(await confirmBox(`Delete ${ids.length} duplicate clip${ids.length === 1 ? "" : "s"}?`,
    "\"Make clips\" also copied Insights highlight and clip videos that were already in your list. This deletes only those copies; your Insights videos and other clips stay.", "Delete copies"))) return;
  try {
    const n = await invoke("delete_clips", { ids });
    toast(`Deleted ${n} duplicate clip${n === 1 ? "" : "s"}`);
    await loadMatches();
  } catch (e) { fail(e); }
}

// ================================================================ champions
/* global ChampionCards */
//
// A page for each champion I play: splash art on top, how it's going, what
// stands out, matchups (with my notes), deaths, leads and wins, its clips and
// recent games. The cards are the shared ones (champion-cards.js).
const Champions = (() => {
  const plural = (n, one, many) => `${n.toLocaleString()} ${n === 1 ? one : many || one + "s"}`;
  let ui = null, all = [], version = 0, artName = "";
  const prefs = () => (ui ??= { champ: loadPref("champ", ""), queue: loadPref("champQueue", ""), period: loadPref("champPeriod", "all"), mode: loadPref("champMatchups", "map"), sort: loadPref("champSort", "games"), opp: "", list: false });

  const notes = new Map(); // champion -> { opponent: note }, or null while loading
  function notesFor(champion, then) {
    if (notes.has(champion)) return notes.get(champion) || {};
    notes.set(champion, null);
    invoke("matchup_notes", { champion }).then((n) => { notes.set(champion, n || {}); then?.(); }).catch(() => notes.delete(champion));
    return {};
  }
  function noteBox(champion, opponent) {
    const box = h("div", { class: "ch-note" });
    const show = () => {
      const text = notesFor(champion, () => { if (box.isConnected && !box.querySelector("textarea")) show(); })[opponent];
      box.replaceChildren(...(text
        ? [h("div", { class: "ch-note-h dim" }, h("span", {}, "Your note"), h("button", { type: "button", class: "ghost", onclick: edit }, "Edit")), h("p", {}, text)]
        : [h("button", { type: "button", class: "ghost ch-note-add", onclick: edit }, `Add a note for ${opponent}`)]));
    };
    const edit = () => {
      const area = h("textarea", { rows: 3, maxLength: 600, "aria-label": `Note for ${champion} against ${opponent}`, placeholder: "What works here, and what to avoid" });
      area.value = notesFor(champion)[opponent] || "";
      const save = async () => {
        const text = area.value.trim();
        try {
          await invoke("set_matchup_note", { champion, opponent, note: text });
          const mine = { ...notesFor(champion) };
          if (text) mine[opponent] = text; else delete mine[opponent];
          notes.set(champion, mine);
          show();
        } catch (e) { fail(e); }
      };
      box.replaceChildren(area, h("div", { class: "ch-note-do" }, h("button", { type: "button", class: "primary", onclick: save }, "Save"), h("button", { type: "button", class: "ghost", onclick: show }, "Cancel")));
      area.focus();
    };
    show();
    return box;
  }

  async function show() {
    const mine = ++version;
    prefs();
    $("view-champions").scrollTop = 0;
    const games = await invoke("insight_matches");
    if (mine !== version || state.tab !== "champions") return;
    // League games only: other games' matches have no champions.
    const games2 = new Map(state.matches.map((m) => [m.id, m.game || "league"]));
    all = (games || []).filter((m) => m.c && (games2.get(m.id) || "league") === "league" && !isPractice({ game_mode: m.gm, queue: m.q }));
    if (!ui.queue) ui.queue = RiftInsights.defaultQueue(all);
    if (ui.wanted) { choose(ui.wanted); ui.wanted = null; }
    draw();
  }
  function open(name) { prefs().wanted = name; showTab("champions"); }
  function choose(name) {
    if (!all.some((m) => m.c === name)) return;
    if (!inScope().some((m) => m.c === name)) { ui.queue = "all"; ui.period = "all"; }
    ui.champ = name; ui.opp = ""; ui.list = false;
    savePref("champ", name);
  }
  function inScope() {
    const since = ui.period === "all" ? 0 : Date.now() / 1000 - Number(ui.period) * 86400;
    return all.filter((m) => m.started_at >= since && RiftInsights.inQueue(m, ui.queue));
  }
  function filters() {
    const counts = new Map();
    for (const m of all) counts.set(RiftInsights.queueOf(m), (counts.get(RiftInsights.queueOf(m)) || 0) + 1);
    const queues = [...counts].sort((a, b) => b[1] - a[1]);
    const ranked = queues.reduce((n, [q, c]) => n + (/ranked/i.test(q) ? c : 0), 0);
    if (ui.queue === "ranked" ? !ranked : ui.queue !== "all" && !counts.has(ui.queue)) ui.queue = "all";
    const pick = (label, key, pref, options) => h("select", { "aria-label": label, onchange: (e) => { ui[key] = e.target.value; savePref(pref, ui[key]); ui.opp = ""; draw(); } },
      ...options.map(([v, text]) => h("option", { value: v, selected: v === ui[key] }, text)));
    return h("div", { class: "ch-filters" },
      pick("Queue", "queue", "champQueue", [["all", "All queues"], ...(ranked ? [["ranked", `Ranked (${ranked})`]] : []), ...queues.map(([q, n]) => [q, `${q} (${n})`])]),
      pick("Period", "period", "champPeriod", [["30", "30 days"], ["90", "90 days"], ["365", "1 year"], ["all", "All time"]]));
  }

  function setArt(name) {
    if (name === artName) return;
    artName = name;
    const box = $("champion-art"), view = $("view-champions");
    view.classList.toggle("no-art", !name);
    const old = [...box.children];
    const gone = () => old.forEach((el) => { el.classList.remove("on"); setTimeout(() => el.remove(), 600); });
    if (!name) return gone();
    invoke("champion_art", { name }).then((path) => {
      if (artName !== name) return;
      if (!path) { view.classList.add("no-art"); return gone(); }
      const img = h("img", { alt: "", decoding: "async", draggable: false });
      img.addEventListener("load", () => { if (artName !== name) return; gone(); box.append(img); img.getBoundingClientRect(); img.classList.add("on"); });
      img.addEventListener("error", () => { if (artName === name) { view.classList.add("no-art"); gone(); } });
      img.src = fileUrl(path);
    }).catch(() => { if (artName === name) { artName = ""; view.classList.add("no-art"); gone(); } });
  }

  function clipsRow(name) {
    const clips = (state.allClips || []).filter((c) => {
      const m = state.matches.find((x) => x.id === c.match_id);
      return m && m.champion === name;
    }).sort((a, b) => Number(b.favorite) - Number(a.favorite) || Number(a.auto) - Number(b.auto) || b.created_at - a.created_at);
    if (!clips.length) return null;
    const opp = new Map(all.map((m) => [m.id, m.f?.opp]));
    return h("section", { class: "ch-clips" },
      h("div", { class: "sec-title" }, h("h2", {}, "Clips on " + name), h("button", { class: "ghost link", onclick: () => { $("clip-search").value = name; state.clipSearch = name; showTab("clips"); } }, `All ${plural(clips.length, "clip")}`, icon("chevr"))),
      h("div", { class: "cards" }, ...clips.slice(0, 4).map((c) => clipCard(c, { events: null, champion: name, open: () => openClipPlayer(c), after: () => draw(),
        sub: [opp.get(c.match_id) ? "vs " + opp.get(c.match_id) : "", shortDate(c.created_at)].filter(Boolean).join(" · ") }))));
  }

  function recent(name, games) {
    const ids = new Map(state.matches.map((m) => [m.id, m]));
    const rows = games.map((m) => ids.get(m.id)).filter(Boolean), first = rows.slice(0, 5);
    if (!first.length) return null;
    const els = first.map((m) => historyRow(m));
    fillPlayers(first, els).catch(() => {});
    return h("section", {}, h("div", { class: "sec-title" }, h("h2", {}, "Recent games"),
      h("button", { class: "ghost link", onclick: () => { hist.champ = name; hist.acct = ""; showTab("history"); } }, `All ${plural(rows.length, "game")}`, icon("chevr"))),
      h("div", { class: "hist-list" }, ...els));
  }

  const SORTS = {
    name: ["Champion", (a, b) => a.name.localeCompare(b.name)],
    games: ["Games", (a, b) => b.games.length - a.games.length],
    wr: ["Win rate", (a, b) => (b.r.n >= 3) - (a.r.n >= 3) || (b.r.wr ?? -1) - (a.r.wr ?? -1)],
    kda: ["KDA", (a, b) => b.r.kda - a.r.kda],
    cs: ["CS / min", (a, b) => (b.r.csm ?? -1) - (a.r.csm ?? -1)],
    lane: ["Gold at 10", (a, b) => (b.lane ?? -1e9) - (a.lane ?? -1e9)],
    lp: ["LP", (a, b) => (b.lpGames > 0) - (a.lpGames > 0) || b.lp - a.lp],
    last: ["Last played", (a, b) => b.last - a.last],
  };
  function champTable(list) {
    if (!SORTS[ui.sort]) ui.sort = "games";
    const rows = [...list].sort((a, b) => SORTS[ui.sort][1](a, b) || b.games.length - a.games.length);
    const go = (c) => { choose(c.name); draw(); $("view-champions").scrollTop = 0; };
    const lp = (c) => (c.lpGames ? h("span", { class: sideClass(c.lp) }, signed(c.lp) || "0") : h("span", { class: "dim" }, "—"));
    return h("section", { class: "card ch-table" }, h("table", {},
      h("thead", {}, h("tr", {}, ...Object.entries(SORTS).map(([k, [label]]) => h("th", { "aria-sort": k === ui.sort ? (k === "name" ? "ascending" : "descending") : null },
        h("button", { type: "button", class: "ghost" + (k === ui.sort ? " on" : ""), onclick: () => { ui.sort = k; savePref("champSort", k); draw(); } }, label))))),
      h("tbody", {}, ...rows.map((c) => h("tr", { onclick: () => go(c) },
        h("td", {}, h("span", { class: "ch-who" }, champIcon(c.name), c.name)),
        h("td", { class: "num" }, String(c.games.length)),
        h("td", { class: "num" }, h("span", { class: "ch-wrc" }, h("span", { class: "ch-wr", "aria-hidden": "true" }, h("i", { style: `width:${c.r.n ? 100 * c.r.wr : 0}%` })), h("b", {}, c.r.n ? Math.round(100 * c.r.wr) + "%" : "—"), h("span", { class: "dim" }, `${c.r.w}W ${c.r.l}L`))),
        h("td", { class: "num" }, c.r.kda.toFixed(2)), h("td", { class: "num" }, c.r.csm === null ? "—" : c.r.csm.toFixed(1)),
        h("td", { class: "num" }, c.lane === null ? "—" : signed(c.lane) || "0"), h("td", { class: "num" }, lp(c)), h("td", { class: "num dim" }, shortDate(c.last)))))));
  }

  function draw() {
    const box = $("champions-root"), bar = filters(), scope = inScope(), list = ChampionCards.roster(scope);
    wantIcons(list.map((c) => c.name));
    if (!all.length || !list.length || ui.list) {
      setArt("");
      box.replaceChildren(h("div", { class: "page-head" }, h("h1", {}, "Champions"), h("span", { class: "dim num" }, list.length ? `${list.length} played` : ""), all.length ? bar : ""),
        list.length ? champTable(list) : h("div", { class: "empty" }, all.length ? "No games in this selection." : "No League games yet. Play one and your champions show up here."));
      return;
    }
    const me = list.find((c) => c.name === ui.champ) || list[0];
    ui.champ = me.name;
    const games = [...me.games].sort((a, b) => b.started_at - a.started_at), others = scope.filter((m) => m.c !== me.name);
    setArt(me.name);
    const top = list.slice(0, 6);
    if (!top.includes(me)) top.splice(5, 1, me);
    const roles = new Map();
    for (const m of games) if (m.f?.pos) roles.set(m.f.pos, (roles.get(m.f.pos) || 0) + 1);
    const role = [...roles].sort((a, b) => b[1] - a[1])[0];
    const roleName = role && { TOP: "top", JUNGLE: "jungle", MIDDLE: "mid", BOTTOM: "bot", UTILITY: "support" }[role[0]];
    wantIcons(games.map((m) => m.f?.opp).filter(Boolean));
    const matchups = ChampionCards.matchups(me.name, games, { icon: champIcon, date: shortDate, note: noteBox, at: ui,
      changed: (mode) => savePref("champMatchups", mode), open: (m) => openMatch(m.id) });
    box.replaceChildren(...[
      h("header", { class: "ch-head" }, champIcon(me.name, "portrait"),
        h("div", {}, h("h1", {}, me.name), h("p", { class: "num" }, `${plural(games.length, "game")}${roleName ? `, ${role[1] === games.length ? "all" : "mostly"} ${roleName}` : ""}. Last played ${shortDate(me.last)}.`))),
      h("div", { class: "ch-bar" },
        h("nav", { class: "ch-tabs", "aria-label": "Your champions" }, ...top.map((c) => h("button", { type: "button", class: c === me ? "active" : "", "aria-current": c === me ? "page" : null, onclick: () => { choose(c.name); draw(); } },
          champIcon(c.name), h("span", {}, c.name), h("small", { class: "num" }, String(c.games.length))))),
        list.length > 1 ? h("button", { type: "button", class: "ghost ch-all", onclick: () => { ui.list = true; draw(); $("view-champions").scrollTop = 0; } }, `See all ${list.length}`) : null,
        bar),
      h("div", { class: "ch-top" }, ChampionCards.going(me.name, games, others), ChampionCards.standsOut(me.name, games, others)),
      matchups,
      h("div", { class: "ch-three" }, ...[ChampionCards.dying(games, others), ChampionCards.leading(games), ChampionCards.winning(games)].filter(Boolean)),
      clipsRow(me.name),
      recent(me.name, games)].filter(Boolean));
  }

  return { show, open };
})();
