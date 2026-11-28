"use strict";
// Riftclip library window. Plain JavaScript, no build step.

const tauri = window.__TAURI__;
const invoke = (cmd, args) => tauri.core.invoke(cmd, args);
const fileUrl = (path) => (path ? tauri.core.convertFileSrc(path) : "");
const $ = (id) => document.getElementById(id);

// ---------- small helpers ----------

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
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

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
  box.replaceChildren(...content);
  $("modal").hidden = false;
}
$("modal").addEventListener("mousedown", (e) => { if (e.target === $("modal")) closeModal(); });

/** Ask before something destructive. Resolves true if confirmed. */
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

/** Ask for a line of text. Resolves the text, or null if cancelled. */
function promptBox(title, initial, actionLabel) {
  return new Promise((resolve) => {
    const input = h("input", { type: "text", value: initial || "", maxLength: 80 });
    const done = (v) => { closeModal(); resolve(v); };
    const ok = () => done(input.value.trim() || null);
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") ok(); if (e.key === "Escape") done(null); });
    openModal(false, h("h3", {}, title), input,
      h("div", { class: "btns" },
        h("button", { onclick: () => done(null) }, "Cancel"),
        h("button", { class: "primary", onclick: ok }, actionLabel)));
    input.focus();
    input.select();
  });
}

// Hover tooltip for timeline markers.
function showTip(text, x, y) {
  const tip = $("tip");
  tip.textContent = text;
  tip.hidden = false;
  const w = tip.offsetWidth;
  tip.style.left = clamp(x - w / 2, 6, window.innerWidth - w - 6) + "px";
  tip.style.top = y - 34 + "px";
}
const hideTip = () => { $("tip").hidden = true; };

// ---------- event presentation ----------

const OBJECTIVES = ["dragon", "baron", "herald", "voidgrubs", "atakhan", "turret", "inhibitor"];
const hiddenTypes = ["game_start", "game_end"];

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
  return events.filter((e) => !hiddenTypes.includes(e.type) && state.filters.has(category(e)));
}

/** CSS class for an event's colour. */
function eventKind(e) {
  const c = category(e);
  if (c === "others") return OBJECTIVES.includes(e.type) || e.type === "ace" ? "k-enemy" : "k-other";
  return { kills: "k-kill", deaths: "k-death", assists: "k-assist", objectives: "k-obj", marks: "k-mark" }[c];
}

// Small white icons (24x24 view box) drawn inside the markers.
const ICONS = {
  sword: "M6.2 3l7.6 7.6-2.2 2.2L4 5.2V3zm11.6 0H20v2.2l-7.6 7.6-2.2-2.2zM3.5 16.9l3.6-3.6 3.6 3.6-1.4 1.4-.7-.7-2.2 2.2.7.7L5.7 22l-3.6-3.6 1.4-1.4.7.7 2.2-2.2zm17 0-1.4 1.4-.7-.7-2.2 2.2.7.7-1.4 1.4-3.6-3.6 1.4-1.4.7.7 2.2-2.2-.7-.7 1.4-1.4z",
  skull: "M12 2C7 2 3.5 5.6 3.5 10.3c0 2.7 1.2 4.9 3.3 6.3V20a1 1 0 0 0 1 1h1.7v-2h1.5v2h2v-2h1.5v2h1.7a1 1 0 0 0 1-1v-3.4c2.1-1.4 3.3-3.6 3.3-6.3C20.5 5.6 17 2 12 2zm-3.3 7.3a2 2 0 1 1 0 4 2 2 0 0 1 0-4zm6.6 0a2 2 0 1 1 0 4 2 2 0 0 1 0-4zM12 14.2l1.3 2.3h-2.6z",
  assist: "M12 3.5l2.4 5 5.4.6-4 3.7 1.1 5.3L12 15.4l-4.9 2.7 1.1-5.3-4-3.7 5.4-.6z",
  dragon: "M12 2c1 3.2 4.6 4.7 4.6 9.1A4.6 4.6 0 0 1 12 15.7a4.6 4.6 0 0 1-4.6-4.6c0-2.1 1.1-3.3 2-4.2.1 1.5.8 2.6 2 3 .3-3.3-.3-5.6.6-7.9zM6 17h12v2H6zm2 3h8v2H8z",
  baron: "M4 7l4 3.5L12 4l4 6.5L20 7l-1.6 11H5.6zm1.6 12.5h12.8V21H5.6z",
  eye: "M12 5C6.5 5 2.7 9.3 2 12c.7 2.7 4.5 7 10 7s9.3-4.3 10-7c-.7-2.7-4.5-7-10-7zm0 11.5a4.5 4.5 0 1 1 0-9 4.5 4.5 0 0 1 0 9zm0-6.8a2.3 2.3 0 1 0 0 4.6 2.3 2.3 0 0 0 0-4.6z",
  tower: "M7 2h2v2h2V2h2v2h2V2h2v5l-2 2v9l2 2v2H5v-2l2-2V9L5 7V2h2zm3 9v4h4v-4z",
  crystal: "M12 2l6 7-6 13L6 9zm0 4.2L9.2 9 12 15.3 14.8 9z",
  flag: "M5 2h2v20H5zm3 1h10.5l-2.3 4 2.3 4H8z",
  dot: "M12 7a5 5 0 1 1 0 10 5 5 0 0 1 0-10z",
};

function iconName(e) {
  switch (e.type) {
    case "manual": return "flag";
    case "dragon": return "dragon";
    case "baron": case "atakhan": return "baron";
    case "herald": case "voidgrubs": return "eye";
    case "turret": return "tower";
    case "inhibitor": return "crystal";
  }
  if (e.involvement === "victim") return "skull";
  if (e.involvement === "assist") return "assist";
  if (e.involvement === "killer") return "sword";
  if (e.type === "champion_kill" || e.type === "ace" || e.type === "multikill") return e.involvement === "enemy" ? "skull" : "sword";
  return "dot";
}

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

/** The round coloured badge used for an event on the timeline and in lists. */
function eventBadge(e, extraClass) {
  const big = e.type === "multikill" || e.type === "baron" || e.type === "atakhan";
  return h("span", { class: `badge-ev ${eventKind(e)}${big ? " big" : ""} ${extraClass || ""}` }, icon(iconName(e)));
}

function rankText(p) {
  if (!p.rank_tier) return "";
  const tier = p.rank_tier[0] + p.rank_tier.slice(1).toLowerCase();
  return tier + (p.rank_division ? " " + p.rank_division : "") + " · " + p.rank_lp + " LP";
}

// ---------- state ----------

const state = {
  tab: "matches",
  matches: [],
  selectedId: null,
  details: null,       // match_details of the selected match
  filters: loadFilters(), // event categories shown on the timeline and in the list
  activeClip: null,    // the clip being watched: a highlighted range of the match
  clipFile: false,     // true when that clip plays from its own file (full recording deleted)
  sel: null,           // {start, end} selection for a new clip, in seconds
  clipFilter: "all",
  clipsOnlyFavorites: false,
  settings: null,
  status: { text: "", match_id: null, recording: false, since: null },
  padBefore: 12,
  padAfter: 6,
};
let video = null;      // the match player's <video>
let tl = null;         // timeline element refs

// ---------- tabs ----------

function showTab(tab) {
  if (view !== "normal") setView("normal");
  state.tab = tab;
  for (const b of $("tabs").children) b.classList.toggle("active", b.dataset.tab === tab);
  const shown = tab === "favorites" ? "clips" : tab;
  for (const t of ["matches", "clips", "settings"]) $("view-" + t).hidden = t !== shown;
  state.clipsOnlyFavorites = tab === "favorites";
  const head = document.querySelector(".clips-head h2");
  if (head) head.textContent = tab === "favorites" ? "Favorites" : "All clips";
  if (tab !== "matches" && video) video.pause();
  if (tab === "matches") loadMatches().catch(fail);
  if (tab === "clips" || tab === "favorites") loadClips().catch(fail);
  if (tab === "settings") loadSettings().catch(fail);
}
for (const b of $("tabs").children) b.addEventListener("click", () => showTab(b.dataset.tab));

// ---------- status line ----------

function renderStatus() {
  const s = state.status;
  const el = $("status");
  el.classList.toggle("recording", !!s.recording);
  el.classList.toggle("ingame", !!s.match_id && !s.recording);
  let text = s.text || "";
  if (s.since) text += "  ·  " + clock(Date.now() / 1000 - s.since);
  $("status-text").textContent = text;
}
async function pollStatus() {
  try {
    const before = state.status;
    state.status = await invoke("get_status");
    renderStatus();
    // A match started or finished, or its files were just saved: refresh the list.
    if (before.match_id !== state.status.match_id || before.text !== state.status.text) {
      if (state.tab === "matches") await loadMatches();
    }
  } catch (_) { /* the app is shutting down */ }
}
setInterval(() => { if (!document.hidden) pollStatus(); }, 2000);
setInterval(renderStatus, 1000);

// ---------- match list ----------

async function loadMatches() {
  state.matches = await invoke("list_matches");
  renderMatchList();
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

function renderMatchList() {
  const list = $("match-list");
  if (!state.matches.length) {
    list.replaceChildren(h("div", { class: "empty" }, "No matches yet. Play a game with Riftclip running and it will show up here."));
    return;
  }
  list.replaceChildren(...state.matches.map((m) => {
    const live = state.status.match_id === m.id;
    const result = m.result === "win" ? "Victory" : m.result === "loss" ? "Defeat" : "";
    const thumb = h("div", { class: "thumb" + (m.thumbnail_path ? "" : " none") },
      live && h("span", { class: "live" }, "LIVE"),
      m.duration > 0 && h("span", { class: "badge" }, clock(m.duration)));
    if (m.thumbnail_path) thumb.style.backgroundImage = `url("${fileUrl(m.thumbnail_path)}")`;
    return h("div", { class: "match-card" + (m.id === state.selectedId ? " selected" : ""), onclick: () => selectMatch(m.id).catch(fail) },
      thumb,
      h("div", { class: "info" },
        h("div", { class: "title" },
          h("span", {}, m.champion || "Unknown"),
          h("span", { class: "sub" }, `${m.kills} / ${m.deaths} / ${m.assists}`),
          h("span", { class: "res " + (m.result === "win" ? "win" : m.result === "loss" ? "loss" : "sub") }, result)),
        h("div", { class: "sub" }, dateText(m.started_at)),
        h("div", { class: "sub" }, [m.queue || m.game_mode, m.clip_count ? `${m.clip_count} clip${m.clip_count === 1 ? "" : "s"}` : ""].filter(Boolean).join("  ·  "))));
  }));
}

async function selectMatch(id) {
  state.selectedId = id;
  state.activeClip = null;
  state.clipFile = false;
  state.sel = null;
  state.details = await invoke("match_details", { id });
  state.links = await invoke("opgg_links", { matchId: id }).catch(() => null);
  renderMatchList();
  renderMatchView();
}

/** Re-read the selected match without rebuilding the player (keeps playback going). */
async function refreshDetails() {
  if (state.selectedId === null) return;
  const before = state.details;
  state.details = await invoke("match_details", { id: state.selectedId });
  state.links = await invoke("opgg_links", { matchId: state.selectedId }).catch(() => null);
  if (state.activeClip) {
    state.activeClip = state.details.clips.find((c) => c.id === state.activeClip.id) || null;
    if (!state.activeClip) state.clipFile = false;
  }
  const sameVideo = before && before.match.recording_path === state.details.match.recording_path && (state.activeClip || !state.clipFile);
  if (sameVideo && video) {
    renderClipBanner();
    renderLower();
    renderTimeline();
  } else {
    renderMatchView();
  }
}

// ---------- match view ----------
//
// Everything on the timeline is in match time (seconds into the full
// recording). Normally the player shows the full recording, so match time and
// video time are the same and a clip is just a highlighted range. When the
// full recording has been deleted, a clip plays from its own file and the
// timeline covers only that clip.

/** The stretch of match time the player and timeline cover: [start, end]. */
function domain() {
  if (state.clipFile && state.activeClip) {
    const c = state.activeClip;
    const len = video && isFinite(video.duration) && video.duration > 0 ? video.duration : c.end - c.start;
    // The cut starts on a keyframe at or before the clip start; the file is
    // anchored at its end, which is exact.
    return [Math.max(0, c.end - len), c.end];
  }
  const len = video && isFinite(video.duration) && video.duration > 0 ? video.duration : state.details ? state.details.match.duration : 0;
  return [0, len];
}
function duration() { const [a, b] = domain(); return b - a; }
/** Current position in match time. */
function now() { return video ? domain()[0] + video.currentTime : 0; }

function seek(t, play) {
  if (!video) return;
  const [a, b] = domain();
  if (state.clipFile && (t < a - 0.5 || t > b)) return; // outside the clip: nothing to show
  video.currentTime = clamp(t - a, 0, Math.max(0, b - a - 0.05));
  if (play) video.play().catch(() => {});
}

function renderMatchView() {
  const box = $("match-view");
  const d = state.details;
  video = null;
  tl = null;
  if (!d) {
    box.replaceChildren(h("div", { class: "empty" }, state.matches.length ? "Select a match." : ""));
    return;
  }
  const m = d.match;
  const me = d.players.find((p) => p.is_me);
  const live = state.status.match_id === m.id;
  const result = m.result === "win" ? "Victory" : m.result === "loss" ? "Defeat" : "";

  const head = h("div", { class: "mv-head" },
    h("h2", {}, m.champion || "Match"),
    result && h("span", { class: m.result === "win" ? "win" : "loss" }, result),
    me && h("span", {}, `${me.kills} / ${me.deaths} / ${me.assists}`),
    h("span", { class: "sub" }, [m.queue || m.game_mode, dateText(m.started_at), clock(m.duration)].filter(Boolean).join("  ·  ")),
    h("div", { class: "actions" },
      m.recording_path && h("button", { class: "ghost", onclick: () => invoke("show_in_folder", { path: m.recording_path }).catch(fail) }, "Show file"),
      m.recording_path && !live && h("button", { class: "ghost danger", onclick: deleteRecording }, "Delete recording"),
      !live && h("button", { class: "ghost danger", onclick: deleteMatch }, "Delete match")));

  const player = h("div", { class: "player", id: "player" });
  const parts = [head, h("div", { id: "clip-banner" }), player];

  if (live) {
    player.append(h("div", { class: "notice" }, "This match is being played right now. The recording will be available when it ends."));
  } else if (m.recording_path || d.clips.length) {
    const firstClip = !m.recording_path ? d.clips[0] : null;
    if (firstClip) { state.activeClip = firstClip; state.clipFile = true; }
    video = h("video", { src: fileUrl(m.recording_path || firstClip.path), preload: "metadata", controls: false });
    video.addEventListener("click", togglePlay);
    video.addEventListener("dblclick", () => setView(view === "full" ? "normal" : "full"));
    video.addEventListener("timeupdate", () => { updatePlayhead(); stopAtClipEnd(); });
    video.addEventListener("loadedmetadata", () => { renderTimeline(); updatePlayhead(); });
    video.addEventListener("play", updatePlayButton);
    video.addEventListener("pause", updatePlayButton);
    video.addEventListener("error", () => {
      if (!player.querySelector(".notice")) {
        player.append(h("div", { class: "notice" }, "This video could not be loaded. The file may have been moved or deleted."));
      }
    });
    player.append(video);
    parts.push(h("div", { class: "timeline", id: "timeline" }), h("div", { class: "controls", id: "controls" }));
    if (firstClip) parts.splice(1, 0, h("div", { class: "notice-line" }, "The full recording of this match is no longer kept; its clips play here."));
  } else {
    player.append(h("div", { class: "notice" }, "The full recording of this match is no longer kept. Its clips and timeline are still here."));
  }
  parts.push(h("div", { class: "lower", id: "lower" }));
  box.replaceChildren(...parts);
  if (video) {
    renderControls();
    renderTimeline();
  }
  renderLower();
  renderClipBanner();
}

// ---------- player size ----------

let view = "normal"; // "normal", "large" or "full"

/** Switch between the normal layout, a large player, and full screen. */
function setView(next) {
  const wasFull = view === "full";
  view = next;
  document.body.classList.toggle("large", next !== "normal");
  document.body.classList.toggle("full", next === "full");
  if (wasFull !== (next === "full")) invoke("set_fullscreen", { fullscreen: next === "full" }).catch(() => {});
  const large = $("large-btn"), full = $("full-btn");
  if (large) large.textContent = next === "large" ? "Smaller" : "Larger";
  if (full) full.textContent = next === "full" ? "Exit full screen" : "Full screen";
  // The timeline is laid out in percentages, so it follows the new width by itself.
}

function togglePlay() {
  if (!video) return;
  if (video.paused) video.play().catch(() => {}); else video.pause();
}
function updatePlayButton() {
  const b = $("play-btn");
  if (b && video) b.textContent = video.paused ? "Play" : "Pause";
}

function renderControls() {
  const box = $("controls");
  if (!box || !video) return;
  const titleInput = h("input", { type: "text", id: "clip-title", placeholder: "Clip name", maxLength: 80 });
  titleInput.addEventListener("keydown", (e) => { e.stopPropagation(); if (e.key === "Enter") saveClip(); });
  const volume = h("input", { type: "range", min: 0, max: 1, step: 0.05, value: video.volume, title: "Volume" });
  volume.addEventListener("input", () => { video.volume = Number(volume.value); video.muted = false; });
  const speed = h("select", { title: "Playback speed" }, ...[0.25, 0.5, 1, 1.5, 2].map((s) => h("option", { value: s, selected: s === 1 }, s + "x")));
  speed.addEventListener("change", () => { video.playbackRate = Number(speed.value); });
  box.replaceChildren(
    h("button", { id: "play-btn", onclick: togglePlay }, "Play"),
    h("button", { id: "large-btn", class: "ghost", onclick: () => setView(view === "large" ? "normal" : "large"), title: "Larger player (L)" }, view === "large" ? "Smaller" : "Larger"),
    h("button", { id: "full-btn", class: "ghost", onclick: () => setView(view === "full" ? "normal" : "full"), title: "Full screen (F, Esc to leave)" }, view === "full" ? "Exit full screen" : "Full screen"),
    h("span", { class: "time", id: "time-label" }, "00:00 / 00:00"),
    volume, speed,
    h("span", { class: "gap" }),
    h("button", { onclick: () => setSel("start"), title: "Start the clip at the current time (I)" }, "Set start"),
    h("button", { onclick: () => setSel("end"), title: "End the clip at the current time (O)" }, "Set end"),
    h("span", { class: "sel", id: "sel-label" }),
    titleInput,
    h("button", { class: "primary", id: "save-clip", onclick: saveClip, disabled: true }, "Save clip"),
    h("button", { class: "ghost", id: "clear-sel", onclick: () => { state.sel = null; renderSelection(); }, hidden: true }, "Clear"));
  renderSelection();
}

// ---------- timeline ----------

function renderTimeline() {
  const box = $("timeline");
  if (!box || !state.details) return;
  const total = duration();
  const track = h("div", { class: "tl-track" });
  const progress = h("div", { class: "tl-progress" });
  const sel = h("div", { class: "tl-sel", hidden: true });
  track.append(progress, sel);

  const [lo, hi] = domain();
  const pct = (t) => (total > 0 ? clamp((t - lo) / total, 0, 1) * 100 : 0) + "%";
  // Saved clips as bands; the one being watched stands out.
  for (const c of state.details.clips) {
    if (c.end < lo || c.start > hi) continue;
    const active = state.activeClip && state.activeClip.id === c.id;
    const band = h("div", { class: "tl-clip" + (active ? " active" : "") });
    band.style.left = pct(Math.max(c.start, lo));
    band.style.width = (total > 0 ? clamp((Math.min(c.end, hi) - Math.max(c.start, lo)) / total, 0, 1) * 100 : 0) + "%";
    track.append(band);
  }

  const markers = visibleEvents(state.details.events).filter((e) => e.rec_time >= lo - 0.5 && e.rec_time <= hi + 0.5).map((e) => {
    const mk = eventBadge(e, "tl-marker");
    mk.style.left = pct(e.rec_time);
    mk.addEventListener("mouseenter", () => { const r = mk.getBoundingClientRect(); showTip(`${clock(e.rec_time)}  ${e.detail}`, r.left + r.width / 2, r.top); });
    mk.addEventListener("mouseleave", hideTip);
    mk.addEventListener("click", (ev) => { ev.stopPropagation(); seek(e.rec_time - 5, true); });
    return mk;
  });

  const playhead = h("div", { class: "tl-playhead" });
  const hStart = h("div", { class: "tl-handle", hidden: true, title: "Drag to move the clip start" });
  const hEnd = h("div", { class: "tl-handle", hidden: true, title: "Drag to move the clip end" });
  box.replaceChildren(track, ...markers, playhead, hStart, hEnd);
  tl = { box, track, progress, sel, playhead, hStart, hEnd };

  // Click or drag on the track to scrub.
  const timeAt = (clientX) => {
    const r = track.getBoundingClientRect();
    return lo + clamp((clientX - r.left) / r.width, 0, 1) * duration();
  };
  track.addEventListener("pointerdown", (e) => {
    track.setPointerCapture(e.pointerId);
    const move = (ev) => seek(timeAt(ev.clientX), false);
    move(e);
    const up = () => { track.removeEventListener("pointermove", move); track.removeEventListener("pointerup", up); };
    track.addEventListener("pointermove", move);
    track.addEventListener("pointerup", up);
  });
  // Drag the selection handles.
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
  const [lo, hi] = domain();
  const total = hi - lo;
  const label = $("time-label");
  if (label) label.textContent = `${clock(now())} / ${clock(state.clipFile ? hi : total)}`;
  if (!tl) return;
  const p = (total > 0 ? clamp((now() - lo) / total, 0, 1) * 100 : 0) + "%";
  tl.playhead.style.left = p;
  tl.progress.style.width = p;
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
  renderSelection();
}

function renderSelection() {
  const s = state.sel;
  const total = duration();
  const valid = !!s && !state.clipFile && s.end - s.start >= 1;
  const save = $("save-clip");
  if (save) save.disabled = !valid;
  const clear = $("clear-sel");
  if (clear) clear.hidden = !s;
  const label = $("sel-label");
  if (label) label.textContent = s ? `${clock(s.start)} – ${clock(s.end)}  (${Math.round(s.end - s.start)} s)` : "";
  if (!tl) return;
  const show = !!s && !state.clipFile && total > 0;
  tl.sel.hidden = tl.hStart.hidden = tl.hEnd.hidden = !show;
  if (show) {
    const a = clamp(s.start / total, 0, 1) * 100, b = clamp(s.end / total, 0, 1) * 100;
    tl.sel.style.left = a + "%";
    tl.sel.style.width = b - a + "%";
    tl.hStart.style.left = a + "%";
    tl.hEnd.style.left = b + "%";
  }
}

/** Select the stretch around an event, ready to save as a clip. */
function selectAround(e) {
  if (!video || state.clipFile) return;
  clearClip();
  const total = duration();
  state.sel = { start: Math.max(0, e.rec_time - state.padBefore), end: Math.min(total || Infinity, e.rec_time + state.padAfter) };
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
  save.textContent = "Saving …";
  try {
    await invoke("create_clip", { matchId: state.details.match.id, start: s.start, end: s.end, title });
    state.sel = null;
    $("clip-title").value = "";
    toast(`Saved clip "${title}"`);
    await refreshDetails();
    state.matches = await invoke("list_matches");
    renderMatchList();
  } catch (e) {
    fail(e);
  } finally {
    save.textContent = "Save clip";
    renderSelection();
  }
}

// ---------- watching a clip in the main viewer ----------

/** Watch a clip: on the full recording, jump to its range and play it there,
 *  keeping the whole timeline; without a recording, play the clip's file. */
function playClip(clip) {
  if (!video) return;
  const fromFile = !state.details.match.recording_path;
  const switching = fromFile && (!state.activeClip || state.activeClip.id !== clip.id);
  state.activeClip = clip;
  state.clipFile = fromFile;
  if (switching) {
    video.src = fileUrl(clip.path);
    video.addEventListener("loadedmetadata", function go() {
      video.removeEventListener("loadedmetadata", go);
      renderTimeline();
      video.play().catch(() => {});
    });
  } else {
    seek(clip.start, true);
  }
  renderClipBanner();
  renderTimeline();
  renderLower();
}

function clearClip() {
  if (state.clipFile) return; // without the full recording the clip is all there is
  state.activeClip = null;
  renderClipBanner();
  renderTimeline();
  renderLower();
}

/** Pause at the end of the clip being watched (on the full recording). */
function stopAtClipEnd() {
  const c = state.activeClip;
  if (!c || state.clipFile || video.paused) return;
  const t = now();
  if (t >= c.end) {
    video.pause();
  } else if (t < c.start - 2) {
    clearClip(); // moved away from the clip
  }
}

function renderClipBanner() {
  const box = $("clip-banner");
  if (!box) return;
  const c = state.activeClip;
  if (!c) { box.replaceChildren(); return; }
  const fav = h("button", { class: "ghost star" + (c.favorite ? " on" : ""), title: c.favorite ? "Remove from favorites" : "Add to favorites",
    onclick: () => toggleFavorite(c, refreshAfterClipChange) }, c.favorite ? "★" : "☆");
  box.replaceChildren(h("div", { class: "clip-banner" },
    fav,
    h("span", {}, "Clip: ", h("b", {}, c.title || "Clip"), h("span", { class: "sub" }, `  ${clock(c.start)} – ${clock(c.end)}`)),
    h("span", { class: "spacer" }),
    h("button", { onclick: () => playClip(c) }, "Replay clip"),
    !state.clipFile && h("button", { class: "ghost", onclick: clearClip }, "Back to full match")));
}

async function toggleFavorite(c, after) {
  try {
    await invoke("set_favorite", { id: c.id, favorite: !c.favorite });
    c.favorite = !c.favorite;
    if (state.activeClip && state.activeClip.id === c.id) state.activeClip.favorite = c.favorite;
    await after();
  } catch (e) { fail(e); }
}

// ---------- events, clips and players under the player ----------

function renderLower() {
  const box = $("lower");
  const d = state.details;
  if (!box || !d) return;
  const canSeek = !!video;

  // Events, with a filter chip per category (and how many there are)
  const counts = {};
  for (const e of d.events) if (!hiddenTypes.includes(e.type)) counts[category(e)] = (counts[category(e)] || 0) + 1;
  const filter = h("div", { class: "chips" }, ...FILTERS.map(([id, label]) =>
    h("button", { class: "chip " + (state.filters.has(id) ? "on" : ""), "data-filter": id, onclick: () => {
      if (state.filters.has(id)) state.filters.delete(id); else state.filters.add(id);
      saveFilters(); renderLower(); renderTimeline();
    } }, label, h("span", { class: "n" }, String(counts[id] || 0)))));
  const [lo, hi] = domain();
  const reachable = (e) => canSeek && (!state.clipFile || (e.rec_time >= lo - 0.5 && e.rec_time <= hi));
  const events = visibleEvents(d.events);
  const eventRows = events.length ? events.map((e) =>
    h("div", { class: "row" + (reachable(e) ? " click" : " dim"), onclick: reachable(e) ? () => { clearClip(); seek(e.rec_time - 5, true); } : null },
      h("span", { class: "t" }, clock(e.rec_time)),
      eventBadge(e),
      h("span", { class: "grow" }, e.detail),
      canSeek && !state.clipFile && h("span", { class: "acts" }, h("button", { class: "ghost", title: "Select this moment as a clip", onclick: (ev) => { ev.stopPropagation(); selectAround(e); } }, "Clip"))))
    : [h("div", { class: "empty" }, "Nothing to show. Turn on more categories above.")];
  const eventsCard = h("div", { class: "card" },
    h("header", { class: "wrap" }, h("h3", {}, "Timeline"), h("div", { class: "right" }, filter)),
    h("div", { class: "body" }, ...eventRows));

  // Clips
  const clipRows = d.clips.length ? d.clips.map((c) =>
    h("div", { class: "row click" + (state.activeClip && state.activeClip.id === c.id ? " selected" : ""), onclick: () => playClip(c) },
      h("button", { class: "ghost star" + (c.favorite ? " on" : ""), title: c.favorite ? "Remove from favorites" : "Add to favorites",
        onclick: (ev) => { ev.stopPropagation(); toggleFavorite(c, refreshAfterClipChange); } }, c.favorite ? "★" : "☆"),
      h("span", { class: "t" }, clock(c.start)),
      h("span", { class: "grow" }, c.title || "Clip"),
      h("span", { class: "sub" }, Math.round(c.end - c.start) + " s"),
      c.auto && h("span", { class: "tag" }, "auto"),
      clipActions(c, refreshAfterClipChange)))
    : [h("div", { class: "empty" }, video ? "No clips yet. Use Set start and Set end, or the Clip button on a moment." : "No clips for this match.")];
  const clipsCard = h("div", { class: "card" }, h("header", {}, h("h3", {}, `Clips (${d.clips.length})`)), h("div", { class: "body" }, ...clipRows));

  // Players
  let playersCard = null;
  if (d.players.length) {
    const myTeam = (d.players.find((p) => p.is_me) || d.players[0]).team;
    // Keep each player's op.gg link with them through the reordering.
    const links = (state.links && state.links.players) || [];
    d.players.forEach((p, i) => { p.opgg = links[i] || null; });
    const ordered = [...d.players.filter((p) => p.team === myTeam), ...d.players.filter((p) => p.team !== myTeam)];
    const firstEnemy = ordered.findIndex((p) => p.team !== myTeam);
    const rows = ordered.map((p, i) => h("tr", { class: (i === firstEnemy && i > 0 ? "sep" : "") },
      h("td", { class: p.is_me ? "me" : "" }, p.champion || "?"),
      h("td", { class: "sub" }, p.opgg
        ? h("a", { href: "#", class: "opgg", title: "Open on op.gg", onclick: (e) => { e.preventDefault(); invoke("open_opgg", { url: p.opgg }).catch(fail); } }, p.name)
        : p.name),
      h("td", {}, rankText(p) || "—"),
      h("td", { class: "num" }, `${p.kills} / ${p.deaths} / ${p.assists}`),
      h("td", { class: "num" }, p.cs + " CS")));
    const team = (url, label) => url && h("button", { class: "ghost", title: "Open the team on op.gg", onclick: () => invoke("open_opgg", { url }).catch(fail) }, label);
    playersCard = h("div", { class: "card" },
      h("header", {}, h("h3", {}, "Players"), h("div", { class: "right" },
        team(state.links && state.links.allies, "Your team on op.gg"),
        team(state.links && state.links.enemies, "Enemy team on op.gg"))),
      h("div", { class: "body" }, h("table", { class: "players" }, ...rows)));
  }

  box.replaceChildren(eventsCard, h("div", { style: "display:flex;flex-direction:column;gap:14px;min-width:0" }, clipsCard, playersCard));
}

function clipActions(c, after) {
  const stop = (fn) => (ev) => { ev.stopPropagation(); fn(); };
  return h("span", { class: "acts" },
    h("button", { class: "ghost", title: "Rename", onclick: stop(async () => {
      const name = await promptBox("Rename clip", c.title, "Rename");
      if (name) { try { await invoke("rename_clip", { id: c.id, title: name }); await after(); } catch (e) { fail(e); } }
    }) }, "Rename"),
    h("button", { class: "ghost", title: "Show the file in File Explorer", onclick: stop(() => invoke("show_in_folder", { path: c.path }).catch(fail)) }, "File"),
    h("button", { class: "ghost danger", title: "Delete this clip", onclick: stop(async () => {
      if (await confirmBox("Delete this clip?", `"${c.title || "Clip"}" and its file will be deleted. This cannot be undone.`, "Delete clip")) {
        try {
          if (state.activeClip && state.activeClip.id === c.id) { state.clipFile = false; state.activeClip = null; }
          await invoke("delete_clip", { id: c.id });
          await after();
        } catch (e) { fail(e); }
      }
    }) }, "Delete"));
}

async function refreshAfterClipChange() {
  await refreshDetails();
  state.matches = await invoke("list_matches");
  renderMatchList();
}

async function deleteRecording() {
  const m = state.details.match;
  if (!(await confirmBox("Delete the full recording?", "The match, its timeline and its clips stay. You will no longer be able to cut new clips from it.", "Delete recording"))) return;
  try {
    if (video) { video.pause(); video.removeAttribute("src"); video.load(); }
    await invoke("delete_recording", { matchId: m.id });
    await selectMatch(m.id);
    state.matches = await invoke("list_matches");
    renderMatchList();
  } catch (e) { fail(e); }
}

async function deleteMatch() {
  const m = state.details.match;
  if (!(await confirmBox("Delete this match?", "Its recording and timeline will be deleted. Clips you already have are kept in the Clips tab.", "Delete match"))) return;
  try {
    if (video) { video.pause(); video.removeAttribute("src"); video.load(); }
    await invoke("delete_match", { matchId: m.id });
    state.selectedId = null;
    state.details = null;
    await loadMatches();
  } catch (e) { fail(e); }
}

// ---------- keyboard ----------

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

// ---------- clips tab ----------

let allClips = [];
async function loadClips() {
  allClips = await invoke("list_clips");
  renderClips();
}
for (const b of $("clip-filter").children) {
  b.addEventListener("click", () => {
    state.clipFilter = b.dataset.filter;
    for (const x of $("clip-filter").children) x.classList.toggle("active", x === b);
    renderClips();
  });
}

function renderClips() {
  const grid = $("clip-grid");
  const clips = allClips
    .filter((c) => !state.clipsOnlyFavorites || c.favorite)
    .filter((c) => state.clipFilter === "all" || (state.clipFilter === "auto") === !!c.auto);
  if (!clips.length) {
    const msg = state.clipsOnlyFavorites
      ? "No favorites yet. Star a clip (☆) to keep it here."
      : allClips.length ? "No clips match this filter." : "No clips yet. They appear here after a match, or when you save one from a recording.";
    grid.replaceChildren(h("div", { class: "empty" }, msg));
    return;
  }
  grid.replaceChildren(...clips.map((c) => {
    const thumb = h("div", { class: "thumb" + (c.thumbnail_path ? "" : " none") }, h("span", { class: "badge" }, Math.round(c.end - c.start) + " s"));
    if (c.thumbnail_path) thumb.style.backgroundImage = `url("${fileUrl(c.thumbnail_path)}")`;
    const star = h("button", { class: "ghost star card-star" + (c.favorite ? " on" : ""), title: c.favorite ? "Remove from favorites" : "Add to favorites",
      onclick: (ev) => { ev.stopPropagation(); toggleFavorite(c, async () => renderClips()); } }, c.favorite ? "★" : "☆");
    thumb.append(star);
    return h("div", { class: "clip-card", onclick: () => openClipPlayer(c) },
      thumb,
      h("div", { class: "meta" },
        h("div", { class: "grow" },
          h("div", { class: "name" }, c.title || "Clip"),
          h("div", { class: "sub" }, dateText(c.created_at))),
        c.auto && h("span", { class: "tag" }, "auto")));
  }));
}

/** Large player for a single clip, with its actions. */
/** Go to the clip's match and watch the clip there. */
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
  const after = async () => { closeModal(); await loadClips(); };
  const acts = clipActions(c, after);
  acts.style.opacity = "1";
  openModal(true, v,
    h("div", { style: "display:flex;align-items:center;gap:10px;padding:0 4px" },
      h("div", { class: "grow", style: "flex:1;min-width:0" }, h("div", { class: "name", style: "font-weight:600" }, c.title || "Clip"), h("div", { class: "sub" }, dateText(c.created_at))),
      c.match_id !== null && h("button", { title: "Watch it on the match's timeline", onclick: async () => { closeModal(); await openInMatch(c); } }, "Open in match"),
      acts,
      h("button", { onclick: closeModal }, "Close")));
}

// ---------- settings ----------

async function loadSettings() {
  const [settings, info] = await Promise.all([invoke("get_settings"), invoke("app_info")]);
  state.settings = settings;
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
  const card = (title, ...fields) => h("div", { class: "card" }, h("header", {}, h("h3", {}, title)), h("div", { class: "body" }, ...fields));

  const fps = h("select", { id: "s-fps" }, h("option", { value: 60, selected: s.fps === 60 }, "60 fps"), h("option", { value: 30, selected: s.fps === 30 }, "30 fps"));
  const form = $("settings-form");
  form.replaceChildren(
    card("Recording",
      field("Record matches automatically", "Starts when the game has loaded and stops when it ends.", check("s-record", s.record_enabled)),
      field("Frame rate", null, fps),
      field("Video quality (Mbps)", "Higher looks better and uses more disk. 20 Mbps is about 9 GB per hour.", num("s-bitrate", s.bitrate_kbps / 1000, 1, 100, 1))),
    card("Automatic clips",
      field("Make clips automatically after each match", null, check("s-auto", a.enabled)),
      field("My kills", "Multikills become one clip.", check("s-kills", a.kills), true),
      field("My deaths", null, check("s-deaths", a.deaths), true),
      field("My assists", null, check("s-assists", a.assists), true),
      field("Objectives my team takes", "Dragon, Baron, Herald, turrets, inhibitors.", check("s-objectives", a.objectives), true),
      field("Seconds before the moment", null, num("s-before", a.pad_before, 0, 120)),
      field("Seconds after the moment", null, num("s-after", a.pad_after, 0, 120))),
    card("Instant replay",
      field("Show a replay when I die", "Plays muted over the game, without taking focus. The game must be in Borderless mode.", check("s-replay", s.replay.enabled)),
      field("Replay length (seconds)", "Ends 2 seconds after the death. 3 to 30.", num("s-replay-len", s.replay.length_secs, 3, 30)),
      field("Corner", null, h("select", { id: "s-replay-corner" }, ...[["top-left", "Top left"], ["top-right", "Top right"], ["bottom-left", "Bottom left"], ["bottom-right", "Bottom right"]].map(([v, l]) =>
        h("option", { value: v, selected: s.replay.corner === v }, l)))),
      field("Size", null, h("select", { id: "s-replay-size" }, ...[[22, "Small"], [30, "Medium"], [40, "Large"]].map(([v, l]) =>
        h("option", { value: v, selected: s.replay.size_pct === v }, l)))),
      field("Full screen / corner hotkey", "Only taken while a replay is showing.", h("input", { type: "text", id: "s-replay-full", value: s.hotkeys.replay_fullscreen })),
      field("Close replay hotkey", null, h("input", { type: "text", id: "s-replay-close", value: s.hotkeys.replay_close }))),
    card("In-game overlay",
      field("Rank panel", "Everyone's rank and wins, on the loading screen and while the key below is held.", check("s-ov-ranks", s.overlay.ranks_enabled)),
      field("Hold to show ranks", null, h("input", { type: "text", id: "s-ov-ranks-key", value: s.hotkeys.show_ranks }), true),
      field("Gold difference on the scoreboard", "While you hold Tab: item gold difference between each pair of lane opponents, and the team total.", check("s-ov-gold", s.overlay.gold_enabled)),
      field("Gold numbers: across (%)", "Horizontal centre between the two teams.", num("s-sb-x", +(s.overlay.scoreboard.x * 100).toFixed(1), 0, 100, 0.1), true),
      field("Gold numbers: first row (%)", "Height of the top-lane row, from the top of the screen.", num("s-sb-first", +(s.overlay.scoreboard.first_row * 100).toFixed(1), 0, 100, 0.1), true),
      field("Gold numbers: row spacing (%)", null, num("s-sb-step", +(s.overlay.scoreboard.row_step * 100).toFixed(2), 0, 30, 0.01), true),
      field("Gold numbers: team total (%)", "Height of the team total.", num("s-sb-total", +(s.overlay.scoreboard.total_y * 100).toFixed(1), 0, 100, 0.1), true),
      field("Panel size", null, h("select", { id: "s-ov-scale" }, ...[[0.85, "Small"], [1, "Normal"], [1.25, "Large"], [1.5, "Extra large"]].map(([v, l]) =>
        h("option", { value: v, selected: Math.abs(s.overlay.scale - v) < 0.01 }, l)))),
      field("Background method", "Only change this if the panels appear on a black screen instead of over the game.", h("select", { id: "s-ov-transparency" },
        ...[["colorkey", "Method A (default)"], ["alpha", "Method B"], ["none", "Method C"]].map(([v, l]) => h("option", { value: v, selected: s.overlay.transparency === v }, l))))),
    card("Storage",
      field("Recordings folder", info.data_folder, h("button", { type: "button", id: "s-folder", onclick: () => invoke("open_data_folder").catch(fail) }, "Open folder")),
      field("Keep full recordings of the last … matches", "Older full recordings are deleted; their clips, timeline and players stay. 0 keeps every recording.", num("s-keep", s.keep_recent_recordings, 0, 1000)),
      field("Also delete full recordings after (days)", "0 turns this off.", num("s-days", s.retention_days, 0, 3650)),
      field("Also keep at most (GB) of full recordings", "0 means no limit. The oldest go first.", num("s-gb", s.max_recordings_gb, 0, 100000))),
    card("Hotkey and tools",
      field("Mark a moment while playing", "Adds a marker to the timeline. Examples: F9, Ctrl+F8, Alt+M.", h("input", { type: "text", id: "s-mark", value: s.hotkeys.mark })),
      field("ffmpeg location", info.ffmpeg_found ? "ffmpeg was found. Leave empty to find it automatically." : "ffmpeg was NOT found: recordings cannot be finalized or cut. Install it or enter the path to ffmpeg.exe.",
        h("input", { type: "text", id: "s-ffmpeg", value: s.ffmpeg_path || "", placeholder: "automatic" }))),
    h("div", { class: "save-bar" }, h("span", { class: "sub" }, "Recording settings apply from the next match."), h("button", { class: "primary", type: "submit" }, "Save settings")));
}

$("settings-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const s = structuredClone(state.settings); // keeps fields this screen does not show
  const n = (id) => Number($(id).value);
  s.record_enabled = $("s-record").checked;
  s.fps = n("s-fps");
  s.bitrate_kbps = Math.round(n("s-bitrate") * 1000);
  s.auto_clips = { ...s.auto_clips, enabled: $("s-auto").checked, kills: $("s-kills").checked, deaths: $("s-deaths").checked, assists: $("s-assists").checked, objectives: $("s-objectives").checked, pad_before: n("s-before"), pad_after: n("s-after") };
  s.keep_recent_recordings = Math.round(n("s-keep"));
  s.retention_days = Math.round(n("s-days"));
  s.max_recordings_gb = Math.round(n("s-gb"));
  s.hotkeys = { ...s.hotkeys, mark: $("s-mark").value.trim() || "F9",
    replay_fullscreen: $("s-replay-full").value.trim() || "F10", replay_close: $("s-replay-close").value.trim() || "F11" };
  s.hotkeys.show_ranks = $("s-ov-ranks-key").value.trim() || "F7";
  s.overlay = { ...s.overlay, ranks_enabled: $("s-ov-ranks").checked, gold_enabled: $("s-ov-gold").checked, scale: n("s-ov-scale"), transparency: $("s-ov-transparency").value,
    scoreboard: { x: n("s-sb-x") / 100, first_row: n("s-sb-first") / 100, row_step: n("s-sb-step") / 100, total_y: n("s-sb-total") / 100 } };
  s.replay = { ...s.replay, enabled: $("s-replay").checked, length_secs: n("s-replay-len"), corner: $("s-replay-corner").value, size_pct: n("s-replay-size") };
  s.ffmpeg_path = $("s-ffmpeg").value.trim() || null;
  try {
    const warning = await invoke("save_settings", { settings: s });
    if (warning) toast(warning, true); else toast("Settings saved");
    await loadSettings();
  } catch (err) { fail(err); }
});

// ---------- start ----------

window.addEventListener("focus", () => {
  if (state.tab === "matches") loadMatches().catch(fail);
  if (state.tab === "clips" || state.tab === "favorites") loadClips().catch(fail);
});

(async () => {
  try {
    const settings = await invoke("get_settings");
    state.padBefore = settings.auto_clips.pad_before;
    state.padAfter = settings.auto_clips.pad_after;
  } catch (_) { /* defaults are fine */ }
  await pollStatus();
  await loadMatches().catch(fail);
})();
