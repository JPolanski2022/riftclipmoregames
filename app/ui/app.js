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

let returnFocus;
function closeModal() {
  $("modal-box").querySelectorAll("video").forEach((v) => { v.pause(); v.removeAttribute("src"); v.load(); });
  $("modal").hidden = true;
  $("modal-box").replaceChildren();
  if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
  returnFocus = null;
}
function openModal(wide, ...content) {
  if ($("modal").hidden) returnFocus = document.activeElement;
  const box = $("modal-box");
  box.className = "modal-box" + (wide ? " wide" : "");
  box.replaceChildren(...content);
  $("modal").hidden = false;
  box.querySelector("input, button")?.focus({ preventScroll: true });
}
let modalLocked = false; // a job is running in the modal: clicking outside does not close it
$("modal").addEventListener("mousedown", (e) => { if (e.target === $("modal") && !modalLocked) closeModal(); });

/** Delete with `cmd`; when the file's folder can't be reached (a removed
 *  drive, a folder deleted by hand), offer to remove the library entry
 *  anyway. Resolves false when that offer is declined. */
async function deleteEntry(cmd, args, what) {
  try { await invoke(cmd, args); return true; }
  catch (e) {
    const msg = String(e && e.message ? e.message : e);
    if (!msg.startsWith("Its folder can't be reached")) throw e;
    if (!(await confirmBox(`Remove the ${what} from the library anyway?`, `${msg} Removing it only takes it out of the library; nothing on that drive is touched.`, "Remove anyway"))) return false;
    await invoke(cmd, { ...args, force: true });
    return true;
  }
}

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

// ---------------------------------------------------------------- clip sound
// A match recorded with Discord or the microphone has the default mix on its
// first audio track, then each source on its own ("mix:game,discord", "game",
// "discord", "mic", "system"). Clips can be cut with any of these presets.
// Mirrors library::audiomix.

const AUDIO_PRESETS = [["game", "Game"], ["game_discord", "Game + Discord"], ["game_discord_mic", "Game + Discord + my voice"], ["everything", "Everything"]];
const audioLabel = (k) => (AUDIO_PRESETS.find(([key]) => key === k) || [, ""])[1];
function presetSources(key, sources) {
  const has = (s) => sources.includes(s);
  const want = key === "game_discord" ? ["game", "discord"] : key === "game_discord_mic" ? ["game", "discord", "mic"]
    : key === "everything" ? (has("system") ? ["system", "mic"] : ["game", "discord", "mic"]) : ["game"];
  return want.filter(has);
}
const trackSources = (tracks) => (tracks || []).filter((t) => !t.startsWith("mix:"));
/** The sound choices a match offers (none when it has one sound). */
function audioPresets(tracks) {
  const src = trackSources(tracks);
  if (src.length < 2) return [];
  const seen = [];
  return AUDIO_PRESETS.map(([k]) => k).filter((k) => {
    const set = presetSources(k, src).join(",");
    if (!set || seen.includes(set)) return false;
    seen.push(set);
    return true;
  });
}
/** The preset the recording's own first track is. */
function defaultPreset(tracks) {
  const first = (tracks || [])[0] || "";
  if (!first.startsWith("mix:")) return "";
  const mix = first.slice(4).split(",").sort().join(",");
  const src = trackSources(tracks);
  return (AUDIO_PRESETS.find(([k]) => presetSources(k, src).slice().sort().join(",") === mix) || [""])[0];
}
/** The tracks a clip's sound can be chosen from: its own, else (while the
 *  full recording is kept) the recording's. */
const clipTracks = (c, matchTracks, recording) => (audioPresets(c.audio_tracks).length ? c.audio_tracks : recording && audioPresets(matchTracks).length ? matchTracks : null);
const SOURCE_NAMES = { game: "Game", discord: "Discord", mic: "my voice", system: "everything" };
/** A clip's sound, by name. */
function clipAudioLabel(c, tracks) {
  if (c.audio_tracks && c.audio_tracks.length) {
    const p = defaultPreset(c.audio_tracks);
    if (p) return audioLabel(p);
    const first = c.audio_tracks[0];
    return first.startsWith("mix:") ? first.slice(4).split(",").map((s) => SOURCE_NAMES[s] || s).join(" + ") : "";
  }
  return audioLabel(c.audio || defaultPreset(tracks));
}

/** The sound new clips get, on the player of a match recorded with more
 *  than one sound. It is the default for automatic clips too, so changing
 *  it here saves it at once. */
function currentClipSound(tracks) {
  const presets = audioPresets(tracks);
  if (!presets.length) return null;
  const want = state.settings && state.settings.audio && state.settings.audio.clip_default;
  return presets.includes(want) ? want : presets.includes("game_discord") ? "game_discord" : presets[0];
}
/** The one sound control, on the player's control bar: with a clip
 *  playing, that clip's sound; otherwise the sound new clips get. Hidden
 *  only for matches recorded with one sound. */
function renderSoundControl() {
  const box = $("sound-ctl");
  if (!box) return;
  const m = state.details && state.details.match;
  const c = state.activeClip;
  const tracks = !m ? null : c ? clipTracks(c, m.audio_tracks, !!m.recording_path) : audioPresets(m.audio_tracks).length ? m.audio_tracks : null;
  const presets = tracks ? audioPresets(tracks) : [];
  if (!presets.length) { box.replaceChildren(); box.hidden = true; return; }
  box.hidden = false;
  const current = c
    ? (c.audio_tracks && c.audio_tracks.length ? defaultPreset(c.audio_tracks) : "") || c.audio || defaultPreset(m.audio_tracks)
    : currentClipSound(m.audio_tracks);
  const choose = async (k) => {
    if (k === current) return;
    if (soundBusy) return;
    if (c) { await changeClipSound(c, k, refreshAfterClipChange, true); return; }
    try {
      const settings = state.settings || await invoke("get_settings");
      const next = { ...settings, audio: { ...(settings.audio || {}), clip_default: k } };
      await invoke("save_settings", { settings: next });
      state.settings = next;
      toast(`New clips: ${audioLabel(k)}`);
      renderSoundControl();
    } catch (e) { fail(e); }
  };
  box.replaceChildren(
    h("span", { class: "dim sound-lbl", title: c ? "This clip's sound. Changing it makes the clip's sound again from its tracks." : "The sound new clips get, and automatic clips after future games." }, icon("sound"), c ? "Clip sound" : "New clips"),
    ...presets.map((k) => {
      const working = soundBusy && c && soundBusy.clipId === c.id && soundBusy.preset === k;
      return h("button", { class: (k === current && !soundBusy ? "on" : "") + (working ? " working" : ""), disabled: !!soundBusy, "aria-pressed": String(k === current), "aria-busy": working ? "true" : null, onclick: () => choose(k) },
        working ? [h("span", { class: "spinner", "aria-hidden": "true" }), `Making ${audioLabel(k)} …`] : audioLabel(k));
    }));
}

/** Pick another sound for a clip; it is cut again from the full recording. */
async function clipAudioDialog(c, tracks, after) {
  const presets = audioPresets(tracks);
  const current = (c.audio_tracks && c.audio_tracks.length ? defaultPreset(c.audio_tracks) : "") || c.audio || defaultPreset(tracks);
  const fromClip = tracks === c.audio_tracks;
  const pick = await new Promise((resolve) => {
    const done = (v) => { closeModal(); resolve(v); };
    let chosen = current;
    const opts = presets.map((k) => h("label", { class: "radio-row" },
      h("input", { type: "radio", name: "clip-audio", value: k, checked: k === current, onchange: () => { chosen = k; } }),
      h("span", {}, audioLabel(k))));
    openModal(false, h("h3", {}, "Clip sound"),
      h("div", { class: "sub" }, fromClip ? "The clip carries each sound on its own track, so its sound is made again from those, with or without the full recording. Volumes come from Settings › Recording." : "The clip is cut again from the match's full recording with the sound you pick. Volumes come from Settings › Recording."),
      h("div", { class: "radio-list" }, ...opts),
      h("div", { class: "btns" },
        h("button", { onclick: () => done(null) }, "Cancel"),
        h("button", { class: "primary", onclick: () => done(chosen) }, "Use this sound")));
  });
  if (!pick || pick === current) return;
  await changeClipSound(c, pick, after);
}

/** Whether a clip goes on the website: by the rules, always, or never. */
async function clipWebDialog(c, after) {
  const cloud = (state.settings && state.settings.cloud) || {};
  const rules = [cloud.clips_favorites ? "favorites" : "", cloud.clips_recent_days ? `clips from the last ${cloud.clips_recent_days} days` : ""].filter(Boolean).join(" and ") || "none";
  const choices = [[0, `By the rules (${rules})`], [1, "Always online"], [-1, "Never online"]];
  const pick = await new Promise((resolve) => {
    const done = (v) => { closeModal(); resolve(v); };
    let chosen = c.web || 0;
    openModal(false, h("h3", {}, "On the website"),
      h("div", { class: "sub" }, "Where this clip's web copy goes. Takes effect with the next upload, a few seconds after saving."),
      h("div", { class: "radio-list" }, ...choices.map(([v, label]) => h("label", { class: "radio-row" },
        h("input", { type: "radio", name: "clip-web", checked: v === chosen, onchange: () => { chosen = v; } }), h("span", {}, label)))),
      h("div", { class: "btns" }, h("button", { onclick: () => done(null) }, "Cancel"), h("button", { class: "primary", onclick: () => done(chosen) }, "Save")));
  });
  if (pick === null || pick === (c.web || 0)) return;
  try { await invoke("set_clip_web", { id: c.id, web: pick }); toast(pick === 1 ? "Goes online with the next upload" : pick === -1 ? "Kept off the website" : "Back to the rules"); await after(); } catch (e) { fail(e); }
}

/** A dialog that stays up while slow work runs (it can't be clicked away).
 *  `update(text, done, total)` shows progress; `close()` ends it. */
function busyBox(title, text) {
  const line = h("div", { class: "sub num" }, text);
  const bar = h("div", { class: "busy-bar indeterminate" }, h("i"));
  const secs = h("div", { class: "dim num busy-secs" }, "This can take a little while; it keeps going until it's done.");
  const started = Date.now();
  const tick = setInterval(() => { secs.textContent = `${Math.round((Date.now() - started) / 1000)} s so far · keeps going until it's done`; }, 1000);
  modalLocked = true;
  openModal(false, h("h3", {}, title), line, bar, secs);
  return {
    update(t, done, total) {
      if (t) line.textContent = t;
      if (total) {
        bar.dataset.total = total;
        bar.classList.remove("indeterminate");
        bar.firstChild.style.width = `${Math.round((100 * done) / total)}%`;
      }
    },
    close() { clearInterval(tick); modalLocked = false; closeModal(); },
  };
}

/** Give a clip another sound, with the work shown until it is done; then
 *  play it again if it is the one playing. */
/** The clip sound change under way ({ clipId, preset }), if any. Only one
 *  at a time: the others wait (their buttons are off) until it's done. */
let soundBusy = null;

/** Dim the player with a "working" note while a clip's sound is made. */
function setPlayerBusy(text) {
  const hero = $("hero");
  if (!hero) return;
  let veil = hero.querySelector(".sound-veil");
  if (!text) { if (veil) veil.remove(); hero.classList.remove("sound-busy"); return; }
  if (!veil) { veil = h("div", { class: "sound-veil", role: "status", "aria-live": "polite" }); hero.append(veil); }
  veil.replaceChildren(h("span", { class: "spinner", "aria-hidden": "true" }), h("b", {}, text), h("span", { class: "dim" }, "The clip plays again when it's ready."));
  hero.classList.add("sound-busy");
}

async function changeClipSound(c, pick, after, fromPlayer) {
  if (soundBusy) { toast("Still changing a clip's sound: one moment"); return; }
  soundBusy = { clipId: c.id, preset: pick };
  // Where the clip is at, to carry on from there; and if it plays from its
  // own file, let go of it first (Windows can't replace a file in use).
  const active = video && state.activeClip && state.activeClip.id === c.id;
  const resume = active ? { at: now(), playing: !video.paused } : null;
  const holding = active && state.clipFile;
  if (active) video.pause();
  if (holding) { video.removeAttribute("src"); video.load(); }
  renderSoundControl();
  if (active) setPlayerBusy(`Changing the clip's sound to ${audioLabel(pick)} …`);
  const busy = fromPlayer && active ? null : busyBox("Changing the clip's sound", `${c.title || "Clip"}: making it "${audioLabel(pick)}" …`);
  // Give the player a moment to let go of the file.
  if (holding) await new Promise((r) => setTimeout(r, 300));
  try {
    const updated = await invoke("set_clip_audio", { clipId: c.id, audio: pick });
    // The file is new: make the player fetch it afresh.
    fileVersions.set(c.path, Date.now());
    if (busy) busy.close();
    soundBusy = null;
    setPlayerBusy(null);
    toast(`Clip sound: ${audioLabel(pick)}`);
    await after();
    if (active && state.details && video) {
      const fresh = state.details.clips.find((x) => x.id === c.id) || updated;
      if (fresh) playClip(fresh, resume);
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

/** Move a match's sound earlier or later (recording and clips), and use the
 * same amount for new recordings. */
async function audioSyncDialog(matchId) {
  const sync = await invoke("audio_sync", { matchId });
  const start = sync.current || sync.default || 0;
  const input = h("input", { type: "number", value: Math.round(start), step: 10, min: -1000, max: 1000, style: "width:110px" });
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
    h("p", { class: "dim" }, "If the sound comes after the picture, move it earlier: try 40 to 80 ms, apply, and watch a fight. Applies to this match's recording and clips, and to new recordings."),
    h("label", { class: "sync-row" }, "Move sound earlier by", input, "ms"),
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
  const w = tip.offsetWidth, ht = tip.offsetHeight;
  tip.style.left = clamp(x - w / 2, 6, window.innerWidth - w - 6) + "px";
  // Above the point by the tip's own height (it can be several lines); below
  // it when there is no room above.
  const above = y - ht - 8;
  tip.style.top = (above >= 6 ? above : y + 28) + "px";
}
const hideTip = () => { $("tip").hidden = true; };

// ================================================================ icons

const ICONS = {
  chev: "M9.3 6.7l1.4-1.4L17.4 12l-6.7 6.7-1.4-1.4 5.3-5.3z",
  sword: "M6.2 3l7.6 7.6-2.2 2.2L4 5.2V3zm11.6 0H20v2.2l-7.6 7.6-2.2-2.2zM3.5 16.9l3.6-3.6 3.6 3.6-1.4 1.4-.7-.7-2.2 2.2.7.7L5.7 22l-3.6-3.6 1.4-1.4.7.7 2.2-2.2zm17 0-1.4 1.4-.7-.7-2.2 2.2.7.7-1.4 1.4-3.6-3.6 1.4-1.4.7.7 2.2-2.2-.7-.7 1.4-1.4z",
  skull: "M12 2C7 2 3.5 5.6 3.5 10.3c0 2.7 1.2 4.9 3.3 6.3V20a1 1 0 0 0 1 1h1.7v-2h1.5v2h2v-2h1.5v2h1.7a1 1 0 0 0 1-1v-3.4c2.1-1.4 3.3-3.6 3.3-6.3C20.5 5.6 17 2 12 2zm-3.3 7.3a2 2 0 1 1 0 4 2 2 0 0 1 0-4zm6.6 0a2 2 0 1 1 0 4 2 2 0 0 1 0-4zM12 14.2l1.3 2.3h-2.6z",
  assist: "M12 3.5l2.4 5 5.4.6-4 3.7 1.1 5.3L12 15.4l-4.9 2.7 1.1-5.3-4-3.7 5.4-.6z",
  dragon: "M12 2c1 3.2 4.6 4.7 4.6 9.1A4.6 4.6 0 0 1 12 15.7a4.6 4.6 0 0 1-4.6-4.6c0-2.1 1.1-3.3 2-4.2.1 1.5.8 2.6 2 3 .3-3.3-.3-5.6.6-7.9zM6 17h12v2H6zm2 3h8v2H8z",
  baron: "M4 7l4 3.5L12 4l4 6.5L20 7l-1.6 11H5.6zm1.6 12.5h12.8V21H5.6z",
  eye: "M12 5C6.5 5 2.7 9.3 2 12c.7 2.7 4.5 7 10 7s9.3-4.3 10-7c-.7-2.7-4.5-7-10-7zm0 11.5a4.5 4.5 0 1 1 0-9 4.5 4.5 0 0 1 0 9zm0-6.8a2.3 2.3 0 1 0 0 4.6 2.3 2.3 0 0 0 0-4.6z",
  tower: "M7 2h2v2h2V2h2v2h2V2h2v5l-2 2v9l2 2v2H5v-2l2-2V9L5 7V2h2zm3 9v4h4v-4z",
  crystal: "M12 2l6 7-6 13L6 9zm0 4.2L9.2 9 12 15.3 14.8 9z",
  flag: "M5 2h2v20H5zm3 1h10.5l-2.3 4 2.3 4H8z",
  face: "M4 4h16v16H4zm2 2v12h1.2c.6-2.300 2.500-3.700 4.800-3.700s4.200 1.400 4.800 3.700H18V6zm6 1.300a3 3 0 1 1 0 6 3 3 0 0 1 0-6z",
  dot: "M12 7a5 5 0 1 1 0 10 5 5 0 0 1 0-10z",
  play: "M8 5v14l11-7z",
  pause: "M7 5h4v14H7zm6 0h4v14h-4z",
  star: "M12 2.5l2.9 6 6.6.7-4.9 4.5 1.4 6.5L12 17l-5.9 3.2 1.4-6.5L2.6 9.2l6.6-.7z",
  film: "M4 4h16v16H4zm2 2v2h2V6zm10 0v2h2V6zM6 10v4h12v-4zm0 6v2h2v-2zm10 0v2h2v-2z",
  grid: "M4 4h7v7H4zm9 0h7v7h-7zM4 13h7v7H4zm9 0h7v7h-7z",
  chart: "M3 20h18v2H3zM5 11h3v8H5zm5.5-6h3v14h-3zM16 13h3v6h-3z",
  sound: "M4 9h4l5-4v14l-5-4H4zm12.5-1.8a6 6 0 0 1 0 9.6l-1.2-1.6a4 4 0 0 0 0-6.4zM15 10.2a2.2 2.2 0 0 1 0 3.6z",
  drive: "M4 5h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zm1 2v6h14V7zm0 8v2h14v-2zm10 .3h2v1.4h-2z",
  home: "M12 3l9 7.5V21h-6.5v-6h-5v6H3V10.5zm0 2.6l-7 5.8V19h3.5v-6h7v6H19v-7.6z",
  chevr: "M8.6 17.3L13.9 12 8.6 6.7 10 5.3l6.7 6.7-6.7 6.7z",
  cog: "M12 8.5a3.5 3.5 0 1 1 0 7 3.5 3.5 0 0 1 0-7zM10.3 2h3.4l.5 2.6 1.6.9 2.5-.9 1.7 2.9-2 1.8v1.8l2 1.8-1.7 2.9-2.5-.9-1.6.9-.5 2.6h-3.4l-.5-2.6-1.6-.9-2.5.9-1.7-2.9 2-1.8v-1.8l-2-1.8 1.7-2.9 2.5.9 1.6-.9z",
  full: "M4 4h6v2H6v4H4zm10 0h6v6h-2V6h-4zM4 14h2v4h4v2H4zm14 0h2v6h-6v-2h4z",
  larger: "M3 5h18v14H3zm2 2v10h14V7z",
  users: "M9 4a4 4 0 1 1 0 8 4 4 0 0 1 0-8zm8 1.5a3 3 0 1 1 0 6 3 3 0 0 1 0-6zM2 20c0-3.3 3.1-6 7-6s7 2.7 7 6zm15.5-6c2.8.2 4.5 2.3 4.5 6h-4.3c0-2.3-.7-4.4-2.2-5.9z",
  link: "M14 3h7v7h-2V6.4l-8.3 8.3-1.4-1.4L17.6 5H14zM5 5h6v2H7v10h10v-4h2v6H5z",
  calendar: "M7 2h2v2h6V2h2v2h3v18H4V4h3zm-1 8v10h12V10zm0-4v2h12V6z",
  chevl: "M15 5l-7 7 7 7-1.4 1.4L5.2 12l8.4-8.4z",
  chevr: "M9 5l7 7-7 7 1.4 1.4 8.4-8.4-8.4-8.4z",
  more: "M5 10a2 2 0 1 1 0 4 2 2 0 0 1 0-4zm7 0a2 2 0 1 1 0 4 2 2 0 0 1 0-4zm7 0a2 2 0 1 1 0 4 2 2 0 0 1 0-4z",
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

const OBJECTIVES = ["dragon", "baron", "herald", "voidgrubs", "atakhan", "turret", "inhibitor"];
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
  return events.filter((e) => !hiddenTypes.includes(e.type) && state.filters.has(category(e)));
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
const iconMissAt = new Map(); // name -> when the app last found no icon for it

function wantIcons(names) {
  const now = Date.now();
  // Names asked for before and not found (e.g. a failed download) are asked
  // for again after a minute.
  const missing = [...new Set(names.filter((n) => n && (!champIcons.has(n) || (champIcons.get(n) === null && now - (iconMissAt.get(n) || now) > 60000))))];
  if (!missing.length) return;
  for (const n of missing) { champIcons.set(n, null); iconMissAt.delete(n); } // asked for; don't ask again meanwhile
  // The app looks up at most 64 names per call.
  for (let i = 0; i < missing.length; i += 60) {
    const batch = missing.slice(i, i + 60);
    invoke("champion_icons", { names: batch }).then((found) => {
      found = found || {};
      for (const n of batch) if (!found[n]) iconMissAt.set(n, Date.now());
      const names = Object.keys(found);
      if (!names.length) return;
      for (const name of names) champIcons.set(name, fileUrl(found[name]));
      // Fill in portraits already on screen, wherever they are.
      for (const el of document.querySelectorAll("span.champ")) {
        const url = champIcons.get(el.title);
        if (url && !el.style.backgroundImage) { el.style.backgroundImage = `url("${url}")`; el.textContent = ""; }
      }
      renderMatchList();
      if (state.tab === "champselect") renderChampSelect();
      const pc = $("players-card");
      if (pc) pc.replaceWith(playersCard());
      if ($("hero-info")) renderHeroInfo();
    }).catch(() => { for (const n of batch) iconMissAt.set(n, Date.now()); });
  }
}

/** A round champion portrait, falling back to the first letter. */
function champIcon(name, cls) {
  const url = champIcons.get(name);
  const el = h("span", { class: "champ " + (cls || ""), title: name || "" });
  if (url) el.style.backgroundImage = `url("${url}")`;
  else el.textContent = (name || "?").slice(0, 1);
  return el;
}

// ================================================================ items, spells, runes
//
// Names and pictures from Riot's Data Dragon, by id. The data is kept in
// local storage per patch; pictures load straight from Data Dragon.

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
function giText(kind, id) { return h("span", { "data-k": kind, "data-gname": String(id) }, giName(kind, id) || "…"); }
/** Summoner spells and runes (keystone, secondary tree), 2×2. */
function loadout(b, cls) {
  if (!b) return null;
  return h("span", { class: "loadout" + (cls ? " " + cls : "") }, gi("spell", (b.spells || [])[0]), gi("rune", b.keystone, "key"), gi("spell", (b.spells || [])[1]), gi("rune", b.secondary, "tree"));
}
/** Six items and the trinket. */
function itemsRow(b, cls) {
  if (!b) return null;
  const it = b.items || [];
  return h("span", { class: "items" + (cls ? " " + cls : "") }, ...[0, 1, 2, 3, 4, 5].map((i) => gi("item", it[i])), gi("item", it[6], "trinket"));
}
/** A champion portrait with the level reached on its corner. */
function champLevel(name, level, cls) {
  return h("span", { class: "lvl-pic" }, champIcon(name, cls), level ? h("b", { class: "lvl num" }, String(level)) : null);
}
const MULTI_NAMES = { 2: "Double kill", 3: "Triple kill", 4: "Quadra kill", 5: "Penta kill" };
const multiBadge = (b) => { const n = MULTI_NAMES[Math.min(5, (b && b.multikill) || 0)]; return n ? h("span", { class: "multi-badge" }, n) : null; };
const shortNum = (n) => (n >= 1000 ? (n / 1000).toFixed(n >= 10000 ? 0 : 1) + "k" : String(n || 0));
loadGameData();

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
    if (pc) pc.replaceWith(playersCard());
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
      if ($("hero-info")) renderHeroInfo();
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

/** "245k" / "1.3M" for mastery points. */
const shortPoints = (n) => n >= 1e6 ? (n / 1e6).toFixed(1) + "M" : n >= 1000 ? Math.floor(n / 1000) + "k" : String(n);

/** Mastery crest and "M7 · 245k" for a player's champion; a dash when unknown. */
function masteryCell(level, points) {
  if (!level && !points) return h("span", { class: "dim" }, "—");
  const url = level ? rankIcons.get("MASTERY" + Math.min(level, 10)) : null;
  const crest = url ? h("span", { class: "crest", title: `Mastery level ${level}` }) : null;
  if (crest) crest.style.backgroundImage = `url("${url}")`;
  return h("span", { class: "rank-cell", title: `Mastery level ${level}, ${points.toLocaleString()} points` }, crest, h("span", { class: level >= 7 ? "" : "dim" }, `M${level} · ${shortPoints(points)}`));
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

const state = {
  tab: "home",
  matchMode: loadPref("matchMode", "watch"), // the match page shows "watch" or "review"
  reviewTab: "summary", // see REVIEW_TABS
  matches: [],
  selectedId: null,
  details: null,       // match_details of the selected match
  stats: null,         // match_stats of the selected match
  links: null,         // op.gg links of the selected match
  filters: loadFilters(),
  activeClip: null,    // the clip being watched: a highlighted range of the match
  clipFile: false,     // true when that clip plays from its own file (full recording deleted)
  sel: null,           // {start, end} selection for a new clip, in match seconds
  editing: false,      // the clip-making bar is open
  clipFilter: "all",
  belowTab: loadPref("belowTab", "overview"),
  clipCounts: [0, 0],
  gridDirty: true,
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
  if (state.tab === "settings" && settingsDirty) {
    if (tab !== "settings") confirmBox("Discard unsaved settings?", "Your saved settings will stay in use.", "Discard").then((yes) => {
      if (yes) { settingsDirty = false; showTab(tab); }
    });
    return;
  }
  if (view !== "normal") setView("normal");
  if (tab === "settings" && state.tab !== "settings") { state.backTab = state.tab || "matches"; $("view-settings").scrollTop = 0; }
  const returningToInsights = tab === "insights" && state.tab === "matches" && state.matchFrom === "insights" && state.reviewIndex != null;
  const returningToHistory = tab === "history" && (state.tab === "matches" || state.tab === "settings");
  if (state.tab === "history") {
    hist.scroll = $("view-history").scrollTop;
    hist.focus = document.activeElement?.closest?.("#hist-list [data-match]")?.dataset.match;
  }
  if (state.tab === "clips") state.gridScroll = $("view-clips").scrollTop;
  const returningToChampion = tab === "champions" && state.tab === "matches" && state.matchFrom === "champions";
  if (state.tab === "champions") Champ.leave();
  if (state.tab === "matches" && tab !== "matches") { navigation++; state.opening = false; }
  if (tab === "favorites") {
    if (state.clipFilter !== "fav") state.gridDirty = true;
    state.clipFilter = "fav"; tab = "clips";
  }
  state.tab = tab;
  Nav.sync();
  $("tab-champselect").hidden = !livePhase && tab !== "champselect";
  const shown = tab;
  for (const t of ["home", "history", "matches", "champselect", "clips", "champions", "insights", "storage", "settings"]) $("view-" + t).hidden = t !== shown;
  if (tab === "champselect") renderChampSelect();
  // A font picked in Settings but not saved is only a preview.
  if (tab !== "settings" && state.settings) { applyHeadingFont(state.settings.heading_font); applyTheme(state.settings.theme); }
  if (tab !== "matches" && video) video.pause();
  if (tab === "clips") {
    if (state.gridDirty) loadClips().catch(fail);
    else {
      $("view-clips").scrollTop = state.gridScroll || 0;
      state.gridFocus?.focus({ preventScroll: true });
    }
  }
  if (tab === "history") loadMatches().then(() => {
    if (state.tab !== "history") return;
    if (!returningToHistory) return renderHistory();
    renderHistory(hist.start, hist.shown);
    $("view-history").scrollTop = hist.scroll || 0;
    if (hist.focus) document.querySelector(`#hist-list [data-match="${hist.focus}"]`)?.focus({ preventScroll: true });
  }).catch(fail);
  if (tab === "settings") loadSettings().catch(fail);
  if (tab === "insights" && !returningToInsights) loadInsights().catch(fail);
  if (tab === "champions") { if (returningToChampion) Champ.back(); else Champ.show().catch(fail); }
  if (tab === "storage") renderStorage().catch(fail);
  if (tab === "home") renderHome().catch(fail);
}

// ================================================================ storage
//
// What Riftclips keeps on this PC and what it has put online, with ways to
// free space on either.

/** Sizes as Windows shows them (1 GB = 1024 MB). */
const bytesText = (n) => {
  n = Number(n) || 0;
  const K = 1024, M = K * K, G = M * K, T = G * K;
  const trim = (x) => (x >= 100 || Number.isInteger(x) ? Math.round(x) : x.toFixed(1));
  if (n >= T) return (n / T).toFixed(2) + " TB";
  if (n >= G) return trim(n / G) + " GB";
  if (n >= M) return Math.round(n / M) + " MB";
  if (n >= K) return Math.round(n / K) + " KB";
  return n + " B";
};
const storageSel = new Set();
let storageAll = false;

function openSettingsPage(key) {
  if (state.tab === "settings") return showSettingsPage(key);
  savePref("settingsPage", key);
  showTab("settings");
}

let storageVersion = 0;
async function renderStorage(snapshot) {
  const version = ++storageVersion;
  const root = $("storage-root");
  let st;
  root.setAttribute("aria-busy", "true");
  if (!root.childElementCount) root.replaceChildren(h("div", { class: "empty" }, "Checking storage…"));
  try { st = snapshot || await invoke("storage_overview"); }
  catch (e) { if (version === storageVersion) root.replaceChildren(h("div", { class: "empty" }, String(e))); return; }
  finally { if (version === storageVersion) root.removeAttribute("aria-busy"); }
  if (version !== storageVersion) return;
  const ours = st.recordings_bytes + st.clips_bytes + st.cache_bytes + st.data_bytes;

  // ---- on this PC
  const seg = (cls, n, total) => { const el = h("i", { class: cls }); el.style.width = `${Math.max(n > 0 ? 0.4 : 0, (100 * n) / total)}%`; return el; };
  const bars = st.drives.map(({ root, recordings, clips, other, total, free, unavailable }) => {
    const files = recordings + clips + other;
    const label = total && free != null ? bytesText(free) + " free of " + bytesText(total) : "Capacity unavailable";
    const missing = unavailable ? " · " + unavailable.toLocaleString() + " files unavailable" : "";
    return h("section", { class: "drive-summary" },
      h("div", { class: "st-legend" }, h("b", {}, root), bytesText(files) + " in Riftclips · " + label + missing),
      total && free != null && files <= total - free ? h("div", { class: "st-bar", role: "img", "aria-label": root + " " + label },
        seg("rec", recordings, total), seg("clips", clips, total), seg("misc", other, total), seg("other", total - free - files, total)) : null);
  });
  const tile = (label, value, sub, action) => h("div", { class: "st-tile" }, h("span", { class: "dim" }, label), h("b", { class: "num" }, value), h("span", { class: "dim num" }, sub || ""), action || null);
  const rules = [st.keep_recent ? `the ${st.keep_recent} newest` : "", st.retention_days ? `up to ${st.retention_days} days old` : "", st.max_gb ? `at most ${st.max_gb} GB in all` : ""].filter(Boolean);
  const device = h("div", { class: "card st-card" },
    h("h3", {}, "On this PC", h("span", { class: "r dim num" }, `Riftclips uses ${bytesText(ours)}`)),
    ...bars,
    h("div", { class: "st-legend" }, h("span", {}, h("i", { class: "rec" }), "Full recordings"), h("span", {}, h("i", { class: "clips" }), "Clips"), h("span", {}, h("i", { class: "misc" }), "Cache and app data"), h("span", {}, h("i", { class: "other" }), "Other files")),
    h("div", { class: "st-tiles" },
      tile("Full recordings", bytesText(st.recordings_bytes), `${st.recordings.length} match${st.recordings.length === 1 ? "" : "es"}`),
      tile("Clips", bytesText(st.clips_bytes), `${st.clips} clip${st.clips === 1 ? "" : "s"}, kept until you delete them`),
      tile("Web copy cache", bytesText(st.cache_bytes), "Left over from uploads",
        st.cache_bytes > 0 ? h("button", { class: "ghost", onclick: async () => { const n = await invoke("clear_web_cache").catch(fail); if (n !== undefined) { toast(`Freed ${bytesText(n)}`); renderStorage(); } } }, "Clear") : null),
      tile("App data", bytesText(st.data_bytes), "Library and game icons")),
    h("p", { class: "dim st-rule" }, rules.length ? `Full recordings are kept: ${rules.join(", ")}; older ones are deleted by themselves. Clips always stay.` : "Full recordings are kept until you delete them.",
      " ", h("a", { href: "#", onclick: (e) => { e.preventDefault(); openSettingsPage("recording"); } }, "Change")));

  // ---- full recordings
  const recs = st.recordings;
  for (const id of [...storageSel]) if (!recs.some((r) => r.match_id === id)) storageSel.delete(id);
  const biggest = Math.max(1, ...recs.map((r) => r.bytes));
  const shown = storageAll ? recs : recs.slice(0, 25);
  const selBytes = recs.filter((r) => storageSel.has(r.match_id)).reduce((n, r) => n + r.bytes, 0);
  async function removeRecordings(ids) {
    const { count, bytes, failed } = await invoke("delete_recordings", { ids });
    toast(`Deleted ${count} recording${count === 1 ? "" : "s"} · ${bytesText(bytes)} removed`);
    if (failed.length) fail(failed.length + " could not be deleted. " + failed.slice(0, 3).join(" "));
    storageSel.clear();
    state.matches = await invoke("list_matches");
    await renderStorage();
  }
  const delSelected = h("button", { class: "danger", disabled: !storageSel.size, onclick: async () => {
    const ids = [...storageSel];
    if (!(await confirmBox(`Delete ${ids.length} full recording${ids.length === 1 ? "" : "s"}?`, `Frees ${bytesText(selBytes)}. The matches, their timelines and their clips stay; you can no longer cut new clips from them or watch them in full.`, "Delete recordings"))) return;
    await removeRecordings(ids).catch(fail);
  } }, storageSel.size ? `Delete ${storageSel.size} (${bytesText(selBytes)})` : "Delete selected");
  const allBox = h("input", { type: "checkbox", title: "Select all shown", checked: shown.length > 0 && shown.every((r) => r.live || storageSel.has(r.match_id)),
    onchange: (e) => { for (const r of shown) if (!r.live) (e.target.checked ? storageSel.add(r.match_id) : storageSel.delete(r.match_id)); renderStorage(st); } });
  const rows = shown.map((r) => {
    const box = h("input", { type: "checkbox", checked: storageSel.has(r.match_id), disabled: r.live, "aria-label": `Select ${r.champion || "match"}`,
      onchange: (e) => { e.target.checked ? storageSel.add(r.match_id) : storageSel.delete(r.match_id); renderStorage(st); } });
    const size = h("span", { class: "st-size" }, h("span", { class: "st-mini" }, h("i", { style: `width:${Math.round((100 * r.bytes) / biggest)}%` })), h("b", { class: "num" }, bytesText(r.bytes)));
    return h("div", { class: "st-row" + (storageSel.has(r.match_id) ? " on" : "") },
      box,
      h("span", { class: "st-what", onclick: () => openMatch(r.match_id) }, champIcon(r.champion), h("span", {}, h("b", {}, r.champion || "Unknown champion"),
        h("span", { class: "dim num" }, [r.result === "win" ? "Victory" : r.result === "loss" ? "Defeat" : "", r.queue && stdQueue(r.queue), shortDate(r.started_at)].filter(Boolean).join(" · ")))),
      h("span", { class: "dim num" }, r.live ? "Recording now" : `${r.clips} clip${r.clips === 1 ? "" : "s"}`),
      size,
      h("button", { class: "ghost", disabled: r.live, onclick: async () => {
        if (!(await confirmBox("Delete this full recording?", `Frees ${bytesText(r.bytes)}. The match, its timeline and its clips stay.`, "Delete recording"))) return;
        await removeRecordings([r.match_id]).catch(fail);
      } }, "Delete"));
  });
  wantIcons(shown.map((r) => r.champion));
  const recCard = h("div", { class: "card st-card" },
    h("h3", {}, "Full recordings", h("span", { class: "r dim" }, "Largest first")),
    recs.length ? h("div", { class: "st-tools" }, h("label", { class: "st-all" }, allBox, "Select all"), delSelected) : null,
    recs.length ? h("div", { class: "st-list" }, ...rows) : h("div", { class: "empty" }, "No full recordings on this PC."),
    recs.length > 25 ? h("button", { class: "ghost st-more", onclick: () => { storageAll = !storageAll; renderStorage(st); } }, storageAll ? "Show the 25 largest" : `Show all ${recs.length}`) : null);

  // ---- online
  const o = st.online;
  let online;
  if (!o.signed_in) {
    online = h("div", { class: "card st-card" }, h("h3", {}, "Online"),
      h("p", { class: "dim st-rule" }, "Nothing is online: Riftclips isn't signed in to an online history. ", h("a", { href: "#", onclick: (e) => { e.preventDefault(); openSettingsPage("online"); } }, "Set it up")));
  } else {
    const pct = Math.min(100, (100 * o.clips_bytes) / o.quota_bytes);
    const reason = (c) => (c.web === 1 ? "Kept online by you" : c.favorite && o.favorites ? "Favorite" : "Recent");
    const setWeb = async (c, web, msg) => { try { await invoke("set_clip_web", { id: c.clip_id, web }); toast(msg); setTimeout(() => { if (state.tab === "storage") renderStorage(); }, 9000); renderStorage(); } catch (e) { fail(e); } };
    const clipRow = (c) => h("div", { class: "st-row" },
      h("span", { class: "st-what" }, champIcon(c.champion), h("span", {}, h("b", {}, c.title || "Clip"), h("span", { class: "dim num" }, [c.champion, shortDate(c.created_at)].filter(Boolean).join(" · ")))),
      h("span", { class: "st-chip" + (c.web === 1 ? " pin" : "") }, reason(c)),
      h("b", { class: "num st-size" }, bytesText(c.bytes)),
      h("button", { class: "ghost", onclick: () => setWeb(c, -1, "Removed from the web with the next upload (in a few seconds)") }, "Remove from web"));
    wantIcons([...o.clips, ...o.kept_off].map((c) => c.champion));
    online = h("div", { class: "card st-card" },
      h("h3", {}, "Online", h("span", { class: "r dim num" }, `${o.matches.toLocaleString()} matches · ${o.clips.length} clips`)),
      h("div", { class: "st-bar online" + (o.clips_bytes > o.quota_bytes ? " over" : ""), role: "img", "aria-label": `${bytesText(o.clips_bytes)} of ${bytesText(o.quota_bytes)} used` }, (() => { const i = h("i", { class: "clips" }); i.style.width = `${pct}%`; return i; })()),
      o.clips_bytes > o.quota_bytes ? h("p", { class: "st-warn" }, `Over the free ${bytesText(o.quota_bytes)} by ${bytesText(o.clips_bytes - o.quota_bytes)}. ${o.budget_bytes ? `The next upload brings it down to ${bytesText(o.budget_bytes)}: clips you keep online first, then favorites, then the newest.` : "Set a space limit in Settings › Online history, or remove clips below."}`) : null,
      h("div", { class: "st-legend" }, h("span", {}, h("i", { class: "clips" }), `Clips' web copies ${bytesText(o.clips_bytes)}`), h("span", {}, h("i", { class: "free" }), `${bytesText(Math.max(0, o.quota_bytes - o.clips_bytes))} left of the free ${bytesText(o.quota_bytes)}`)),
      h("p", { class: "dim st-rule" },
        o.auto_upload ? `Matches upload after each game. Clips go online when they are ${[o.favorites ? "favorites" : "", o.recent_days ? `made in the last ${o.recent_days} days` : ""].filter(Boolean).join(" or ") || "kept online by you"}${o.budget_bytes ? `, up to ${bytesText(o.budget_bytes)} in all` : ""}, and leave when they no longer are.` : "Automatic uploads are off: nothing new goes online.",
        " ", h("a", { href: "#", onclick: (e) => { e.preventDefault(); openSettingsPage("online"); } }, "Change")),
      o.clips.length ? h("div", { class: "st-list" }, ...o.clips.map(clipRow)) : h("div", { class: "empty" }, "No clips online."),
      o.kept_off.length ? h("div", { class: "st-sub" }, h("h4", {}, "Kept off the web by you"),
        h("div", { class: "st-list" }, ...o.kept_off.map((c) => h("div", { class: "st-row" },
          h("span", { class: "st-what" }, champIcon(c.champion), h("span", {}, h("b", {}, c.title || "Clip"), h("span", { class: "dim num" }, [c.champion, shortDate(c.created_at)].filter(Boolean).join(" · ")))),
          h("span", {}), h("span", {}),
          h("button", { class: "ghost", onclick: () => setWeb(c, 0, "Back to the rules") }, "Allow again"))))) : null,
      h("div", { class: "st-danger" },
        h("div", {}, h("b", {}, "Remove everything online"), h("span", { class: "dim" }, "Deletes every match and clip this PC uploaded, and turns automatic uploads off. Nothing on this PC changes; Upload everything in Settings puts it back.")),
        h("button", { class: "danger", onclick: async () => {
          if (!(await confirmBox("Remove everything online?", `${o.matches.toLocaleString()} matches and ${o.clips.length} clips will be deleted from your online history. Automatic uploads are turned off. Nothing on this PC is deleted.`, "Remove everything"))) return;
          try { const r = await invoke("cloud_wipe"); toast(`Removed ${r.matches} matches and ${r.clips} clips online`); renderStorage(); } catch (e) { fail(e); }
        } }, "Remove everything")));
  }
  // ---- the sources' own tracks in clips
  const srcName = { game: "Game", discord: "Discord", mic: "Your microphone", system: "Everything the computer played" };
  const runTracks = async (source, title, text) => {
    if (!(await confirmBox(title, text, "Remove"))) return;
    const busy = busyBox("Changing the clips' sound tracks", "Looking for clips …");
    let unlisten = null;
    if (tauri.event) unlisten = await tauri.event.listen("tracks-progress", (e) => {
      const [done, total] = e.payload;
      busy.update(total ? `${done.toLocaleString()} of ${total.toLocaleString()} clips` : "", done, total);
    }).catch(() => null);
    try {
      const r = await invoke("remove_clip_tracks", { source });
      busy.close();
      toast(`${r.changed} clip${r.changed === 1 ? "" : "s"} changed${r.failed.length ? `, ${r.failed.length} could not be (see riftclip.log)` : ""}`);
      renderStorage();
    } catch (e) { busy.close(); fail(e); } finally { if (unlisten) unlisten(); }
  };
  const tracksCard = st.clips_with_tracks ? h("div", { class: "card st-card" },
    h("h3", {}, "Sound tracks in clips", h("span", { class: "r dim num" }, `${st.clips_with_tracks} clip${st.clips_with_tracks === 1 ? "" : "s"} · ${bytesText(st.clip_tracks.reduce((n, t) => n + t.bytes, 0))}`)),
    h("p", { class: "dim st-rule" }, "Clips keep each sound on its own track, so their sound can be changed any time (Sound, on a clip). Take a sound out of every clip, or drop the separate tracks once you're happy with how the clips sound."),
    h("div", { class: "st-list" }, ...st.clip_tracks.map((t) => h("div", { class: "st-row" },
      h("span", { class: "st-what" }, h("span", {}, h("b", {}, srcName[t.source] || t.source), h("span", { class: "dim num" }, `In ${t.clips} clip${t.clips === 1 ? "" : "s"}`))),
      h("span", {}),
      h("b", { class: "num st-size" }, bytesText(t.bytes)),
      t.source === "game" ? h("span", { class: "dim st-keep" }, "Kept") : h("button", { class: "ghost", onclick: () => runTracks(t.source, `Take ${(srcName[t.source] || t.source).toLowerCase()} out of every clip?`,
        `Its track is removed from ${t.clips} clip${t.clips === 1 ? "" : "s"}, and clips whose sound included it get their sound made again without it. This can't be undone.`) }, "Remove from all clips")))),
    h("div", { class: "st-danger" },
      h("div", {}, h("b", {}, "Keep each clip's sound only"), h("span", { class: "dim" }, "Removes every separate track and frees their space. Each clip keeps the sound it has now, but its sound can no longer be changed.")),
      h("button", { class: "danger", onclick: () => runTracks("", "Drop every clip's separate tracks?", `${st.clips_with_tracks} clip${st.clips_with_tracks === 1 ? "" : "s"} keep their sound as it is now; it can no longer be changed. This can't be undone.`) }, "Drop separate tracks"))) : null;
  root.replaceChildren(h("div", { class: "st-grid" }, device, recCard, tracksCard, online));
}

// ================================================================ home
//
// What you open Riftclips for after a game: the game you just played (its
// moments to rewatch, how it went against your usual), the session so far,
// your form, and the latest matches.

/** Matches played less than 45 minutes apart from the newest one back. */
function latestSession(matches) {
  const out = [];
  for (const m of matches) {
    const prev = out[out.length - 1];
    if (prev && prev.started_at - (m.started_at + (m.duration || 1800)) > 45 * 60) break;
    out.push(m);
  }
  return out;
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

/** What the game's picture needs, for any match: the gold lead (earned gold
 *  on the game's clock when its timeline has been read, else the value of
 *  items on the recording's), my moments and the objectives, on one clock. */
function gameLine(details, goldline, stats) {
  const earned = (goldline?.points || []).filter((p) => Number.isFinite(p.team)), game = earned.length > 1;
  const points = game ? earned.map((p) => ({ t: p.t, v: p.team, p })) : (stats?.gold || []).map((p) => ({ t: p.t, v: p.diff }));
  const at = (e) => (game && Number.isFinite(e.game_time) ? e.game_time : e.rec_time);
  const moments = keyMoments(details.events).map((x) => ({ ...x, t: at(x.at), death: x.ev.involvement === "victim" }));
  const rec = (t) => (game ? Footage.recordingTime(details.events, t) : t);
  const marks = details.events.filter((e) => OBJECTIVES.includes(e.type) && e.type !== "turret")
    .map((e) => ({ t: at(e), ours: e.involvement !== "enemy", label: `${clock(e.rec_time)} · ${e.detail}` }));
  return { points, moments, marks, rec, game, length: Math.max(details.match.duration || 0, points.at(-1)?.t || 0, moments.at(-1)?.t || 0) };
}

/** gameStrip (insights.js) with this window's icons and tooltips. */
function drawGame(line, o) {
  wantIcons(line.moments.flatMap((x) => x.all || [x.who]).filter(Boolean));
  const words = (x) => `${clock(x.at.rec_time)} · ${x.label}${x.all ? ": " + x.all.join(", ") : ""}`;
  return RiftInsights.gameStrip({ ...line,
    tick: (t) => clock(line.rec(t)), label: words, disabled: (x) => !o.covered(x),
    face: (x) => [x.all?.length > 1 ? RiftInsights.splitFace(x.all.map((c) => champIcon(c, ""))) : champIcon(x.who, ""), x.n ? h("b", { class: "gs-n num" }, "×" + x.n) : eventBadge(x.ev)],
    onFace: (x, el) => { if (!x) return hideTip(); const r = el.getBoundingClientRect(); showTip(`${words(x)}${o.covered(x) ? "" : " · no footage"}`, r.left + r.width / 2, r.top); },
    onHover: (p, x, y) => (p ? showTip(`${clock(line.rec(p.t))} · team ${signed(p.v)} gold${o.more?.(p) || ""}`, x, y) : hideTip()),
    onPick: o.onPick, onSeek: o.onSeek });
}

let homeWaits = false; // the last game on Home has no score or items yet
let homeInsights = null; // { count, notes } for the matches the notes were worked out from

/** A Practice Tool game: in the lists, but left out of summaries and stats. */
const isPractice = (m) => m.game_mode === "PRACTICETOOL" || /practice/i.test(m.queue || "");

async function renderHome() {
  const box = $("home");
  const ms = state.matches;
  const real = ms.filter((m) => !isPractice(m));
  const st = state.status;
  const heading = h("div", { class: "page-head" }, h("h1", {}, "Home"),
    h("span", { class: "page-meta" }, new Date().toLocaleDateString([], { weekday: "long", month: "long", day: "numeric" })));
  const statusLine = st.recording
    ? h("div", { class: "home-live" }, h("span", { class: "dot live" }), h("b", {}, "Recording"), h("span", { class: "dim" }, st.text || ""))
    : null;
  if (!ms.length) {
    box.replaceChildren(...[heading, statusLine,
      h("div", { class: "card home-empty" }, h("h2", {}, "Your games will show up here."),
        h("p", { class: "dim" }, "Riftclips records each League match by itself, marks your kills, deaths and objectives, and makes clips of them. Play a game with Riftclips running in the tray, and it opens here afterwards with the moments to rewatch and how it went."),
        h("p", { class: "dim" }, "Have old Outplayed clips? Import them in Settings › Clips."))].filter(Boolean));
    return;
  }
  const last = ms[0];
  const [details, stats, goldline] = await Promise.all([
    invoke("match_details", { id: last.id }),
    invoke("match_stats", { matchId: last.id }).catch(() => null),
    invoke("match_goldline", { matchId: last.id }).catch(() => null),
  ]);
  homeWaits = !isPractice(last) && !details.players?.some((p) => p.build);
  wantIcons([last.champion, ...ms.slice(0, 8).map((m) => m.champion)]);

  // ---- the last game
  const win = last.result === "win", loss = last.result === "loss";
  const result = win ? "Victory" : loss ? "Defeat" : state.status.match_id === last.id ? "Playing now" : "Game";
  const ago = (() => {
    const sec = Date.now() / 1000 - (last.started_at + (last.duration || 0));
    if (sec < 3600) return `${Math.max(1, Math.round(sec / 60))} minutes ago`;
    if (sec < 86400) return `${Math.round(sec / 3600)} hours ago`;
    return shortDate(last.started_at);
  })();
  const s = stats && stats.stats, hist = (stats && stats.history) || [];
  const pct = (v) => (v === null || v === undefined ? "—" : Math.round(v * 100) + "%");
  // Gold earned when the game's timeline has been read, as on the match page; the value of items otherwise.
  const earned = (goldline?.points || []).map((p) => p.team).filter(Number.isFinite);
  const goldEnd = earned.length ? earned.at(-1) : s?.gold_final ?? null;
  const goldPeak = earned.length ? Math.max(...earned) : s?.gold_peak ?? 0;
  const kpis = s ? h("div", { class: "kpis" },
    kpi("K / D / A", `${s.kills} / ${s.deaths} / ${s.assists}`, s.kda_ratio, hist.map((x) => x.kda_ratio), true, (d) => d.toFixed(2) + " KDA"),
    kpi("CS / min", s.cs_per_min === null ? "—" : s.cs_per_min.toFixed(1), s.cs_per_min, hist.map((x) => x.cs_per_min), true, (d) => d.toFixed(1)),
    kpi("Kill participation", pct(s.kill_share), s.kill_share, hist.map((x) => x.kill_share), true, (d) => Math.round(d * 100) + " pts"),
    goldEnd !== null
      ? h("div", { class: "kpi" }, h("div", { class: "l" }, earned.length ? "Team gold lead" : "Item gold lead"), h("div", { class: "v num " + sideClass(goldEnd) }, signed(goldEnd)), h("div", { class: "d dim" }, goldPeak > 0 ? `peak ${signed(goldPeak)}` : ""))
      : null) : h("div", { class: "kpis" }, h("div", { class: "kpi" }, h("div", { class: "l" }, "K / D / A"), h("div", { class: "v num" }, `${last.kills} / ${last.deaths} / ${last.assists}`)));
  const moments = keyMoments(details.events);
  const canWatch = last.id !== st.match_id && !!(details.match.recording_path || details.clips.length);
  const covered = (x) => canWatch && Footage.available(details, x.at.rec_time);
  // The clip that best stands for the game: a favourite, else the biggest play.
  const worth = (c) => { const e = clipEvent(c, details.events); return (c.favorite ? 20 : 0) + (e ? (e.type === "multikill" ? 6 : e.involvement === "killer" ? 4 : e.involvement === "victim" ? 1 : 2) : 0); };
  const lead = [...details.clips].sort((a, b) => worth(b) - worth(a))[0] || null;
  const still = lead?.thumbnail_path || details.match.thumbnail_path;
  const film = h("button", { class: "hl-film" + (still ? "" : " empty"), disabled: !canWatch, "aria-label": lead ? `Play ${lead.title || "clip"}` : "Watch the game",
    onclick: () => openMatch(last.id, lead ? { mode: "watch", clip: lead } : { mode: "watch" }) },
    still ? null : h("span", { class: "hl-none" }, champIcon(last.champion, "portrait"), canWatch ? null : "No footage of this game"),
    canWatch && still ? h("span", { class: "play-disc" }, icon("play")) : null,
    lead ? h("span", { class: "len num" }, clock(lead.end - lead.start)) : null);
  if (still) film.style.backgroundImage = `url("${fileUrl(still)}")`;
  const mine = details.players.findIndex((p) => p.is_me), mePlayer = details.players[mine];
  const foe = mePlayer?.position ? details.players.find((p) => p.team !== mePlayer.team && p.position === mePlayer.position) : null;
  if (foe) wantIcons([foe.champion]);
  const line = gameLine(details, goldline, s);
  const strip = moments.length || line.points.length > 1 ? drawGame(line, { covered,
    onPick: (x) => openMatch(last.id, { mode: "watch", event: x.at }) }) : null;
  const clips = details.clips.filter((c) => c !== lead).slice(0, 4);
  const lastCard = h("section", { class: "card home-last" },
    h("div", { class: "hl-grid" },
      h("div", { class: "hl-lead" }, film,
        lead ? h("p", { class: "hl-caption" }, h("b", {}, lead.title || "Clip"), h("span", { class: "dim num" }, clock(lead.start))) : null),
      h("div", { class: "hl-info" },
        h("div", { class: "hl-head" }, champIcon(last.champion, "portrait"),
          h("div", {},
            h("h2", { class: win ? "up" : loss ? "down" : "" }, result),
            h("p", {}, matchName(last), foe ? h("span", { class: "dim" }, " vs " + foe.champion) : null))),
        h("p", { class: "hl-meta dim" }, h("span", {}, [last.queue || last.game_mode || "Game", ago, `${Math.max(1, Math.round((last.duration || 0) / 60))} min`].join(" · ")),
          lpPill(details.lp), mine >= 0 && details.scores ? scoreChip(details.scores[mine]) : null),
        kpis,
        h("div", { class: "hl-btns" },
          h("button", { class: "primary", disabled: !canWatch, onclick: () => openMatch(last.id, { mode: "watch" }) }, icon("play"), "Watch"),
          h("button", { onclick: () => openMatch(last.id, { mode: "review" }) }, "Review"),
          isPractice(last) && real.length ? h("button", { class: "ghost", onclick: () => openMatch(real[0].id) }, "Last non-practice game · " + matchName(real[0])) : null))),
    strip ? h("div", { class: "hl-sec" }, h("h3", {}, line.points.length < 2 ? "Your moments" : moments.length ? "Gold lead and your moments" : "Gold lead",
      h("span", { class: "dim" }, canWatch && moments.length ? "Pick a champion to watch it" : "")), strip)
      : h("p", { class: "dim hl-sec" }, "No kills or deaths recorded in this game."),
    clips.length ? h("div", { class: "hl-sec" }, h("h3", {}, "More clips from this game"),
      h("div", { class: "cards" }, ...clips.map((c) => clipCard(c, {
        events: details.events, open: () => openMatch(last.id, { mode: "watch", clip: c }), after: () => { state.gridDirty = true; return renderHome(); }, onStar: () => {},
        sub: clock(c.start), champion: last.champion, active: false })))) : null);

  // ---- the session
  const session = latestSession(real.length ? real : ms);
  const sw = session.filter((m) => m.result === "win").length, sl = session.filter((m) => m.result === "loss").length;
  const fresh = Date.now() / 1000 - last.started_at < 12 * 3600;
  const sessionCard = h("section", { class: "card home-session" },
    h("h3", {}, fresh ? "This session" : "Last session", h("span", { class: "r dim" }, fresh ? "" : shortDate(last.started_at))),
    h("div", { class: "big num" }, h("span", { class: "up" }, `${sw}W`), " ", h("span", { class: "down" }, `${sl}L`)),
    h("p", { class: "dim" }, `${session.length} game${session.length === 1 ? "" : "s"}, ${Math.max(1, Math.round(session.reduce((a, m) => a + (m.duration || 0), 0) / 60))} minutes played`),
    h("div", { class: "rank-move", id: "home-rank" }));

  // ---- form: the last 20 results
  const recent = real.slice(0, 20);
  const fw = recent.filter((m) => m.result === "win").length, fl = recent.filter((m) => m.result === "loss").length;
  let streak = 0;
  for (const m of ms) { if (!m.result || m.result !== ms[0].result) break; streak++; }
  const formCard = h("section", { class: "card home-form" },
    h("h3", {}, "Form", h("span", { class: "r dim" }, "last 20 games")),
    h("div", { class: "big num" }, fw + fl ? Math.round(100 * fw / (fw + fl)) + "%" : "—", h("span", { class: "dim small" }, " win rate")),
    h("div", { class: "form-strip", role: "img", "aria-label": recent.map((m) => m.result || "no result").join(", ") },
      ...[...recent].reverse().map((m) => h("span", { class: m.result === "win" ? "w" : m.result === "loss" ? "l" : "", title: `${matchName(m)} · ${shortDate(m.started_at)}` }))),
    h("p", { class: "dim" }, streak >= 2 && ms[0].result ? `${streak}-game ${ms[0].result === "win" ? "win" : "losing"} streak` : ""));

  // ---- what stands out (from Insights), filled in when worked out
  const notesCard = h("section", { class: "card home-notes", id: "home-notes" },
    h("h3", {}, "What stands out", h("button", { class: "ghost link", onclick: () => showTab("insights") }, "All insights", icon("chevr"))),
    h("p", { class: "dim" }, "Working it out …"));

  // ---- latest matches
  const more = ms.slice(1, 7);
  const dated = (m) => historyRow(m, true);
  const moreRows = more.map(dated);
  const recentList = h("section", { class: "home-recent" },
    h("div", { class: "sec-title" }, h("h2", {}, "Earlier games"), h("button", { class: "ghost link", onclick: () => showTab("history") }, "All matches", icon("chevr"))),
    h("div", { class: "hist-list" }, ...moreRows));

  box.replaceChildren(...[
    heading,
    statusLine, lastCard,
    h("div", { class: "home-row" }, sessionCard, formCard, notesCard),
    more.length ? recentList : null].filter(Boolean));
  fillPlayers(more, moreRows, dated);

  // Rank over the session, from the ranks recorded at the start of each game.
  invoke("match_players", { ids: session.map((m) => m.id) }).then((rows) => {
    const rankOf = new Map(rows.map(([id, ps]) => [id, (ps.find((p) => p.is_me) || {})]));
    const asc = [...session].reverse().map((m) => rankOf.get(m.id)).filter((p) => p && RiftInsights.ladder([p.rank_tier, p.rank_division, p.rank_lp]) !== null);
    const el = $("home-rank");
    if (!el || asc.length < 1) return;
    const first = RiftInsights.ladder([asc[0].rank_tier, asc[0].rank_division, asc[0].rank_lp]);
    const lastR = RiftInsights.ladder([asc[asc.length - 1].rank_tier, asc[asc.length - 1].rank_division, asc[asc.length - 1].rank_lp]);
    el.replaceChildren(...[h("span", {}, RiftInsights.rankName(lastR)),
      asc.length > 1 ? h("span", { class: "num " + (lastR > first ? "up" : lastR < first ? "down" : "dim") }, ` ${signed(lastR - first)} LP this session`) : null].filter(Boolean));
  }).catch(() => {});
  // Findings need every match's facts: worked out once per library size.
  const fill = (notes) => {
    const el = $("home-notes");
    if (!el) return;
    el.replaceChildren(el.firstChild, notes.length
      ? h("ul", { class: "ins-notes" }, ...notes.slice(0, 3).map((n) => h("li", { class: n.tone ? "tone-" + n.tone : "" }, n.text)))
      : h("p", { class: "dim" }, "Nothing clear yet. Findings appear once there are enough games behind them."));
  };
  if (homeInsights && homeInsights.count === ms.length) fill(homeInsights.notes);
  else invoke("insight_matches").then((all) => { homeInsights = { count: ms.length, notes: RiftInsights.highlights(all) }; fill(homeInsights.notes); }).catch(() => fill([]));
}

// Compact facts let us count patterns without loading any recordings or timelines.
// Keep these predicates paired with the serialized counters in library/insights.rs.
const reviewPatterns = [
  { label: "After a kill", count: f => f.ov, matches: d => d.overstayed,
    lead: 24, prompt: "You died within 20 seconds of a kill. When could you have disengaged?" },
  { label: "Ganks & roams", count: f => f.dk[0] + f.dk[1], matches: d => d.kind === "gank" || d.kind === "roam",
    lead: 15, prompt: "Before the gank or roam, what could you see on the minimap?" },
  { label: "Lane fights", count: f => f.dk[2], matches: d => d.kind === "lane",
    lead: 12, prompt: "Only your lane opponents were involved. Check the wave and cooldowns before the trade." },
  { label: "Collapses", count: f => f.dk[3], matches: d => d.kind === "collapse",
    lead: 15, prompt: "Three or more enemies joined in. When did your escape route close?" },
  { label: "Picks", count: f => f.dk[4], matches: d => d.kind === "pick",
    lead: 12, prompt: "One or two enemies caught you. How far away were your teammates?" },
  // Unknown (left out) for games whose objectives weren't recorded.
  { label: "Gave something away", count: f => f.dc?.[0], matches: d => d.lost?.length > 0,
    lead: 15, prompt: "They took a tower or objective while you were dead. Was this fight worth it just then?" },
  { label: "A player down", count: f => f.dc?.[2], matches: d => d.down > 0,
    lead: 20, prompt: "A teammate was already dead when this began. Could it have waited?" },
];

function patternStats(games) {
  const tracked = games.filter(m => m.f?.dk).sort((a, b) => b.started_at - a.started_at);
  return reviewPatterns.map(pattern => {
    const known = tracked.filter(m => Number.isFinite(pattern.count(m.f)));
    const hits = known.filter(m => pattern.count(m.f) > 0);
    const count = games => games.reduce((sum, m) => sum + pattern.count(m.f), 0);
    const size = Math.min(10, Math.floor(known.length / 2));
    const trend = size < 5 ? null : {
      size, recent: count(known.slice(0, size)), prior: count(known.slice(size, size * 2)),
    };
    return { pattern, hits, total: count(known), n: known.length, trend };
  }).filter(row => row.total);
}

function reviewQueue(games) {
  const stats = patternStats(games);
  if (!stats.length) return null;
  const options = h("div", { class: "pattern-options", role: "group", "aria-label": "Death patterns" });
  const content = h("div", { class: "pattern-body" });
  const choose = row => {
    for (const [i, button] of [...options.children].entries()) button.setAttribute("aria-pressed", String(stats[i] === row));
    const { pattern, hits, n, total, trend } = row;
    const recent = hits.slice(0, 20);
    const hint = h("span", { class: "dim", role: "status" }, hits.length > 20 ? "Checks the 20 latest matching games." : "");
    const action = h("button", { class: "primary", type: "button",
      onclick: () => findExamples(recent, pattern, action, hint) }, icon("play"), "Review examples");
    content.replaceChildren(h("div", {},
      h("b", {}, total + (total === 1 ? " death in " : " deaths in ") + hits.length + " of " + n + (n === 1 ? " game" : " games") + " with timelines"),
      h("p", {}, pattern.prompt), hint),
      trend ? h("div", { class: "pattern-trend num" },
        h("span", {}, "Previous " + trend.size + " games", h("b", {}, trend.prior)),
        h("span", {}, "Last " + trend.size + " games", h("b", { class: sideClass(trend.prior - trend.recent) }, trend.recent))) : "",
      action);
  };
  for (const row of stats) options.append(h("button", { type: "button", onclick: () => choose(row) },
    row.pattern.label, h("span", { class: "num" }, row.total)));
  choose(stats[0]);
  return h("section", { class: "card pattern-review" },
    h("h3", {}, "Review by pattern", h("span", { class: "r" }, "A death can match multiple patterns")),
    options, content);
}

async function findExamples(recent, pattern, button, label) {
  button.disabled = true;
  const items = [];
  let errors = 0;
  const from = state.tab;
  const active = () => button.isConnected && state.tab === from;
  for (const [i, { id }] of recent.entries()) {
    if (!active()) break;
    if (id === state.status.match_id) continue;
    label.textContent = "Checking footage · " + (i + 1) + " of " + recent.length;
    try {
      const [details, info] = await Promise.all([invoke("match_details", { id }), invoke("match_deaths", { matchId: id })]);
      if (!info?.report) { errors++; continue; }
      for (const death of info.report.deaths) {
        if (!pattern.matches(death)) continue;
        const rec_time = Footage.recordingTime(details.events, death.t);
        if (rec_time >= 0 && (!details.match.duration || rec_time <= details.match.duration) && Footage.available(details, rec_time)) {
          items.push({ id, event: { rec_time, game_time: death.t }, pattern });
        }
      }
    } catch { errors++; }
  }
  button.disabled = false;
  if (!active()) return;
  label.textContent = (items.length ? items.length + (items.length === 1 ? " playable example" : " playable examples") : "No matching footage")
    + " in " + recent.length + (recent.length === 1 ? " game" : " games") + (errors ? " · " + errors + " could not be checked" : "");
  if (!items.length) return;
  state.reviewItems = items;
  reviewStep(0);
}

function reviewStep(index) {
  const item = state.reviewItems[index];
  if (item) openMatch(item.id, { event: item.event, reviewIndex: index });
}

function reviewControls() {
  const i = state.reviewIndex;
  if (i == null) return null;
  const items = state.reviewItems;
  const { pattern, event } = items[i];
  return h("div", { class: "review-queue" },
    h("b", {}, pattern.label + " · " + (i + 1) + " of " + items.length + " · " + clock(event.game_time)),
    h("button", { disabled: i === 0, onclick: () => reviewStep(i - 1) }, "Previous"),
    h("button", { disabled: i + 1 >= items.length, onclick: () => reviewStep(i + 1) }, "Next example"));
}

/** The analytics page: the same script as the website, fed from the local library. */
async function loadInsights() {
  const root = $("insights-root");
  const matches = (await invoke("insight_matches")).filter((m) => !(state.settings?.ignore_practice_tool && isPractice({ game_mode: m.gm, queue: m.q })));
  if (!matches.length) {
    root.replaceChildren(h("div", { class: "empty" }, "No matches yet. Play a game and its stats show up here."));
    return;
  }
  RiftInsights.render(root, matches, { tabsClass: "review-tabs", reviewQueue, champIcon: (name, cls) => { wantIcons([name]); return champIcon(name, cls); } });
}
$("logo-mark").append(h("img", { src: "img/icon-64.png", alt: "" }));

// Window controls: the window has no system frame, so the title bar is ours.
(function titleBar() {
  const win = tauri.window && tauri.window.getCurrentWindow && tauri.window.getCurrentWindow();
  if (!win) { $("titlebar").hidden = true; document.documentElement.style.setProperty("--tb", "0px"); return; }
  const sync = () => win.isMaximized().then((m) => {
    $("titlebar").classList.toggle("maxed", m);
    $("wc-max").title = m ? "Restore" : "Maximise";
  }).catch(() => {});
  $("wc-min").onclick = () => win.minimize();
  $("wc-max").onclick = () => win.toggleMaximize().then(sync);
  $("wc-close").onclick = () => win.close();
  win.onResized(sync);
  sync();
})();
function closeSettings() { showTab(state.backTab && state.backTab !== "settings" ? state.backTab : "home"); }

const SETTINGS_TABS = [["recording", "Recording"], ["clips", "Clips"], ["ingame", "In game"], ["hotkeys", "Hotkeys"], ["appearance", "Appearance"], ["online", "Online history"], ["app", "App"]];
/** Settings show one page at a time. All of them stay in the form, so Save
 *  takes everything that changed, whichever page is open. */
function showSettingsPage(key, focus) {
  const open = SETTINGS_TABS.some(([k]) => k === key) ? key : "recording";
  savePref("settingsPage", open);
  for (const page of $("settings-form").querySelectorAll(".set-page")) page.hidden = page.dataset.page !== open;
  $("settings-tabs").replaceChildren(...SETTINGS_TABS.map(([k, label], i) => h("button", { type: "button", role: "tab", id: "set-tab-" + k, class: k === open ? "active" : "",
    "aria-selected": String(k === open), "aria-controls": "settings-form", tabindex: k === open ? 0 : -1,
    onclick: () => { showSettingsPage(k); $("view-settings").scrollTop = 0; },
    onkeydown: (e) => {
      const to = { ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: SETTINGS_TABS.length - 1 }[e.key];
      if (to === undefined || !SETTINGS_TABS[to]) return;
      e.preventDefault();
      showSettingsPage(SETTINGS_TABS[to][0], true);
    } }, label)));
  if (focus) $("set-tab-" + open).focus();
}

function renderCounts() {
  $("count-matches").textContent = state.matches.length.toLocaleString();
  const [clips, favs] = state.clipCounts;
  $("count-clips").textContent = clips ? clips.toLocaleString() : "";
  const champs = new Set(state.matches.filter((m) => m.champion && !isPractice(m)).map((m) => m.champion)).size;
  $("count-champions").textContent = champs ? String(champs) : "";
  $("count-favorites").textContent = favs ? favs.toLocaleString() : "";
  Nav.sync();
}

function renderStatus() {
  const s = state.status;
  const el = $("status");
  el.classList.toggle("recording", !!s.recording);
  el.classList.toggle("ingame", !!s.match_id && !s.recording);
  let text = s.text || "";
  if (text.startsWith("Idle")) text = text.replace(/^Idle/, "Ready for the next game");
  if (s.since) text += "  ·  " + clock(Date.now() / 1000 - s.since);
  el.title = text;
  const since = s.since ? "  ·  " + clock(Date.now() / 1000 - s.since) : "";
  $("status-text").textContent = s.recording ? "Recording" + since : text.startsWith("Ready") ? "Ready" : /^Finishing/.test(text) ? "Finishing clips" : text;
}
async function pollStatus() {
  try {
    const before = state.status;
    state.status = await invoke("get_status");
    renderStatus();
    updateLiveEntry();
    if (before.match_id !== state.status.match_id || before.text !== state.status.text) {
      if (state.tab === "matches") await loadMatches();
      else if (state.tab === "history") { await loadMatches(); renderHistory(); }
    }
  } catch (_) { /* the app is shutting down */ }
}
setInterval(() => { if (!document.hidden) pollStatus(); }, 2000);
setInterval(renderStatus, 1000);

// ================================================================ match list (sidebar)

async function loadLibrary() {
  const [matches, counts] = await Promise.all([invoke("list_matches"), invoke("clip_counts")]);
  if (counts.some((n, i) => n !== state.clipCounts[i])) state.gridDirty = true;
  // Practice Tool games, when the setting says to ignore them, are left out
  // of every list that works from these.
  state.matches = state.settings?.ignore_practice_tool ? matches.filter((m) => !isPractice(m)) : matches;
  state.clipCounts = counts;
  Nav.recent();
  renderMatchList();
  renderCounts();
}

async function loadMatches() {
  await loadLibrary();
  if (state.tab !== "matches" || state.opening) return;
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

/** A match's title: its champion, or what it is when that is unknown. */
const matchName = (m) => m.champion || (m.game_mode === "OUTPLAYED" ? "Outplayed" : "Unknown");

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

/** Totals for a set of matches: games, wins, losses, KDA ratio. */
function totals(matches) {
  const t = matches.reduce((a, m) => ({ k: a.k + m.kills, d: a.d + m.deaths, a: a.a + m.assists, w: a.w + (m.result === "win"), l: a.l + (m.result === "loss") }), { k: 0, d: 0, a: 0, w: 0, l: 0 });
  return { ...t, n: matches.length, kda: (t.k + t.a) / Math.max(1, t.d) };
}

/** Called wherever the match list changed: makes sure portraits are on their way. */
function renderMatchList() {
  wantIcons(state.matches.slice(0, 30).map((m) => m.champion));
}

let detailVersion = 0;
async function loadDetails(id) {
  const ticket = ++detailVersion;
  const [details, stats, links, par, goldline, buildPath] = await Promise.all([
    invoke("match_details", { id }),
    invoke("match_stats", { matchId: id }).catch(() => null),
    invoke("opgg_links", { matchId: id }).catch(() => null),
    invoke("match_par", { matchId: id }).catch(() => null),
    invoke("match_goldline", { matchId: id }).catch(() => null),
    invoke("match_build_path", { matchId: id }).catch(() => null),
  ]);
  if (id !== state.selectedId || ticket !== detailVersion) return false;
  state.details = details;
  state.goldline = goldline;
  state.buildPath = buildPath;
  state.stats = stats;
  state.links = links;
  state.par = par;
  return true;
}

async function selectMatch(id) {
  state.selectedId = id;
  state.closedSelected = null;
  state.activeClip = null;
  state.clipFile = false;
  state.ownFile = false;
  state.sel = null;
  state.editing = false;
  if (!await loadDetails(id)) return;
  renderMatchList();
  renderMatchView();
}

/** Re-read the selected match without rebuilding the player (keeps playback going). */
async function refreshDetails() {
  if (state.selectedId === null) return;
  const before = state.details;
  if (!await loadDetails(state.selectedId)) return;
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

/** Match time at the start of the clip file now loaded (cuts land on a keyframe a little early). */
function clipBase() {
  const c = state.activeClip;
  if (!c) return 0;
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
  if (a && Footage.covers(a, t)) return a;
  return clipsInOrder().find((c) => Footage.covers(c, t)) || null;
}

/** Can match time `t` be shown? Always with the full recording; only inside a clip without it. */
function playable(t) { return !!video && Footage.available(state.details, t); }

function seek(t, play, clip) {
  play = play && state.tab === "matches" && state.matchMode === "watch";
  if (!video) return;
  if (state.clipFile) {
    const c = clip || clipAt(t);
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
  if (!playable(e.rec_time)) return toast("Footage unavailable at this moment.");
  goTo(e.rec_time, 5);
}

/**
 * The timeline is for watching clips first: a moment or a spot inside a
 * clip opens that clip (with its sound choice), `lead` seconds before it;
 * anywhere else plays the full recording there.
 */
function goTo(t, lead = 0) {
  if (!video) return;
  const c = clipAt(t);
  const at = t - lead;
  if (c) {
    const same = state.activeClip && state.activeClip.id === c.id;
    if (same) seek(Math.max(at, c.start), true, c);
    else playClip(c, { at: Math.max(at, c.start), playing: true });
    return;
  }
  if (!state.details.match.recording_path) return toast("Footage unavailable at this moment.");
  leaveClipTo(at);
}

/** A previous source can finish loading after another clip has been selected. */
function whenReady(callback) {
  const player = video;
  const src = player.src;
  player.addEventListener("loadedmetadata", () => {
    if (video === player && player.src === src) callback();
  }, { once: true });
}

function leaveClipTo(t) {
  if (state.ownFile) {
    state.ownFile = false;
    state.clipFile = false;
    state.activeClip = null;
    video.src = fileUrl(state.details.match.recording_path);
    whenReady(() => { seek(t, true); updatePlayhead(); });
  } else {
    state.activeClip = null;
    seek(t, true);
  }
  renderClipBanner();
  renderTimeline();
  renderBelow();
}

/** Without the full recording: switch the player to clip `c`, at match time `at`. */
function loadClipFile(c, at, play) {
  state.activeClip = c;
  const wasPlaying = !video.paused;
  video.src = fileUrl(c.path);
  whenReady(() => {
    video.currentTime = clamp(at - clipBase(), 0, Math.max(0, video.duration - 0.05));
    if ((play || wasPlaying) && state.tab === "matches" && state.matchMode === "watch") video.play().catch(() => {});
    updatePlayhead();
  });
  renderClipBanner();
  renderTimeline();
  markActiveCard();
}

/** Without the full recording: when a clip ends, the next one starts. */
function playNextClip() {
  if (!state.clipFile || !state.activeClip || state.ownFile) return;
  const cur = state.activeClip;
  const next = clipsInOrder().find((c) => c.id !== cur.id && (c.start > cur.start || (c.start === cur.start && c.end > cur.end)));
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
  state.watchObserver?.disconnect();
  const box = $("match-view");
  const d = state.details;
  video?.pause();
  video = null;
  tl = null;
  if (!d) {
    box.replaceChildren(h("div", { class: "empty" }, state.matches.length ? "Select a match." : "No matches yet. Play a game with Riftclips running and it will show up here."));
    return;
  }
  const m = d.match;
  const live = state.status.match_id === m.id;

  const player = h("div", { class: "player", id: "player" });
  const hero = h("div", { class: "hero", id: "hero" }, player, h("div", { id: "clip-banner" }));
  const origins = { clips: state.clipFilter === "fav" ? "Favorites" : "Clips", home: "Home", champions: "Champions", insights: "Insights", storage: "Storage" };
  const from = origins[state.matchFrom] ? [state.matchFrom, origins[state.matchFrom]] : ["history", "Matches"];
  const at = state.matches.findIndex((x) => x.id === m.id);
  const older = state.matches[at + 1], newer = at > 0 ? state.matches[at - 1] : null;
  const step = (target, label, ic, after) => h("button", { class: "ghost crumb", disabled: !target, title: target ? `${matchName(target)} · ${shortDate(target.started_at)}` : "",
    onclick: () => target && openMatch(target.id, { mode: state.matchMode }) }, after ? null : icon(ic), label, after ? icon(ic) : null);
  const modeTabs = h("div", { class: "mode-tabs", id: "mode-tabs", role: "tablist", "aria-label": "Match view" },
    ...[["watch", "Watch"], ["review", "Review"]].map(([k, label]) => h("button", { role: "tab", "data-mode": k, onclick: () => setMatchMode(k) }, label)));
  modeTabs.addEventListener("keydown", (e) => {
    const next = { ArrowLeft: "watch", Home: "watch", ArrowRight: "review", End: "review" }[e.key];
    if (!next) return;
    e.preventDefault();
    setMatchMode(next);
    modeTabs.querySelector(`[data-mode="${next}"]`).focus();
  });
  const crumbs = h("div", { class: "crumbs" },
    h("button", { class: "ghost crumb", title: "Back (Alt+Left)", onclick: () => showTab(from[0]) }, icon("chevl"), from[1]),
    modeTabs, h("span", { class: "grow" }),
    step(older, "Older", "chevl", false), step(newer, "Newer", "chevr", true));
  const watchMain = h("div", { class: "watch-main" }, hero);
  const side = h("aside", { class: "side", id: "side" });
  const watch = h("div", { class: "watch", id: "watch" }, watchMain, side);
  const parts = [crumbs, reviewControls(), h("header", { class: "mhead hero-info", id: "hero-info" }), watch];

  setGround(m.thumbnail_path);
  const firstClip = !m.recording_path && !live ? d.clips[0] : null;
  if (live) {
    player.append(h("div", { class: "poster", style: m.thumbnail_path ? `background-image:url("${fileUrl(m.thumbnail_path)}")` : "" }),
      h("div", { class: "notice" }, "This match is being played right now. The recording will be here when it ends."));
  } else if (m.recording_path || firstClip) {
    if (firstClip) { state.activeClip = firstClip; state.clipFile = true; }
    video = h("video", { src: fileUrl(m.recording_path || firstClip.path), preload: "metadata", controls: false });
    if (m.thumbnail_path) video.poster = fileUrl(m.thumbnail_path);
    video.addEventListener("click", togglePlay);
    video.addEventListener("dblclick", () => setView(view === "full" ? "normal" : "full"));
    video.addEventListener("timeupdate", (e) => { if (e.target === video) { updatePlayhead(); stopAtClipEnd(); } });
    video.addEventListener("loadedmetadata", (e) => {
      if (video !== e.target) return;
      renderTimeline();
      updatePlayhead();
    });
    video.addEventListener("play", (e) => { if (e.target === video) updatePlaying(); });
    video.addEventListener("ended", (e) => { if (e.target === video && state.tab === 'matches' && state.matchMode === 'watch') playNextClip(); });
    video.addEventListener("pause", (e) => { if (e.target === video) updatePlaying(); });
    video.addEventListener("error", (e) => {
      // Emptied on purpose (audio sync lets go of the file): not a problem.
      if (e.target.dataset.released || !e.target.getAttribute("src")) return;
      if (!player.querySelector(".notice")) player.append(h("div", { class: "notice" }, "This video could not be loaded. The file may have been moved or deleted."));
    });
    player.append(video);
    if (firstClip) watchMain.append(h("div", { class: "notice-line" }, "Clips only. Playback skips gaps in the recording."));
    watchMain.append(h("div", { class: "scrub" },
      h("div", { class: "timeline", id: "timeline" }),
      h("div", { class: "transport", id: "transport" }),
      h("div", { class: "clipbar", id: "clipbar", hidden: true })));
  } else {
    player.append(h("div", { class: "poster" }), h("div", { class: "notice" }, "No footage available. Open Review for match stats and players."));
  }
  parts.push(h("div", { class: "review-tabs", id: "review-tabs", role: "tablist", "aria-label": "Review" }), h("div", { class: "below", id: "below" }));
  box.replaceChildren(h("div", { class: "match" }, ...parts));
  box.parentElement.scrollTop = 0;
  applyMatchMode();
  // The moments list beside the player is as tall as the player and its controls.
  state.watchObserver = new ResizeObserver(() => {
    if (watchMain.offsetHeight) side.style.setProperty("--player-height", watchMain.offsetHeight + "px");
  });
  state.watchObserver.observe(watchMain);
  renderHeroInfo();
  if (video) {
    renderTransport();
    renderTimeline();
    renderClipBar();
  }
  renderClipBanner();
  renderBelow();
}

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

/** "+21 LP" for a ranked game whose change was recorded; says so on a
 *  promotion or demotion. */
function lpPill(c) {
  if (!c || c.delta === undefined) return null;
  const name = (r) => [r.tier ? r.tier[0] + r.tier.slice(1).toLowerCase() : "", r.division].filter(Boolean).join(" ");
  const moved = name(c.before) !== name(c.after);
  const text = `${c.delta > 0 ? "+" : c.delta < 0 ? "−" : "±"}${Math.abs(c.delta)} LP` + (moved ? (c.delta > 0 ? ` · up to ${name(c.after)}` : ` · down to ${name(c.after)}`) : "");
  return h("span", { class: "lp-pill num " + (c.delta > 0 ? "up" : c.delta < 0 ? "down" : "dim"), title: `${name(c.before)} ${c.before.lp} LP → ${name(c.after)} ${c.after.lp} LP` }, text);
}

function renderHeroInfo() {
  const box = $("hero-info");
  if (!box || !state.details) return;
  const d = state.details, m = d.match;
  const me = myPlayer();
  const s = state.stats && state.stats.stats;
  const live = state.status.match_id === m.id;
  const result = m.result === "win" ? "Victory" : m.result === "loss" ? "Defeat" : live ? "Playing now" : "";
  // Gold earned when the game's timeline has been read (as in Review); the value of items otherwise.
  const earned = state.goldline?.points?.at(-1)?.team;
  const gold = earned ?? s?.gold_final ?? null;
  const stat = (value, label, cls, watchOnly) => h("div", { class: watchOnly ? "watch-only" : "" }, h("span", { class: "v num " + (cls || "") }, value), h("small", {}, label));
  wantIcons([m.champion]);
  const portrait = h("span", { class: "lvl-pic portrait-wrap" }, champIcon(m.champion, "portrait"), me && me.build && me.build.level ? h("b", { class: "lvl num" }, String(me.build.level)) : null);
  const meta = [(m.queue && stdQueue(m.queue)) || m.game_mode, shortDate(m.started_at), clock(m.duration)].filter(Boolean);
  box.replaceChildren(
    portrait,
    h("div", { class: "title" },
      h("h1", {}, matchName(m)),
      h("div", { class: "meta" },
        result && h("span", { class: "result " + (m.result === "win" ? "up" : m.result === "loss" ? "down" : live ? "live" : "") }, result),
        lpPill(state.details.lp),
        scoreChip(myScore()),
        ...meta.map((t, i) => h("span", { class: "mi" + (i ? " num" : "") }, i ? h("span", { class: "sep" }, "·") : null, t)),
        me && multiBadge(me.build))),
    h("div", { class: "hstats" },
      me && stat(`${me.kills}/${me.deaths}/${me.assists}`, "K/D/A"),
      s && s.cs_per_min !== null && s.cs_per_min !== undefined && stat(s.cs_per_min.toFixed(1), "CS / min", "", true),
      gold !== null && stat(signed(gold), earned === undefined ? "Item gold lead" : "Team gold lead", sideClass(gold), true)),
    h("div", { class: "hbtns" },
      video && !state.clipFile && h("button", { id: "make-clip", onclick: () => { setMatchMode("watch"); startEditing(); } }, icon("scissors"), "Make a clip"),
      matchMenu(m, d, live)));
}

/** The blurred backdrop behind the glass panels: the open match's own thumbnail. */
function setGround(path) {
  const g = document.getElementById("ground");
  // Without a thumbnail, a stock shot of the Rift stands in.
  if (g) g.style.backgroundImage = path ? `url("${fileUrl(path)}")` : "";
}

/** The "More" menu beside the match's buttons: the file actions. */
function matchMenu(m, d, live) {
  const items = [
    !live && (m.recording_path || d.clips.length) && h("button", { onclick: () => audioSyncDialog(m.id).catch(fail) }, "Audio sync …"),
    m.recording_path && h("button", { onclick: () => invoke("show_in_folder", { path: m.recording_path }).catch(fail) }, "Show file in Explorer"),
    !live && h("hr"),
    m.recording_path && !live && h("button", { class: "danger", onclick: deleteRecording }, "Delete recording …"),
    !live && h("button", { class: "danger", onclick: deleteMatch }, "Delete match …"),
  ].filter(Boolean);
  if (!items.some((x) => x.tagName === "BUTTON")) return null;
  return popMenu(items, { id: "match-more", menuClass: "hero-acts" });
}

/** A "more" button with a menu of `items` (buttons; <hr> between groups). */
function popMenu(items, o = {}) {
  const menu = h("div", { class: "menu " + (o.menuClass || ""), role: "menu", hidden: true }, ...items);
  const btn = h("button", { class: "icon-only " + (o.btnClass || ""), id: o.id || null, title: o.title || "More", "aria-label": o.title || "More actions", "aria-haspopup": "menu", "aria-expanded": "false" }, icon("more"));
  const close = (e) => {
    // Presses inside the menu or on its button are handled by their clicks.
    if (e && e.target && (menu.contains(e.target) || btn.contains(e.target))) return;
    menu.hidden = true; btn.setAttribute("aria-expanded", "false");
    document.removeEventListener("pointerdown", close, true);
    document.removeEventListener("keydown", onKey, true);
  };
  const onKey = (e) => { if (e.key === "Escape") { e.stopPropagation(); close(); btn.focus(); } };
  btn.addEventListener("click", (e) => {
    e.stopPropagation();
    if (!menu.hidden) { close(); return; }
    menu.hidden = false; btn.setAttribute("aria-expanded", "true");
    document.addEventListener("pointerdown", close, true);
    document.addEventListener("keydown", onKey, true);
  });
  // Choosing an item closes the menu.
  menu.addEventListener("click", (e) => { if (e.target.closest("button")) close(null); });
  menu.addEventListener("click", (e) => e.stopPropagation());
  return h("div", { class: "menu-wrap" + (o.wrapClass ? " " + o.wrapClass : "") }, btn, menu);
}

function clearClipIfFull() {
  if (state.activeClip && !state.clipFile) clearClip();
}

// ================================================================ player size

function setView(next) {
  const wasFull = view === "full";
  const filters = document.querySelector("#transport .wide-filters");
  if (filters) filters.open = false;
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

function renderTransport() {
  const box = $("transport");
  if (!box || !video) return;
  const volume = h("input", { type: "range", min: 0, max: 1, step: 0.05, value: video.volume, title: "Volume", "aria-label": "Volume" });
  volume.addEventListener("input", () => { video.volume = Number(volume.value); video.muted = false; });
  const speed = h("select", { title: "Playback speed", "aria-label": "Playback speed" }, ...[0.25, 0.5, 1, 1.5, 2].map((s) => h("option", { value: s, selected: s === video.playbackRate }, s + "×")));
  speed.addEventListener("change", () => { video.playbackRate = Number(speed.value); });

  box.replaceChildren(
    h("button", { id: "play-btn", onclick: togglePlay }, icon("play"), "Play"),
    h("span", { class: "time num", id: "time-label", title: "Recording time" }, "00:00 / 00:00"),
    volume, speed, h("span", { class: "gap" }),
    h("button", { id: "faces-btn", class: "ghost" + (timelineFaces ? " on" : ""), "aria-pressed": String(timelineFaces), "aria-label": "Portraits on the timeline", title: "Show champions and monsters on the timeline",
      onclick: (e) => {
        timelineFaces = !timelineFaces;
        savePref("timelineFaces", timelineFaces);
        e.currentTarget.classList.toggle("on", timelineFaces);
        e.currentTarget.setAttribute("aria-pressed", String(timelineFaces));
        hideTip();
        renderTimeline();
      } }, icon("face"), "Portraits"),
    h("details", { class: "wide-filters" }, h("summary", {}, "Filters"), momentFilters()),
    h("button", { id: "large-btn", "aria-label": "Toggle larger player", class: "ghost", onclick: () => setView(view === "large" ? "normal" : "large"), title: "Larger player (L)" }, icon("larger"), view === "large" ? "Smaller" : "Larger"),
    h("button", { id: "full-btn", "aria-label": "Toggle full screen", class: "ghost", onclick: () => setView(view === "full" ? "normal" : "full"), title: "Full screen (F, Esc to leave)" }, icon("full"), view === "full" ? "Exit full screen" : "Full screen"),
    h("div", { class: "sound-switch", id: "sound-ctl", role: "group", "aria-label": "Sound" }));
  renderSoundControl();
  updatePlaying();
  updatePlayhead();
}

// ================================================================ timeline

const MULTI_COUNT = { "Double kill": 2, "Triple kill": 3, "Quadra kill": 4, "Penta kill": 5 };

/**
 * Multikills as single moments. League reports each step ("Double kill" at
 * the second kill, "Triple kill" at the third, ...) after the kills
 * themselves; each group takes the killer's latest kills up to that event,
 * and a later step replaces the group it grew from. Returns the groups and
 * every event they replace on the timeline.
 */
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
  const merged = new Set(groups.flatMap((g) => [...g.kills, ...g.steps]));
  return { groups, merged };
}

/** The other champion in a kill, death or assist, when it was a player of
 *  this match (a turret or minion has no portrait). */
function eventChampion(e) {
  if (e.type !== "champion_kill") return null;
  const [killer, victim] = (e.detail || "").split(" killed ");
  const who = e.involvement === "victim" ? killer : victim;
  const players = state.details.players;
  // Imported matches have no players: anything not a turret, minion or monster is a champion.
  const known = players.length ? players.some((p) => p.champion === who) : !!who && !/turret|minion|tower|monster|dragon|baron|herald|unknown/i.test(who);
  return known ? who : null;
}

/** The monster an objective event is about, as its portrait's name; towers
 *  and inhibitors have none. League names the dragons by element. */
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
    for (const n of missing) {
      // Not found (no connection): asked for again the next time.
      if (found?.[n]) monsterIcons.set(n, fileUrl(found[n])); else monsterIcons.delete(n);
    }
    if (found && Object.keys(found).length) renderTimeline();
  }).catch(() => { for (const n of missing) monsterIcons.delete(n); });
}
/** Voidgrubs come three at a time: those one team took together are one
 *  marker. Returns each group's first event with the whole group. */
function grubGroups(events) {
  const groups = [];
  for (const e of events.filter((x) => x.type === "voidgrubs").sort((a, b) => a.rec_time - b.rec_time)) {
    const g = groups.find((x) => (x[0].involvement === "enemy") === (e.involvement === "enemy") && e.rec_time - x[x.length - 1].rec_time <= 30);
    if (g) g.push(e); else groups.push([e]);
  }
  return groups;
}

let timelineFaces = loadPref("timelineFaces", false);
/** An objective as the monster's portrait: gold ring when my team took it,
 *  drained of colour when the enemy did. The big ones are larger. */
function monsterMarker(e, url, n, cls) {
  const major = e.type === "baron" || e.type === "atakhan" || eventMonster(e) === "dragon-elder";
  const face = h("span", { class: "champ" });
  face.style.backgroundImage = `url("${url}")`;
  return h("span", { class: `tl-marker tl-face ${category(e) === "objectives" ? "ours" : "theirs"}${major ? " major" : ""} ${cls}` }, face, n > 1 ? h("b", { class: "mk-n" }, "×" + n) : null);
}
/** A marker as the champion's portrait, ringed by what happened; a multikill's
 *  `victims` share one circle. */
function faceMarker(e, who, victims, cls) {
  const kind = { killer: "kill", victim: "death", assist: "assist" }[e.involvement] || "other";
  return h("span", { class: `tl-marker tl-face ${kind} ${cls}` }, victims.length > 1 ? RiftInsights.splitFace(victims.map((c) => champIcon(c, ""))) : champIcon(who, ""), victims.length ? h("b", { class: "mk-n" }, "×" + victims.length) : eventBadge(e));
}
/** With portraits, markers close together take a second or third row above
 *  the track; the player gives up that much height (--tl-up). */
function layTimeline(box, items) {
  // Multikills and the big monsters are larger, and need more room.
  const size = items.some((i) => i.el.matches(".multi, .major")) ? 30 : 26, step = size + 8, ns = "http://www.w3.org/2000/svg";
  items.sort((a, b) => a.share - b.share);
  const stems = document.createElementNS(ns, "svg");
  stems.setAttribute("class", "tl-stems");
  stems.setAttribute("aria-hidden", "true");
  box.prepend(stems);
  const place = () => {
    const w = box.clientWidth;
    if (!w || !box.contains(stems)) return;
    const at = RiftInsights.layoutFaces(items.map((i) => i.share * w), w, size);
    const up = items.length ? 10 + step * Math.max(...at.map((a) => a.row)) : 0;
    $("watch")?.style.setProperty("--tl-up", up + "px");
    const track = 30 + up;
    items.forEach(({ el }, i) => {
      el.style.left = at[i].x + "px";
      el.style.top = track - 10 - step * at[i].row - (size + el.offsetHeight) / 2 + "px";
    });
    stems.replaceChildren(...at.map((a, i) => {
      const p = document.createElementNS(ns, "path");
      p.setAttribute("d", `M${a.x.toFixed(1)} ${track - 12 - step * a.row}V${track - 7}L${(items[i].share * w).toFixed(1)} ${track - 1}`);
      return p;
    }));
  };
  timelineObserver = new ResizeObserver(place);
  timelineObserver.observe(box);
  place();
}
let timelineObserver = null;

function renderTimeline() {
  const box = $("timeline");
  if (!box || !state.details) return;
  const total = duration();
  const track = h("div", { class: "tl-track" + (state.clipFile ? " gaps" : "") });
  const progress = h("div", { class: "tl-progress" });
  const sel = h("div", { class: "tl-sel", hidden: true });
  track.append(progress, sel);

  const [lo, hi] = domain();
  const share = (t) => (total > 0 ? clamp((t - lo) / total, 0, 1) : 0);
  const pct = (t) => share(t) * 100 + "%";
  const stars = [], laid = [];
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
  const { groups, merged } = multikillGroups(shown);
  const multiMarkers = groups.map((g) => {
    const first = fightTarget(g.kills);
    const off = playable(first.rec_time) ? "" : " off", who = timelineFaces && eventChampion(first);
    const mk = who ? faceMarker(first, who, g.kills.map((k) => eventChampion(k) || "?"), "multi" + off) : eventBadge(g.multi, "tl-marker multi" + off);
    if (!who) mk.append(h("b", { class: "mk-n" }, String(g.kills.length)));
    mk.style.left = pct(first.rec_time);
    laid.push({ el: mk, share: share(first.rec_time) });
    const victims = g.kills.map((k) => momentTitle(k, playable(k.rec_time))).join("\n");
    mk.addEventListener("mouseenter", () => { const r = mk.getBoundingClientRect(); showTip(`${g.multi.detail}\n${victims}`, r.left + r.width / 2, r.top); });
    mk.addEventListener("mouseleave", hideTip);
    mk.addEventListener("click", (ev) => { ev.stopPropagation(); seekToEvent(first); });
    return mk;
  });
  // With portraits, voidgrubs taken together are one marker.
  const grubs = new Map(timelineFaces ? grubGroups(shown).map((g) => [g[0], g]) : []);
  const alone = (e) => !merged.has(e) && !(timelineFaces && e.type === "voidgrubs" && !grubs.has(e));
  const markers = shown.filter(alone).map((e) => {
    const off = playable(e.rec_time) ? "" : " off", who = timelineFaces && eventChampion(e);
    const monster = timelineFaces && monsterIcons.get(eventMonster(e)), n = grubs.get(e)?.length || 1;
    const mk = who ? faceMarker(e, who, [], off) : monster ? monsterMarker(e, monster, n, off) : eventBadge(e, "tl-marker" + off);
    mk.style.left = pct(e.rec_time);
    laid.push({ el: mk, share: share(e.rec_time) });
    mk.addEventListener("mouseenter", () => { const r = mk.getBoundingClientRect(); showTip(momentTitle(n > 1 ? { ...e, detail: `${n} Voidgrubs` } : e, playable(e.rec_time)) + (monster && e.involvement === "enemy" ? "\nTaken by the enemy" : ""), r.left + r.width / 2, r.top); });
    mk.addEventListener("mouseleave", hideTip);
    mk.addEventListener("click", (ev) => { ev.stopPropagation(); seekToEvent(e); });
    return mk;
  });

  const playhead = h("div", { class: "tl-playhead" });
  const hStart = h("div", { class: "tl-handle", hidden: true, title: "Drag to move the clip start" });
  const hEnd = h("div", { class: "tl-handle", hidden: true, title: "Drag to move the clip end" });
  box.replaceChildren(track, ...markers, ...multiMarkers, ...stars, playhead, hStart, hEnd);
  timelineObserver?.disconnect();
  box.classList.toggle("faces", timelineFaces);
  if (timelineFaces) {
    wantIcons(shown.map(eventChampion).filter(Boolean));
    wantMonsters(shown.map(eventMonster).filter(Boolean));
    layTimeline(box, laid);
  } else $("watch")?.style.setProperty("--tl-up", "0px");
  tl = { box, track, progress, sel, playhead, hStart, hEnd };

  const timeAt = (clientX) => {
    const r = track.getBoundingClientRect();
    return lo + clamp((clientX - r.left) / r.width, 0, 1) * duration();
  };
  track.addEventListener("pointerdown", (e) => {
    const t0 = timeAt(e.clientX);
    // A clip there: open it (its sound and all). Otherwise scrub the recording.
    if (clipAt(t0) || !state.details.match.recording_path) { goTo(t0); return; }
    // Leaving a clip redraws the timeline: just jump there.
    if (state.activeClip) { leaveClipTo(t0); return; }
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
  const [lo, hi] = domain();
  const total = hi - lo;
  const label = $("time-label");
  if (label) label.replaceChildren(h("b", {}, clock(now())), ` / ${clock(total)}`);
  updateCurrentMoment(now());
  if (!tl) return;
  const p = (total > 0 ? clamp((now() - lo) / total, 0, 1) * 100 : 0) + "%";
  tl.playhead.style.left = p;
  tl.progress.style.width = p;
}

// ================================================================ making a clip

function startEditing() {
  if (!video || state.clipFile) return;
  clearClipIfFull();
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
  state.editing = false;
  state.sel = null;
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
  const titleInput = h("input", { type: "text", id: "clip-title", placeholder: "Clip name", "aria-label": "Clip name", maxLength: 80, value: previous ? previous.value : "" });
  titleInput.addEventListener("keydown", (e) => { e.stopPropagation(); if (e.key === "Enter") saveClip(); if (e.key === "Escape") stopEditing(); });
  bar.replaceChildren(
    h("span", { class: "lbl" }, "New clip"),
    h("button", { onclick: () => setSel("start"), title: "Start the clip at the current time (I)" }, "Set start"),
    h("button", { onclick: () => setSel("end"), title: "End the clip at the current time (O)" }, "Set end"),
    h("span", { class: "sel num", id: "sel-label" }),
    titleInput,
    h("button", { class: "primary", id: "save-clip", onclick: saveClip, disabled: true }, icon("scissors"), "Save clip"),
    h("button", { class: "ghost", id: "clear-sel", onclick: stopEditing }, "Cancel"),
    h("span", { class: "hint" }, "Drag the timeline handles to adjust."));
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
  state.editing = true;
  if (!wasOpen) renderClipBar();
  renderSelection();
}

function renderSelection() {
  const s = state.sel;
  const total = duration();
  const valid = !!s && !state.clipFile && s.end - s.start >= 1;
  const save = $("save-clip");
  if (save) save.disabled = !valid;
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

function selectAround(e, last = e, titleText = e.detail) {
  if (!video || state.clipFile) return;
  clearClipIfFull();
  const total = duration();
  state.sel = { start: Math.max(0, e.rec_time - state.padBefore), end: Math.min(total || Infinity, last.rec_time + state.padAfter) };
  state.editing = true;
  renderClipBar();
  const title = $("clip-title");
  if (title) { title.value = titleText; title.focus(); }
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
    const audio = currentClipSound(state.details.match.audio_tracks);
    await invoke("create_clip", { matchId: state.details.match.id, start: s.start, end: s.end, title, audio });
    toast(`Saved clip "${title}"`);
    state.sel = null;
    state.editing = false;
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

/** Whether a clip sounds different from the full recording (so playing the
 *  recording's stretch would not be what the clip sounds like). */
function clipSoundDiffers(c) {
  const mt = state.details && state.details.match.audio_tracks;
  if (!mt || mt.length < 2) return false;
  const norm = (t) => (t || "").replace(/^mix:/, "").split(",").sort().join(",");
  if (c.audio_tracks && c.audio_tracks.length) return norm(c.audio_tracks[0]) !== norm(mt[0]);
  return !!c.audio && c.audio !== defaultPreset(mt);
}

/** Play a clip: from its start, or (`resume`) from a moment inside it,
 *  playing or paused as it was. */
function playClip(clip, resume) {
  if (!video) return;
  const at = resume ? clamp(resume.at, clip.start, clip.end) : clip.start;
  const play = resume ? resume.playing : true;
  const hasRecording = !!state.details.match.recording_path;
  // A clip with its own sound plays from its file, even with the recording here.
  const own = hasRecording && clipSoundDiffers(clip);
  const fromFile = !hasRecording || own;
  const wasOwn = state.ownFile;
  state.ownFile = own;
  state.clipFile = fromFile;
  if (fromFile) {
    loadClipFile(clip, at, play);
  } else {
    state.activeClip = clip;
    if (wasOwn || !video.getAttribute("src")) {
      // Back to the full recording: seek once it has loaded.
      video.src = fileUrl(state.details.match.recording_path);
      whenReady(() => seek(at, play));
    } else {
      seek(at, play);
    }
  }
  renderClipBanner();
  renderTimeline();
  renderBelow();
  if (!resume) $("match-view").parentElement.scrollTo({ top: 0, behavior: "smooth" });
}

function clearClip() {
  if (state.clipFile && !state.ownFile) return;
  if (state.ownFile) {
    // Back from the clip's own file to the full recording, at the same moment.
    const at = now();
    state.ownFile = false;
    state.clipFile = false;
    video.src = fileUrl(state.details.match.recording_path);
    whenReady(() => { video.currentTime = at; updatePlayhead(); });
  }
  state.activeClip = null;
  renderClipBanner();
  renderTimeline();
  renderBelow();
}

function stopAtClipEnd() {
  const c = state.activeClip;
  if (!c || state.clipFile || video.paused) return;
  const t = now();
  if (t >= c.end) video.pause();
  else if (t < c.start - 2) clearClip();
}

function renderClipBanner() {
  renderSoundControl();
  const box = $("clip-banner");
  if (!box) return;
  const c = state.activeClip;
  if (!c) { box.replaceChildren(); return; }
  box.replaceChildren(h("div", { class: "clip-banner clip-pill" },
    starButton(c, refreshAfterClipChange, true),
    h("span", {}, "Clip: ", h("b", {}, c.title || "Clip"), h("span", { class: "dim num" }, `  ${clock(c.start)} – ${clock(c.end)}`)),
    h("button", { onclick: () => playClip(c) }, "Replay clip"),
    (!state.clipFile || state.ownFile) && h("button", { class: "ghost", onclick: clearClip }, "Back to full match")));
}

function starButton(c, after, inline) {
  return h("button", { "data-star": c.id, "aria-pressed": String(c.favorite), class: "star" + (inline ? " inline" : "") + (c.favorite ? " on" : ""), title: c.favorite ? "Remove from favorites" : "Add to favorites",
    onclick: async (ev) => { ev.stopPropagation(); const btn = ev.currentTarget; btn.disabled = true; try { await toggleFavorite(c, after); } finally { btn.disabled = false; } } }, icon("star"));
}

async function toggleFavorite(c, after) {
  try {
    await invoke("set_favorite", { id: c.id, favorite: !c.favorite });
    c.favorite = !c.favorite;
    if (state.activeClip && state.activeClip.id === c.id) state.activeClip.favorite = c.favorite;
    state.clipCounts[1] += c.favorite ? 1 : -1;
    const shared = state.gridItems?.get(c.id);
    if (shared) shared.favorite = c.favorite;
    if (state.clipFilter === "fav") state.gridDirty = true;
    for (const btn of document.querySelectorAll(`[data-star="${c.id}"]`)) {
      btn.classList.toggle("on", c.favorite);
      btn.title = c.favorite ? "Remove from favorites" : "Add to favorites";
      btn.setAttribute("aria-pressed", String(c.favorite));
    }
    renderCounts();
    if (after === refreshAfterClipChange) renderTimeline();
    else await after();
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

/** Watch (rewatch: player, moments beside it, clips under it) or Review (how it went). */
function setMatchMode(mode) {
  state.matchMode = mode;
  savePref("matchMode", mode);
  if (mode === "review" && video) video.pause();
  applyMatchMode();
  renderBelow();
}

function applyMatchMode() {
  const watch = $("watch");
  if (!watch) return;
  watch.hidden = state.matchMode !== "watch";
  watch.parentElement.classList.toggle("watching", !watch.hidden);
  $("review-tabs").hidden = !watch.hidden;
  for (const b of $("mode-tabs").children) {
    const on = b.dataset.mode === state.matchMode;
    b.classList.toggle("active", on);
    b.setAttribute("aria-selected", String(on));
    b.tabIndex = on ? 0 : -1;
  }
}

function renderBelow() {
  const box = $("below");
  if (!box || !state.details) return;
  const d = state.details;
  // Switching clips can redraw the highlights. Keep the list, focus and open fights in place.
  const side = $("side");
  if (side && (side.source !== d || side.clipOnly !== state.clipFile)) {
    side.source = d;
    side.clipOnly = state.clipFile;
    renderMoments(side);
  }
  reportWaiting = null;
  if (state.matchMode === "review") {
    const tab = renderReviewTabs();
    box.setAttribute("role", "tabpanel");
    box.setAttribute("aria-labelledby", "review-tab-" + tab);
    box.replaceChildren(...REVIEW_CARDS[tab]().filter(Boolean));
  } else {
    box.removeAttribute("role");
    box.removeAttribute("aria-labelledby");
    box.replaceChildren(h("div", { class: "sec-title" }, h("h2", {}, "Clips"), h("span", { class: "dim" }, d.clips.length ? `${d.clips.length} from this game` : "")), highlights());
  }
}

/** Review is split by question: how it went, my lane, my fights, everyone, my build. */
const REVIEW_TABS = [["summary", "Summary"], ["laning", "Laning"], ["fights", "Fights"], ["team", "Teams"], ["build", "Build"]];
const REVIEW_CARDS = {
  summary: () => [gameCard(), performanceRow(), reviewOverview(), scoreCard()],
  laning: () => [laneCard(), h("div", { class: "review-cols" }, gameNumbersCard(), parCard())],
  fights: () => [deathsReview(), fightsReview(), h("div", { class: "review-cols" }, damageCard(), damageCostCard())],
  team: () => [playersCard(), teamStatsCard(), objectivesCard()],
  build: () => [h("div", { class: "review-cols build" }, h("div", {}, itemsCard(), skillsCard()), runesCard())],
};

/** The tabs with something to show for this match. ARAM has no lane, an
 *  imported match has no players. */
function reviewTabs() {
  const d = state.details, bp = state.buildPath;
  const has = {
    laning: laneLead() || laneGold() || parShown() || laneOpponent(),
    team: d.players.length,
    build: myPlayer()?.build || bp?.items.length || bp?.skills.length,
  };
  return REVIEW_TABS.filter(([k]) => !(k in has) || has[k]);
}

/** Draws the tab row and says which tab is open. The one picked last is
 *  remembered while stepping between matches, even past one without it. */
function renderReviewTabs() {
  const tabs = reviewTabs();
  const open = tabs.some(([k]) => k === state.reviewTab) ? state.reviewTab : "summary";
  const row = $("review-tabs");
  const focused = row.contains(document.activeElement);
  row.replaceChildren(...tabs.map(([k, label], i) => h("button", { type: "button", role: "tab", id: "review-tab-" + k, class: k === open ? "active" : "",
    "aria-selected": String(k === open), "aria-controls": "below", tabindex: k === open ? 0 : -1,
    onclick: () => setReviewTab(k),
    onkeydown: (e) => {
      const to = { ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: tabs.length - 1 }[e.key];
      if (to === undefined || !tabs[to]) return;
      e.preventDefault();
      setReviewTab(tabs[to][0]);
    } }, label)));
  if (focused) $("review-tab-" + open).focus({ preventScroll: true });
  return open;
}

function setReviewTab(tab) {
  hideTip();
  state.reviewTab = tab;
  renderBelow();
  $("view-matches").scrollTop = 0;
}

function sparkline(values, current, goodWhenHigher) {
  const pts = [...values, current].filter((v) => v !== null && v !== undefined && isFinite(v));
  if (pts.length < 3) return null;
  const lo = Math.min(...pts), hi = Math.max(...pts);
  const span = hi - lo || 1;
  const xy = pts.map((v, i) => [i * 100 / (pts.length - 1), 22 - ((v - lo) / span) * 20]);
  const avg = values.reduce((a, b) => a + b, 0) / values.length;
  const good = goodWhenHigher ? current >= avg : current <= avg;
  const box = h("div", { class: "spark " + (good ? "up" : "down"), "aria-hidden": "true" });
  const line = xy.map((p) => p.map((v) => v.toFixed(1)).join(",")).join(" "), [ex, ey] = xy.at(-1);
  const mid = (22 - ((avg - lo) / span) * 20).toFixed(1);
  box.innerHTML = `<svg viewBox="0 0 100 24" preserveAspectRatio="none"><polygon points="0,24 ${line} 100,24"/><line x1="0" x2="100" y1="${mid}" y2="${mid}"/><polyline points="${line}"/></svg>`;
  const dot = h("i");
  dot.style.left = ex + "%";
  dot.style.top = 100 * ey / 24 + "%";
  box.append(dot);
  return box;
}

function kpi(label, valueText, current, history, goodWhenHigher, fmtDelta) {
  const vals = history.filter((v) => v !== null && v !== undefined && isFinite(v));
  let delta = null;
  if (vals.length && current !== null && current !== undefined) {
    const avg = vals.reduce((a, b) => a + b, 0) / vals.length;
    const diff = current - avg;
    const good = goodWhenHigher ? diff >= 0 : diff <= 0;
    const same = fmtDelta(Math.abs(diff)) === fmtDelta(0);
    delta = h("div", { class: "d num " + (same ? "dim" : good ? "up" : "down") }, same ? "same as avg" : (diff > 0 ? "▲ " : "▼ ") + fmtDelta(Math.abs(diff)) + " vs avg");
  }
  return h("div", { class: "kpi" },
    h("div", { class: "l" }, label),
    h("div", { class: "v num" }, valueText),
    delta || h("div", { class: "d dim" }, vals.length ? "" : "no earlier games yet"),
    current !== null && current !== undefined && sparkline(vals, current, goodWhenHigher));
}

// A full recording can show the setup even when a saved clip starts mid-fight.
function watchReview(t, lead = 0) {
  if (!playable(t)) return toast("Footage unavailable at this moment.");
  hideTip();
  if (state.matchMode !== "watch") setMatchMode("watch");
  $("view-matches").scrollTop = 0;
  if (state.details.match.recording_path) leaveClipTo(Math.max(0, t - lead));
  else goTo(t, lead);
}

// Pick distinct situations, giving available footage priority. This list is
// independent of the event filters in Watch.
function reviewPlays(details, report) {
  const choices = [];
  const add = (event, title, note, rank, lead = 10) => {
    const t = event.rec_time;
    if (!Number.isFinite(t)) return;
    const available = t >= 0 && (!details.match.duration || t <= details.match.duration) && Footage.available(details, t);
    choices.push({ event, title, note, rank, lead, available });
  };
  for (const death of report?.deaths || []) {
    const pattern = reviewPatterns.find(p => p.matches(death));
    const label = { gank: "Ganked", roam: "Roamed on", lane: "Lane fight", collapse: "Collapsed on",
      pick: "Picked off", executed: "Executed" }[death.kind] || "Death";
    const kill = death.overstayed && details.events.findLast(e => e.involvement === "killer" && e.type === "champion_kill"
      && Number.isFinite(e.game_time) && e.game_time <= death.t && death.t - e.game_time <= 20);
    const title = death.overstayed ? (kill ? "Died " + Math.round(death.t - kill.game_time) + "s after a kill" : "Death after a kill")
      : label + (death.zone ? " · " + death.zone : "");
    const event = { type: "champion_kill", involvement: "victim", game_time: death.t,
      rec_time: Footage.recordingTime(details.events, death.t), detail: death.by?.join(" + ") || label };
    const note = kill ? "When could you have disengaged?" : pattern?.prompt || event.detail;
    // A death that cost a dragon, Baron or more says the most about the game.
    const cost = (death.lost || []).filter(x => x !== "turret");
    if (cost.length) add(event, "Died, then lost " + RiftInsights.takenText(cost), "Was this fight worth it just then?", -1, pattern?.lead || 15);
    else add(event, title, note, death.overstayed ? 0 : 2, pattern?.lead);
  }
  for (const { event, kills } of momentEntries(details.events)) {
    if (kills.length && event.involvement === "killer") {
      const target = kills.find(k => Footage.available(details, k.rec_time)) || kills[0];
      const seconds = Math.round(kills.at(-1).rec_time - kills[0].rec_time);
      add(target, event.detail.split(" by ")[0], kills.length + " kills in " + seconds + "s. What let you stay in the fight?", 1);
    } else if (event.type === "champion_kill" && event.involvement === "victim" && !report?.deaths?.length) {
      add(event, event.detail, "Check your position and vision before the fight.", 3);
    } else if (["baron", "dragon", "herald", "atakhan"].includes(event.type)) {
      add(event, event.detail, "Check lane priority and vision around the pit.", 4, 20);
    } else if (event.type === "champion_kill" && ["killer", "assist"].includes(event.involvement)) {
      add(event, event.detail, "Watch how the fight started and where your team moved next.", 5);
    }
  }
  choices.sort((a, b) => b.available - a.available || a.rank - b.rank || a.event.rec_time - b.event.rec_time);
  const picks = [];
  for (const play of choices) {
    if (picks.some(p => Math.abs(p.event.rec_time - play.event.rec_time) < 25)) continue;
    picks.push(play);
    if (picks.length === 3) break;
  }
  return picks.sort((a, b) => a.event.rec_time - b.event.rec_time);
}

/** The plays worth another look. */
function reviewOverview() {
  const d = state.details;
  const plays = h("section", { class: "card review-plays" });
  const draw = (report, info) => {
    const rows = reviewPlays(d, report);
    plays.replaceChildren(h("h3", {}, "Plays to review"),
      ...rows.map(({ event, title, note, lead, available }) => {
        const canPlay = !!video && available;
        const stamp = clock(event.rec_time);
        return h("button", { type: "button", class: "review-play", disabled: !canPlay,
          title: momentTitle(event, canPlay), onclick: () => watchReview(event.rec_time, lead) },
          h("span", { class: "num" }, stamp), eventBadge(event),
          h("span", {}, h("b", {}, title), h("small", {}, note)),
          canPlay ? icon("play") : h("small", {}, "No video"));
      }));
    if (!rows.length) plays.append(h("p", { class: "dim" }, "No individual fights or major objectives recorded for this match."));
    // Deaths, lane and gold follow once the timeline has been read.
    if (info && info.state !== "unavailable") plays.append(detailsPending(info));
  };
  draw(null);
  withDeathReport((report) => draw(report), (info) => draw(null, info));
  return plays;
}

// Compare the inventory gap to exactly one minute earlier. Samples normally
// arrive every 5s. Never interpolate across a long silence or reconnect.
function goldSwings(points) {
  let first = 0, i = 0, gain, loss;
  for (let j = 1; j < points.length; j++) {
    const end = points[j], start = end.t - 60;
    if (end.t - points[j - 1].t > 12) first = i = j;
    if (start < points[first].t) continue;
    while (i + 1 < j && points[i + 1].t <= start) i++;
    const a = points[i], b = points[i + 1];
    const before = Math.round(a.diff + (b.diff - a.diff) * (start - a.t) / (b.t - a.t));
    const delta = end.diff - before;
    const swing = { start, end: end.t, before, after: end.diff, delta };
    if (delta > (gain?.delta || 0)) gain = swing;
    if (delta < (loss?.delta || 0)) loss = swing;
  }
  return [gain, loss].filter(Boolean);
}

function swingControls(points, length, chart) {
  const swings = goldSwings(points);
  if (!swings.length) return null;
  const band = h("span", { class: "swing-band", hidden: true });
  chart.append(band);
  return h("div", { class: "swing-options" }, ...swings.map(({ start, end, before, after, delta }) => {
    const clip = state.details.clips.find(c => c.start <= start && c.end >= end);
    const available = !!video && (state.details.match.recording_path || clip);
    const highlight = () => {
      band.style.left = (100 * start / length) + "%";
      band.style.width = (6000 / length) + "%";
      band.hidden = false;
    };
    const clear = () => { band.hidden = true; };
    const label = delta > 0 ? "Biggest gain" : "Biggest drop";
    return h("button", { class: "swing", type: "button", disabled: !available,
      title: (available ? "Play from " + clock(start) : "Full minute unavailable") + " · Team item gold lead " + signed(before) + " to " + signed(after),
      onmouseenter: highlight, onmouseleave: clear, onfocus: highlight, onblur: clear,
      onclick: () => {
        if (state.details.match.recording_path) return watchReview(start);
        setMatchMode("watch");
        $("view-matches").scrollTop = 0;
        playClip(clip, { at: start, playing: true });
      } },
      h("span", {}, label, h("small", { class: "num" }, clock(start) + " – " + clock(end))),
      h("b", { class: "num " + sideClass(delta) }, signed(delta)), available ? icon("play") : null);
  }));
}

function performanceRow() {
  const st = state.stats;
  if (!st) return null;
  const s = st.stats, hist = st.history || [];
  const pct = (v) => (v === null || v === undefined ? "—" : Math.round(v * 100) + "%");
  if (!myPlayer()) return null;
  return h("div", { class: "card review-performance" },
    h("h3", {}, "Performance", h("span", { class: "r" }, hist.length ? `vs your last ${hist.length} game${hist.length === 1 ? "" : "s"}` : "first tracked game")),
    h("div", { class: "kpis" },
      kpi("KDA ratio", s.kda_ratio.toFixed(2), s.kda_ratio, hist.map((x) => x.kda_ratio), true, (d) => d.toFixed(2)),
      kpi("CS / min", s.cs_per_min === null ? "—" : s.cs_per_min.toFixed(1), s.cs_per_min, hist.map((x) => x.cs_per_min), true, (d) => d.toFixed(1)),
      kpi("Kill participation", pct(s.kill_share), s.kill_share, hist.map((x) => x.kill_share), true, (d) => Math.round(d * 100) + " pts"),
      kpi("Deaths", String(s.deaths), s.deaths, hist.map((x) => x.deaths), false, (d) => d.toFixed(1))));
}

// ---------------------------------------------------------------- earned gold


/** What happened between two game times, in a few words: kills by side,
 *  my deaths and objectives. */
function swingCauses(t0, t1) {
  const evs = state.details.events.filter((e) => Number.isFinite(e.game_time) && e.game_time > t0 && e.game_time <= t1);
  const out = [];
  const kills = (who) => evs.filter((e) => e.type === "champion_kill" && who.includes(e.involvement)).length;
  const mine = kills(["killer"]), died = kills(["victim"]), ours = kills(["killer", "assist", "team"]), theirs = kills(["victim", "enemy"]);
  if (mine) out.push(mine === 1 ? "you got a kill" : `you got ${mine} kills`);
  if (died) out.push("you died");
  if (ours - mine > 0) out.push(`${ours - mine} ${mine ? "more " : ""}kill${ours - mine === 1 ? "" : "s"} for your team`);
  if (theirs - died > 0) out.push(`${theirs - died} kill${theirs - died === 1 ? "" : "s"} for them`);
  const names = { dragon: "dragon", baron: "Baron", herald: "Herald", voidgrubs: "grubs", atakhan: "Atakhan", turret: "tower", inhibitor: "inhibitor" };
  for (const e of evs.filter((x) => names[x.type])) out.push(`${names[e.type]} ${e.involvement === "enemy" ? "for them" : "for you"}`);
  return out.length ? out.slice(0, 4).join(", ") : "no fights: farm, plates or passive gold";
}

/** Gold actually earned (or XP or CS) over the game, from the League
 *  client's timeline: the team's lead ("team"), or mine over my lane opponent. */
function earnedGoldPlot(gl, view) {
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
  if (view !== "team" && len > LANE_ENDS) {
    const ends = h("span", { class: "eg-lane-end dim" }, "Laning ends");
    ends.style.left = (100 * LANE_ENDS / len) + "%";
    box.append(ends);
  }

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
  return { end, text: "End " + fmt(end) + " " + unit, nodes: [box, marks,
    h("div", { class: "axis num" }, h("span", {}, clock(rec(0))), h("span", {}, clock(rec(len / 3))), h("span", {}, clock(rec(len * 2 / 3))), h("span", {}, clock(rec(len)))),
    turned ? h("p", { class: "eg-turn" }, `The ${view === "team" ? "game" : "lane"} turned ${end > 0 ? "your way" : "against you"} for good at `, h("b", { class: "num" }, clock(rec(turned.t))), ".") : null,
    h("div", { class: "swing-options" }, swing(best, "Biggest gain"), swing(worst, "Biggest drop"))] };
}

/** The game as a picture, for any match: as on Home, with the swings that
 *  made the lead. Click the line, or a champion, to watch from there. */
function gameCard() {
  const d = state.details, gl = state.goldline, s = state.stats?.stats;
  const line = gameLine(d, gl, s);
  const { points, moments } = line, drawn = points.length > 1;
  if (!drawn && !moments.length) return null;
  const strip = drawGame(line, { covered: (x) => playable(x.at.rec_time), onPick: (x) => watchReview(x.at.rec_time, 5),
    onSeek: (t) => watchReview(line.rec(t)),
    more: ({ p }) => (p && p.gold !== undefined ? `\nvs ${gl.opponent}: ${signed(p.gold)} gold · ${signed(p.xp)} XP · ${signed(p.cs)} CS` : "") });
  const end = points.at(-1)?.v;
  const [turned, swings] = line.game ? earnedGoldPlot(gl, "team").nodes.slice(3) : [null, drawn ? swingControls(s.gold, line.length, strip.querySelector(".gs-plot")) : null];
  return h("section", { class: "card review-gold game-card" },
    h("h3", { title: line.game ? "Gold earned (kills, CS, plates, objectives, passive income), from the League client's timeline, a point a minute" : "The value of both teams' items. Purchases and sales change it." },
      !drawn ? "Your moments" : !moments.length ? "Gold lead" : "Gold lead and your moments",
      drawn ? h("span", { class: "r num " + sideClass(end) }, `End ${signedShort(end)} ${line.game ? "gold" : "in items"}`) : null),
    strip, turned, swings);
}

function highlights() {
  const clips = state.details.clips;
  const cards = clips.length
    ? h("div", { class: "cards" }, ...clips.map((c) => clipCard(c, {
        events: state.details.events,
        active: state.activeClip && state.activeClip.id === c.id,
        open: () => playClip(c),
        after: refreshAfterClipChange,
        sub: [clock(c.start), state.details.match.champion, audioPresets(state.details.match.audio_tracks).length ? clipAudioLabel(c, state.details.match.audio_tracks) : ""].filter(Boolean).join(" · "),
        champion: state.details.match.champion,
        tracks: state.details.match.audio_tracks,
        recording: !!state.details.match.recording_path,
      })))
    : h("div", { class: "empty", style: "padding:20px" }, video && !state.clipFile ? "No clips yet. Choose Make a clip or use the scissors beside a moment." : "No clips for this match.");
  return h("div", { class: "highlights" }, cards);
}

/** A clip card for Highlights, Clips and Favorites. */
function activateRow(e) {
  if (e.target !== e.currentTarget || !["Enter", " "].includes(e.key)) return;
  e.preventDefault();
  e.stopPropagation();
  e.currentTarget.click();
}

function clipCard(c, o) {
  const ev = clipEvent(c, o.events);
  const th = h("div", { class: "th" },
    ev ? h("span", { class: "ty" }, eventBadge(ev)) : null,
    starButton(c, o.onStar || o.after),
    // Most clips are cut automatically: only the ones you made are marked.
    c.auto ? null : h("span", { class: "own" }, "Saved by you"),
    audioPresets(c.audio_tracks).length ? h("span", { class: "sounds", title: `Carries ${trackSources(c.audio_tracks).length} sounds: change them with Sound` }, icon("sound"), String(trackSources(c.audio_tracks).length)) : null,
    h("span", { class: "len num" }, clock(c.end - c.start)));
  if (c.thumbnail_path) th.style.backgroundImage = `url("${fileUrl(c.thumbnail_path)}")`;
  else { th.classList.add("empty"); const ch = o.champion; if (ch) th.prepend(champIcon(ch, "ph")); }
  return h("div", { class: "cc" + (o.active ? " on" : ""), "data-clip": c.id, onclick: o.open, tabIndex: 0, onkeydown: activateRow, "aria-label": "Play " + (c.title || "clip") },
    th,
    h("div", { class: "m" + (o.face ? " faced" : "") }, o.face ? champIcon(o.champion, "") : null, h("div", {}, h("div", { class: "nm" }, c.title || "Clip"), h("div", { class: "d num" }, o.sub))),
    popMenu([
      h("button", { onclick: async () => {
        const name = await promptBox("Rename clip", c.title, "Rename");
        if (name) { try { await invoke("rename_clip", { id: c.id, title: name }); await o.after(); } catch (e) { fail(e); } }
      } }, "Rename …"),
      clipTracks(c, o.tracks, o.recording) ? h("button", { onclick: () => clipAudioDialog(c, clipTracks(c, o.tracks, o.recording), o.after) }, `Sound: ${clipAudioLabel(c, o.tracks) || "as recorded"} …`) : null,
      h("button", { onclick: () => clipWebDialog(c, o.after) }, c.web === 1 ? "On the website: always …" : c.web === -1 ? "On the website: never …" : "On the website …"),
      h("button", { onclick: () => invoke("show_in_folder", { path: c.path }).catch(fail) }, "Show file in Explorer"),
      h("hr"),
      h("button", { class: "danger", onclick: async () => {
        if (await confirmBox("Delete this clip?", `"${c.title || "Clip"}" and its file will be deleted. This cannot be undone.`, "Delete clip")) {
          try {
            if (!(await deleteEntry("delete_clip", { id: c.id }, "clip"))) return;
            if (state.activeClip?.id === c.id) { state.clipFile = false; state.activeClip = null; }
            state.gridDirty = true;
            state.clipCounts = await invoke("clip_counts");
            renderCounts();
            await o.after();
          } catch (e) { fail(e); }
        }
      } }, "Delete …"),
    ].filter(Boolean), { title: "Clip actions", wrapClass: "acts", menuClass: "clip-menu" }));
}

function momentTitle(e, available) {
  const game = e.game_time == null ? "" : "Game " + clock(e.game_time) + " · ";
  return (available ? "" : "Footage unavailable · ") + game + "Recording " + clock(e.rec_time) + " · " + e.detail;
}

// The side panel shares filters and multikill grouping with the scrubber.
function fightTarget(kills) {
  return kills.find((k) => playable(k.rec_time)) || kills[0];
}

function momentEntries(events) {
  const { groups, merged } = multikillGroups(events);
  const entries = events.filter((e) => !merged.has(e)).map((e) => ({ event: e, kills: [] }));
  for (const { multi, kills } of groups) entries.push({ event: multi, kills });
  return entries.sort((a, b) => (a.kills[0] || a.event).rec_time - (b.kills[0] || b.event).rec_time);
}

function momentFilters() {
  const events = state.details.events.filter((e) => !hiddenTypes.includes(e.type));
  return h("div", { class: "chips moment-filters", role: "group", "aria-label": "Show events" },
    ...FILTERS.map(([id, label]) => {
      const count = momentEntries(events.filter((e) => category(e) === id)).length;
      const on = state.filters.has(id);
      return h("button", { class: "chip" + (on ? " on" : ""), "data-event-filter": id, "aria-pressed": String(on),
        onclick: () => {
          if (state.filters.has(id)) state.filters.delete(id); else state.filters.add(id);
          saveFilters();
          for (const b of document.querySelectorAll("[data-event-filter]")) {
            const selected = state.filters.has(b.dataset.eventFilter);
            b.classList.toggle("on", selected);
            b.setAttribute("aria-pressed", String(selected));
          }
          renderTimeline();
          fillMoments($("side"));
        } }, label, h("span", { class: "n" }, String(count)));
    }));
}

function renderMoments(side) {
  const top = $("moment-list")?.scrollTop || 0;
  const wide = document.querySelector("#transport .wide-filters .moment-filters");
  if (wide) wide.replaceWith(momentFilters());
  side.replaceChildren(h("div", { class: "card side-moments" },
    h("div", { class: "moment-heading" },
      h("h3", {}, "Moments", h("span", { id: "moment-count", class: "num" })),
      h("span", { class: "clock-key", title: "Hover a moment to compare game and recording times" },
        "Recording time")),
    momentFilters(), h("div", { id: "moment-list" })));
  fillMoments(side);
  $("moment-list").scrollTop = top;
}

function fillMoments(side) {
  const list = $("moment-list");
  const entries = momentEntries(visibleEvents(state.details.events));
  list.scrollTop = 0;
  const open = side.openFights ||= new Set();
  side.momentRows = [];
  $("moment-count").textContent = String(entries.length);
  const row = ({ event, kills }, toggle) => {
    const target = kills.length ? fightTarget(kills) : event;
    const available = playable(target.rec_time);
    const first = kills[0] || event, last = kills.at(-1) || event;
    const time = clock(target.rec_time);
    const label = event.detail || CATEGORY_NAMES[category(event)];
    const desc = kills.length ? [label, ...kills.map((e) => momentTitle(e, playable(e.rec_time)))].join("\n") : momentTitle(event, available);
    const play = h("button", { class: "moment-seek", title: desc, disabled: !available,
      onclick: () => {
        seekToEvent(target);
        $("view-matches").scrollTo({ top: 0, behavior: "instant" });
      } },
      h("span", { class: "moment-time num" }, time),
      eventBadge(event), h("span", { class: "moment-copy" }, h("span", {}, label),
        !available && h("small", {}, "Footage unavailable")));
    const makeClip = video && !state.clipFile && h("button", { class: "ghost moment-cut", title: kills.length ? "Clip this fight" : "Clip this moment",
      "aria-label": "Make clip of " + label + " at " + time, onclick: () => selectAround(first, last, label) }, icon("scissors"));
    const item = h("div", { class: "moment-row" }, play, makeClip, toggle);
    if (available) side.momentRows.push({ item, start: target.rec_time, end: last.rec_time + 5 });
    return item;
  };
  const rows = entries.map((entry, i) => {
    if (!entry.kills.length) return row(entry);
    const key = entry.event.rec_time + "|" + entry.event.detail;
    const id = "fight-" + i;
    const toggle = h("button", { class: "ghost fight-toggle", "aria-label": "Individual kills for " + entry.event.detail,
      "aria-expanded": String(open.has(key)), "aria-controls": id, title: "Individual kills" }, icon("chevr"));
    const children = h("div", { id, class: "fight-kills", hidden: !open.has(key) });
    toggle.addEventListener("click", () => {
      children.hidden = !children.hidden;
      if (children.hidden) open.delete(key); else open.add(key);
      toggle.setAttribute("aria-expanded", String(!children.hidden));
      if (video) updateCurrentMoment(now());
    });
    const group = row(entry, toggle);
    for (const event of entry.kills) children.append(row({ event, kills: [] }));
    return h("div", { class: "fight" }, group, children);
  });
  list.replaceChildren(...(rows.length ? rows : [h("div", { class: "empty" },
    state.details.events.some((e) => !hiddenTypes.includes(e.type)) ? "No matching moments. Select another category." : "No events recorded for this game.")]));
  if (video) updateCurrentMoment(now());
}

function updateCurrentMoment(time) {
  const side = $("side");
  if (!side?.momentRows) return;
  let current;
  for (const row of side.momentRows) {
    if (row.start <= time && time <= row.end && (!current || row.start >= current.start) && !row.item.parentElement.hidden) current = row;
  }
  if (current === side.currentMoment) return;
  side.currentMoment?.item.classList.remove("current");
  current?.item.classList.add("current");
  side.currentMoment = current;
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

const parShown = () => !!state.par && !state.par.reason && state.par.lane.length > 0;
/** My lane lead against my champion's par, minute by minute (Summoner Select). */
function parCard() {
  if (!parShown()) return null;
  const p = state.par;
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
    <polyline points="${mine}" fill="none" style="stroke:var(--up)" stroke-width="2" vector-effect="non-scaling-stroke"/>
    ${p.points.map((q) => `<line x1="${X(q.minute)}" x2="${X(q.minute)}" y1="${Y(q.lead)}" y2="${Y(q.lead) + 0.01}" style="stroke:var(${q.win_pct >= 50 ? "--up" : "--down"})" stroke-width="8" stroke-linecap="round" vector-effect="non-scaling-stroke"/>`).join("")}</svg>`;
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
  const d = state.details;
  wantIcons(d.players.map((p) => p.champion));
  wantProfileIcons(d.players.map((p) => p.profile_icon || 0));
  wantRanks([...d.players.map((p) => p.rank_tier), ...d.players.filter((p) => p.mastery_level > 0).map((p) => "MASTERY" + Math.min(p.mastery_level, 10))]);
  if (!d.players.length) return h("div", { class: "card", id: "players-card" }, h("h3", {}, "Players"), h("div", { class: "empty" }, "No player information for this match."));
  const myTeam = (d.players.find((p) => p.is_me) || d.players[0]).team;
  const links = (state.links && state.links.players) || [];
  d.players.forEach((p, i) => { p.opgg = links[i] || null; });
  const ordered = [...d.players.filter((p) => p.team === myTeam), ...d.players.filter((p) => p.team !== myTeam)];
  const firstEnemy = ordered.findIndex((p) => p.team !== myTeam);
  const mins = (d.match.duration || 0) / 60;
  const anyIcon = d.players.some((p) => p.profile_icon > 0);
  const anyBuild = d.players.some((p) => p.build);
  const maxDmg = Math.max(1, ...d.players.map((p) => (p.build && p.build.damage) || 0));
  const scoreOf = (p) => (d.scores ? d.scores[d.players.indexOf(p)] : null);
  const anyScore = d.players.some((p) => scoreOf(p));
  const rows = ordered.map((p, i) => h("tr", { class: [i === firstEnemy && i > 0 ? "sep" : "", p.is_me ? "me-row" : ""].filter(Boolean).join(" ") },
    h("td", { class: p.is_me ? "me" : "" }, h("span", { class: "champ-cell" }, champLevel(p.champion, p.build && p.build.level), loadout(p.build, "sm"), p.champion || "?")),
    h("td", {}, h("span", { class: "player-cell" }, anyIcon ? profileIcon(p.profile_icon || 0) : null, p.opgg
      ? h("a", { href: "#", class: "opgg", title: "Open on op.gg", onclick: (e) => { e.preventDefault(); invoke("open_opgg", { url: p.opgg }).catch(fail); } }, p.name)
      : p.name)),
    h("td", {}, p.rank_tier ? rankCell(p.rank_tier, rankText(p)) : h("span", { class: "dim" }, "—")),
    h("td", {}, masteryCell(p.mastery_level || 0, p.mastery_points || 0)),
    h("td", { class: "numc" }, `${p.kills}/${p.deaths}/${p.assists}`),
    anyScore ? h("td", { class: "scorec" }, scoreChip(scoreOf(p))) : null,
    anyBuild ? h("td", { class: "numc dmgc" }, ((p.build && p.build.damage) || 0).toLocaleString(), h("span", { class: "dmg-bar" + (p.team === myTeam ? " us" : "") }, h("i", { style: `width:${Math.round(100 * ((p.build && p.build.damage) || 0) / maxDmg)}%` }))) : null,
    h("td", { class: "numc" }, String(p.cs), mins > 0 ? h("span", { class: "dim cspm" }, (p.cs / mins).toFixed(1)) : null),
    anyBuild ? h("td", {}, itemsRow(p.build)) : null));
  const team = (url, label) => url && h("button", { class: "ghost", onclick: () => invoke("open_opgg", { url }).catch(fail) }, label);
  return h("div", { class: "card", id: "players-card" },
    h("h3", {}, "Players", h("span", { class: "r", style: "display:flex;gap:4px" },
      team(state.links && state.links.allies, "Your team on op.gg"),
      team(state.links && state.links.enemies, "Enemy team on op.gg"))),
    h("div", { class: "table-scroll", tabIndex: 0, "aria-label": "Player statistics" }, h("table", { class: "players" },
      h("tr", {}, h("th", {}, "Champion"), h("th", {}, "Player"), h("th", {}, "Rank"), h("th", {}, "Mastery"), h("th", { style: "text-align:right" }, "K/D/A"), anyScore ? h("th", { title: "Riftclips score: 0 to 10 against the rest of the lobby" }, "Score") : null, anyBuild ? h("th", { style: "text-align:right" }, "Damage") : null, h("th", { style: "text-align:right" }, "CS", h("span", { class: "dim cspm" }, "/min")), anyBuild ? h("th", {}, "Items") : null),
      ...rows)));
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
    h("details", { class: "how" }, h("summary", {}, "How the score works"), h("p", { class: "dim note" }, "0 to 10. Each number is measured against the other nine players (in standard deviations), weighed for your role, averaged, and put around 5.5; winning adds a little, losing takes a little. The best on the winning side is the MVP, on the losing side the ACE.")));
}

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
const LANE_ENDS = 14 * 60;
const LANE_VIEWS = [["gold", "Gold"], ["xp", "XP"], ["cs", "CS"]];
let laneView = loadPref("laneView", "gold");
/** What followed from my lane, when there was a lead to follow. */
const laneLead = () => (state.details.lead?.series?.length > 1 ? state.details.lead : null);
/** The timeline's gold, XP and CS against my lane opponent. */
const laneGold = () => (state.goldline?.opponent && state.goldline.points.filter((p) => p.gold !== undefined && p.gold !== null).length > 1 ? state.goldline : null);
/** The enemy in my position, with the full end-of-game numbers for both of us. */
function laneOpponent() {
  const me = myPlayer();
  if (!me || !me.position || !(me.build?.stats_v >= 2)) return null;
  return state.details.players.find((p) => p.team !== me.team && p.position === me.position && p.build) || null;
}

function laneCard() {
  const l = laneLead(), gl = laneGold();
  if (!l && !gl) return null;
  const card = h("section", { class: "card review-gold earned", id: "lane-card" });
  const [title, tone, what] = (l && LEAD_VERDICTS[l.verdict]) || LEAD_VERDICTS.even;
  const gap = (v) => (v === null || v === undefined ? "—" : signed(v));
  const rec = (t) => Footage.recordingTime(state.details.events, t);
  const story = l && [
    l.peak >= 1200 && l.verdict !== "pressed" ? `peak ${gap(l.peak)} at ${clock(rec(l.peak_t))}` : null,
    l.low <= -1200 && l.verdict !== "stayed_behind" ? `low ${gap(l.low)} at ${clock(rec(l.low_t))}` : null,
    `${gap(l.at14)} when laning ended`,
  ].filter(Boolean).join(", ");
  const plot = gl && earnedGoldPlot(gl, laneView);
  const tabs = gl && h("div", { class: "seg eg-views" }, ...LANE_VIEWS.map(([k, label]) => h("button", { type: "button", class: k === laneView ? "active" : "", "aria-pressed": String(k === laneView),
    onclick: () => { laneView = k; savePref("laneView", k); hideTip(); card.replaceWith(laneCard()); } }, label)));

  // Where the lane stood at 10 and 15 minutes and at the end.
  const at = (min) => gl.points.find((p) => p.t >= min * 60);
  const stops = gl ? [["10 min", at(10)], ["15 min", at(15)], ["End", gl.points.at(-1)]].filter(([, p]) => p && p.gold !== undefined) : [];
  const cell = (v) => h("td", { class: "num " + sideClass(v) }, signed(v));
  const lead = stops.length ? h("div", {}, h("h4", {}, "Your lead at"), h("table", { class: "lane-stops" },
    h("tr", {}, h("th", {}), h("th", {}, "Gold"), h("th", {}, "XP"), h("th", {}, "CS")),
    ...stops.map(([label, p]) => h("tr", {}, h("th", {}, label), cell(p.gold), cell(p.xp), cell(p.cs))))) : null;
  const row = (label, value, cls, tip) => h("div", { class: "gn-row", title: tip || "" }, h("span", {}, label), h("b", { class: "num " + (cls || "") }, value));
  const rest = h("div", { hidden: !l }, h("h4", {}, "After laning"));
  if (l) rest.append(
    row("Change in your lead", gap(l.end - l.at14), sideClass(l.end - l.at14), "Your lead at the end minus your lead at 14 minutes"),
    row("Kill participation", l.kp_after === null || l.kp_after === undefined ? "—" : Math.round(l.kp_after * 100) + "%", "", "Your team's kills from 14 minutes on that you took part in"),
    row("Deaths while 1k+ ahead", String(l.deaths_ahead), l.deaths_ahead > 1 ? "down" : "", "Each one gives away a shutdown bounty and tempo"),
    row("Damage for your gold", l.used === null || l.used === undefined ? "—" : l.used.toFixed(2) + "×", l.used >= 1.1 ? "up" : l.used <= 0.85 ? "down" : "", "Your share of the team's damage divided by your share of its gold: above 1 means more damage than your gold would suggest"));
  const early = h("div", { hidden: true }, h("h4", {}, "While laning"));
  withDeathReport((report) => {
    const hb = report.habits || {};
    const rows = [
      hb.back != null && row("First trip back", clock(rec(hb.back)) + (hb.back_opp != null ? ` · ${(l || gl).opponent} ${clock(rec(hb.back_opp))}` : ""), "", "When you first went back to buy (recording time)"),
      hb.cs10 != null && row("Your CS at 10 min", String(hb.cs10)),
      hb.roam_minutes != null && row("Minutes roaming", String(hb.roam_minutes), "", "Minutes 3 to 14 spent away from your lane"),
      report.deaths && row("Deaths before 14 min", String(report.deaths.filter((x) => x.t < LANE_ENDS).length)),
    ].filter(Boolean);
    early.replaceChildren(early.firstChild, ...rows);
    early.hidden = !rows.length;
  });

  card.append(...[
    h("h3", {}, "Your lane", h("span", { class: "r" }, "Against " + (l || gl).opponent)),
    l ? h("div", { class: "ld-head" }, h("b", { class: "ld-verdict " + tone }, title), h("span", { class: "dim" }, `${what} ${story.charAt(0).toUpperCase() + story.slice(1)}.`)) : null,
    plot ? h("div", { class: "lane-views" }, tabs, h("span", { class: "num " + sideClass(plot.end) }, plot.text)) : null,
    ...(plot ? plot.nodes : []),
    h("div", { class: "lane-facts" }, lead, early, rest),
  ].filter(Boolean));
  return card;
}

/** How each death happened (from the game's timeline), loaded on demand.
 *  Until the timeline is read, says where reading it stands, and refreshes
 *  itself when the background reader reports progress. */
const deathReports = new Map(); // match id -> report (only once there is one)
const DETAILS_TEXT = {
  reading: ["Reading this game from the League client …", true],
  waiting: ["Waiting for the League client to list this game. It usually takes a minute or two after the game ends; Riftclips keeps checking.", true],
  client_closed: ["Open the League client and Riftclips will read this game's timeline by itself.", false],
  unavailable: ["Not available for this game: the League client doesn't keep a timeline for it (Practice Tool, custom games, or older than its recent history).", false],
};
let reportWaiting = null; // { id, all, load() } while cards on the open page wait for a report

/** Calls `onReport` with this match's death report, now or once it has been
 *  read; until then `onPending` with where reading it stands. */
function withDeathReport(onReport, onPending = () => {}) {
  const id = state.details.match.id;
  if (deathReports.has(id)) return onReport(deathReports.get(id));
  let waited = false;
  const pending = (info) => { waited = true; onPending(info); };
  const load = () => invoke("match_deaths", { matchId: id }).then((info) => {
    if (state.details?.match.id !== id) return;
    if (!info || !info.report) return pending(info || { state: "waiting" });
    const known = deathReports.has(id);
    deathReports.set(id, info.report);
    reportWaiting = null;
    onReport(info.report);
    // The timeline just arrived: lane, gold, score and build come with it.
    if (!known && (waited || !state.goldline)) return refreshDetails();
  }).catch(() => pending({ state: "waiting" }));
  if (reportWaiting?.id === id) reportWaiting.all.push(load);
  else reportWaiting = { id, all: [load], load() { for (const f of [...this.all]) f(); } };
  load();
}

/** Where reading this game from the League client stands. */
function detailsPending(info) {
  const [text, working] = DETAILS_TEXT[info.state] || DETAILS_TEXT.waiting;
  return h("div", { class: "details-wait" },
    working ? h("span", { class: "spinner", "aria-hidden": "true" }) : null,
    h("p", { class: "dim note" }, text, info.error ? h("span", {}, ` (${info.error})`) : null),
    info.state !== "unavailable" && info.state !== "reading"
      ? h("button", { class: "ghost", type: "button", onclick: (e) => { e.currentTarget.disabled = true; invoke("fetch_details").catch(() => {}); } }, "Check now")
      : null);
}

function deathsReview() {
  const d = state.details;
  if (!window.RiftInsights) return null;
  const toRec = (t) => Footage.recordingTime(d.events, t);
  const holder = h("div", { id: "deaths-card" }, h("div", { class: "card" }, h("h3", {}, "Deaths"), h("p", { class: "dim" }, "Looking at your deaths …")));
  withDeathReport((report) => holder.replaceChildren(RiftInsights.deathsCard(report, {
    habits: !(laneLead() || laneGold()), // in Laning when there was a lane
    timeOf: toRec,
    available: (death) => !!video && Footage.available(d, toRec(death.t)),
    onWatch: (death) => watchReview(toRec(death.t), reviewPatterns.find(p => p.matches(death))?.lead || 8),
  })), (info) => holder.replaceChildren(RiftInsights.deathsCard(null, { pending: detailsPending(info) })));
  return holder;
}

/** Fights won after laning, and whether anything came of them. */
function fightsReview() {
  const d = state.details;
  if (!window.RiftInsights) return null;
  const toRec = (t) => Footage.recordingTime(d.events, t);
  const holder = h("div", { hidden: true });
  withDeathReport((report) => {
    const card = RiftInsights.fightsCard(report, { timeOf: toRec, available: (f) => !!video && Footage.available(d, toRec(f.t)), onWatch: (f) => watchReview(toRec(f.t), 8) });
    holder.replaceChildren(...[card].filter(Boolean));
    holder.hidden = !card;
  });
  return holder;
}
// The background reader reports progress: look again if this page is waiting.
if (tauri.event) tauri.event.listen("details-changed", (e) => {
  if (!e?.payload?.busy) refreshRows().catch(() => {});
  if (reportWaiting && reportWaiting.id === state.details?.match.id) reportWaiting.load();
}).catch(() => {});

/** The game's end-of-game numbers for me, against my lane opponent: damage
 *  by kind and to objectives, what I survived, vision, economy. */
function gameNumbersCard() {
  const d = state.details, opp = laneOpponent();
  if (!opp) return null;
  const b = myPlayer().build, o = opp.build;
  const mins = Math.max(1, (d.match.duration || 0) / 60);
  const n = (v) => (v || 0).toLocaleString("en-US");
  const row = (label, mine, theirs, better = "high", fmt = n) => {
    const cmp = theirs === undefined || theirs === null || mine === theirs ? "" : (mine > theirs) === (better === "high") ? "up" : "down";
    return h("div", { class: "gn-row" }, h("span", {}, label), h("b", { class: "num " + cmp }, fmt(mine)), o ? h("span", { class: "num dim" }, fmt(theirs)) : null);
  };
  const group = (title, ...rows) => h("div", { class: "gn-group" }, h("h4", {}, title), ...rows);
  return h("section", { class: "card game-numbers" },
    h("h3", {}, "You against " + opp.champion, h("span", { class: "r" }, "Whole game")),
    h("div", { class: "gn-grid" },
      group("Damage",
        row("To champions", b.damage, o?.damage),
        row("Per minute", Math.round(b.damage / mins), o ? Math.round(o.damage / mins) : null),
        row("To objectives", b.objectives, o?.objectives),
        row("To towers", b.towers, o?.towers)),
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
        row("Taken from their jungle", b.enemy_jungle_cs, o?.enemy_jungle_cs))));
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

/** My final items by name, and what I bought on each trip to the shop. */
function itemsCard() {
  const b = myPlayer()?.build, bp = state.buildPath;
  const last = (b?.items || []).map((id, i) => [id, i]).filter(([id]) => id);
  if (!last.length && !bp?.items.length) return null;
  const rec = (t) => Footage.recordingTime(state.details.events, t);
  // Purchases less than 45 s apart are one trip to the shop.
  const trips = [];
  for (const x of bp?.items || []) {
    const t = trips[trips.length - 1];
    if (t && x.t - t.end <= 45) { t.items.push(x.item); t.end = x.t; } else trips.push({ t: x.t, end: x.t, items: [x.item] });
  }
  return h("section", { class: "card", id: "build-card" },
    h("h3", {}, "Items", b?.gold ? h("span", { class: "r num" }, `${b.gold.toLocaleString()} gold earned`) : null),
    last.length ? h("div", { class: "named-items" }, ...last.map(([id, i]) => h("div", {}, gi("item", id, i === 6 ? "trinket" : ""), giText("item", id)))) : null,
    trips.length ? h("h4", { title: bp.source === "timeline" ? "From the game's timeline" : "Logged during the game" }, "In the order you bought them") : null,
    trips.length ? h("div", { class: "bp-trips" }, ...trips.map((tr, i) => h("div", { class: "bp-trip" },
      h("span", { class: "num dim", title: "Recording time" }, i === 0 && tr.t < 60 ? "Start" : clock(rec(tr.t))),
      h("div", { class: "bp-items" }, ...tr.items.map((id) => gi("item", id)))))) : null);
}

/** A column per skill point: which ability got it, and when. */
function skillsCard() {
  const pts = (state.buildPath?.skills || []).slice(0, 18);
  if (!pts.length) return null;
  const rec = (t) => Footage.recordingTime(state.details.events, t);
  const keys = ["Q", "W", "E", "R"];
  const maxAt = [1, 2, 3].map((slot) => {
    let n = 0;
    for (const [i, s] of pts.entries()) if (s.slot === slot && ++n === 5) return [slot, i];
    return [slot, Infinity];
  }).sort((a, b) => a[1] - b[1]);
  const order = maxAt.filter(([, i]) => Number.isFinite(i)).map(([slot]) => keys[slot - 1]);
  return h("section", { class: "card" },
    h("h3", {}, "Skill order", order.length ? h("span", { class: "r" }, "Maxed " + order.join(", then ")) : null),
    h("div", { class: "bp-skills", style: `--n:${pts.length}` },
      ...keys.flatMap((k, r) => [h("b", { class: "bp-key" }, k),
        ...pts.map((s, c) => h("span", { class: "bp-cell" + (s.slot === r + 1 ? " on" : ""), title: s.slot === r + 1 ? `${k} at level ${c + 1} · ${clock(rec(s.t))}` : "" }, s.slot === r + 1 ? String(c + 1) : ""))])));
}

let compareStat = loadPref("compareStat", "gold");

/** Your team against the enemy for kills, gold, damage, damage taken, wards
 *  and CS; pick one to see all ten players for it. */
function teamTotals(redraw) {
  const d = state.details;
  const players = d.players;
  const me = players.find((p) => p.is_me);
  const sides = [...new Set(players.map((p) => p.team))];
  if (me) sides.sort((x, y) => (y === me.team) - (x === me.team));
  const hasBuild = players.some((p) => p.build);
  const hasFull = players.some((p) => p.build && p.build.stats_v >= 2);
  const b = (p) => p.build || {};
  const STATS = [
    ["kills", "Kills", (p) => p.kills || 0],
    ["gold", "Gold earned", (p) => b(p).gold || 0, true],
    ["damage", "Damage to champions", (p) => b(p).damage || 0, true],
    ["taken", "Damage taken", (p) => b(p).taken || 0, true],
    ["wards", "Wards placed", (p) => b(p).wards || 0, true],
    ["cs", "CS", (p) => p.cs || 0],
    // From records read with the fuller end-of-game numbers.
    ["objectives", "Damage to objectives", (p) => b(p).objectives || 0, "full"],
    ["mitigated", "Damage blocked", (p) => b(p).mitigated || 0, "full"],
    ["healing", "Healing and shields", (p) => (b(p).healing || 0) + (b(p).shielding || 0), "full"],
    ["cc", "Crowd control (s)", (p) => b(p).cc || 0, "full"],
    ["vision", "Vision score", (p) => b(p).vision || 0, true],
    ["wkilled", "Wards killed", (p) => b(p).wards_killed || 0, "full"],
  ].filter((x) => !x[3] || (x[3] === "full" ? hasFull : hasBuild));
  const pick = STATS.find((x) => x[0] === compareStat) || STATS[0];
  const splits = STATS.map(([key, name, f]) => {
    const [x, y] = sides.map((t) => players.filter((p) => p.team === t).reduce((n, p) => n + f(p), 0));
    const share = x + y ? (100 * x) / (x + y) : 50;
    return h("button", { class: "split" + (key === pick[0] ? " on" : ""), "aria-pressed": String(key === pick[0]),
      onclick: () => { compareStat = key; savePref("compareStat", key); redraw(); } },
      h("span", { class: "split-h" }, h("b", { class: "num us" }, x.toLocaleString()), h("span", {}, name), h("b", { class: "num them" }, y.toLocaleString())),
      h("span", { class: "split-bar" }, h("i", { class: "us", style: `width:${share}%` }), h("i", { class: "them", style: `width:${100 - share}%` })));
  });
  const f = pick[2];
  const peak = Math.max(1, ...players.map(f));
  const list = sides.flatMap((t) => players.filter((p) => p.team === t)).map((p) => h("div", { class: "pbar" + (p.is_me ? " me" : "") },
    champIcon(p.champion),
    h("span", { class: "pbar-n" }, (p.riot_id || p.name || p.champion || "").split("#")[0]),
    h("span", { class: "pbar-bar " + (me && p.team === me.team ? "us" : "them") }, h("i", { style: `width:${Math.round(100 * f(p) / peak)}%` })),
    h("b", { class: "num" }, f(p).toLocaleString())));
  return [
    h("div", { class: "compare" }, h("div", { class: "splits" }, ...splits), h("div", { class: "pbars" }, h("div", { class: "pbars-h dim" }, pick[1]), ...list)),
    hasBuild ? null : h("p", { class: "dim note" }, "Gold, damage and wards appear once Riftclips has read this game from the League client's match history (it does so by itself while the client is open)."),
  ];
}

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
 *  dragging turns it, Ctrl and the wheel (or + and −) zoom, a double-click
 *  resets. The wheel alone zooms only in the bigger view, so the page still
 *  scrolls with the pointer over the chart. Nothing is drawn while the chart
 *  is out of sight. */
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
  const box = h("div", { class: "s3", tabIndex: 0, role: "group", "aria-label": "3D chart of each player's gold (up) against damage dealt and taken, with the lobby's fitted plane. Drag or use the arrow keys to turn it, plus and minus to zoom, 0 to reset." }, svg, dotsLayer);
  // A bigger view: the chart over the whole window until closed.
  const expandBtn = h("button", { type: "button", class: "ghost s3-expand", title: "Bigger view (Esc closes it)" }, "Expand");
  const backdrop = h("div", { class: "s3-backdrop", hidden: true });
  // Moved to the top of the page while open: some themes' cards would keep
  // it inside themselves. An empty box holds its place.
  const place = h("div", { class: "s3-place", hidden: true });
  const isFull = () => box.classList.contains("s3-full");
  const setFull = (on) => {
    if (on === isFull()) return;
    box.classList.toggle("s3-full", on);
    backdrop.hidden = !on;
    expandBtn.textContent = on ? "Close" : "Expand";
    hideTip();
    place.hidden = !on;
    if (on) {
      box.before(place);
      document.body.append(backdrop, box);
      gone.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["hidden"] });
      box.focus();
    } else {
      gone.disconnect();
      if (place.isConnected) place.replaceWith(box); else box.remove(); // the page behind it was redrawn or left
      backdrop.remove();
      if (box.isConnected) expandBtn.focus();
    }
    draw();
  };
  // Closed along with the page it belongs to.
  const gone = new MutationObserver(() => { if (!place.isConnected || !place.getClientRects().length) setFull(false); });
  expandBtn.addEventListener("pointerdown", (e) => e.stopPropagation());
  expandBtn.addEventListener("click", (e) => { e.stopPropagation(); setFull(!isFull()); });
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
  let drift = !matchMedia("(prefers-reduced-motion: reduce)").matches, visible = false, ticking = false, dragging = null;
  const clampPitch = () => { view.pitch = Math.max(-0.2, Math.min(1.45, view.pitch)); };
  const tick = () => {
    if (!drift || !visible || !box.isConnected) { ticking = false; return; }
    view.yaw += 0.0025;
    draw();
    requestAnimationFrame(tick);
  };
  const run = () => { if (!ticking) { ticking = true; requestAnimationFrame(tick); } };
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
  const zoom = (by) => { stopDrift(); view.zoom = Math.max(0.6, Math.min(2.2, view.zoom * by)); draw(); };
  const reset = () => { stopDrift(); Object.assign(view, START); draw(); };
  box.addEventListener("wheel", (e) => {
    if (!e.ctrlKey && !isFull()) return; // the page scrolls
    e.preventDefault();
    zoom(e.deltaY < 0 ? 1.08 : 1 / 1.08);
  }, { passive: false });
  box.addEventListener("dblclick", reset);
  box.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && isFull()) { e.preventDefault(); e.stopPropagation(); setFull(false); return; }
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    if (e.key === "+" || e.key === "=" || e.key === "-" || e.key === "0") {
      e.preventDefault(); e.stopPropagation();
      if (e.key === "0") reset(); else zoom(e.key === "-" ? 1 / 1.15 : 1.15);
      return;
    }
    const turn = { ArrowLeft: [-0.12, 0], ArrowRight: [0.12, 0], ArrowUp: [0, -0.1], ArrowDown: [0, 0.1] }[e.key];
    if (!turn) return;
    e.preventDefault(); stopDrift();
    view.yaw += turn[0]; view.pitch += turn[1]; clampPitch(); draw();
  });
  new ResizeObserver(() => draw()).observe(box); // also draws it the first time
  new IntersectionObserver((seen) => { visible = seen[seen.length - 1].isIntersecting; if (visible) run(); }).observe(box);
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

let teamView = loadPref("teamView", "totals");

/** Both teams' numbers: totals, lane against lane, or every number for all ten. */
function teamStatsCard() {
  const players = state.details.players;
  if (new Set(players.map((p) => p.team)).size !== 2) return null;
  const pairs = lanePairs();
  const views = [["totals", "Totals"], pairs.length && ["lanes", "Lanes"], players.some((p) => p.build) && ["table", "All numbers"]].filter(Boolean);
  const view = views.some(([k]) => k === teamView) ? teamView : "totals";
  const card = h("section", { class: "card", id: "scoreboard-card" });
  const redraw = () => card.replaceWith(teamStatsCard());
  const seg = h("div", { class: "seg" }, ...views.map(([k, label]) =>
    h("button", { type: "button", class: k === view ? "active" : "", "aria-pressed": String(k === view),
      onclick: () => { hideTip(); teamView = k; savePref("teamView", k); redraw(); $("scoreboard-card").querySelector(".seg .active").focus({ preventScroll: true }); } }, label)));
  const body = { totals: () => teamTotals(redraw), lanes: () => laneRows(pairs), table: scoreTable }[view]();
  card.append(...[h("h3", {}, "Team against team", h("span", { class: "r sb-head" }, teamLegend(), seg)), ...body].filter(Boolean));
  return card;
}

const teamLegend = () => h("span", { class: "legend" }, h("i", { class: "us" }), "Your team", h("i", { class: "them" }), "Enemy team");

/** What the lobby's charts share: the sides (mine first), who is on mine, names and tips. */
function lobby() {
  const players = state.details.players;
  const me = players.find((p) => p.is_me);
  const sides = [...new Set(players.map((p) => p.team))];
  if (me) sides.sort((x, y) => (y === me.team) - (x === me.team));
  wantIcons(players.map((p) => p.champion));
  return {
    players, sides,
    us: (p) => p.team === sides[0],
    b: (p) => p.build || {},
    full: players.some((p) => p.build && p.build.stats_v >= 2),
    who: (p) => `${p.champion}${p.is_me ? " (you)" : ""}`,
    tipOn: (el, text) => {
      el.addEventListener("mouseenter", () => { const r = el.getBoundingClientRect(); showTip(text, r.left + r.width / 2, r.top); });
      el.addEventListener("mouseleave", hideTip);
      return el;
    },
  };
}

/** Who did the damage, of which kind, and their share of the team's. */
function damageCard() {
  const { players, sides, us, b, full, who, tipOn } = lobby();
  if (sides.length !== 2 || !players.some((p) => b(p).damage)) return null;
  const peak = Math.max(1, ...players.map((p) => b(p).damage || 0));
  const KINDS = [["phys", "Physical", "physical"], ["magic", "Magic", "magic"], ["true", "True", "true_damage"]];
  const rows = sides.flatMap((t) => {
    const team = players.filter((p) => p.team === t).sort((x, y) => (b(y).damage || 0) - (b(x).damage || 0));
    const total = team.reduce((n, p) => n + (b(p).damage || 0), 0);
    return [
      h("div", { class: "dk-team" }, h("span", {}, us(team[0]) ? "Your team" : "Enemy team"), h("b", { class: "num" }, shortNum(total))),
      ...team.map((p) => {
        const v = b(p).damage || 0, share = total ? Math.round((100 * v) / total) : 0;
        const parts = full
          ? KINDS.map(([cls, name, key]) => [cls, b(p)[key] || 0, `${name} ${(b(p)[key] || 0).toLocaleString()} (${Math.round((100 * (b(p)[key] || 0)) / Math.max(1, v))}%)`])
          : [[us(p) ? "us" : "them", v, `${v.toLocaleString()} damage`]];
        return h("div", { class: "dk-row" + (p.is_me ? " me" : "") },
          h("span", { class: "dk-who " + (us(p) ? "us" : "them") }, champIcon(p.champion), h("span", {}, p.champion)),
          h("span", { class: "dk-bar" }, ...parts.map(([cls, x, text]) => x ? tipOn(h("i", { class: cls, style: `width:${(100 * x) / peak}%` }), `${who(p)}\n${text}`) : null)),
          h("b", { class: "num" }, shortNum(v)), h("span", { class: "num dim" }, share + "%"));
      }),
    ];
  });
  return h("section", { class: "card" },
    h("h3", {}, "Damage to champions", full ? h("span", { class: "r dk-legend" }, ...KINDS.flatMap(([cls, name]) => [h("i", { class: cls }), name])) : null),
    ...rows);
}

let scatterView = loadPref("scatterView", "taken");

/** Damage against what it cost: damage taken, or gold. */
function damageCostCard() {
  const { players, sides, us, b, full, who, tipOn } = lobby();
  if (sides.length !== 2 || !players.some((p) => p.build)) return null;
  const card = h("section", { class: "card", id: "cost-card" });
  const redraw = () => { hideTip(); card.replaceWith(damageCostCard()); };
  const dealt = (p) => b(p).damage || 0;
  const taken = (p) => (b(p).taken || 0) + (b(p).mitigated || 0);
  const takenName = full ? "Damage taken + blocked" : "Damage taken";
  const SCATTERS = {
    taken: { tab: "Taken", x: taken, xName: takenName, y: dealt, yName: "Damage to champions",
      note: "Up and left: dealt a lot, took little. Right: soaked up the fight." },
    gold: { tab: "Gold", x: (p) => b(p).gold || 0, xName: "Gold earned", y: dealt, yName: "Damage to champions", perGold: true,
      note: "The dashed line is the lobby's damage per gold: above it got more out of their gold." },
    both: { tab: "Dealt + taken", x: (p) => b(p).gold || 0, xName: "Gold earned", y: (p) => dealt(p) + taken(p), yName: `Damage dealt + ${full ? "taken + blocked" : "taken"}`, perGold: true,
      note: "Everything put into fights, dealt or soaked up, for the gold. Above the dashed line (the lobby's average) did more with it." },
    d3: { tab: "3D", x: (p) => b(p).gold || 0, xName: "Gold earned", y: dealt, yName: "Damage to champions", three: true,
      note: "Experimental. The plane is the gold that this lobby's damage dealt and taken usually go with: below it did more fighting for their gold, above it less. Drag to turn, Ctrl and scroll to zoom, double-click to reset." },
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
  card.append(
    h("h3", {}, "Damage for what it cost", h("span", { class: "r" }, scTabs)),
    sc.three
      ? scatter3d(pts.map((q) => ({ p: q.p, us: us(q.p), gold: b(q.p).gold || 0, dealt: dealt(q.p), taken: taken(q.p) })), { takenName, axis, ticks, tipOn, who })
      : h("div", { class: "sc" }, h("span", { class: "sc-y dim" }, sc.yName), plot, h("span", { class: "sc-x dim" }, sc.xName)),
    h("p", { class: "dim note" }, sc.note));
  return card;
}

/** Each position's two players, mine first: [name, ours, theirs]. */
function lanePairs() {
  const { players, us } = lobby();
  const pos = (p) => (p.position || "").toUpperCase();
  return [["TOP", "Top"], ["JUNGLE", "Jungle"], ["MIDDLE", "Mid"], ["BOTTOM", "Bot"], ["UTILITY", "Support"]]
    .map(([k, name]) => [name, players.find((p) => us(p) && pos(p) === k), players.find((p) => !us(p) && pos(p) === k)]).filter(([, a, c]) => a && c);
}

/** Lane against lane; each bar points to whoever was ahead. */
function laneRows(pairs) {
  const { b, tipOn } = lobby();
  const mins = Math.max(1, (state.details.match.duration || 0) / 60);
  const LANE_STATS = [["Damage", (p) => b(p).damage || 0, shortNum], ["Gold", (p) => b(p).gold || 0, shortNum], ["CS", (p) => p.cs || 0, String], ["Vision", (p) => b(p).vision || 0, String]];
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
  return [head, ...rows];
}

/** My rune page and summoner spells, by name. */
function runesCard() {
  const b = myPlayer()?.build;
  if (!b) return null;
  const perks = b.perks || [];
  const rune = (id, cls) => h("div", { class: "rune-row " + (cls || "") }, gi("rune", id), giText("rune", id));
  return h("section", { class: "card" },
    h("h3", {}, "Runes and spells"),
    h("div", { class: "build-grid" },
      h("div", { class: "rune-col" }, h("div", { class: "rune-tree" }, gi("rune", b.primary), giText("rune", b.primary)), rune(perks[0], "key"), rune(perks[1]), rune(perks[2]), rune(perks[3])),
      h("div", { class: "rune-col" }, h("div", { class: "rune-tree" }, gi("rune", b.secondary), giText("rune", b.secondary)), rune(perks[4]), rune(perks[5]),
        h("div", { class: "rune-tree spells-h" }, "Summoner spells"), ...(b.spells || []).map((id) => h("div", { class: "rune-row" }, gi("spell", id), giText("spell", id))))));
}

async function refreshAfterClipChange() {
  await refreshDetails();
  state.gridDirty = true;
  await loadLibrary();
}

async function deleteRecording() {
  const m = state.details.match;
  if (!(await confirmBox("Delete the full recording?", "The match, its moments and its clips stay. You will no longer be able to cut new clips from it.", "Delete recording"))) return;
  try {
    if (video) { video.pause(); video.removeAttribute("src"); video.load(); }
    if (!(await deleteEntry("delete_recording", { matchId: m.id }, "recording"))) { await selectMatch(m.id); return; }
    await selectMatch(m.id);
    state.matches = await invoke("list_matches");
    renderMatchList();
  } catch (e) { fail(e); if (state.selectedId === m.id) await selectMatch(m.id).catch(fail); }
}

async function deleteMatch() {
  const m = state.details.match;
  if (!(await confirmBox("Delete this match?", "Its recording and moments will be deleted. Clips you already have are kept in the Clips tab.", "Delete match"))) return;
  try {
    if (video) { video.pause(); video.removeAttribute("src"); video.load(); }
    if (!(await deleteEntry("delete_match", { matchId: m.id }, "match"))) return;
    state.selectedId = null;
    state.details = null;
    state.gridDirty = true;
    showTab("history");
  } catch (e) { fail(e); if (state.selectedId === m.id) await selectMatch(m.id).catch(fail); }
}

// ================================================================ keyboard

document.addEventListener("keydown", (e) => {
  if ($("quick-find").open || e.defaultPrevented || e.isComposing) return;
  if ($("modal").hidden && e.ctrlKey && !e.altKey && !e.shiftKey) {
    if (e.key.toLowerCase() === "k") { e.preventDefault(); Nav.open(); return; }
    if (e.key === "\\" && view === "normal") { e.preventDefault(); if (!e.repeat) Nav.toggle(); return; }
  }
  if (e.altKey && e.key === "ArrowLeft" && $("modal").hidden && ["matches", "settings"].includes(state.tab)) {
    e.preventDefault();
    if (state.tab === "settings") closeSettings(); else showTab(state.matchFrom || "history");
    return;
  }
  if (e.key === "Escape" && !$("modal").hidden) { if (!modalLocked) closeModal(); return; }
  if (e.key === "Escape" && state.tab === "settings") { closeSettings(); return; }
  if (e.key === "Escape" && view !== "normal") { setView("normal"); return; }
  if (state.tab === "clips" && $("modal").hidden && e.ctrlKey && e.key.toLowerCase() === "f") {
    e.preventDefault(); $("clip-search").focus(); $("clip-search").select(); return;
  }
  // A button reached with Tab keeps its own Space/Enter; one just clicked
  // with the mouse (no focus ring) leaves the player's keys working.
  const focusedButton = e.target.closest?.("button, [role=button]");
  if (state.tab !== "matches" || state.matchMode !== "watch" || !video || !$("modal").hidden || (focusedButton && focusedButton.matches(":focus-visible"))) return;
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

const hist = { queue: loadPref("histQueue", "all"), champ: "", acct: "", shown: 0, players: new Map() };
const HIST_BATCH = 30;
/** One name per queue (see insights.js), as given when that isn't loaded. */
function stdQueue(q) { return typeof RiftInsights !== "undefined" && RiftInsights.queueName ? RiftInsights.queueName(q) : q; }
const queueKey = (m) => (m.queue ? stdQueue(m.queue) : m.game_mode === "ARAM" ? "ARAM" : m.game_mode === "OUTPLAYED" ? "Imported" : "Other");
/** "ranked" picks every ranked queue at once. */
const inHistQueue = (m) => hist.queue === "all" || (hist.queue === "ranked" ? /ranked/i.test(queueKey(m)) : queueKey(m) === hist.queue);

function histMatches() {
  return state.matches.filter((m) =>
    inHistQueue(m) &&
    (!hist.champ || m.champion === hist.champ) &&
    (!hist.acct || accountKey(m) === hist.acct));
}

/** The filters above the list: queues by how often they were played, champions by name. */
function renderHistoryFilters() {
  const count = (key) => state.matches.reduce((n, m) => (n.set(key(m), (n.get(key(m)) || 0) + 1), n), new Map());
  const queues = [...count(queueKey)].sort((x, y) => y[1] - x[1]);
  const ranked = queues.reduce((n, [q, c]) => n + (/ranked/i.test(q) ? c : 0), 0);
  if (hist.queue === "ranked" ? !ranked : hist.queue !== "all" && !queues.some(([q]) => q === hist.queue)) hist.queue = "all";
  $("hist-queue").replaceChildren(...[["all", "All queues"], ...(ranked ? [["ranked", `Ranked (${ranked})`]] : []), ...queues.map(([q, n]) => [q, `${q} (${n})`])]
    .map(([v, label]) => h("option", { value: v, selected: v === hist.queue }, label)));
  const champs = [...count((m) => m.champion || "")].filter(([c]) => c).sort((x, y) => x[0].localeCompare(y[0]));
  $("hist-champ").replaceChildren(h("option", { value: "" }, "All champions"),
    ...champs.map(([c, n]) => h("option", { value: c, selected: c === hist.champ }, `${c} (${n})`)));
  const accts = [...count(accountKey)].filter(([k]) => k);
  $("hist-acct").hidden = accts.length < 2;
  $("hist-acct").replaceChildren(h("option", { value: "" }, "All accounts"),
    ...accts.map(([k, n]) => h("option", { value: k, selected: k === hist.acct }, `${state.matches.find((m) => accountKey(m) === k).account.split("#")[0]} (${n})`)));
}
$("hist-queue").addEventListener("change", (e) => { hist.queue = e.target.value; savePref("histQueue", hist.queue); renderHistory(); });
$("hist-champ").addEventListener("change", (e) => { hist.champ = e.target.value; renderHistory(); });
// Go to a day: show the list down to it and bring its first match into view.
$("hist-date").addEventListener("change", (e) => {
  const v = e.target.value;
  if (!v) return;
  const end = new Date(v + "T23:59:59").getTime() / 1000;
  const list = histMatches();
  const i = list.findIndex((m) => m.started_at <= end);
  if (i < 0) { toast("No matches on or before that day."); return; }
  renderHistory(i);
  const row = document.querySelector(`#hist-list [data-match="${list[i].id}"]`);
  if (row) { row.scrollIntoView({ block: "center" }); row.classList.add("flash"); setTimeout(() => row.classList.remove("flash"), 1500); }
});

$("hist-acct").addEventListener("change", (e) => { hist.acct = e.target.value; renderHistory(); });

/** Win/loss, KDA and the most played champions of the last 20 matches shown. */
function historySummary(list) {
  const recent = list.filter((m) => !isPractice(m)).slice(0, 20);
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
        h("div", { class: "hs-s num" }, pct === null ? "Results unavailable" : decided < n ? `${decided} of ${n} results known` : "win rate"))),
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

function renderHistory(startAt = 0, restoreThrough = 0) {
  renderHistoryFilters();
  const list = histMatches();
  $("history-total").textContent = list.length.toLocaleString() + (list.length === state.matches.length
    ? " total" : " of " + state.matches.length.toLocaleString());
  $("hist-summary").replaceChildren(...[historySummary(list)].filter(Boolean));
  const box = $("hist-list");
  if (startAt >= list.length) startAt = restoreThrough = 0;
  hist.start = hist.shown = startAt;
  if (!list.length) {
    box.replaceChildren(h("div", { class: "empty" }, state.matches.length ? "No matches with these filters." : "No matches yet. Play a game and it shows up here."));
    return;
  }
  const more = h("button", { class: "more-clips", onclick: () => addBatch() });
  // Wins and losses per day over the whole filtered list, for the day headers.
  const dayOf = (m) => new Date(m.started_at * 1000).toDateString();
  const days = new Map();
  for (const m of list) { const e = days.get(dayOf(m)) || { w: 0, l: 0 }; e.w += m.result === "win"; e.l += m.result === "loss"; days.set(dayOf(m), e); }
  let lastDay = null;
  const addBatch = () => {
    const next = list.slice(hist.shown, Math.max(restoreThrough, hist.shown + HIST_BATCH));
    hist.shown += next.length;
    const rows = next.map((m) => historyRow(m));
    const els = [];
    next.forEach((m, i) => {
      if (dayOf(m) !== lastDay) {
        lastDay = dayOf(m);
        const e = days.get(lastDay);
        els.push(h("h3", { class: "hist-day" }, h("span", {}, dayLabel(m.started_at)), h("span", { class: "num" }, h("span", { class: "up" }, `${e.w}W`), " ", h("span", { class: "down" }, `${e.l}L`))));
      }
      els.push(rows[i]);
    });
    more.before(...els);
    more.hidden = hist.shown >= list.length;
    more.textContent = `Show more (${(list.length - hist.shown).toLocaleString()} left)`;
    fillPlayers(next, rows);
  };
  box.replaceChildren(more);
  if (startAt) more.before(h("button", { class: "ghost", onclick: () => renderHistory(Math.max(0, startAt - HIST_BATCH)) }, "Show newer games"));
  addBatch();
}

/** Whether a row has all it will get: until Riftclips has read the game's
 *  record, its players have no score, items or damage, and are asked for again. */
const rowComplete = (id) => !!hist.players.get(id)?.some((p) => p.build);

/** A game's record was just read: add its score and items to the rows on
 *  screen that were drawn without them, where they are. */
async function refreshRows() {
  const waiting = () => [...document.querySelectorAll(`#view-${state.tab} .hrow`)].filter((el) => !rowComplete(Number(el.dataset.match)));
  if (!waiting().length && !homeWaits) return;
  await loadLibrary(); // the result can come with it
  if (homeWaits && state.tab === "home") { homeInsights = null; return renderHome(); }
  const known = new Map(state.matches.map((m) => [m.id, m]));
  for (const dated of [true, false]) {
    const rows = waiting().filter((el) => known.has(Number(el.dataset.match)) && el.hasAttribute("data-dated") === dated);
    if (rows.length) await fillPlayers(rows.map((el) => known.get(Number(el.dataset.match))), rows, (m) => historyRow(m, dated));
  }
}

/** Ask for the players of the rows just drawn, then add teams, CS and kill participation to them. */
async function fillPlayers(matches, rows, draw = historyRow) {
  const want = matches.filter((m) => !rowComplete(m.id)).map((m) => m.id);
  if (want.length) {
    for (const id of want) if (!hist.players.has(id)) hist.players.set(id, []);
    try { for (const [id, players] of await invoke("match_players", { ids: want })) hist.players.set(id, players); } catch (e) { fail(e); }
  }
  wantIcons(matches.flatMap((m) => hist.players.get(m.id).map((p) => p.champion)));
  matches.forEach((m, i) => {
    const focused = document.activeElement === rows[i];
    const r = draw(m);
    rows[i].replaceWith(r);
    rows[i] = r;
    if (focused) r.focus({ preventScroll: true });
  });
}

/** One match on one line of a fixed height. Lists without day headings
 *  (Home) ask for the date (`dated`); the others show the time of day. */
function historyRow(m, dated) {
  const players = hist.players.get(m.id) || [];
  const me = players.find((p) => p.is_me), b = me?.build;
  const win = m.result === "win", loss = m.result === "loss", live = state.status.match_id === m.id;
  const result = live ? "Playing" : win ? "Victory" : loss ? "Defeat" : "No result";
  const kda = ((m.kills + m.assists) / Math.max(1, m.deaths)).toFixed(2);
  const teamKills = me ? players.filter((p) => p.team === me.team).reduce((a, p) => a + p.kills, 0) : 0;
  const kp = teamKills ? Math.round(100 * (m.kills + m.assists) / teamKills) : null;
  const foe = me?.position ? players.find((p) => p.team !== me.team && p.position === me.position) : null;
  const sides = [...new Set(players.map((p) => p.team))].sort((x, y) => (y === me?.team) - (x === me?.team));
  const who = (p) => `${(p.riot_id || p.name || "").split("#")[0] || "?"} · ${p.champion}`;
  const face = (p) => h("span", { class: p.is_me ? "me" : "", title: who(p) }, champIcon(p.champion));
  const when = dated ? shortDate(m.started_at) : new Date(m.started_at * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const two = (cls, top, below) => h("div", { class: "hr-two num " + cls }, h("span", {}, top), h("small", {}, below));
  return h("div", { class: "hrow" + (win ? " win" : loss ? " loss" : ""), role: "button", tabindex: 0, "data-match": m.id, "data-dated": dated ? "" : null,
    "aria-label": `${matchName(m)}${foe ? " against " + foe.champion : ""}, ${result}, ${m.kills} kills ${m.deaths} deaths ${m.assists} assists, ${queueKey(m)}, ${when}`,
    onclick: () => openMatch(m.id), onkeydown: (e) => { if (e.key === "Enter") openMatch(m.id); } },
    champLevel(m.champion, b?.level, "hr"),
    b ? loadout(b, "sm") : h("span"),
    h("div", { class: "hr-two hr-name" },
      h("span", {}, h("b", {}, matchName(m)), foe ? h("span", { class: "dim" }, " vs " + foe.champion) : null),
      h("small", {}, h("b", { class: win ? "up" : loss ? "down" : "" }, result), " · " + queueKey(m))),
    h("div", { class: "hr-two num hr-k" }, h("span", {}, `${m.kills} / `, h("span", { class: "down" }, String(m.deaths)), ` / ${m.assists}`), h("small", {}, kda + " KDA")),
    h("div", { class: "hr-score" }, scoreChip(me?.score), multiBadge(b)),
    h("div", { class: "hr-items" }, itemsRow(b)),
    two("hr-stats", me?.cs ? `${me.cs} CS (${(me.cs / Math.max(1, m.duration / 60)).toFixed(1)})` : "", kp !== null ? `${kp}% kill participation` : ""),
    two("hr-dmg", b?.damage ? shortNum(b.damage) : "", b?.damage ? "damage" : ""),
    h("div", { class: "hr-teams" }, ...(sides.length === 2 ? sides.map((t) => h("div", {}, ...players.filter((p) => p.team === t).map(face))) : [])),
    two("hr-when", when, [clock(m.duration), m.clip_count ? `${m.clip_count} clip${m.clip_count === 1 ? "" : "s"}` : ""].filter(Boolean).join(" · ")));
}

/** Open a match, from Home or Matches: in a mode, optionally at a moment or playing a clip. */
let navigation = 0;
async function openMatch(id, opts = {}) {
  const request = ++navigation;
  const dest = Footage.destination(state.tab, state.matchFrom, opts, loadPref("matchMode", "watch"));
  state.matchFrom = dest.from;
  state.reviewIndex = opts.reviewIndex;
  state.matchMode = dest.mode;
  // Stepping between matches keeps the Review tab; opening one from elsewhere starts at the summary.
  if (state.tab !== "matches") state.reviewTab = "summary";
  state.opening = true;
  video?.pause();
  showTab("matches");
  try {
    await selectMatch(id);
    if (request !== navigation || state.tab !== "matches" || state.details?.match.id !== id) return;
    if (!opts.clip && !opts.event) return;
    const player = video;
    if (!player) return toast("Footage unavailable for this match.");
    const start = () => {
      if (request !== navigation || player !== video || state.tab !== "matches" || state.matchMode !== "watch") return;
      if (opts.clip) {
        const c = state.details.clips.find((row) => row.id === opts.clip.id);
        if (c) playClip(c);
        else toast("This clip is no longer available.");
      } else if (opts.reviewIndex != null) watchReview(opts.event.rec_time, state.reviewItems[opts.reviewIndex].pattern.lead);
      else seekToEvent(opts.event);
    };
    if (player.readyState >= 1) start();
    else player.addEventListener("loadedmetadata", start, { once: true });
  } catch (e) { if (request === navigation) fail(e); }
  finally { if (request === navigation) state.opening = false; }
}

// ================================================================ clips & favorites tabs

let gridVersion = 0;
async function loadClips() {
  const version = ++gridVersion;
  const grid = $("clip-grid");
  const champs = new Map(state.matches.map((m) => [m.id, m.champion]));
  const choice = $("clip-champ");
  const current = choice.value;
  choice.replaceChildren(h("option", { value: "" }, "All champions"),
    ...[...new Set(champs.values())].filter(Boolean).sort().map((name) => h("option", { value: name, selected: current === name }, name)));
  const day = $("clip-date").value;
  const start = day ? new Date(day + "T00:00:00") : null;
  const since = start ? start.getTime() / 1000 : 0;
  const until = start ? start.setDate(start.getDate() + 1) / 1000 : 0;
  const query = { filter: state.clipFilter, search: $("clip-search").value.trim(),
    champion: choice.value, involvement: $("clip-event").value, since, until, offset: 0 };
  state.gridItems = new Map();
  state.gridDirty = false;
  state.gridScroll = 0;
  $("view-clips").scrollTop = 0;
  const more = h("button", { class: "more-clips", onclick: () => addBatch() });
  grid.replaceChildren(more);
  async function addBatch() {
    more.disabled = true;
    more.textContent = "Loading clips…";
    try {
      const rows = await invoke("clip_page", { query });
      if (version !== gridVersion) return;
      if (!query.offset && !rows.length) {
        const message = !state.clipCounts[0] ? "Your clips will appear here after a match." :
          query.filter === "fav" && !state.clipCounts[1] ? "Star a clip to keep it here." : "No clips match these filters.";
        grid.replaceChildren(h("div", { class: "empty", style: "grid-column:1/-1" }, message));
        return;
      }
      const page = rows.slice(0, 120);
      wantIcons(page.map((c) => champs.get(c.match_id)).filter(Boolean));
      query.offset += page.length;
      for (const c of page) {
        if (state.gridItems.has(c.id)) continue;
        state.gridItems.set(c.id, c);
        const champion = champs.get(c.match_id);
        const card = clipCard(c, {
          events: null, champion, face: !!champion,
          open: () => { state.gridFocus = card; openClipPlayer(c); },
          after: loadClips, onStar: () => gridStar(c),
          sub: [champion, shortDate(c.created_at), "at " + clock(c.start)].filter(Boolean).join(" · "),
        });
        more.before(card);
      }
      more.hidden = rows.length <= 120;
      more.textContent = "Show more clips";
    } catch (e) {
      if (version === gridVersion) { more.textContent = "Retry loading clips"; fail(e); }
    } finally { more.disabled = false; }
  }
  await addBatch();
}
/** A star changed in the Clips grid (or its player): under Favorites, an
 *  un-starred clip leaves the grid where it is, without reloading it. */
function gridStar(c) {
  if (state.clipFilter !== "fav" || !c || c.favorite) return;
  const grid = $("clip-grid");
  grid.querySelector(`[data-clip="${c.id}"]`)?.remove();
  state.gridItems?.delete(c.id);
  if (!grid.querySelector(".cc")) grid.replaceChildren(h("div", { class: "empty", style: "grid-column:1/-1" }, "Star a clip to keep it here."));
}
for (const b of $("clip-filter").children) {
  b.addEventListener("click", () => {
    state.clipFilter = b.dataset.filter;
    Nav.sync();
    loadClips();
  });
}
for (const id of ["clip-champ", "clip-date", "clip-event"]) $(id).addEventListener("change", loadClips);
let searchTimer = 0;
$("clip-search").addEventListener("input", () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(loadClips, 150);
});

function openInMatch(c) {
  return openMatch(c.match_id, { clip: c, mode: "watch" });
}

function openClipPlayer(c) {
  const v = h("video", { src: fileUrl(c.path), controls: true, autoplay: true });
  openModal(true, v,
    h("div", { style: "display:flex;align-items:center;gap:10px;padding:0 4px" },
      starButton(c, () => gridStar(c), true),
      h("div", { style: "flex:1;min-width:0" }, h("div", { style: "font-weight:650" }, c.title || "Clip"), h("div", { class: "sub" }, dateText(c.created_at))),
      c.match_id !== null && state.matches.some((m) => m.id === c.match_id) && h("button", { title: "Watch it on the match's timeline", onclick: async () => { closeModal(); await openInMatch(c); } }, "Open in match"),
      h("button", { onclick: () => invoke("show_in_folder", { path: c.path }).catch(fail) }, "File"),
      h("button", { onclick: closeModal }, "Close")));
}

// ================================================================ champ select

const POSITION_NAMES = { top: "Top", jungle: "Jungle", middle: "Mid", bottom: "Bot", utility: "Support" };
var champSelect = null; // var: showTab reads it before this line runs
// The last champ select seen: kept on its page through the loading screen.
var lastChampSelect = null;
var livePhase = null;

/** Where the game is: "cs" (champ select), "loading", "game" or null. */
function gamePhase() {
  if (champSelect) return "cs";
  if (state.status.match_id != null) return "game";
  if (/^Game loading/.test(state.status.text || "")) return "loading";
  return null;
}

/** The sidebar's live entry follows the game: Champ select, then Game
 *  loading, then Live game (which opens the match being played). Someone
 *  watching champ select is taken to the match when it starts. */
function updateLiveEntry() {
  const phase = gamePhase();
  const before = livePhase;
  livePhase = phase;
  const label = { cs: "Champ select", loading: "Game loading", game: "Live game" }[phase] || "Champ select";
  const button = $("tab-champselect");
  if ($("live-label").textContent !== label) {
    $("live-label").textContent = label;
    button.title = label;
    button.setAttribute("aria-label", label);
    $("live-icon").replaceChildren(Nav.symbol(phase === "game" ? "live" : "champselect"));
  }
  $("cs-live").hidden = !phase;
  button.hidden = !phase && state.tab !== "champselect";
  if (phase === "game" && before !== "game" && state.tab === "champselect") openMatch(state.status.match_id);
  else if (phase !== before && state.tab === "champselect") renderChampSelect();
  Nav.sync();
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

function linkButton(url, label, cls, title) {
  return url && h("button", { class: cls || "ghost", title: title || "", onclick: () => invoke("open_opgg", { url }).catch(fail) }, icon("link"), label);
}
/** The same as a small text link, for rows with several. */
function linkText(url, label, title) {
  return url && h("button", { class: "ghost cs-link", type: "button", title, "aria-label": title, onclick: () => invoke("open_opgg", { url }).catch(fail) }, label);
}

/** u.gg's page of champions that counter `champion`. */
function uggCounters(champion) {
  if (!champion) return null;
  const SPECIAL = { "Nunu & Willump": "nunu", "Renata Glasc": "renata" };
  const slug = SPECIAL[champion] || champion.toLowerCase().replace(/[^a-z0-9]/g, "");
  return slug ? `https://u.gg/lol/champions/${slug}/counter` : null;
}

/** One player on one line. Your own links and the lane opponent's are in the
 *  matchup above, so those two rows go without. */
function seatRow(seat, enemy, my) {
  const pos = POSITION_NAMES[seat.position] || "";
  // Riot hides enemies' names: said once under the teams, not on every row.
  const who = seat.hidden
    ? (enemy ? null : h("span", { class: "dim" }, "Hidden by Riot"))
    : seat.opgg
      ? h("a", { href: "#", class: "opgg", onclick: (e) => { e.preventDefault(); invoke("open_opgg", { url: seat.opgg }).catch(fail); } }, seat.name)
      : seat.name ? h("span", { class: "dim" }, seat.name) : null;
  const portrait = champIcon(seat.champion, "cs");
  if (!seat.locked) portrait.classList.add("hover");
  const c = seat.champion, against = my ? `${my} against ${c}` : `Matchups against ${c}`;
  const links = seat.is_me ? [h("span", { class: "pill" }, "You")]
    : seat.lane_opponent ? [h("span", { class: "pill" }, "Your lane")]
    : enemy ? [linkText(seat.matchup, "op.gg", against + " on op.gg"), linkText(seat.onetricks, "onetricks", against + " on onetricks.gg"), linkText(uggCounters(c), "u.gg", `Counters to ${c} on u.gg`)]
    : [linkText(seat.build, "Build", `${c} build on op.gg`), linkText(seat.onetricks, "onetricks", `${c} on onetricks.gg`)];
  return h("div", { class: "seat" + (seat.is_me ? " me" : "") + (seat.lane_opponent ? " lane" : "") },
    portrait,
    h("div", { class: "who" },
      h("div", { class: "champ-name" }, c || h("span", { class: "dim" }, enemy ? "Not picked yet" : "Picking …"), !seat.locked && c ? h("span", { class: "dim" }, " · hovering") : null),
      h("div", { class: "sub" }, pos, pos && who ? " · " : "", who)),
    seat.rank ? h("div", { class: "rank" }, rankCell(seat.tier, seat.rank),
      seat.wins ? h("div", { class: "sub num" }, seat.losses ? `${seat.wins}W ${seat.losses}L` : `${seat.wins} wins`) : null)
      : seat.hidden || enemy ? null : h("div", { class: "rank dim" }, "Unranked"),
    h("div", { class: "links" }, ...links));
}

/** You and your lane opponent, with every page worth opening before the game. */
function matchupCard(cs) {
  const foe = cs.enemies.find((s) => s.lane_opponent);
  const mine = cs.my_champion, theirs = foe?.champion || "";
  const locked = myLockedChampion(cs);
  if (locked) loadChampGames(locked);
  const games = locked && champGames.champion === locked ? champGames.games : null;
  const role = POSITION_NAMES[cs.my_position] || "";
  const known = (list) => (list.n ? `${wrText(list)}` : "");
  const about = !locked ? (mine ? "Not locked in yet" : "") : !games ? "Looking through your games …" : games.length ? `${known(champRecord(games))} in ${games.length} game${games.length === 1 ? "" : "s"}` : "Your first recorded game on this champion";
  const vs = games && theirs ? champRecord(games.filter((m) => m.f?.opp === theirs)) : null;
  const versus = !theirs ? "Matchup links appear once they pick" : !vs ? (foe.locked ? "Your lane opponent" : "Hovering") : vs.n ? `You: ${wrText(vs)}` : `No games against ${theirs} yet`;
  const note = mine && theirs ? Champ.notesFor(mine, () => { if (state.tab === "champselect") renderChampSelect(); })[theirs] : "";
  const side = (champion, title, sub, links, cls) => h("div", { class: "cs-side " + cls },
    champIcon(champion, "xl"),
    h("div", { class: "cs-who" }, h("h2", {}, title), h("div", { class: "dim num" }, sub),
      links.some(Boolean) ? h("div", { class: "links" }, ...links) : null));
  return h("section", { class: "card cs-matchup" },
    side(mine, mine || "Pick a champion", [role, about].filter(Boolean).join(" · "),
      [linkButton(cs.my_build, "Build on op.gg", "primary"), linkButton(cs.my_onetricks, "onetricks.gg", " ")], "mine"),
    h("span", { class: "cs-vs dim", "aria-hidden": "true" }, "vs"),
    side(theirs, theirs || "Lane opponent", versus,
      theirs ? [linkButton(foe.matchup, "op.gg", " ", `${mine} against ${theirs} on op.gg`), linkButton(foe.onetricks, "onetricks", " ", `${mine} against ${theirs} on onetricks.gg`), linkButton(uggCounters(theirs), "u.gg counters", " ", `Counters to ${theirs} on u.gg`)] : [], "theirs" + (theirs ? "" : " waiting")),
    note ? h("p", { class: "cs-mynote" }, h("span", { class: "dim" }, "Your note"), note) : null);
}

function renderChampSelect() {
  const box = $("champselect");
  // Through the loading screen the final picks stay up.
  const loading = !champSelect && gamePhase() === "loading";
  const cs = champSelect || (loading ? lastChampSelect : null);
  if (!cs) {
    box.replaceChildren(
      h("div", { class: "page-head" }, h("h1", {}, "Champ select")),
      h("div", { class: "cs-empty" },
        h("h3", {}, "Not in champ select right now"),
        h("p", { class: "dim" }, "When a champ select starts, this page fills in with both teams' picks, the ranks and op.gg profiles of every player the League client shows, and build and matchup links for your champion against each enemy pick."),
        h("p", { class: "dim" }, "Riftclips can open on this page automatically when champ select starts (Settings > In game).")));
    return;
  }
  wantIcons([...cs.allies, ...cs.enemies].map((s) => s.champion));
  wantRanks([...cs.allies, ...cs.enemies].map((s) => s.tier));
  const phase = loading ? "Game loading" : { PLANNING: "Declaring picks", BAN_PICK: "Bans and picks", FINALIZATION: "Final moments" }[cs.phase] || cs.phase;
  const team = (title, seats, enemy, multi) => h("div", { class: "card cs-team" + (enemy ? " enemy" : "") },
    h("h3", {}, title, h("span", { class: "r" }, linkButton(multi, "All on op.gg", "ghost", title + " on op.gg"))),
    ...(seats.length ? seats.map((s) => seatRow(s, enemy, cs.my_champion)) : [h("p", { class: "dim cs-wait" }, "Picks show up here as they're made.")]));
  const anyHidden = [...cs.allies, ...cs.enemies].some((s) => s.hidden);
  box.replaceChildren(
    h("div", { class: "page-head" }, h("h1", {}, "Champ select"), h("span", { class: "pill" }, phase)),
    // What the timer is running for comes first; your own history after it.
    matchupCard(cs),
    h("div", { class: "cs-teams" },
      team("Your team", cs.allies, false, cs.allies_opgg),
      team("Enemy team", cs.enemies, true, cs.enemies_opgg)),
    anyHidden ? h("p", { class: "dim cs-note" }, "Riot hides some players' names in this champ select, so their ranks and profiles can't be shown.") : "",
    championPanel(cs) || "");
}

// ---------------------------------------------------------------- your champion

/** Your games on the champion you locked in, loaded once per champion. */
let champGames = { champion: "", games: null, loading: false };

function champRecord(list) {
  const w = list.filter((m) => m.r === "win").length, l = list.filter((m) => m.r === "loss").length;
  return { w, l, n: list.length, wr: w + l ? Math.round((100 * w) / (w + l)) : null };
}
const wrText = (r) => (r.wr === null ? r.n + (r.n === 1 ? " game" : " games") : `${r.wr}% · ${r.w}W ${r.l}L`);

function myLockedChampion(cs) {
  const me = cs.allies.find((s) => s.is_me);
  return me && me.locked && me.champion ? me.champion : "";
}

function loadChampGames(champion) {
  if (champGames.champion === champion && (champGames.games || champGames.loading)) return;
  champGames = { champion, games: null, loading: true };
  invoke("insight_matches").then((all) => {
    if (champGames.champion !== champion) return;
    champGames = { champion, games: all.filter((m) => m.c === champion && m.gm !== "PRACTICETOOL" && !/practice/i.test(m.q || "")), loading: false };
    if (state.tab === "champselect") renderChampSelect();
  }).catch(() => { if (champGames.champion === champion) champGames = { champion, games: [], loading: false }; });
}

/** Once you lock in: your record on the champion, against this lane
 *  opponent, how you tend to die on it, and its recent games to review. */
let champPanel = { key: "", el: null };
function championPanel(cs) {
  const champion = myLockedChampion(cs);
  if (!champion) return null;
  loadChampGames(champion);
  const games = champGames.champion === champion ? champGames.games : null;
  // Champ select redraws as others pick: keep the same panel (and a search
  // for examples running in it) until something it shows changes.
  const opp = cs.enemies.find((s) => s.lane_opponent && s.champion)?.champion || "";
  if (!games?.length) return null; // the matchup says so
  const key = [champion, opp, games.length].join("|");
  if (champPanel.key === key && champPanel.el) return champPanel.el;
  const el = buildChampionPanel(champion, opp, games);
  champPanel = { key, el };
  return el;
}

function buildChampionPanel(champion, opp, games) {
  wantIcons([champion, opp, ...(games || []).map((m) => m.f?.opp)].filter(Boolean));
  const k = games.reduce((n, m) => n + m.k, 0), d = games.reduce((n, m) => n + m.d, 0), a = games.reduce((n, m) => n + m.a, 0);
  const withCs = games.filter((m) => m.f?.cs && m.dur);
  const csm = withCs.length ? withCs.reduce((n, m) => n + m.f.cs, 0) / withCs.reduce((n, m) => n + m.dur / 60, 0) : null;
  const leads = games.map((m) => m.f?.l10).filter((v) => v !== null && v !== undefined);
  const lead10 = leads.length ? leads.reduce((x, y) => x + y, 0) / leads.length : null;
  const lpGames = games.filter((m) => m.f?.lp !== undefined && m.f?.lp !== null);
  const lpNet = lpGames.length ? lpGames.reduce((n, m) => n + m.f.lp, 0) : null;
  const tile = (label, value, cls) => h("div", { class: "cp-tile" }, h("span", { class: "dim" }, label), h("b", { class: "num " + (cls || "") }, value));

  // Until the lane opponent has picked: the matchups you know best.
  let matchup = null;
  if (!opp) {
    const opps = [...new Set(games.map((m) => m.f?.opp).filter(Boolean))].map((c) => [c, champRecord(games.filter((m) => m.f?.opp === c))]).filter(([, r]) => r.n >= 2).sort((x, y) => y[1].n - x[1].n).slice(0, 3);
    if (opps.length) matchup = h("div", { class: "cp-matchup" }, h("span", { class: "dim" }, "Most played against:"),
      ...opps.map(([c, r]) => h("span", { class: "cp-opp" }, champIcon(c, "sm"), c, h("span", { class: "dim num" }, " " + wrText(r)))));
  }

  // How you tend to die on it (games whose timeline was read).
  const kinds = [["gank", "ganked"], ["roam", "roamed on"], ["lane", "in lane fights"], ["collapse", "collapsed on"], ["pick", "picked off"], ["executed", "executed"]];
  const tl = games.filter((m) => m.f?.dk);
  let habit = null;
  if (tl.length >= 2) {
    const totals = kinds.map((_, i) => tl.reduce((n, m) => n + m.f.dk[i], 0));
    const deaths = totals.reduce((x, y) => x + y, 0);
    const top = totals.indexOf(Math.max(...totals));
    if (deaths) habit = h("p", { class: "cp-habit" }, `Most of your deaths on ${champion} are `, h("b", {}, kinds[top][1]),
      ` (${totals[top]} of ${deaths} in ${tl.length} games with a timeline).`);
  }

  // Games against this opponent first: they say the most about this lane.
  const met = opp ? games.filter((m) => m.f?.opp === opp) : [];
  const recent = [...met, ...games.filter((m) => !met.includes(m))].slice(0, 5).map((m) => {
    const res = m.r === "win" ? ["W", "up"] : m.r === "loss" ? ["L", "down"] : ["–", "dim"];
    return h("button", { class: "cp-game", type: "button", title: "Review this game", onclick: () => openMatch(m.id, { mode: "review" }) },
      h("b", { class: res[1] }, res[0]),
      h("span", { class: "num" }, `${m.k}/${m.d}/${m.a}`),
      h("span", { class: "dim" }, m.f?.opp ? "vs " + m.f.opp : m.q || ""),
      h("span", { class: "dim num" }, shortDate(m.started_at)),
      icon("chevr"));
  });

  return h("div", { class: "champ-block" }, h("section", { class: "card champ-panel" },
    h("h3", {}, "Your games on " + champion, h("button", { class: "ghost link", onclick: () => Champ.open(champion) }, `Everything on ${champion}`, icon("chevr"))),
    h("div", { class: "cp-body" },
      h("div", { class: "cp-left" },
        h("div", { class: "cp-tiles" },
          tile("KDA", ((k + a) / Math.max(1, d)).toFixed(2)),
          tile("CS / min", csm === null ? "—" : csm.toFixed(1)),
          lead10 === null ? null : tile("Lane gold at 10", signed(lead10), sideClass(lead10)),
          lpNet === null ? null : tile(`LP (${lpGames.length} game${lpGames.length === 1 ? "" : "s"})`, (lpNet > 0 ? "+" : lpNet < 0 ? "−" : "±") + Math.abs(lpNet), sideClass(lpNet))),
        matchup, habit),
      h("div", { class: "cp-recent" }, h("h4", {}, met.length ? `Games to review, against ${opp} first` : "Recent games to review"), ...recent))),
    reviewQueue(games));
}

// ================================================================ settings

/** Heading fonts offered in Settings > Appearance; their faces are in style.css. */
const HEADING_FONTS = [
  ["inter", "The theme's own (default)"],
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

/** Looks for the library window; their stylesheets are linked in index.html. */
const THEMES = [
  ["linen", "Linen & Ink", "Warm paper and ink, flat and quiet. Light or dark follows Windows."],
  ["frost", "Frost Glass", "Dark frosted glass over the match's own picture, with an ice-blue accent."],
  ["night", "Night Relay", "Pure black and hairlines, white text, colour only for results. Like a well-made terminal."],
  ["keycap", "Keycap", "Soft grey panels and buttons like physical keys, with one lime signal. Light or dark follows Windows."],
  ["coverdash", "Coverdash", "White cards on cream, teal-navy ink and brand green, rounded corners. Always light."],
  ["original", "Original", "The first look: a dark, neutral console with a blue accent."],
];

/** Switch to a look right away (Save keeps it). */
function applyTheme(id) {
  const t = THEMES.some(([k]) => k === id) ? id : "linen";
  document.documentElement.dataset.theme = t;
  for (const l of document.querySelectorAll("link[data-theme]")) l.disabled = l.dataset.theme !== t;
  try { localStorage.setItem("riftclip.theme", t); } catch (_) { /* fine */ }
}

function applyHeadingFont(id) {
  const known = HEADING_FONTS.some(([f]) => f === id);
  if (!known || id === "inter") delete document.documentElement.dataset.font;
  else document.documentElement.dataset.font = id;
}

async function loadSettings() {
  const [settings, info] = await Promise.all([invoke("get_settings"), invoke("app_info")]);
  state.settings = settings;
  applyHeadingFont(settings.heading_font);
  applyTheme(settings.theme);
  state.padBefore = settings.auto_clips.pad_before;
  state.padAfter = settings.auto_clips.pad_after;
  renderSettings(info);
  showUpdate(lastUpdate);
}

/** Settings › Recording: which sounds are recorded (each on its own track, so
 *  every clip can pick its sound), their volumes, and the default sound. */
function audioCard(s, field, check, card) {
  const a = { whole_computer: false, discord: false, mic: false, game_volume: 100, discord_volume: 100, mic_volume: 100, system_volume: 100, clip_default: "game_discord", ...(s.audio || {}) };
  const vol = (id, value) => {
    const out = h("output", { class: "num vol-out", htmlFor: id }, `${value}%`);
    const input = h("input", { type: "range", id, min: 0, max: 200, step: 5, value, oninput: (e) => { out.textContent = `${e.target.value}%`; } });
    return h("span", { class: "vol" }, input, out);
  };
  const discord = check("s-audio-discord", !!a.discord);
  const mic = check("s-audio-mic", !!a.mic);
  const whole = check("s-audio-whole", !!a.whole_computer);
  const discordVol = field("Discord volume", null, vol("s-audio-discord-vol", a.discord_volume ?? 100), true);
  const micVol = field("Microphone volume", null, vol("s-audio-mic-vol", a.mic_volume ?? 100), true);
  const wholeVol = field("Whole computer volume", null, vol("s-audio-whole-vol", a.system_volume ?? 100), true);
  const micDev = h("select", { id: "s-audio-mic-dev" }, h("option", { value: "" }, "Default microphone (Windows)"));
  const micDevField = field("Microphone", "The one to record. Riftclips uses the Windows default if this one isn't plugged in.", micDev, true);
  if (a.mic_device) micDev.append(h("option", { value: a.mic_device, selected: true }, "Checking selected microphone…"));
  invoke("list_microphones").then((mics) => {
    const known = (mics || []).some(([id]) => id === a.mic_device);
    micDev.replaceChildren(h("option", { value: "", selected: !a.mic_device }, "Default microphone (Windows)"),
      ...(mics || []).map(([id, name]) => h("option", { value: id, selected: id === a.mic_device }, name)),
      a.mic_device && !known ? h("option", { value: a.mic_device, selected: true }, "Disconnected · Windows default will be used") : null);
    if (micDev.isConnected) savedForm.set(micDev.id, micDev.value);
  }).catch(() => {});
  const sync = () => {
    discordVol.hidden = !discord.checked;
    micVol.hidden = !mic.checked;
    micDevField.hidden = !mic.checked;
    wholeVol.hidden = !whole.checked;
  };
  for (const c of [discord, mic, whole]) c.addEventListener("change", sync);
  const c = card("Sound",
    h("p", { class: "dim" }, "The game is always recorded. Everything else is kept on its own track, so each clip can use it or leave it out."),
    field("Game volume", null, vol("s-audio-game-vol", a.game_volume ?? 100)),
    field("Discord voice chat", "What Discord plays: your friends' voices, not yours. Discord must be open when the match starts.", discord),
    discordVol,
    field("My microphone", "Records whenever the mic hears you, even with push-to-talk or Discord mute, and without Discord's noise suppression.", mic),
    micDevField,
    micVol,
    field("Everything the computer plays", "Includes Discord, music and notifications too.", whole),
    wholeVol);
  sync();
  return c;
}

function renderSettings(info) {
  const s = state.settings;
  const a = s.auto_clips;
  const check = (id, checked) => h("input", { type: "checkbox", id, checked });
  const num = (id, value, min, max, step) => h("input", { type: "number", id, value, min, max, step: step || 1 });
  const field = (label, hint, control, indent) => h("div", { class: "field" + (indent ? " indent" : "") },
    h("label", { class: "name", htmlFor: control.id || control.querySelector("input")?.id }, label, hint && h("span", { class: "hint" }, hint)), control);
  const card = (title, ...fields) => h("section", { class: "card" }, h("h3", {}, title), ...fields);
  /** Cards in one or two columns. */
  const page = (key, ...cols) => h("div", { class: "set-page" + (cols.length > 1 ? " two" : ""), "data-page": key }, ...cols.map((c) => h("div", {}, ...c)));
  const keys = s.hotkeys;

  const fps = h("select", { id: "s-fps" }, h("option", { value: 60, selected: s.fps === 60 }, "60 fps"), h("option", { value: 30, selected: s.fps === 30 }, "30 fps"));
  $("settings-form").replaceChildren(
    page("recording", [
      card("Matches",
        field("Record matches automatically", "Starts when the game has loaded and stops when it ends.", check("s-record", s.record_enabled)),
        field("Ignore Practice Tool games", "Not recorded, and earlier ones are left out of Home, Matches, Insights and the online history. Their clips stay.", check("s-ignore-practice", !!s.ignore_practice_tool)),
        field("Frame rate", null, fps),
        field("Video quality (Mbps)", "Higher looks better and uses more disk: 20 is about 9 GB an hour. Changes apply from the next match.", num("s-bitrate", s.bitrate_kbps / 1000, 1, 100, 1))),
      card("How long full recordings are kept",
        h("p", { class: "dim" }, "Only the full recordings go; their clips, moments and stats stay."),
        field("Newest matches to keep", "0 keeps every recording.", num("s-keep", s.keep_recent_recordings, 0, 1000)),
        field("Delete after (days)", "0 turns this off.", num("s-days", s.retention_days, 0, 3650)),
        field("Space to use at most (GB)", "The oldest go first. 0 means no limit.", num("s-gb", s.max_recordings_gb, 0, 100000)),
        field("Folder", info.data_folder, h("span", { class: "set-btns" },
          h("button", { type: "button", onclick: () => showTab("storage") }, "See what is stored"),
          h("button", { type: "button", id: "s-folder", onclick: () => invoke("open_data_folder").catch(fail) }, "Open folder"))))],
      [audioCard(s, field, check, card)]),
    page("clips", [
    card("Automatic clips",
      field("Make clips automatically after each match", null, check("s-auto", a.enabled)),
      field("My kills", "Multikills become one clip.", check("s-kills", a.kills), true),
      field("My deaths", null, check("s-deaths", a.deaths), true),
      field("My assists", null, check("s-assists", a.assists), true),
      field("Objectives my team takes", "Dragon, Baron, Herald, turrets, inhibitors.", check("s-objectives", a.objectives), true),
      field("Seconds before the moment", null, num("s-before", a.pad_before, 0, 120)),
      field("Seconds after the moment", null, num("s-after", a.pad_after, 0, 120))),
      card("Older clips",
        field("Re-cut clips in sync", "Clips made before the December 2026 update can have their sound up to a second early. This cuts them again, where the full recording is still kept.",
          h("button", { type: "button", id: "recut", onclick: () => recutClips().catch(fail) }, "Re-cut clips")),
        h("div", { class: "card-note", id: "recut-result" }))],
      [
    card("Import from Outplayed",
      h("p", { class: "dim card-note" }, "Moves every League clip Outplayed saved, on any drive, into one folder, one match per game, so you can uninstall it. Clips imported earlier move there too. Other games' clips stay where they are."),
      field("Archive folder", "Where they go. Leave empty for the Riftclips folder.",
        h("input", { type: "text", id: "s-archive", value: s.archive_dir || "", placeholder: (info.data_folder || "") + "\\clips" })),
      field("Also look in", "A folder Outplayed's records may not know about. Its usual one is always searched.", h("input", { type: "text", id: "s-op-folder", placeholder: "e.g. D:\\Old clips" })),
      h("div", { class: "import-row" }, h("button", { type: "button", id: "op-scan", onclick: () => outplayedScan().catch(fail) }, "Look for clips"), h("span", { id: "op-summary", class: "dim" })),
      field("Champions for imported matches", "Fills in the champion, K/D/A and timeline from Outplayed's records, so keep it installed until this is done. The rest is looked up in your League match history while the client is open.",
        h("button", { type: "button", id: "op-fill", onclick: () => fillChampions().catch(fail) }, "Fill in champions")),
      h("div", { class: "card-note", id: "op-fill-result" }),
      field("Recognise champions from video", "For matches still without a champion: reads the ability icons in a few frames of each clip. Uses the whole processor, so run it when you aren't playing.",
        h("button", { type: "button", id: "op-detect", onclick: () => detectChampions().catch(fail) }, "Recognise from video")))]),
    page("ingame", [
      card("Instant replay",
        field("Show a replay when I die", "Plays muted over the game, without taking focus. The game must be in Borderless mode.", check("s-replay", s.replay.enabled)),
        field("Length (seconds)", "Ends 2 seconds after the death. 3 to 30.", num("s-replay-len", s.replay.length_secs, 3, 30)),
        field("Corner", null, h("select", { id: "s-replay-corner" }, ...[["top-left", "Top left"], ["top-right", "Top right"], ["bottom-left", "Bottom left"], ["bottom-right", "Bottom right"]].map(([v, l]) =>
          h("option", { value: v, selected: s.replay.corner === v }, l)))),
        field("Size", null, h("select", { id: "s-replay-size" }, ...[[22, "Small"], [30, "Medium"], [40, "Large"]].map(([v, l]) =>
          h("option", { value: v, selected: s.replay.size_pct === v }, l))))),
      card("Champ select",
        field("Open Riftclips when champ select starts", "On its champ select page: your lane, both teams and your games on the champion.", check("s-cs-open", s.open_on_champ_select)))],
      [card("In-game overlay",
        field("Rank panel", `Everyone's rank and wins, on the loading screen and while ${keys.show_ranks} is held.`, check("s-ov-ranks", s.overlay.ranks_enabled)),
        field("Gold difference on the scoreboard", "While you hold Tab: item gold between each pair of lane opponents, and the team total.", check("s-ov-gold", s.overlay.gold_enabled)),
        field("Full in-game page", `What Tab doesn't show for both teams: rank, mastery, CS a minute, kill participation and gold leads, with item times when you open a player. ${keys.toggle_page || "Ctrl+X"} opens and closes it, and you can click around it.`, check("s-ov-page", s.overlay.page_enabled !== false)),
        field("Panel size", null, h("select", { id: "s-ov-scale" }, ...[[0.85, "Small"], [1, "Normal"], [1.25, "Large"], [1.5, "Extra large"]].map(([v, l]) =>
          h("option", { value: v, selected: Math.abs(s.overlay.scale - v) < 0.01 }, l)))),
      h("details", { class: "more" }, h("summary", {}, "Gold number positions"),
        field("Across (%)", "Horizontal centre between the two teams.", num("s-sb-x", +(s.overlay.scoreboard.x * 100).toFixed(1), 0, 100, 0.1)),
        field("First row (%)", "Height of the top-lane row, from the top of the screen.", num("s-sb-first", +(s.overlay.scoreboard.first_row * 100).toFixed(1), 0, 100, 0.1)),
        field("Row spacing (%)", null, num("s-sb-step", +(s.overlay.scoreboard.row_step * 100).toFixed(2), 0, 30, 0.01)),
        field("Team total (%)", "Height of the team total.", num("s-sb-total", +(s.overlay.scoreboard.total_y * 100).toFixed(1), 0, 100, 0.1))))]),
    page("hotkeys", [
      card("Hotkeys",
        h("p", { class: "dim" }, "Choose a key, then press the new one. They work while you play, so pick ones League doesn't use."),
        ...HOTKEYS.map(([id, name, label, hint]) => keyField(id, name, label, hint, keys[name] || KEY_DEFAULTS[name])),
        h("p", { class: "card-note down", id: "key-clash", role: "status" }))]),
    page("appearance", [
      card("Theme",
        h("p", { class: "dim" }, "Shown right away; Save keeps it."),
        h("input", { type: "hidden", id: "s-theme", value: s.theme || "linen" }),
        h("div", { class: "theme-cards", role: "group", "aria-label": "Theme" }, ...THEMES.map(([v, l, d]) => h("button", { type: "button", class: "theme-card", "data-theme-pick": v,
          onclick: () => { $("s-theme").value = v; applyTheme(v); markTheme(); checkSettings(); } }, h("span", { class: "swatch sw-" + v }, h("i"), h("i"), h("i")), h("b", {}, l), h("span", { class: "dim" }, d)))),
        field("Heading font", "For champion names, page titles and section headings.",
          h("select", { id: "s-font", onchange: (e) => applyHeadingFont(e.target.value) },
            ...HEADING_FONTS.map(([v, l]) => h("option", { value: v, selected: (s.heading_font || "inter") === v }, l)))))]),
    page("online", [
      card("Account",
        h("p", { class: "dim" }, "Your match history and chosen clips, on your phone, through your own Supabase project. Full recordings never leave this PC."),
        field("Project URL", "In Supabase: Project Settings > API.", h("input", { type: "text", id: "s-cloud-url", value: s.cloud?.url || "", placeholder: "https://abcd.supabase.co" })),
        field("Public key", "The anon or publishable key, never the service role or secret key.", h("input", { type: "text", id: "s-cloud-key", value: s.cloud?.anon_key || "" })),
        h("div", { id: "cloud-box", class: "cloud-box" }))],
      [card("What goes online",
        h("p", { class: "dim" }, "Clips carry their sound, which can include voice chat or your microphone."),
        field("Upload new matches automatically", "After each match, and every 15 minutes if anything changed. Never during a game.", check("s-cloud-auto", s.cloud?.auto_upload !== false)),
        field("Favorite clips", "As 720p60 copies, about 7 MB for 15 seconds. A clip can stay online after you unstar it if it is recent or set to Always.", check("s-cloud-favs", s.cloud?.clips_favorites !== false)),
        field("Clips from the last … days", "Starred or not; older ones come down by themselves. 0 turns this off.", num("s-cloud-days", s.cloud?.clips_recent_days ?? 7, 0, 365)),
        field("Space for clips (MB)", "Supabase's free plan holds 1 GB. Clips you keep online come first, then favorites, then the newest. 0 means no limit.", num("s-cloud-budget", s.cloud?.clips_budget_mb ?? 900, 0, 100000, 50)),
        h("div", { class: "upload-preview" },
          h("button", { type: "button", onclick: previewUpload }, "Preview clip uploads"),
          h("button", { type: "button", onclick: () => {
            $("s-cloud-favs").checked = false;
            $("s-cloud-days").value = 0;
            checkSettings();
            $("upload-estimate").textContent = "Only clips individually set to Always can upload. Saving may remove other clips from the website.";
          } }, "Turn off automatic clips"),
          h("p", { id: "upload-estimate", class: "dim", role: "status" })))]),
    page("app", [
      card("Riftclips",
        field("Start when I sign in to Windows", "It waits in the tray, so games are recorded without opening it.", check("s-autostart", s.start_with_windows)),
        field("Version", info.version ? `${info.version}${info.version_date ? " · " + new Date(info.version_date).toLocaleDateString([], { year: "numeric", month: "short", day: "numeric" }) : ""}` : "Unknown (built without git)",
          h("button", { type: "button", id: "upd-check", disabled: !info.can_update, onclick: () => checkUpdates(true).catch(fail) }, "Check for updates")),
        h("div", { class: "card-note", id: "upd-result" }, info.can_update ? "" : "Updating from here needs the Riftclips source folder this was built from."),
        field("ffmpeg location", info.ffmpeg_found ? "Found. Leave empty to find it automatically." : "NOT found: recordings cannot be finalized or cut. Install ffmpeg or enter the path to ffmpeg.exe.",
          h("input", { type: "text", id: "s-ffmpeg", value: s.ffmpeg_path || "", placeholder: "automatic" })))]),
    h("div", { class: "save-bar", id: "save-bar", hidden: true }, h("span", { role: "status" }, "Unsaved changes"),
      h("button", { type: "button", onclick: () => { settingsDirty = false; loadSettings().catch(fail); } }, "Discard"),
      h("button", { class: "primary", id: "save-settings", type: "submit" }, "Save")));
  markTheme();
  savedForm = settingsValues();
  settingsDirty = false;
  showSettingsPage(loadPref("settingsPage", "recording"));
  cloudRefresh();
}

function markTheme() {
  for (const b of document.querySelectorAll(".theme-card")) {
    const on = b.dataset.themePick === $("s-theme").value;
    b.classList.toggle("on", on);
    b.setAttribute("aria-pressed", String(on));
  }
}

// ---------------------------------------------------------------- hotkeys

const KEY_DEFAULTS = { mark: "F9", show_ranks: "F7", toggle_page: "Ctrl+X", replay_fullscreen: "F10", replay_close: "F11" };
const HOTKEYS = [ // [input, name in the settings, label, hint]
  ["s-mark", "mark", "Mark this moment", "Adds a marker to the timeline."],
  ["s-ov-ranks-key", "show_ranks", "Show ranks", "While held."],
  ["s-ov-page-key", "toggle_page", "Open or close the in-game page", "During a match."],
  ["s-replay-full", "replay_fullscreen", "Replay: full screen or corner", "During a match; with no replay showing it plays the last one again."],
  ["s-replay-close", "replay_close", "Replay: close", null],
];

/** The name of a pressed key as the recorder knows it (engine/hotkey.rs), or
 *  null for one it can't use. */
function keyName(e) {
  const code = e.code || "";
  if (/^[a-z]$/i.test(e.key)) return e.key.toUpperCase(); // the letter on this keyboard's key
  if (/^F([1-9]|1\d|2[0-4])$/.test(code) || /^Numpad\d$/.test(code)) return code;
  if (/^(Key[A-Z]|Digit\d)$/.test(code)) return code.slice(-1);
  return { Backquote: "`", Space: "Space", Insert: "Insert", Delete: "Delete", Home: "Home", End: "End", PageUp: "PageUp", PageDown: "PageDown",
    ArrowUp: "Up", ArrowDown: "Down", ArrowLeft: "Left", ArrowRight: "Right", Pause: "Pause", ScrollLock: "ScrollLock" }[code] || null;
}
const keyMods = (e) => [e.ctrlKey && "Ctrl", e.altKey && "Alt", e.shiftKey && "Shift", e.metaKey && "Win"].filter(Boolean);

/** A hotkey, set by pressing it. The value lives in a hidden input. */
function keyField(id, name, label, hint, value) {
  const input = h("input", { type: "hidden", id, value });
  const button = h("button", { type: "button", class: "key-in" });
  const reset = h("button", { type: "button", class: "ghost", title: `Back to ${KEY_DEFAULTS[name]}`, onclick: () => set(KEY_DEFAULTS[name]) }, "Reset");
  let listening = false, refused = false;
  const draw = (text) => {
    button.textContent = text || (listening ? "Press a key …" : input.value);
    button.classList.toggle("listening", listening);
    button.setAttribute("aria-label", `${label}: ${button.textContent}`);
    reset.hidden = listening || input.value === KEY_DEFAULTS[name];
  };
  const stop = () => { listening = false; draw(); };
  const set = (v) => { input.value = v; stop(); checkSettings(); };
  button.addEventListener("click", () => { listening = true; refused = false; draw(); });
  button.addEventListener("blur", stop);
  button.addEventListener("keydown", (e) => {
    if (!listening) return; // Enter and Space start it, like any button
    e.preventDefault();
    e.stopPropagation();
    if (e.repeat) return;
    refused = false;
    const mods = keyMods(e);
    if (e.key === "Escape" && !mods.length) return stop();
    if (["Control", "Alt", "AltGraph", "Shift", "Meta"].includes(e.key)) return draw([...mods, "…"].join("+"));
    const key = keyName(e);
    if (!key) { refused = true; return draw("Can't use that key"); }
    set([...mods, key].join("+"));
  });
  // Let go of Ctrl alone: back to waiting. The click a held Space ends with is not a new start.
  button.addEventListener("keyup", (e) => { if (listening) { e.stopPropagation(); if (!refused && !keyMods(e).length) draw(); } else if (e.key === " ") e.preventDefault(); });
  draw();
  return h("div", { class: "field" }, h("div", { class: "name" }, label, hint && h("span", { class: "hint" }, hint)), h("span", { class: "set-btns" }, reset, button), input);
}

/** The first key used for two things, as it is written, or null. */
function keyClash(values) {
  const seen = new Set();
  for (const v of values) { const k = v.trim().toLowerCase(); if (seen.has(k)) return v; seen.add(k); }
  return null;
}

let previewVersion = 0;
async function previewUpload(e) {
  const button = e.currentTarget, out = $("upload-estimate");
  const version = ++previewVersion;
  button.disabled = true;
  out.textContent = "Checking local files…";
  try {
    const [n, bytes, skipped, tracks] = await invoke("preview_upload", {
      favorites: $("s-cloud-favs").checked, days: Number($("s-cloud-days").value), mb: Number($("s-cloud-budget").value),
    });
    if (version !== previewVersion) return;
    const sound = tracks.map((t) => t.replace(/^mix:/, "").split(",").map((s) => SOURCE_NAMES[s] || s).join(" + "));
    out.textContent = n ? `${n} clips eligible · about ${bytesText(bytes)} · audio mixes include ${sound.join(" / ")}.` : "No clips eligible. Only match history will upload.";
    if (skipped) out.textContent += " " + skipped + " over budget.";
  } catch (err) { out.textContent = String(err); }
  finally { button.disabled = false; }
}

let savedForm = new Map(), settingsDirty = false;
function settingsValues() {
  return new Map([...$("settings-form").querySelectorAll("[id^='s-']")]
    .filter((el) => el.matches("input,select,textarea"))
    .map((el) => [el.id, el.type === "checkbox" ? el.checked : el.value]));
}
function checkSettings() {
  previewVersion++;
  $("upload-estimate").textContent = "";
  settingsDirty = [...settingsValues()].some(([key, value]) => savedForm.get(key) !== value);
  const clash = keyClash(HOTKEYS.map(([id]) => $(id).value));
  $("key-clash").textContent = clash ? `${clash} is used for two things. Give each its own key.` : "";
  $("save-bar").hidden = !settingsDirty;
  $("save-settings").disabled = !!clash;
}
for (const event of ["change", "input"]) $("settings-form").addEventListener(event, checkSettings);

$("settings-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const s = structuredClone(state.settings); // keeps fields this screen does not show
  const n = (id) => Number($(id).value);
  s.record_enabled = $("s-record").checked;
  s.ignore_practice_tool = $("s-ignore-practice").checked;
  s.start_with_windows = $("s-autostart").checked;
  s.open_on_champ_select = $("s-cs-open").checked;
  s.heading_font = $("s-font").value;
  s.theme = $("s-theme").value;
  s.archive_dir = $("s-archive").value.trim().replace(/^"|"$/g, "") || null;
  s.fps = n("s-fps");
  s.audio = { ...(s.audio || {}), whole_computer: $("s-audio-whole").checked, discord: $("s-audio-discord").checked, mic: $("s-audio-mic").checked,
    game_volume: Math.round(n("s-audio-game-vol")), discord_volume: Math.round(n("s-audio-discord-vol")), mic_volume: Math.round(n("s-audio-mic-vol")),
    system_volume: Math.round(n("s-audio-whole-vol")), mic_device: $("s-audio-mic-dev").value };
  s.bitrate_kbps = Math.round(n("s-bitrate") * 1000);
  s.auto_clips = { ...s.auto_clips, enabled: $("s-auto").checked, kills: $("s-kills").checked, deaths: $("s-deaths").checked, assists: $("s-assists").checked, objectives: $("s-objectives").checked, pad_before: n("s-before"), pad_after: n("s-after") };
  s.keep_recent_recordings = Math.round(n("s-keep"));
  s.retention_days = Math.round(n("s-days"));
  s.max_recordings_gb = Math.round(n("s-gb"));
  s.hotkeys = { ...s.hotkeys, mark: $("s-mark").value.trim() || "F9",
    replay_fullscreen: $("s-replay-full").value.trim() || "F10", replay_close: $("s-replay-close").value.trim() || "F11" };
  s.hotkeys.show_ranks = $("s-ov-ranks-key").value.trim() || "F7";
  s.hotkeys.toggle_page = $("s-ov-page-key").value.trim() || "Ctrl+X";
  s.overlay = { ...s.overlay, ranks_enabled: $("s-ov-ranks").checked, gold_enabled: $("s-ov-gold").checked, page_enabled: $("s-ov-page").checked, scale: n("s-ov-scale"),
    scoreboard: { x: n("s-sb-x") / 100, first_row: n("s-sb-first") / 100, row_step: n("s-sb-step") / 100, total_y: n("s-sb-total") / 100 } };
  s.replay = { ...s.replay, enabled: $("s-replay").checked, length_secs: n("s-replay-len"), corner: $("s-replay-corner").value, size_pct: n("s-replay-size") };
  s.ffmpeg_path = $("s-ffmpeg").value.trim() || null;
  s.cloud = { ...s.cloud, url: $("s-cloud-url").value.trim(), anon_key: $("s-cloud-key").value.trim(), auto_upload: $("s-cloud-auto").checked,
    clips_favorites: $("s-cloud-favs").checked, clips_recent_days: Math.max(0, Math.round(n("s-cloud-days"))), clips_budget_mb: Math.max(0, Math.round(n("s-cloud-budget"))) };
  try {
    const warning = await invoke("save_settings", { settings: s });
    if (warning) toast(warning, true); else toast("Settings saved");
    await loadSettings();
    await loadLibrary().catch(() => {});
  } catch (err) { fail(err); }
});

// ================================================================ online history

/** The sign-in step shown while signed out: "email" or "code". */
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
      if (settingsDirty) return toast("Save your upload settings before signing in.", true);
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
  if (st.busy) line = st.total ? `Uploading ${st.stage === "clips" ? "clips" : "matches"} … ${n(st.done)} of ${n(st.total)}` : "Looking for changes …";
  else if (st.last_error) line = st.last_error;
  else if (st.last_sync) line = `${st.last_result}, ${new Date(st.last_sync * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}.`;
  else line = "";
  box.replaceChildren(
    h("div", { class: "card-note" }, `Signed in as ${st.email}. ${n(st.uploaded)} match${st.uploaded === 1 ? "" : "es"} online` +
      (st.clips_online ? `, and ${n(st.clips_online)} clip${st.clips_online === 1 ? "" : "s"} (${(st.clips_bytes / 1048576).toFixed(0)} MB).` : ".")),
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

// ================================================================ re-cut clips

async function recutClips() {
  const btn = $("recut"), out = $("recut-result");
  btn.disabled = true;
  out.textContent = "Looking for clips to cut again …";
  let unlisten = null;
  if (tauri.event) unlisten = await tauri.event.listen("recut-progress", (e) => {
    const [done, total] = e.payload;
    out.textContent = total ? `Cutting clips again … ${done.toLocaleString()} of ${total.toLocaleString()}` : "";
  }).catch(() => null);
  try {
    const r = await invoke("recut_clips");
    const n = (x, one, many) => `${x.toLocaleString()} ${x === 1 ? one : many}`;
    const parts = [];
    parts.push(r.recut ? `${n(r.recut, "clip", "clips")} cut again, now in sync.` : "No clips could be cut again.");
    if (r.no_recording) parts.push(`${n(r.no_recording, "clip has", "clips have")} no full recording left to cut from and stay as they are.`);
    if (r.failed.length) parts.push(`${n(r.failed.length, "clip", "clips")} could not be replaced (if one is playing, close it and try again): ${r.failed.slice(0, 3).join("; ")}`);
    out.textContent = parts.join(" ");
    toast(parts[0]);
    state.gridDirty = true;
    if (state.selectedId !== null) await refreshDetails();
  } catch (e) {
    out.textContent = "";
    throw e;
  } finally {
    btn.disabled = false;
    if (unlisten) unlisten();
  }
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
    const stage = p.stage === "Making thumbnails" ? "Making thumbnails (clips are already in the library)" : "Moving clips";
    step.textContent = `${stage}: ${p.done.toLocaleString()} of ${p.total.toLocaleString()}` + (p.game_start ? ` · game of ${new Date(p.game_start * 1000).toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" })}` : "");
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
  state.gridDirty = true;
  // Fill in champions straight away if the League client is open.
  fillChampions().catch(() => { const out = $("op-fill-result"); if (out) out.textContent = "Open the League client and press Fill in champions to add the champion to each imported match."; });
}

// ================================================================ updates

let lastUpdate = null;

function showUpdate(r) {
  lastUpdate = r;
  const pill = $("update-pill");
  const ok = r && r.Ok;
  pill.hidden = !(ok && ok.behind > 0);
  if (ok && ok.behind > 0) pill.lastElementChild.textContent = `Update available (${ok.behind})`;
  const box = $("upd-result");
  if (!box) return;
  if (!r) { box.textContent = ""; return; }
  if (r.Err) { box.replaceChildren(h("span", { class: "down" }, r.Err)); return; }
  if (!ok.behind) { box.textContent = `Up to date (checked ${new Date(ok.checked_at * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}).`; return; }
  const shown = ok.changes.slice(0, 10);
  box.replaceChildren(
    h("div", { class: "upd-head" }, `${ok.behind} update${ok.behind === 1 ? "" : "s"} on ${ok.upstream}:`),
    h("ul", { class: "upd-list" }, ...shown.map((c) => h("li", {}, c.subject, h("span", { class: "dim" }, `  ${c.when}`))),
      ok.behind > shown.length ? h("li", { class: "dim" }, `and ${ok.behind - shown.length} more`) : null),
    h("button", { type: "button", class: "primary", onclick: () => installUpdate().catch(fail) }, "Update now"));
}

async function checkUpdates(now) {
  const box = $("upd-result");
  if (now && box) box.textContent = "Checking …";
  try {
    const r = now ? { Ok: await invoke("update_check") } : await invoke("update_status");
    showUpdate(r);
  } catch (e) {
    if (now) showUpdate({ Err: String(e && e.message ? e.message : e) });
  }
}

async function installUpdate() {
  const go = await confirmBox("Install the update?",
    "Riftclips closes, the new version is downloaded and built in a PowerShell window (a few minutes; you can watch it), and Riftclips starts again on its own. Recordings and settings are kept.",
    "Update now");
  if (!go) return;
  await invoke("update_install");
  toast("Updating: a PowerShell window shows the progress.");
}

$("update-pill").addEventListener("click", () => {
  openSettingsPage("app");
  setTimeout(() => { const el = $("upd-result"); if (el) { el.scrollIntoView({ block: "center", behavior: "smooth" }); showUpdate(lastUpdate); } }, 300);
});
// The app checks in the background; pick up its result now and then.
setInterval(() => { if (!document.hidden) checkUpdates(false); }, 10 * 60 * 1000);

// ================================================================ start

window.addEventListener("focus", () => {
  if (state.tab === "home") loadMatches().then(renderHome).catch(fail);
  if (state.tab === "matches") loadMatches().catch(fail);
  if (state.tab === "clips") loadLibrary().then(() => state.gridDirty && loadClips()).catch(fail);
});

(async () => {
  Nav.init();
  try {
    const settings = await invoke("get_settings");
    applyHeadingFont(settings.heading_font);
    applyTheme(settings.theme);
    state.settings = settings;
    state.padBefore = settings.auto_clips.pad_before;
    state.padAfter = settings.auto_clips.pad_after;
  } catch (_) { /* defaults are fine */ }
  await pollStatus();
  await loadMatches().catch(fail);
  showTab("home");
  await pollChampSelect();
  checkUpdates(false);
  // Opened for champ select, or switched to it while open.
  try {
    const tab = await invoke("take_start_tab");
    if (tab) showTab(tab);
  } catch (_) { /* fine */ }
  if (tauri.event) tauri.event.listen("show-tab", (e) => showTab(e.payload)).catch(() => {});
})();
