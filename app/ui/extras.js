// Parts of the library window shared by both looks: trends in Match history,
// copying a clip for Discord, the Storage page and "What's new" after an
// update. They use the helpers each look's app.js defines (h, $, invoke,
// toast, fail, openModal, closeModal, confirmBox, showTab, trashDays).
/* global h, $, invoke, toast, fail, openModal, closeModal, confirmBox, showTab, trashDays, loadPref, savePref, isLeague, loadMatches, modeOf, gameName, shortDate, state, tauri, champIcon, wantIcons, openMatch, openClipPlayer, playerMenu, queueKey, renderHistory, RiftInsights, closeSiteMenu, closeSiteMenuOutside, selectMatch, audioSyncDialog, editVideoKind, deleteDialog, matchName, renderMatchList, refreshDetails */
/* exported copyForDiscord, insightsOptions, lpChip, driftDialog, clipSyncDialog, matchActions, playerGrip, listenOptions, listenTo, listening, stopTrack, pickIconUrl, audioCard, readAudioCard, clipAudioDialog, clipWebDialog, audioPresets, clipAudioLabel, defaultPreset, clipTracks, clipSoundSelect, loadAudioDevices, insightsCard, otherGamesCard, renderCustomGames, loadWindows, recutOne, recutDialog, renderStorage, showWhatsNew, whatsNewDialog, accountMoveRow, modeFixRow, modeButton, riotCard, fillFromRiot */
"use strict";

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
      h("button", { type: "button", class: "ghost", onclick: () => setModeDialog(matches).catch(fail) }, "Set mode …")));
}

/** In a match's header: its mode, with a click to change it. */
function modeButton(m) {
  const mode = modeOf(m);
  if (m.game === "custom") return null;
  return h("button", { type: "button", class: "ghost vk-btn mode-btn", title: "Click to set this game's mode", onclick: () => setModeDialog([m]).catch(fail) },
    vague(mode) ? "Set mode" : "Mode", " ✎");
}

// ---- right-click a match

/** A menu of actions at the pointer: items { label, run, disabled, why } or "-" for a line. */
function actionMenu(e, title, items) {
  e.preventDefault(); e.stopPropagation();
  closeSiteMenu();
  const menu = h("div", { class: "site-menu", id: "site-menu", role: "menu" },
    title ? h("div", { class: "sm-title" }, title) : null,
    ...items.filter(Boolean).map((it) => it === "-" ? h("div", { class: "sm-sep" }) : it.header ? h("div", { class: "sm-title sm-head" }, it.header) :
      h("button", { type: "button", class: [it.danger ? "danger" : "", it.checked ? "checked" : "", it.checked !== undefined ? "check" : ""].join(" ").trim() || null, role: it.checked !== undefined ? "menuitemradio" : null, "aria-checked": it.checked !== undefined ? String(!!it.checked) : null, disabled: !!it.disabled, title: it.disabled ? it.why || "" : it.title || "",
        onclick: () => { closeSiteMenu(); Promise.resolve().then(it.run).catch(fail); } }, it.label)));
  document.body.append(menu);
  const r = menu.getBoundingClientRect();
  menu.style.left = Math.min(e.clientX, window.innerWidth - r.width - 8) + "px";
  menu.style.top = Math.max(8, Math.min(e.clientY, window.innerHeight - r.height - 8)) + "px";
  setTimeout(() => document.addEventListener("pointerdown", closeSiteMenuOutside, true), 0);
}

/** Right-click a match in the list: everything about its video and the game
 *  in one place. The match is opened first (the actions work on it there). */
async function matchActions(e, m) {
  e.preventDefault();
  const at = { clientX: e.clientX, clientY: e.clientY, preventDefault() {}, stopPropagation() {} };
  if (state.selectedId !== m.id || !state.details || state.details.match.id !== m.id) {
    // The Home look loads the match without leaving the page.
    if (typeof window.forkMenuOpen === "function") await window.forkMenuOpen(m.id);
    else {
      if (state.tab !== "matches") showTab("matches");
      await selectMatch(m.id);
    }
  }
  const d = state.details, row = d.match;
  const live = state.status.match_id === m.id;
  const own = !row.source;
  const hasVideo = !!(row.recording_path || d.clips.length);
  const noVideo = "This match has no video.";
  const league = isLeague(m);
  actionMenu(at, matchName(m), [
    { label: "Audio sync …", run: () => audioSyncDialog(m.id), disabled: live || !hasVideo, why: live ? "Still being recorded." : noVideo },
    own ? { label: "Fix drift …", run: () => driftDialog(m.id), disabled: live || !row.recording_path, why: live ? "Still being recorded." : "The full recording is gone." } : null,
    { label: "What the video is …", run: () => editVideoKind(row), disabled: live || !hasVideo, why: noVideo },
    { label: "Show file in Explorer", run: () => invoke("show_in_folder", { path: row.recording_path || d.clips[0].path }), disabled: !hasVideo, why: noVideo },
    own ? { label: "Re-cut its clips in sync", title: "Cut this match's clips again from the full recording, so their sound is in step with the picture",
      run: () => recutOne({ matchId: m.id }, async () => { state.allClips = await invoke("list_clips"); await selectMatch(m.id); }),
      disabled: live || !row.recording_path || !d.clips.some((c) => !c.source), why: live ? "Still being recorded." : !row.recording_path ? "The full recording is gone." : "No clips Riftclips made." } : null,
    typeof changeAllClipsSound === "function" ? { label: "Clips' sound …", title: "Give every clip of this match the same sound",
      run: () => clipsSoundDialog(), disabled: live || !clipsWithTracks(d).length, why: live ? "Still being recorded." : "No clips with separate sound tracks." } : null,
    typeof makeClipsFromMoments === "function" && row.recording_path && ["", "full"].includes(row.video_kind || "") && d.events.some((e) => !["game_start", "game_end"].includes(e.type))
      ? { label: d.clips.length ? "Make clips of missing moments" : "Make clips from its moments", title: "Cut highlight clips from this game's moments (by your Automatic clips rules)", run: () => makeClipsFromMoments([row.id]).catch(fail), disabled: live, why: "Still being recorded." } : null,
    league && typeof scanRecordings === "function" && row.recording_path && !d.events.some((e) => ["champion_kill", "turret"].includes(e.type))
      ? { label: "Find moments by sound", title: "An old recording without moments: find kills and turrets by their sound and deaths by the grey screen, then make clips", run: () => scanRecordings([row.id]).catch(fail), disabled: live, why: "Still being recorded." } : null,
    typeof undoFoundMoments === "function" && d.events.some((e) => isFoundMoment(e))
      ? { label: "Undo found moments …", title: "Remove the moments found by sound or the grey screen, with the clips made only from them", run: () => undoFoundMoments(row.id).catch(fail) } : null,
    league ? { label: "Read the game's details again", title: "Ask the League client for this game's deaths, build path and gold now",
      run: () => { invoke("fetch_details").catch(fail); toast("Checking the League client for game details …"); }, disabled: live, why: "Still being played." } : null,
    "-",
    { label: "Set the mode …", run: () => setModeDialog([m]), disabled: live, why: "Still being played." },
    { label: "Set whether you won …", run: () => setResultDialog([m]), disabled: live, why: "Still being played." },
    league ? { label: "Champion and K/D/A …", run: () => statsDialog(m), disabled: live, why: "Still being played." } : null,
    "-",
    typeof runDelete === "function" && own ? { label: "Delete just the full recording …", title: "Frees space; the clips and timeline stay",
      run: async () => { if (await confirmBox("Delete the full recording?", "The match, its timeline and its clips stay. Only the full recording is deleted.", "Delete recording")) await runDelete("recording").catch(fail); },
      disabled: live || !row.recording_path, why: live ? "Still being recorded." : "The full recording is already gone." } : null,
    { label: "Delete …", run: () => deleteDialog(), disabled: live, why: "Still being recorded." },
  ]);
}

/** The open match's clips whose sound can be made again (Riftclips' own,
 *  with separate tracks). */
function clipsWithTracks(d) {
  return d.clips.filter((x) => !x.source && x.file_offset == null && x.audio_tracks && x.audio_tracks.length > 1);
}

/** Pick one sound for every clip of the open match. */
function clipsSoundDialog() {
  const d = state.details;
  const clips = clipsWithTracks(d);
  const tracks = d.match.audio_tracks && d.match.audio_tracks.length > 1 ? d.match.audio_tracks : clips[0].audio_tracks;
  const keys = audioPresets(tracks).filter((k) => k !== "game_discord")
    .map((k, i) => [k, i, presetSources(k, trackSources(tracks)).length]).sort((a, b) => a[2] - b[2] || a[1] - b[1]).map(([k]) => k);
  openModal(false, h("h3", {}, "Clips' sound"),
    h("div", { class: "sub" }, `Give all ${clips.length} clip${clips.length === 1 ? "" : "s"} of this match one sound. Each is made again from its tracks.`),
    h("div", { class: "btns", style: "flex-direction:column;align-items:stretch" },
      ...keys.map((k) => h("button", { onclick: () => { closeModal(); changeAllClipsSound(k, true).catch(fail); } }, audioLabel(k))),
      h("button", { class: "ghost", onclick: closeModal }, "Cancel")));
}

/** Re-cut clips: every clip that can be cut again, searchable, each with a
 *  checkbox; only the ones ticked are cut again. `onlyMatch` ticks one
 *  match's clips to start with. */
async function recutDialog(onlyMatch) {
  const [clips, matches] = await Promise.all([invoke("list_clips"), invoke("list_matches")]);
  const byId = new Map(matches.map((m) => [m.id, m]));
  // Clips Riftclips made, whose match still has its full recording.
  const can = clips.filter((c) => !c.source && !c.file_offset && c.match_id !== null && byId.get(c.match_id) && byId.get(c.match_id).recording_path)
    .sort((a, b) => b.created_at - a.created_at);
  const left = clips.filter((c) => !c.source && !c.file_offset).length - can.length;
  if (!can.length) return toast("No clips can be cut again: their full recordings are no longer kept.");
  const picked = new Set(onlyMatch ? can.filter((c) => c.match_id === onlyMatch).map((c) => c.id) : []);
  const search = h("input", { type: "search", placeholder: "Search by title, champion, mode or date", style: "width:100%" });
  const list = h("div", { class: "recut-list" });
  const go = h("button", { class: "primary" });
  const label = (c) => {
    const m = byId.get(c.match_id);
    return [c.title || "Clip", m && (m.champion || gameName(m)), m && queueKey(m), new Date(c.created_at * 1000).toLocaleDateString()].filter(Boolean).join(" · ");
  };
  const shown = () => {
    const q = search.value.trim().toLowerCase();
    return q ? can.filter((c) => label(c).toLowerCase().includes(q)) : can;
  };
  const draw = () => {
    const rows = shown();
    list.replaceChildren(...rows.slice(0, 400).map((c) => h("label", { class: "recut-row" },
      h("input", { type: "checkbox", checked: picked.has(c.id), onchange: (e) => { if (e.target.checked) picked.add(c.id); else picked.delete(c.id); count(); } }),
      h("span", {}, label(c)))),
    rows.length > 400 ? h("div", { class: "dim" }, `… and ${rows.length - 400} more; search to narrow it down.`) : null,
    rows.length ? null : h("div", { class: "dim" }, "No clip matches."));
    count();
  };
  const count = () => { go.textContent = `Re-cut ${picked.size} clip${picked.size === 1 ? "" : "s"}`; go.disabled = !picked.size; };
  search.addEventListener("input", draw);
  const all = (on) => { for (const c of shown()) { if (on) picked.add(c.id); else picked.delete(c.id); } draw(); };
  const ok = await new Promise((resolve) => {
    go.onclick = () => resolve(true);
    openModal(false,
      h("h3", {}, "Re-cut clips in sync"),
      h("div", { class: "sub" }, "Cuts the clips you tick again from their match's full recording (fixing drift in it first), so the sound is in step with the picture. Each clip's own Audio sync goes back to 0.",
        left > 0 ? ` ${left} other clip${left === 1 ? " has" : "s have"} no full recording left and can only be fixed with Audio sync.` : ""),
      search,
      h("div", { class: "recut-tools" }, h("button", { onclick: () => all(true) }, "Tick all shown"), h("button", { class: "ghost", onclick: () => all(false) }, "Untick all shown")),
      list,
      h("div", { class: "btns" }, h("button", { onclick: () => resolve(false) }, "Cancel"), go));
    draw();
    search.focus();
  });
  closeModal();
  if (!ok || !picked.size) return;
  await recutOne({ clipIds: [...picked] }, async () => {
    state.allClips = await invoke("list_clips");
    if (state.selectedId !== null && typeof refreshDetails === "function") await refreshDetails();
  });
}

/** Re-cut one match's clips, or one clip, from its full recording (so the
 *  sound is in step), then `after()`. */
async function recutOne(which, after) {
  for (const v of document.querySelectorAll("video")) { v.dataset.released = "1"; v.pause(); v.removeAttribute("src"); v.load(); }
  toast(which.clipId ? "Cutting the clip again …" : which.clipIds ? `Cutting ${which.clipIds.length} clip${which.clipIds.length === 1 ? "" : "s"} again …` : "Cutting this match's clips again …");
  try {
    const r = await invoke("recut_clips", which);
    const msg = r.recut
      ? `${r.recut} clip${r.recut === 1 ? "" : "s"} cut again, now in sync.`
      : r.no_recording ? "Its full recording is no longer kept, so it cannot be cut again (use Audio sync on the clip instead)."
        : r.failed.length ? `Could not cut it again: ${r.failed[0]}` : "Nothing to cut again (clips from Insights stay as they are).";
    toast(msg);
  } catch (e) {
    fail(e);
  }
  if (after) await after();
}

/** Set a match's champion and K/D/A by hand. */
async function statsDialog(m) {
  const num = (v) => h("input", { type: "number", min: 0, max: 999, value: v || 0, style: "width:70px" });
  const champ = h("input", { type: "text", value: m.champion || "", list: "champ-names", placeholder: "Champion", style: "width:180px" });
  const k = num(m.kills), d = num(m.deaths), a = num(m.assists);
  const names = [...new Set(state.matches.filter(isLeague).map((x) => x.champion).filter(Boolean))].sort();
  const go = await new Promise((resolve) => {
    openModal(false,
      h("h3", {}, "Champion and K/D/A"),
      h("div", { class: "sub" }, "Saved on the game: it counts in your stats, trends and the Champions card."),
      h("datalist", { id: "champ-names" }, ...names.map((n) => h("option", { value: n }))),
      h("div", { class: "field-row", style: "display:flex;gap:8px;align-items:center;flex-wrap:wrap" }, champ),
      h("div", { class: "field-row", style: "display:flex;gap:6px;align-items:center" }, k, "/", d, "/", a, h("span", { class: "dim" }, "kills / deaths / assists")),
      h("div", { class: "btns" }, h("button", { onclick: () => resolve(false) }, "Cancel"), h("button", { class: "primary", onclick: () => resolve(true) }, "Save")));
  });
  closeModal();
  if (!go) return;
  await invoke("edit_match_stats", { matchId: m.id, champion: champ.value, kills: Number(k.value) || 0, deaths: Number(d.value) || 0, assists: Number(a.value) || 0 });
  toast("Saved");
  await loadMatches();
  if (typeof renderMatchList === "function") renderMatchList();
  if (typeof refreshDetails === "function" && state.selectedId === m.id) await refreshDetails();
}

/** "Audio sync" for one clip: move its own sound (its file only), then
 *  `after()` (to load it fresh). */
async function clipSyncDialog(c, after) {
  if (c.source || c.file_offset) return toast("Only clips Riftclips made have their own Audio sync; for this one use Audio sync on its match.");
  const current = await invoke("clip_audio_sync", { clipId: c.id });
  const input = h("input", { type: "number", value: Math.round(current), step: 10, min: -5000, max: 5000, style: "width:110px" });
  const nudge = (ms) => { input.value = String(Math.max(-5000, Math.min(5000, (Number(input.value) || 0) + ms))); };
  const go = await new Promise((resolve) => {
    openModal(false,
      h("h3", {}, "Audio sync for this clip"),
      h("div", { class: "sub" }, "Moves the sound of this clip only (its own file), not its match or other clips. A positive number makes the sound come earlier, a negative one later. It adds to any move made for the whole match."),
      h("div", { class: "field-row", style: "display:flex;gap:6px;align-items:center;flex-wrap:wrap" },
        h("button", { onclick: () => nudge(-100) }, "−100"), h("button", { onclick: () => nudge(-10) }, "−10"),
        input, h("span", { class: "dim" }, "ms"),
        h("button", { onclick: () => nudge(10) }, "+10"), h("button", { onclick: () => nudge(100) }, "+100"),
        h("button", { class: "ghost", onclick: () => { input.value = "0"; } }, "As recorded")),
      h("div", { class: "btns" }, h("button", { onclick: () => resolve(false) }, "Cancel"), h("button", { class: "primary", onclick: () => resolve(true) }, "Apply")));
  });
  closeModal();
  const ms = Number(input.value);
  if (!go || !isFinite(ms) || ms === current) return;
  // Let go of the clip in any player so its file can be rewritten.
  for (const v of document.querySelectorAll("video")) { v.dataset.released = "1"; v.pause(); v.removeAttribute("src"); v.load(); }
  toast("Moving the clip's sound …");
  try {
    await invoke("set_clip_audio_sync", { clipId: c.id, totalMs: ms });
    toast(ms ? `Clip sound ${ms > 0 ? "earlier" : "later"} by ${Math.abs(ms)} ms` : "Clip sound back as recorded");
  } catch (e) {
    fail(e);
  }
  if (after) await after();
}

/** "Fix drift …" on a match page: measure how far the sound falls behind by
 *  the end of an old recording, and stretch the picture back in line. */
async function driftDialog(matchId) {
  let r;
  try {
    r = await invoke("fix_drift", { matchId, apply: false });
  } catch (e) {
    return toast(String(e));
  }
  const behind = r.behind_at_end;
  if (r.timed) {
    return toast("This game was recorded with every frame timed (0.2.34 and later): its sound cannot drift, so there is nothing to fix. If it is off by the same amount all game, use Audio sync.");
  }
  const none = Math.abs(behind) < 0.3;
  const go = await new Promise((resolve) => {
    openModal(false,
      h("h3", {}, "Fix drift"),
      h("div", { class: "sub" }, `The picture lasts ${r.picture.toFixed(1)} s and the sound ${r.sound.toFixed(1)} s. `,
        none ? "They match, so the sound does not drift in this recording. If it is off by the same amount all game, use Audio sync instead."
          : `By the end the sound is ${Math.abs(behind).toFixed(1)} s ${behind > 0 ? "behind" : "ahead of"} the picture. Fixing stretches the picture's timing to the sound's length (no quality is lost), in the recording and its clips. It takes a moment for a long game.`),
      h("div", { class: "btns" }, h("button", { onclick: () => resolve(false) }, none ? "Close" : "Cancel"),
        none ? null : h("button", { class: "primary", onclick: () => resolve(true) }, "Fix it")));
  });
  closeModal();
  if (!go) return;
  // Let go of the video so the files can be rewritten (Windows does not let
  // a file being played be replaced).
  const video = document.querySelector("video");
  if (video) { video.dataset.released = "1"; video.pause(); video.removeAttribute("src"); video.load(); }
  const step = h("div", { class: "sub" }, `Fixing the recording and its clips … (a long game takes a minute)`);
  const title = h("h3", {}, "Fixing the drift");
  const close = h("button", { class: "primary", disabled: true, onclick: () => closeModal() }, "OK");
  openModal(false, title, step, h("div", { class: "btns" }, close));
  try {
    const done = await invoke("fix_drift", { matchId, apply: true });
    title.textContent = "Drift fixed";
    step.textContent = `${done.fixed} file${done.fixed === 1 ? "" : "s"} now keep the sound in line with the picture to the end.`;
  } catch (e) {
    title.textContent = "Could not fix the drift";
    step.textContent = String(e && e.message ? e.message : e);
    step.classList.add("down");
  }
  close.disabled = false;
  if (typeof openMatch === "function") openMatch(matchId);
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

async function renderStorage() {
  const box = $("storage");
  box.replaceChildren(h("div", { class: "page-head" }, h("h1", {}, "Storage")), h("div", { class: "dim" }, "Adding up your files …"));
  let all;
  try { all = await invoke("storage_report"); } catch (e) { fail(e); return; }
  // Whose files: Riftclips' own, Insights Capture's, or both together.
  const view = ["riftclips", "insights", "both"].includes(loadPref("storageView", "riftclips")) ? loadPref("storageView", "riftclips") : "riftclips";
  const ours = view !== "insights";
  const r = view === "both" || !all[view] ? all : { ...all[view], trash: all.trash, free_bytes: all.free_bytes, folder: all.folder };
  const total = r.recordings.bytes + r.clips.bytes + (ours ? r.trash.bytes : 0);
  const partTotal = (p) => p ? p.recordings.bytes + p.clips.bytes : 0;
  const switcher = h("div", { class: "seg st-view" }, ...[["riftclips", "Riftclips", partTotal(all.riftclips) + all.trash.bytes], ["insights", "Insights Capture", partTotal(all.insights)], ["both", "Both", partTotal(all.riftclips) + partTotal(all.insights) + all.trash.bytes]]
    .map(([v, label, bytes]) => h("button", { class: v === view ? "active" : "", onclick: () => { savePref("storageView", v); renderStorage(); } }, label, h("span", { class: "n num" }, bytesText(bytes)))));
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
  const recLabel = view === "insights" ? "Videos" : view === "both" ? "Recordings and videos" : "Full recordings";
  box.replaceChildren(...[
    h("div", { class: "page-head" }, h("h1", {}, "Storage"), h("span", { class: "dim" }, view === "insights" ? "Insights Capture's own files" : r.folder)),
    switcher,
    h("div", { class: "st-tiles" },
      tile(view === "insights" ? "All of Insights" : "Everything", { bytes: total, files: r.recordings.files + r.clips.files + (ours ? r.trash.files : 0) }),
      tile(recLabel, r.recordings),
      tile(view === "insights" ? "Clips from its videos" : "Clips", r.clips),
      ours ? tile("In the Trash", r.trash, r.trash.files ? `${r.trash.files} file${r.trash.files === 1 ? "" : "s"} · deleted for good later` : "Empty") : null,
      ours && r.free_bytes !== null && r.free_bytes !== undefined ? tile("Free on this drive", { bytes: r.free_bytes, files: 0 }, "Where new recordings go") : null),
    h("div", { class: "st-legend dim" }, h("i", { class: "rec" }), recLabel, h("i", { class: "clp" }), "Clips"),
    h("div", { class: "row2 st-tables" }, table("By game", r.by_game), table("By month", r.by_month)),
    !ours ? null : h("div", { class: "card st-clean" },
      h("h3", {}, "Clean up"),
      h("p", { class: "dim" }, "Delete the full recordings of older matches. The matches, their moments and their clips stay, so you keep your best plays and free most of the space."),
      h("div", { class: "st-clean-row" }, h("span", {}, "Full recordings older than"), days, run),
      result,
      r.trash.files ? h("p", { class: "dim" }, "Deleted files wait in the Trash before they are gone. ",
        h("a", { href: "#", onclick: (e) => { e.preventDefault(); showTab("trash"); } }, "Open the Trash"), " to empty it now.") : null),
    ours ? h("div", { id: "st-stray" }) : null,
    ours ? driftCard() : null,
    h("div", { class: "home-look", id: "st-more" }, h("div", { class: "dim" }, "Looking at recordings and what is online …"))].filter(Boolean));
  if (ours) check().catch(fail);
  if (ours) strayClipsCard(r.folder).catch(() => {});
  invoke("storage_overview").then((st) => {
    const more = $("st-more");
    if (more) more.replaceChildren(h("div", { class: "st-grid" }, ...[
      ours ? largestRecordingsCard(st, renderStorage) : null,
      view !== "riftclips" ? insightsVideosCard(st.insights_videos || []) : null,
      ours ? clipTracksCard(st, renderStorage) : null,
      ours ? onlineStorageCard(st.online, renderStorage) : null].filter(Boolean)));
  }).catch((e) => { const more = $("st-more"); if (more) more.replaceChildren(h("div", { class: "dim" }, String(e))); });
}

// ---- Storage: largest full recordings and what is online (as in the Home
// look's Storage page; its styles are under .home-look).

const fxStorageSel = new Set();
let fxStorageAll = false;

/** The full recordings, largest first, deletable one by one or several. */
function largestRecordingsCard(st, rerender) {
  const recs = st.recordings;
  for (const id of [...fxStorageSel]) if (!recs.some((r) => r.match_id === id)) fxStorageSel.delete(id);
  const biggest = Math.max(1, ...recs.map((r) => r.bytes));
  const shown = fxStorageAll ? recs : recs.slice(0, 25);
  const selBytes = recs.filter((r) => fxStorageSel.has(r.match_id)).reduce((n, r) => n + r.bytes, 0);
  const delSelected = h("button", { class: "danger", disabled: !fxStorageSel.size, onclick: async () => {
    const ids = [...fxStorageSel];
    if (!(await confirmBox(`Delete ${ids.length} full recording${ids.length === 1 ? "" : "s"}?`, `Frees ${bytesText(selBytes)}. The matches, their timelines and their clips stay; you can no longer cut new clips from them or watch them in full. This skips the Trash.`, "Delete recordings"))) return;
    try { const r = await invoke("delete_recordings", { ids }); const n = typeof r === "number" ? r : r.count; fxStorageSel.clear(); toast(`Deleted ${n} recording${n === 1 ? "" : "s"}` + (r.failed && r.failed.length ? ` · ${r.failed.join("; ")}` : ""), !!(r.failed && r.failed.length)); await loadMatches(); rerender(); } catch (e) { fail(e); }
  } }, fxStorageSel.size ? `Delete ${fxStorageSel.size} (${bytesText(selBytes)})` : "Delete selected");
  const allBox = h("input", { type: "checkbox", title: "Select all shown", checked: shown.length > 0 && shown.every((r) => r.live || fxStorageSel.has(r.match_id)),
    onchange: (e) => { for (const r of shown) if (!r.live) (e.target.checked ? fxStorageSel.add(r.match_id) : fxStorageSel.delete(r.match_id)); rerender(); } });
  const rows = shown.map((r) => {
    const box = h("input", { type: "checkbox", checked: fxStorageSel.has(r.match_id), disabled: r.live, "aria-label": `Select ${r.champion || "match"}`,
      onchange: (e) => { e.target.checked ? fxStorageSel.add(r.match_id) : fxStorageSel.delete(r.match_id); rerender(); } });
    const bar = h("i"); bar.style.width = `${Math.round((100 * r.bytes) / biggest)}%`;
    return h("div", { class: "st-row" + (fxStorageSel.has(r.match_id) ? " on" : "") },
      box,
      h("span", { class: "st-what", onclick: () => openMatch(r.match_id) }, champIcon(r.champion), h("span", {}, h("b", {}, r.champion || "Unknown champion"),
        h("span", { class: "dim num" }, [r.result === "win" ? "Victory" : r.result === "loss" ? "Defeat" : "", r.queue, shortDate(r.started_at)].filter(Boolean).join(" · ")))),
      h("span", { class: "dim num" }, r.live ? "Recording now" : `${r.clips} clip${r.clips === 1 ? "" : "s"}`),
      h("span", { class: "st-size" }, h("span", { class: "st-mini" }, bar), h("b", { class: "num" }, bytesText(r.bytes))),
      h("button", { class: "ghost", disabled: r.live, onclick: async () => {
        if (!(await confirmBox("Delete this full recording?", `Frees ${bytesText(r.bytes)}. The match, its timeline and its clips stay. This skips the Trash.`, "Delete recording"))) return;
        try { await invoke("delete_recordings", { ids: [r.match_id] }); toast("Recording deleted"); await loadMatches(); rerender(); } catch (e) { fail(e); }
      } }, "Delete"));
  });
  wantIcons(shown.map((r) => r.champion));
  return h("div", { class: "card st-card" },
    h("h3", {}, "Full recordings", h("span", { class: "r dim" }, "Largest first")),
    recs.length ? h("div", { class: "st-tools" }, h("label", { class: "st-all" }, allBox, "Select all"), delSelected) : null,
    recs.length ? h("div", { class: "st-list" }, ...rows) : h("div", { class: "empty" }, "No full recordings on this PC."),
    recs.length > 25 ? h("button", { class: "ghost st-more", onclick: () => { fxStorageAll = !fxStorageAll; rerender(); } }, fxStorageAll ? "Show the 25 largest" : `Show all ${recs.length}`) : null,
    st.cache_bytes > 0 ? h("p", { class: "dim st-rule" }, `Web copies left over from uploads: ${bytesText(st.cache_bytes)}. `,
      h("button", { class: "ghost", onclick: async () => { const n = await invoke("clear_web_cache").catch(fail); if (n !== undefined) { toast(`Freed ${bytesText(n)}`); rerender(); } } }, "Clear")) : null);
}

/** Clips kept somewhere else than the recordings folder: offer to move
 *  them next to the recordings. */
async function strayClipsCard(folder) {
  const s = await invoke("stray_clips", { apply: false });
  const box = $("st-stray");
  if (!box || !s || !s.count) return;
  const move = h("button", { onclick: async () => {
    if (!(await confirmBox(`Move ${s.count} clip${s.count === 1 ? "" : "s"}?`, `They move into ${folder}\\clips, next to your recordings (${bytesText(s.bytes)}). Moving to another drive takes a while; keep Riftclips open.`, "Move clips"))) return;
    const busy = busyBox("Moving clips", `${s.count} clip${s.count === 1 ? "" : "s"}, ${bytesText(s.bytes)} …`);
    try {
      const r = await invoke("stray_clips", { apply: true });
      busy.close();
      toast(`Moved ${r.moved} clip${r.moved === 1 ? "" : "s"}` + (r.failed.length ? `; ${r.failed.length} could not be moved (see riftclip.log)` : ""), r.failed.length > 0);
    } catch (e) { busy.close(); fail(e); }
    renderStorage();
  } }, "Move them");
  box.replaceChildren(h("div", { class: "card st-clean" },
    h("h3", {}, "Clips in another folder"),
    h("p", { class: "dim" }, `${s.count} clip${s.count === 1 ? " is" : "s are"} not in ${folder}\\clips with your recordings (${bytesText(s.bytes)}).`),
    move));
}

let fxInsightsAll = false;
let fxInsightsKind = "all";

/** Insights Capture's videos, largest first. They are that app's files, so
 *  they are only shown here (open the game, or the file in Explorer). */
function insightsVideosCard(list) {
  const kindName = { full: "Full game", highlight: "Highlight", clip: "Clip" };
  const counts = { all: list.length };
  for (const v of list) counts[v.kind] = (counts[v.kind] || 0) + 1;
  const pick = list.filter((v) => fxInsightsKind === "all" || v.kind === fxInsightsKind);
  const shown = fxInsightsAll ? pick : pick.slice(0, 25);
  const biggest = Math.max(1, ...pick.map((v) => v.bytes));
  const rerender = () => { const c = $("st-insights"); if (c) c.replaceWith(insightsVideosCard(list)); };
  const kinds = h("div", { class: "seg" }, ...["all", "full", "highlight", "clip"].filter((k) => counts[k]).map((k) =>
    h("button", { class: k === fxInsightsKind ? "active" : "", onclick: () => { fxInsightsKind = k; fxInsightsAll = false; rerender(); } },
      k === "all" ? "All" : kindName[k] + "s", h("span", { class: "n num" }, String(counts[k])))));
  const rows = shown.map((v) => {
    const bar = h("i"); bar.style.width = `${Math.round((100 * v.bytes) / biggest)}%`;
    return h("div", { class: "st-row ins" },
      h("span", { class: "st-what", onclick: () => openMatch(v.match_id) }, champIcon(v.champion), h("span", {}, h("b", {}, v.champion || "Unknown"),
        h("span", { class: "dim num" }, [kindName[v.kind] || v.kind, v.queue, shortDate(v.started_at)].filter(Boolean).join(" · ")))),
      h("span", { class: "dim num" }, `${v.clips} clip${v.clips === 1 ? "" : "s"}`),
      h("span", { class: "st-size" }, h("span", { class: "st-mini" }, bar), h("b", { class: "num" }, bytesText(v.bytes))),
      h("button", { class: "ghost", onclick: () => invoke("show_in_folder", { path: v.path }).catch(fail) }, "Show file"));
  });
  wantIcons(shown.map((v) => v.champion));
  return h("div", { class: "card st-card", id: "st-insights" },
    h("h3", {}, "Insights Capture videos", h("span", { class: "r dim" }, `Largest first · ${bytesText(pick.reduce((n, v) => n + v.bytes, 0))}`)),
    list.length ? h("div", { class: "st-tools" }, kinds) : null,
    pick.length ? h("div", { class: "st-list" }, ...rows) : h("div", { class: "empty" }, "No Insights Capture videos found."),
    pick.length > 25 ? h("button", { class: "ghost st-more", onclick: () => { fxInsightsAll = !fxInsightsAll; rerender(); } }, fxInsightsAll ? "Show the 25 largest" : `Show all ${pick.length}`) : null,
    h("p", { class: "dim st-rule" }, "These are Insights Capture's files, so Riftclips doesn't delete them from here. Delete them in Insights Capture or Explorer."));
}

/** Each source's separate tracks kept in clips, with removing a source from
 *  every clip or dropping the separate tracks (as in the Home look). */
function clipTracksCard(st, rerender) {
  if (!st.clips_with_tracks) return null;
  const srcName = { game: "Game", discord: "Discord", mic: "Your microphone", system: "Everything the computer played" };
  const run = async (source, title, text) => {
    if (!(await confirmBox(title, text, "Remove"))) return;
    try {
      toast("Working through the clips …");
      const r = await invoke("remove_clip_tracks", { source });
      toast(`${r.changed} clip${r.changed === 1 ? "" : "s"} changed${r.failed.length ? `, ${r.failed.length} could not be (see riftclip.log)` : ""}`);
      rerender();
    } catch (e) { fail(e); }
  };
  return h("div", { class: "card st-card" },
    h("h3", {}, "Sound tracks in clips", h("span", { class: "r dim num" }, `${st.clips_with_tracks} clip${st.clips_with_tracks === 1 ? "" : "s"} · ${bytesText(st.clip_tracks.reduce((n, t) => n + t.bytes, 0))}`)),
    h("p", { class: "dim st-rule" }, "Clips keep each sound on its own track, so their sound can be changed any time (Sound, on a clip). Take a sound out of every clip, or drop the separate tracks once you're happy with how the clips sound."),
    h("div", { class: "st-list" }, ...st.clip_tracks.map((t) => h("div", { class: "st-row" },
      h("span", { class: "st-what" }, h("span", {}, h("b", {}, srcName[t.source] || t.source), h("span", { class: "dim num" }, `In ${t.clips} clip${t.clips === 1 ? "" : "s"}`))),
      h("span", {}),
      h("b", { class: "num st-size" }, bytesText(t.bytes)),
      t.source === "game" ? h("span", { class: "dim st-keep" }, "Kept") : h("button", { class: "ghost", onclick: () => run(t.source, `Take ${(srcName[t.source] || t.source).toLowerCase()} out of every clip?`,
        `Its track is removed from ${t.clips} clip${t.clips === 1 ? "" : "s"}, and clips whose sound included it get their sound made again without it. This can't be undone.`) }, "Remove from all clips")))),
    h("div", { class: "st-danger" },
      h("div", {}, h("b", {}, "Keep each clip's sound only"), h("span", { class: "dim" }, "Removes every separate track and frees their space. Each clip keeps the sound it has now, but its sound can no longer be changed.")),
      h("button", { class: "danger", onclick: () => run("", "Drop every clip's separate tracks?", `${st.clips_with_tracks} clip${st.clips_with_tracks === 1 ? "" : "s"} keep their sound as it is now; it can no longer be changed. This can't be undone.`) }, "Drop separate tracks")));
}

/** What is online: the clips' share of the free 1 GB, why each clip is
 *  there, keeping clips on or off the web, and removing everything. */
function onlineStorageCard(o, rerender) {
  const toSettings = (e) => { e.preventDefault(); showTab("settings"); };
  if (!o.signed_in) {
    return h("div", { class: "card st-card" }, h("h3", {}, "Online"),
      h("p", { class: "dim st-rule" }, "Nothing is online: Riftclips isn't signed in to an online history. ", h("a", { href: "#", onclick: toSettings }, "Set it up in Settings › Online history")));
  }
  const pct = Math.min(100, (100 * o.clips_bytes) / o.quota_bytes);
  const reason = (c) => (c.web === 1 ? "Kept online by you" : c.favorite && o.favorites ? "Favorite" : "Recent");
  const setWeb = async (c, web, msg) => { try { await invoke("set_clip_web", { id: c.clip_id, web }); toast(msg); setTimeout(() => { if (state.tab === "storage") rerender(); }, 9000); rerender(); } catch (e) { fail(e); } };
  const what = (c) => h("span", { class: "st-what" }, champIcon(c.champion), h("span", {}, h("b", {}, c.title || "Clip"), h("span", { class: "dim num" }, [c.champion, shortDate(c.created_at)].filter(Boolean).join(" · "))));
  const clipRow = (c) => h("div", { class: "st-row" }, what(c),
    h("span", { class: "st-chip" + (c.web === 1 ? " pin" : "") }, reason(c)),
    h("b", { class: "num st-size" }, bytesText(c.bytes)),
    h("button", { class: "ghost", onclick: () => setWeb(c, -1, "Removed from the web with the next upload (in a few seconds)") }, "Remove from web"));
  wantIcons([...o.clips, ...o.kept_off].map((c) => c.champion));
  const used = h("i", { class: "clips" }); used.style.width = `${pct}%`;
  return h("div", { class: "card st-card" },
    h("h3", {}, "Online", h("span", { class: "r dim num" }, `${o.matches.toLocaleString()} matches · ${o.clips.length} clips`)),
    h("div", { class: "st-bar online" + (o.clips_bytes > o.quota_bytes ? " over" : ""), role: "img", "aria-label": `${bytesText(o.clips_bytes)} of ${bytesText(o.quota_bytes)} used` }, used),
    o.clips_bytes > o.quota_bytes ? h("p", { class: "st-warn" }, `Over the free ${bytesText(o.quota_bytes)} by ${bytesText(o.clips_bytes - o.quota_bytes)}. ${o.budget_bytes ? `The next upload brings it down to ${bytesText(o.budget_bytes)}: clips you keep online first, then favorites, then the newest.` : "Set a space limit in Settings › Online history, or remove clips below."}`) : null,
    h("div", { class: "st-legend" }, h("span", {}, h("i", { class: "clips" }), `Clips' web copies ${bytesText(o.clips_bytes)}`), h("span", {}, h("i", { class: "free" }), `${bytesText(Math.max(0, o.quota_bytes - o.clips_bytes))} left of the free ${bytesText(o.quota_bytes)}`)),
    h("p", { class: "dim st-rule" },
      o.auto_upload ? `Matches upload after each game. Clips go online when they are ${[o.favorites ? "favorites" : "", o.recent_days ? `made in the last ${o.recent_days} days` : ""].filter(Boolean).join(" or ") || "kept online by you"}, and leave when they no longer are.` : "Automatic uploads are off: nothing new goes online.",
      " ", h("a", { href: "#", onclick: toSettings }, "Change")),
    o.clips.length ? h("div", { class: "st-list" }, ...o.clips.map(clipRow)) : h("div", { class: "empty" }, "No clips online."),
    o.kept_off.length ? h("div", { class: "st-sub" }, h("h4", {}, "Kept off the web by you"),
      h("div", { class: "st-list" }, ...o.kept_off.map((c) => h("div", { class: "st-row" }, what(c), h("span", {}), h("span", {}),
        h("button", { class: "ghost", onclick: () => setWeb(c, 0, "Back to the rules") }, "Allow again"))))) : null,
    h("div", { class: "st-danger" },
      h("div", {}, h("b", {}, "Remove everything online"), h("span", { class: "dim" }, "Deletes every match and clip this PC uploaded, and turns automatic uploads off. Nothing on this PC changes; Upload everything in Settings puts it back.")),
      h("button", { class: "danger", onclick: async () => {
        if (!(await confirmBox("Remove everything online?", `${o.matches.toLocaleString()} matches and ${o.clips.length} clips will be deleted from your online history. Automatic uploads are turned off. Nothing on this PC is deleted.`, "Remove everything"))) return;
        try { const r = await invoke("cloud_wipe"); toast(`Removed ${r.matches} matches and ${r.clips} clips online`); rerender(); } catch (e) { fail(e); }
      } }, "Remove everything")));
}

/** Storage > Fix drift: check every full recording, and stretch the picture
 *  back in line wherever the sound falls behind by the end. */
function driftCard() {
  const status = h("p", { class: "dim" });
  const run = h("button", { onclick: async () => {
    run.disabled = true;
    status.classList.remove("down");
    status.textContent = "Checking your recordings …";
    const unlisten = tauri.event ? await tauri.event.listen("drift-progress", (e) => {
      const p = e.payload;
      status.textContent = `Checked ${p.done} of ${p.total} recordings · ${p.fixed} fixed so far`;
    }).catch(() => null) : null;
    try {
      const r = await invoke("fix_drift_all");
      status.textContent = r.fixed
        ? `Done: ${r.fixed} of ${r.checked} recordings had drift and are fixed (${r.files} files, clips included).`
        : `Done: none of your ${r.checked} recordings drift.`;
      if (r.failed) status.textContent += ` ${r.failed} could not be checked or fixed; riftclip.log says why.`;
    } catch (e) {
      status.textContent = String(e && e.message ? e.message : e);
      status.classList.add("down");
    }
    if (unlisten) unlisten();
    run.disabled = false;
  } }, "Fix drift in all recordings");
  return h("div", { class: "card st-clean" },
    h("h3", {}, "Sound drift"),
    h("p", { class: "dim" }, "Recordings made before 0.2.34 can have the sound fall a few seconds behind by the end of a game. This checks every full recording you kept from before then and stretches the picture back in line where needed, in its clips too (no quality is lost). Newer games time every frame and never need it."),
    h("div", { class: "st-clean-row" }, run),
    status);
}

// ---------------------------------------------------------------- clip sound
// A match recorded with Discord or the microphone has the default mix on its
// first audio track, then each source on its own ("mix:game,discord", "game",
// "discord", "mic", "system"). Clips can be cut with any of these presets.
// Mirrors library::audiomix.

const AUDIO_PRESETS = [["game", "Game"], ["game_discord", "Game + Discord"], ["game_discord_mic", "Game + Discord + my voice"], ["everything", "Whole computer + my voice"], ["discord_mic", "Discord + my voice"], ["discord", "Discord only"], ["mic", "My voice only"]];
const audioLabel = (k) => (AUDIO_PRESETS.find(([key]) => key === k) || [, ""])[1];
function presetSources(key, sources) {
  const has = (s) => sources.includes(s);
  const want = key === "game_discord" ? ["game", "discord"] : key === "game_discord_mic" ? ["game", "discord", "mic"]
    : key === "everything" ? (has("system") ? ["system", "mic"] : ["game", "discord", "mic"])
    : key === "discord_mic" ? ["discord", "mic"] : key === "discord" ? ["discord"] : key === "mic" ? ["mic"] : ["game"];
  return want.filter(has);
}
const trackSources = (tracks) => (tracks || []).filter((t) => !t.startsWith("mix:"));
/** The sound choices a match offers (none when it has one sound). */
function audioPresets(tracks) {
  const src = trackSources(tracks);
  if (src.length < 2) return [];
  const seen = [];
  return AUDIO_PRESETS.map(([k]) => k).filter((k) => {
    const list = presetSources(k, src), set = list.join(",");
    // The "only" sounds are offered only when all their sources are there.
    const whole = k === "discord_mic" ? 2 : k === "discord" || k === "mic" ? 1 : list.length;
    if (!set || list.length !== whole || seen.includes(set)) return false;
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
const SOURCE_NAMES = { game: "Game", discord: "Discord", mic: "my voice", system: "whole computer" };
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
function clipSoundSelect() {
  const tracks = state.details && state.details.match.audio_tracks;
  const presets = audioPresets(tracks);
  if (!presets.length || state.clipFile) return null;
  const current = currentClipSound(tracks);
  const sel = h("select", { id: "clip-sound", title: "The sound new clips get (and automatic clips after future games). Each clip's own sound can be changed with Sound on the clip." },
    ...presets.map((k) => h("option", { value: k, selected: k === current }, `Clips: ${audioLabel(k)}`)));
  sel.addEventListener("change", async () => {
    try {
      const settings = state.settings || await invoke("get_settings");
      const next = { ...settings, audio: { ...(settings.audio || {}), clip_default: sel.value } };
      await invoke("save_settings", { settings: next });
      state.settings = next;
      toast(`New clips: ${audioLabel(sel.value)}`);
    } catch (e) { fail(e); }
  });
  return sel;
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
      h("div", { class: "sub" }, fromClip ? "The clip carries each sound on its own track, so its sound is made again from those, with or without the full recording. Volumes come from Settings › Audio." : "The clip is cut again from the match's full recording with the sound you pick. Volumes come from Settings › Audio."),
      h("div", { class: "radio-list" }, ...opts),
      h("div", { class: "btns" },
        h("button", { onclick: () => done(null) }, "Cancel"),
        h("button", { class: "primary", onclick: () => done(chosen) }, "Use this sound")));
  });
  if (!pick || pick === current) return;
  // Looks with the sound control show the work until it's done.
  if (typeof changeClipSound === "function") { await changeClipSound(c, pick, after); return; }
  try {
    toast("Cutting the clip again …");
    await invoke("set_clip_audio", { clipId: c.id, audio: pick });
    toast(`Clip sound: ${audioLabel(pick)}`);
    await after();
  } catch (e) { fail(e); }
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

// ================================================================ agent and operator portraits

/** Siege operators with an icon in img/r6 (r6operators, MIT). */
const R6_ICONS = new Set("ace alibi amaru aruni ash azami bandit blackbeard blitz brava buck capitao castle caveira clash deimos denari doc dokkaebi echo ela fenrir finka flores frost fuze glaz goyo gridlock grim hibana iana iq jackal jager kaid kali kapkan lesion lion maestro maverick melusi mira montagne mozzie mute nokk nomad oryx osa pulse ram rauora rook sens sentry skopos sledge smoke solis striker tachanka thatcher thermite thorn thunderbird tubarao twitch valkyrie vigil wamai warden ying zero zofia".split(" "));
/** "Jäger" -> "jager", "KAY/O" -> "kayo". */
const pickKey = (name) => (name || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]/g, "");
const agentIcons = new Map(); // key -> image URL
let agentIconsAsked = 0;

/** The portrait of a Valorant agent or Siege operator, or null. */
function pickIconUrl(game, name) {
  const k = pickKey(name);
  if (!k) return null;
  if (game === "r6") return R6_ICONS.has(k) ? `/img/r6/${k}.svg` : null;
  if (game !== "valorant") return null;
  if (!agentIcons.has(k) && Date.now() - agentIconsAsked > 10 * 60 * 1000) {
    agentIconsAsked = Date.now();
    invoke("valorant_agent_icons").then((found) => {
      let any = false;
      for (const [n, path] of Object.entries(found || {})) { agentIcons.set(pickKey(n), fileUrl(path)); any = true; }
      if (!any) return;
      if (typeof renderMatchList === "function") renderMatchList();
      if (typeof renderHeroInfo === "function" && $("hero-info")) renderHeroInfo();
    }).catch(() => {});
  }
  return agentIcons.get(k) || null;
}

// ================================================================ listen to one sound track

const TRACK_NAMES = { game: "Game only", discord: "Discord only", mic: "My voice only", system: "Whole computer only" };
/** What a file's audio track plays, from its track list ("mix:game,mic", "game", …). */
function trackName(t) {
  if (t.startsWith("mix:")) return "Mix: " + t.slice(4).split(",").map((s, i) => ({ game: "Game", discord: "Discord", mic: "my voice", system: i ? "whole computer" : "Whole computer" }[s] || s)).join(" + ");
  return TRACK_NAMES[t] || t;
}
let trackPlay = null; // { audio, stop } while one track plays instead of the video's sound

function stopTrack() {
  if (!trackPlay) return;
  trackPlay.stop();
  trackPlay = null;
}

/** What can be listened to in a file: [value, label], value "0" the file's
 *  own sound, "i" one track, "i,j" two played together. */
function listenOptions(tracks) {
  if (!tracks || tracks.length < 2) return [];
  const options = tracks.map((t, i) => [String(i), trackName(t)]);
  const mix = (tracks[0] || "").startsWith("mix:") ? tracks[0].slice(4).split(",").sort().join(",") : "";
  const seen = [mix];
  // Tracks played together: every sound a clip can be given (so this list
  // has everything "This clip's sound" has), plus the conversation alone
  // (Discord + my voice). Not the mix again, nor a single track.
  const combo = (names, label) => {
    const idx = names.map((n) => tracks.indexOf(n));
    const key = names.slice().sort().join(",");
    if (names.length < 2 || idx.some((x) => x < 1) || seen.includes(key)) return;
    seen.push(key);
    options.push([idx.join(","), label]);
  };
  const src = trackSources(tracks);
  for (const k of audioPresets(tracks)) combo(presetSources(k, src), audioLabel(k));
  combo(["discord", "mic"], "Discord + my voice");
  combo(["system", "mic"], "Whole computer + my voice");
  return options;
}

/** What is being listened to: the file, and the option picked ("0": its own sound). */
const listening = { path: null, value: "0" };

/** Play one of a file's tracks (or two together) in step with the muted
 *  video, or "0" for the video's own sound again. The tracks are copied out
 *  of the file (a few seconds the first time). Nothing is recorded or
 *  changed; a new video goes back to its own sound. */
async function listenTo(path, value, getVideo, after) {
  stopTrack();
  listening.path = path;
  listening.value = "0";
  const v = getVideo();
  if (!v) return;
  if (value === "0") { v.muted = false; if (after) after(); return; }
  const picks = value.split(",").map(Number);
  try {
    const files = await Promise.all(picks.map((index) => invoke("audio_track_file", { path, index })));
    const players = files.map((f) => new Audio(fileUrl(f)));
    const ctl = new AbortController();
    const on = (ev, f) => v.addEventListener(ev, f, { signal: ctl.signal });
    const each = (f) => players.forEach(f);
    const sync = () => each((a) => { if (Math.abs(a.currentTime - v.currentTime) > 0.12) a.currentTime = v.currentTime; });
    each((a) => { a.volume = v.volume; a.playbackRate = v.playbackRate; a.currentTime = v.currentTime; });
    v.muted = true;
    on("play", () => { sync(); each((a) => a.play().catch(() => {})); });
    on("pause", () => each((a) => a.pause()));
    on("seeked", sync);
    on("timeupdate", sync);
    on("ratechange", () => each((a) => { a.playbackRate = v.playbackRate; }));
    on("volumechange", () => each((a) => { a.volume = v.volume; }));
    // Another video loaded: back to its own sound.
    on("emptied", () => { stopTrack(); listening.value = "0"; if (after) after(); });
    if (!v.paused) each((a) => a.play().catch(() => {}));
    trackPlay = { stop: () => { ctl.abort(); each((a) => { a.pause(); a.removeAttribute("src"); a.load(); }); v.muted = false; } };
    listening.value = value;
  } catch (e) {
    v.muted = false;
    fail(e);
  }
  if (after) after();
}

// ================================================================ player size

/** Use the player width the user dragged to (0: the look's own size). */
function applyPlayerWidth(w) {
  if (w > 0) document.documentElement.style.setProperty("--player-w", `${Math.round(w)}px`);
  else document.documentElement.style.removeProperty("--player-w");
}

/** A bar under the video: drag it down to make the player bigger, up to make
 *  it smaller (it keeps 16:9 and stays centred). Double-click: back to the
 *  usual size. Remembered for every match. */
function playerGrip(player) {
  try { applyPlayerWidth(Number(localStorage.getItem("riftclip.playerWidth")) || 0); } catch (_) { /* no storage */ }
  const grip = h("div", { class: "player-grip", title: "Drag to resize the video · double-click for the usual size" });
  grip.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    e.stopPropagation();
    grip.setPointerCapture(e.pointerId);
    grip.classList.add("dragging");
    document.body.classList.add("resizing-player");
    const startY = e.clientY, startW = player.getBoundingClientRect().width;
    const room = (player.parentElement || player).getBoundingClientRect().width;
    let w = startW;
    const move = (ev) => { w = Math.max(320, Math.min(room, startW + ((ev.clientY - startY) * 16) / 9)); applyPlayerWidth(w); };
    const up = (ev) => {
      grip.releasePointerCapture(ev.pointerId);
      grip.classList.remove("dragging");
      document.body.classList.remove("resizing-player");
      grip.removeEventListener("pointermove", move);
      grip.removeEventListener("pointerup", up);
      try { localStorage.setItem("riftclip.playerWidth", String(Math.round(w))); } catch (_) { /* no storage */ }
    };
    grip.addEventListener("pointermove", move);
    grip.addEventListener("pointerup", up);
  });
  grip.addEventListener("dblclick", (e) => {
    e.stopPropagation();
    applyPlayerWidth(0);
    try { localStorage.removeItem("riftclip.playerWidth"); } catch (_) { /* no storage */ }
  });
  grip.addEventListener("click", (e) => e.stopPropagation());
  return grip;
}

// ================================================================ settings shared by the looks

// Settings › Audio, Insights Capture and Other games (each look's Save
// settings reads their fields).
/** Settings › Audio: which sounds are recorded (each on its own track, so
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
  const micDev = field("Microphone", null, h("select", { id: "s-au-mic-dev" }, h("option", { value: a.mic_device || "" }, "Loading …")), true);
  const outDev = field("Output device", "The speakers or headset whose sound is recorded.", h("select", { id: "s-au-out" }, h("option", { value: a.output_device || "" }, "Loading …")), true);
  let wantedDefault = a.clip_default;
  const def = h("select", { id: "s-audio-default", onchange: (e) => { wantedDefault = e.target.value; } });
  const defField = field("Default sound for clips", "What new clips and automatic clips get, and what the full recording plays. Each clip can be changed later (Sound, on the clip).", def);
  const sync = () => {
    discordVol.hidden = !discord.checked;
    micVol.hidden = micDev.hidden = !mic.checked;
    wholeVol.hidden = outDev.hidden = !whole.checked;
    const sources = ["game", discord.checked && "discord", mic.checked && "mic", whole.checked && "system"].filter(Boolean);
    const tracks = sources.length > 1 ? ["mix:game", ...sources] : sources;
    const presets = audioPresets(tracks);
    const list = presets.length ? presets : ["game"];
    const pick = list.includes(wantedDefault) ? wantedDefault : list.includes("game_discord") ? "game_discord" : "game";
    def.replaceChildren(...list.map((k) => h("option", { value: k, selected: k === pick }, audioLabel(k))));
    defField.hidden = presets.length < 2;
  };
  for (const c of [discord, mic, whole]) c.addEventListener("change", sync);
  const c = card("Audio",
    h("p", { class: "dim card-note" }, "The game is always recorded. Each sound switched on here is kept on its own track too, so each clip can use the game only, add Discord, add your voice, or everything."),
    field("Game volume", null, vol("s-audio-game-vol", a.game_volume ?? 100)),
    field("Discord voice chat", "What Discord plays: your friends' voices, not yours. Discord must be open when the match starts.", discord),
    discordVol,
    field("My microphone", "Your own voice, straight from your default microphone: it records whenever the mic hears you, even with push-to-talk or Discord mute, and without Discord's noise suppression. It is kept in the full recording even when a clip leaves it out.", mic),
    micVol,
    micDev,
    field("Everything the computer plays", "Includes Discord, music and notifications too.", whole),
    wholeVol,
    outDev,
    defField);
  sync();
  return c;
}

/** The Audio card's fields, as settings (keeps anything else in `old`). */
function readAudioCard(old) {
  const n = (id) => Number($(id).value);
  // "desktop" is the older name of whole_computer: never send both.
  const { desktop: _old, ...kept } = old || {};
  return { ...kept, whole_computer: $("s-audio-whole").checked, discord: $("s-audio-discord").checked, mic: $("s-audio-mic").checked,
    game_volume: Math.round(n("s-audio-game-vol")), discord_volume: Math.round(n("s-audio-discord-vol")), mic_volume: Math.round(n("s-audio-mic-vol")),
    system_volume: Math.round(n("s-audio-whole-vol")), clip_default: $("s-audio-default").value || "game_discord",
    output_device: $("s-au-out") ? $("s-au-out").value : (old || {}).output_device || "", mic_device: $("s-au-mic-dev") ? $("s-au-mic-dev").value : (old || {}).mic_device || "" };
}


async function loadAudioDevices() {
  const list = await invoke("audio_devices");
  const a = audioSettings();
  const fill = (id, devices, chosen) => {
    const sel = $(id);
    if (!sel) return;
    const def = devices.find((d) => d.default);
    const opts = [h("option", { value: "" }, "Windows default" + (def ? ` (${def.name})` : ""))];
    for (const d of devices) opts.push(h("option", { value: d.id }, d.name));
    if (chosen && !devices.some((d) => d.id === chosen)) opts.push(h("option", { value: chosen }, "Saved device (not connected)"));
    sel.replaceChildren(...opts);
    sel.value = chosen || "";
  };
  fill("s-au-out", list.outputs, a.output_device);
  fill("s-au-mic-dev", list.inputs, a.mic_device);
}

const audioSettings = () => ({ output_device: "", mic_device: "", ...(state.settings.audio || {}) });

function insightsCard(card, field, check) {
  const i = state.settings.insights || {};
  return card("Insights Capture",
    h("p", { class: "dim card-note" }, "Use Riftclips as the library for Insights Capture: Insights records your games and finds the kills and deaths, and Riftclips shows its recordings, highlights and clips with those moments. Videos stay where Insights saves them; Riftclips never deletes them. While this is on, Riftclips records only League (turn League recording off in Insights)."),
    field("Show Insights Capture's videos", "New ones appear within a minute of Insights saving them.", check("s-ins-on", !!i.enabled)),
    field("Your Valorant names", "Your main and alt accounts, one per line (e.g. Justin#NA1), so your kills and deaths in the kill feed are found on all of them. Changing this updates matches already in the library.",
      h("textarea", { id: "s-ins-val", rows: 3, style: "width:220px", value: (i.valorant_names || []).join("\n") })),
    field("Insights library file", "Leave empty for the usual place (AppData\\Roaming\\Insights Capture\\db.sqlite3).",
      h("input", { type: "text", id: "s-ins-db", value: i.db_path || "", placeholder: "automatic", style: "width:260px" })));
}

/** Settings card listing the games the user added, with a way to add one
 * by picking an open window or typing its .exe name. */
function otherGamesCard(card, field, check) {
  state.customGames = structuredClone(state.settings.custom_games || []);
  return card("Other games",
    state.settings.insights && state.settings.insights.enabled && h("p", { class: "card-note" }, "Insights Capture is on, so Riftclips does not record these games (Insights does). The settings below apply when it is off."),
    h("p", { class: "dim card-note" }, "Add a game for Riftclips to record when Insights Capture is not doing it: it is recorded from when its window opens until the game closes, as one recording. Use the mark hotkey for moments you want to find again."),
    h("div", { id: "cg-list" }),
    h("div", { class: "cg-add" },
      h("select", { id: "cg-pick", onchange: (e) => pickWindow(e.target.value) }, h("option", { value: "" }, "Pick an open game window …")),
      h("button", { type: "button", onclick: () => loadWindows().catch(fail) }, "Refresh")),
    h("div", { class: "cg-add" },
      h("input", { type: "text", id: "cg-name", placeholder: "Name, e.g. Lethal Company", style: "width:180px" }),
      h("input", { type: "text", id: "cg-exe", placeholder: "Program, e.g. Lethal Company.exe", style: "width:200px" }),
      h("button", { type: "button", onclick: addCustomGame }, "Add game")),
    h("p", { class: "dim card-note" }, "Start the game first, then pick it from the list. Press Save settings to keep changes."));
}

function renderCustomGames() {
  const list = $("cg-list");
  if (!list) return;
  list.replaceChildren(...(state.customGames.length
    ? state.customGames.map((g, i) => h("div", { class: "cg-row" },
        h("input", { type: "checkbox", id: `s-cg-on-${i}`, checked: g.enabled, title: "Record this game" }),
        h("input", { type: "text", id: `s-cg-name-${i}`, value: g.name, style: "width:180px" }),
        h("span", { class: "dim" }, g.process),
        h("button", { type: "button", onclick: () => { keepCustomEdits(); state.customGames.splice(i, 1); renderCustomGames(); } }, "Remove")))
    : [h("p", { class: "dim" }, "No games added yet.")]));
}

/** Keep names typed into the list before it is redrawn. */
function keepCustomEdits() {
  state.customGames.forEach((g, i) => {
    const n = $(`s-cg-name-${i}`), on = $(`s-cg-on-${i}`);
    if (n) g.name = n.value.trim();
    if (on) g.enabled = on.checked;
  });
}

let openWindows = [];

async function loadWindows() {
  openWindows = await invoke("game_windows");
  const sel = $("cg-pick");
  if (!sel) return;
  sel.replaceChildren(h("option", { value: "" }, openWindows.length ? "Pick an open game window …" : "No game windows open"),
    ...openWindows.map((w, i) => h("option", { value: i }, `${w.title || w.process} (${w.process}, ${w.width}×${w.height})`)));
}

function pickWindow(i) {
  const w = openWindows[i];
  if (!w) return;
  $("cg-exe").value = w.process;
  $("cg-name").value = w.title && w.title.length <= 40 ? w.title : w.process.replace(/\.exe$/i, "");
}

function addCustomGame() {
  const name = $("cg-name").value.trim(), process = $("cg-exe").value.trim().replace(/^"|"$/g, "");
  if (!name || !process) { toast("Enter a name and the program (.exe)", true); return; }
  const exe = process.split(/[\\/]/).pop();
  if (state.customGames.some((g) => g.process.toLowerCase() === exe.toLowerCase())) { toast(`${exe} is already in the list`, true); return; }
  keepCustomEdits();
  state.customGames.push({ name, process: exe, enabled: true });
  $("cg-name").value = ""; $("cg-exe").value = ""; $("cg-pick").value = "";
  renderCustomGames();
  toast(`Added ${name}. Press Save settings to keep it.`);
}

// ================================================================ what's new

/** Changes by version, newest first. Add an entry with every release. */
const CHANGELOG = [
  { v: "0.3.1", items: ["The Portraits button only shows for League games.", "Insights: a game switch at the top (League by default). Siege, Valorant and other games no longer count in League's win rate, champions and findings; All games shows them together."] },
  { v: "0.3.0", items: ["Timeline: a Portraits button under the video shows champions for kills and deaths, and dragons, Baron, Herald, voidgrubs and Atakhan as themselves (gold ring when your team took them, grey when the enemy did). A multikill is one circle split between the champions; voidgrubs taken together are one marker."] },
  { v: "0.2.99", items: ["In-game page (Ctrl+X): shows what Tab doesn't, like CS a minute against your lane opponent, kill participation, item gold leads and when each full item was finished. Open a row for its item times, spending and vision.", "Review: the team bars are full size again."] },
  { v: "0.2.98", items: ["Champions: a page for each champion you play, with its splash art, how it is going, matchups (with your own notes), deaths, leads, clips and recent games. See all lists every champion.", "Match history rows fill in their score and items once the game has been read, without reopening Riftclips."] },
  { v: "0.2.97", items: ["Match review: a new Gold lead and your moments chart, with your kills and deaths as champions at their time (multikills share one circle). Click one, or the line, to watch from there."] },
  { v: "0.2.96", items: ["Deaths say what the enemy took while you were dead, if a teammate was already down, and level gaps; a new card lists fights you won after laning and what came of them.", "Insights: pages as tabs with one row of filters, a full-width Rank & LP card, and new findings."] },
  { v: "0.2.95", items: ["Clips are kept with your recordings: Make clips and Find moments saved theirs in the app's data folder. Storage offers to move clips from elsewhere into the recordings folder."] },
  { v: "0.2.94", items: ["Storage: switch between Riftclips, Insights Capture and Both. Insights Capture shows its videos largest first, by type."] },
  { v: "0.2.93", items: ["Make clips from moments now only cuts full-game recordings. It had also copied Insights highlight and clip videos; Riftclips offers to delete those copies once."] },
  { v: "0.2.92", items: ["Settings: the Theme menu shows again."] },
  { v: "0.2.91", items: ["Older games with a full recording and moments but no clips: right-click > Make clips from its moments, or Settings > Automatic clips > Games without clips > Make clips for all of them."] },
  { v: "0.2.90", items: ["Moments found by sound or the grey screen: right-click one on the timeline to remove it (or it and its clip), and right-click a game > Undo found moments removes them all with the clips made from them."] },
  { v: "0.2.89", items: ["Two new themes in Settings > Appearance > Theme: Keycap (soft grey panels and buttons like keys, one lime signal; light or dark follows Windows) and Coverdash (white cards on cream, teal-navy and green).", "Insights is split into sections: Overview, Performance, Laning & deaths, Matchups, Habits."] },
  { v: "0.2.88", items: ["Clip ⋯ menu: Change start and end (pick them on the timeline, then Save clip replaces it). Deleting a clip of a moment found by sound or the grey screen removes that moment too."] },
  { v: "0.2.87", items: ["Old League recordings without moments: Riftclips can find them. Kills and turrets by their sound (learned from your own clips), deaths by the screen going grey, then it makes clips. Settings > Automatic clips > Find moments, or right-click a game > Find moments by sound."] },
  { v: "0.2.86", items: ["Delete … has \"Just its clips\": deletes a match's clips and keeps the match, its stats and moments."] },
  { v: "0.2.85", items: ["Insights > Rank: the Ranked 5s tab is called Ranked 5s, and a queue read once already shows its rank (the line starts when it changes)."] },
  { v: "0.2.84", items: ["Insights > Rank: a Refresh button reads your rank from the League client right away.", "Settings > Audio: the note at the top lines up with the rest, and the volume sliders use your accent color."] },
  { v: "0.2.83", items: ["Settings: the Riot API section is gone (it was only for Fill from Riot); a saved key is cleared when you save.", "Ranks come from the League client only (after each game and while it's open); the Riot API key isn't used for them."] },
  { v: "0.2.82", items: ["Insights > Rank: every ranked queue, Ranked 5s too, read from the League client after each game."] },
  { v: "0.2.81", items: ["The sidebar is one list again (no Play and Review headings)."] },
  { v: "0.2.80", items: ["Fixed: the Trash button in the Storage | Trash switch was stretched when the Trash is empty."] },
  { v: "0.2.79", items: ["Storage and Trash are one sidebar entry (Storage & Trash, with a switch between them), now under Play.", "The Champ select entry follows the game: Champ select, then Game loading (the final picks stay up), then Live game, which opens the match being played. If you're watching champ select when the game starts, it takes you there."] },
  { v: "0.2.78", items: ["The sidebar is grouped: Play (Champ select, Matches, Clips), Review (Match history, Insights), Manage (Storage, Trash)."] },
  { v: "0.2.77", items: ["Games other than League: Performance shows kills, deaths, assists and the KDA ratio."] },
  { v: "0.2.76", items: ["Lead & follow-through: what you did with a lead (or deficit) on your lane opponent, with the gold gap minute by minute, how laning ended, and what followed.", "Match history rows show your Riftclips score.", "Score: supports weigh vision 15% (was 25%).", "Fixed: lobby stats and other review cards sometimes showed letters instead of champion portraits.", "Games other than League: only Kills, Deaths and Assists (and your Marks) on the timeline, no CS/min, kill share or gold lead, and no players table."] },
  { v: "0.2.75", items: ["A Riftclips score: every player's game from 0 to 10 against the rest of the lobby (KDA, damage, gold, CS, vision and more, weighed by role). The best on the winning side is the MVP, on the losing side the ACE. Shown in the match header, a Your score card with what lifted or held it back, the players table, and Insights (average score, MVP and ACE counts, trend)."] },
  { v: "0.2.74", items: ["Match review: lobby stats, every player's end-of-game numbers as charts (who did the damage, damage for what it cost, lane against lane, damage by kind; with a 3D view) or as a full table.", "Insights: an \"All ranked\" queue choice, and damage and efficiency stats.", "Champ select: a u.gg Counters link for each enemy champion.", "From the main Riftclips: results missed while away come from match history, and ranks are noted at champ select so LP is tracked."] },
  { v: "0.2.73", items: ["LP gained or lost in each ranked game: shown on the match, and an LP card in Insights.", "Setting: Ignore Practice Tool games (not recorded, and left out of Matches and Insights).", "From the main Riftclips: whole-computer sound no longer crackles, crashes are logged and game tracking restarts itself, and a stuck overlay can't freeze game tracking."] },
  { v: "0.2.72", items: ["Fixed: a clip whose sound you changed played only the game sound once its full recording was gone (the wrong track was marked to play). Clips already changed are fixed when Riftclips starts."] },
  { v: "0.2.71", items: ["Sound menu: give every clip of a match the same sound at once (\"Every clip of this match\").", "Right-click a game in the sidebar: Clips' sound (one sound for all its clips), Read the game's details again, and Delete just the full recording."] },
  { v: "0.2.70", items: ["Riftclip is now called Riftclips (window title, sidebar and messages). Your recordings folder and data stay where they are.", "Fixed: a clip whose sound you changed (say to Whole computer + my voice) played with the full recording's sound when watched inside the match. It now plays its own sound."] },
  { v: "0.2.69", items: ["Riftclip's own icon (the .exe, so desktop and Start menu shortcuts) is now the new logo too."] },
  { v: "0.2.68", items: ["Fixed: clips didn't load after 0.2.67 (\"Command list_clips not found\").", "The Classic sidebar shows the new logo."] },
  { v: "0.2.67", items: ["Match review: gold actually earned over the game (team or lane gold, XP and CS, with the biggest swing and when the game turned), your game in numbers against your lane opponent, objectives and bans for both teams, and your build path (items by trip to the shop, skill order).", "From the main RiftClip: protection for unfinished recordings, faster clip lists, overlay ranks panel sized for both teams, and fixes."] },
  { v: "0.2.66", items: ["Each new clip starts with the timeline zoomed out again."] },
  { v: "0.2.65", items: ["Insights: a highlight is no longer listed twice (once as its game, once on its own). The extra entry is taken out of the list; the video file is not touched.",
    "Making a clip: zoom into the timeline to place the start and end exactly. Use the Zoom in button, or scroll the mouse wheel on the timeline (Shift + scroll moves along)."] },
  { v: "0.2.64", items: ["The Sound menu lists single sounds first (Game, Discord only, My voice only), then two together, then three."] },
  { v: "0.2.63", items: ["The Sound menu is one list: Game, Game + Discord + my voice, Whole computer + my voice, Discord + my voice, Discord only, My voice only (when those were recorded). On the full recording, picking one plays that sound right away and makes it the sound for new clips; on a clip, it changes the clip's sound.",
    "Discord sound is also recorded from Vesktop (and Discord PTB and Canary, as before)."] },
  { v: "0.2.62", items: ["The Sound menu's Listen to has \"Whole computer + my voice\" (and \"Discord + my voice\") whenever both tracks are there and the recording's mix isn't already that. The sound called Everything is now named for what it is: Whole computer + my voice.",
    "Listen to now also has every sound a clip can be given (like Game + Discord + my voice), not just single tracks.",
    "Settings: as soon as you change something, the Save button pops up in the bottom right corner (with Discard). Leaving Settings with unsaved changes asks whether to save.",
    "The raw .rec.mp4 file left next to a finished recording (Windows kept it open when Riftclip tried to delete it) is now deleted on a retry, and any left over are removed when Riftclip starts."] },
  { v: "0.2.61", items: ["New theme, Night Relay (from the original Riftclip's design): pure black, hairline borders, white text, one white main button, and colour only for results. It's on by default; Settings › Appearance › Theme switches back to Classic colors (and your own colors).",
    "From the original Riftclip: Night Relay is also the website's default theme (Linen & Ink stays on the Me tab)."] },
  { v: "0.2.60", items: ["From the original Riftclip: each game's items, runes and timeline are read right after the match (and again while the client hasn't listed it yet, and every 15 minutes), not only with the online upload. Games whose timeline wasn't ready are asked for again for six hours. Until it's read, the Deaths card says where it stands (reading, waiting for the client, open the client, or not available), has Check now, and fills in by itself."] },
  { v: "0.2.59", items: ["From the original Riftclip: wards placed come from the game's record (the client's timeline has no ward events, so every player showed 0); the ward stat is hidden when it isn't known."] },
  { v: "0.2.58", items: ["A tidier player: the buttons along its bottom are now Sound ▾, Audio sync and ⋯. Sound has what you're listening to (one track, or Discord + my voice) and the clip's sound (or the sound new clips get), with the current ones ticked; it shows in gold while you listen to a single track. ⋯ has Fix drift, Show file and Delete. The clip banner keeps Replay and Back to full match, with its other actions in its own ⋯."] },
  { v: "0.2.57", items: ["From the original Riftclip: after each game (and for games up to 60 days old) Riftclip reads the game's timeline from the League client. A match's page gets a Deaths card: a minimap of where you died, how each death happened (ganked, roamed on, lane fight, collapsed on, picked off, executed) with who took part and a Watch button, and habits (CS at 10, CS and gold lead over your lane opponent, wards, roaming). Insights gets Deaths & habits across games.",
    "Clip sound buttons beside Audio sync: with a clip selected, its sound (changing it shows the work until it's done, and a clip playing from its own file carries on from the same moment); otherwise the sound new clips get.",
    "Clip cards: their actions (Rename, Sound, Audio sync, On the website, Copy for Discord, Show file, Delete) are in one ⋯ menu.",
    "The timeline plays clips first: clicking a moment or a spot inside a clip opens that clip; clicking anywhere else plays the full recording there.",
    "Right-click and ⋯ menus are styled properly in Classic.",
    "From the original Riftclip: changing a clip's sound retries when Windows still holds the file (no more \"access denied\")."] },
  { v: "0.2.56", items: ["The track menu has \"Discord + my voice\": the whole conversation, your friends and you, played together while you watch (nothing is recorded differently)."] },
  { v: "0.2.55", items: ["Listen to one sound track: when a recording or clip has several (game, Discord, your voice, the whole computer), a menu beside Audio sync plays just that sound while you watch. The first time, a track takes a few seconds to get ready."] },
  { v: "0.2.54", items: ["Classic is now the only look: Riftclip opens in it, and Settings › Appearance › Look lists just Classic."] },
  { v: "0.2.53", items: ["From the original Riftclip: clips keep every sound track, so a clip's Sound can be changed even after the full recording is deleted. Storage › Sound tracks in clips shows what each source's tracks take and can remove a source from every clip, or drop the separate tracks.",
    "From the original Riftclip: Practice Tool games are left out of Insights and summaries (they stay in your lists); Insights has a Practice Tool filter to include them.",
    "From the original Riftclip: a space limit for clips online (Settings › Online history, 900 MB by default) so the free 1 GB is never overrun; clips go online by priority (kept online by you, favorites, newest).",
    "From the original Riftclip: the website's stealth mode (Me › Stealth mode: no pictures at all).",
    "A chosen output device or microphone that isn't plugged in falls back to the Windows default, and the game's log says so."] },
  { v: "0.2.52", items: ["Rainbow Six Siege operator icons are square and fill their frame instead of sitting small inside a circle."] },
  { v: "0.2.51", items: ["Valorant agents and Rainbow Six Siege operators get their portraits: in the match list, the Champion tab and the match header (New and Classic looks). Agent portraits are downloaded once from valorant-api.com (new agents are picked up within a few days); operator icons come with the app (r6operators, MIT License)."] },
  { v: "0.2.50", items: ["The video player can be resized: hover over the video and drag the bar along its bottom edge down to make it bigger, up to make it smaller. Double-click the bar for the usual size. It's remembered for every match. Larger and Full screen work as before."] },
  { v: "0.2.49", items: ["Recent matches: the Game and Date tabs are now one tab, All: every match from every account in one list, newest at the top. Mode and Champion stay as they were. The calendar button now shows on All."] },
  { v: "0.2.48", items: ["Settings › In-game overlay › Show in screen shares: lets Discord, OBS and other screen sharing show the overlay when you share your whole screen. Off by default (only you see it). Sharing just the League window never includes it, since the overlay is a window of its own."] },
  { v: "0.2.47", items: ["Recording sound, from the original Riftclip: besides the game, Discord voice chat, your microphone and everything the computer plays can each be recorded, each with its own volume (Settings › Audio). Each is kept on its own track, so every clip can have its own sound: Game, Game + Discord, Game + Discord + my voice, or Everything. Pick it when you make a clip, or later with Sound on the clip. Your output device and microphone choices stay, and the picture and sound timing fixes stay in.",
    "Storage: the full recordings largest first, to delete one by one or several at once, and what is online: the clips' share of the free 1 GB, why each clip is there, Remove from web / Allow again, and Remove everything online. Each clip's Web button keeps it online or off it whatever the rules. Insights Capture's videos are not listed and never deleted."] },
  { v: "0.2.46", items: ["From the original Riftclip: every player's items, summoner spells, runes, damage, gold and wards are read from the League client's match history (games up to 60 days old). In the Home look: levels, spells, runes, items and damage bars in the Players table, match header and match rows, and Review mode gets Team comparison and Build.",
    "From the original Riftclip, website: a fuller scoreboard with builds, Team analysis and Build pages, the desktop-style timeline, and the clip player above it with the moments beside it."] },
  { v: "0.2.45", items: ["New look: Home. Settings › Appearance › Look › Home (Linen & Ink) opens the original Riftclip's rebuilt library window: a Home page with your last game against your usual numbers, this session and your form, Matches with day headers, and Watch and Review modes on a match. Its own themes: Linen & Ink, Frost Glass and Original. The New and Classic looks stay as they are, and you can switch back from its Settings.",
    "The Home look has this fork's extras too: right-click a match (Matches or Home) for Audio sync, Fix drift, the video kind, mode, result, champion and K/D/A and Delete; Look up / Fill from Riot / Set mode above Matches for games without a mode; Settings for Audio, League recording, recordings folder, Trash, Discord, Insights Capture, Other games, Riot API, Re-cut clips and Fix drift; and the champions card, session recap and LP on Insights. Its own themes stay in place of the color settings.",
    "Fixed right-clicking a match in the New look's list (the menu could fail to open).",
    "From the original Riftclip: profile icons and CS per minute in the Players table.",
    "From the original Riftclip: favorite clips (and clips from the last 7 days) can go online as 720p copies for the website, with a Clips tab, a match timeline and a Scoreboard look there. Settings › Online history. Needs web/supabase/clips.sql run once in your Supabase project."] },
  { v: "0.2.44", items: ["Fixed the sound falling further behind through games recorded on 0.2.34 and later (your Brand game): Riftclip took the picture ending a moment before the sound (the game window closes first), and the length changes Audio sync makes, for drift, and stretched the picture, which caused the drift. Those games are put back once after updating (their clips cut again), and games recorded with timed frames are never stretched again.",
    "Audio sync on a match changes only that match; it no longer becomes the setting for new recordings (a correction for an old game made new games' sound 2 s early)."] },
  { v: "0.2.43", items: ["Re-cut clips is per clip now: Settings › Re-cut clips opens a list of every clip that can be cut again, with a search box and a checkbox on each. One match's clips: right-click the match. One clip: Re-cut in the clip player."] },
  { v: "0.2.42", items: ["Right-click a match in the list for everything about it: Audio sync, Fix drift, what the video is, Show file, the mode, whether you won, champion and K/D/A, and Delete."] },
  { v: "0.2.41", items: ["From the original Riftclip: clips and instant replays keep the sound in step with the picture (new ffmpeg versions started the sound up to a second before the picture in each clip).", "Settings › Re-cut clips (both looks): cuts your old clips again from their full recording, fixing drift in it first. Clips from Insights are left alone."] },
  { v: "0.2.40", items: ["Audio sync for a single clip: in the clip player, and on a match whose full recording is gone. It moves that clip's sound only."] },
  { v: "0.2.39", items: ["From the original Riftclip: summoner icons and account levels on the in-game page.", "From the original Riftclip: the overlay keeps its see-through background whatever changes the window (checked every frame).", "From the original Riftclip: a multikill is one timeline marker with its number of kills, and tooltips always sit above what they point at."] },
  { v: "0.2.38", items: ["A match whose full recording you deleted but whose clips you kept shows as Highlights (its clips play in order) instead of No video; click the badge to call it Clips instead.", "Pop-ups no longer show the word \"null\" under their choices.", "Menus no longer jump around when you point at a choice (the Delete menu grew and shrank with each explanation, moving the choice away from the pointer); pop-ups stay put near the top."] },
  { v: "0.2.37", items: ["Storage > Sound drift: fix every old recording at once.", "After each game, Riftclip checks that the picture lasts as long as the sound and fixes it on its own if not, before the clips are cut."] },
  { v: "0.2.36", items: ["Fix drift works on every game: it lets go of the video playing on the match first (Windows would not let the file be replaced), shows its progress, and says what went wrong if it cannot."] },
  { v: "0.2.35", items: ["Fix drift (on a match, next to Audio sync): for games recorded before 0.2.34 where the sound falls further behind as the game goes on. It measures the picture and the sound, and stretches the picture back in line in the recording and its clips."] },
  { v: "0.2.34", items: ["Recordings: the picture and the sound now both start at the very beginning of the file. When the game's first frame came late (a slow loading screen), the picture could end up ahead of the sound for that whole game, which is why only some games were off.", "Recordings: each frame now lasts exactly until the next one. Before, every frame lasted a fixed 1/60 s, so whenever the game skipped a frame or the encoder dropped one, the picture got a little ahead of the sound, and the gap grew as the game went on.",
    "riftclip.log now says, after each game, how long after the recording began the sound and the picture started, and how many frames were kept, skipped and dropped."] },
  { v: "0.2.33", items: ["The rank panel has a close button (✕, top right) for when it stays up; Tab shows it again.", "The rank panel no longer gets stuck when Tab was held as a game started or ended."] },
  { v: "0.2.32", items: ["Audio sync: your recordings were in sync all along; the amount you set was only a mark in each file, which Riftclip's player and Media Player read differently. Those marks are taken out once after this update (every file plays as recorded, everywhere), and new recordings are no longer moved. Moving the sound again now really moves it.",
    "Dragging groups in the match list works now (the cursor showed a red no-entry sign before).",
    "From the original Riftclip: the sound can no longer fall behind the picture after a quiet stretch (sound that arrives late is pulled back to when it arrived)."] },
  { v: "0.2.31", items: ["Drag the groups in the match list (Ranked 5s, ARAM: Mayhem, a champion, a game …) into the order you want; Riftclip keeps it.", "Audio sync can move the sound up to 5000 ms earlier or later."] },
  { v: "0.2.30", items: ["Insights: every queue is in one Queue list next to the other filters (the buttons ran off the side), with the same queue names as Match history.", "Insights: the Champions card spans the whole page and leaves out its extra columns when the window is narrow, instead of running into the next card."] },
  { v: "0.2.29", items: ["Classic look: Settings is the cog next to the status at the bottom of the sidebar, like the Frost Glass look.", "Classic look: Favorites is a filter in Clips (next to All, Automatic and Saved by me) instead of its own tab."] },
  { v: "0.2.28", items: ["Dragging the rank panel in game no longer turns the whole screen black.",
    "From the original Riftclip: the game no longer loses more frames the longer a match goes on.",
    "From the original Riftclip: drag the Ctrl+X page anywhere in game; it opens there next game.",
    "From the original Riftclip: an Insights tab (both looks) with matchups, teammates, trends, rank and habits.",
    "Everything about your stats now lives in Insights: the Champions page is a card there, your LP graph is part of its Rank card (with Solo/Duo and Flex), Last session sits at the top, and Played with most is its Teammates card (click a name to look them up). Match history keeps the LP won or lost on each ranked game.",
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

/** Insights > Champions: win rate, KDA, CS per minute and latest games per
 *  champion, over the games the Insights filters chose (Riftclips' match list
 *  rows, `list`). Sorting redraws only this card. */
function championsCard(list) {
  const body = h("div", { class: "ch-table" });
  const by = new Map();
  for (const m of list) {
    if (!m.champion) continue;
    const e = by.get(m.champion) || { name: m.champion, games: [], w: 0, l: 0, k: 0, d: 0, a: 0, cs: 0, secs: 0 };
    e.games.push(m);
    e.w += m.result === "win"; e.l += m.result === "loss";
    e.k += m.kills; e.d += m.deaths; e.a += m.assists;
    if (m.cs && gameSecs(m)) { e.cs += m.cs; e.secs += gameSecs(m); }
    by.set(m.champion, e);
  }
  const all = [...by.values()];
  wantIcons(all.map((e) => e.name));
  const draw = () => {
    const sort = loadPref("champSort", "games");
    const open = state.openChamp || "";
    const key = {
      games: (e) => -e.games.length,
      win: (e) => -(winPct(e.w, e.l) ?? -1) * 1000 - e.games.length,
      kda: (e) => -(e.k + e.a) / Math.max(1, e.d),
      cs: (e) => -(e.secs ? e.cs / (e.secs / 60) : -1),
      name: (e) => e.name,
    }[sort] || ((e) => -e.games.length);
    const rows = [...all].sort((x, y) => { const a = key(x), b = key(y); return typeof a === "string" ? a.localeCompare(b) : a - b; });
    const seg = h("div", { class: "seg" }, ...[["games", "Most played"], ["win", "Win rate"], ["kda", "KDA"], ["cs", "CS / min"], ["name", "A–Z"]].map(([v, label]) =>
      h("button", { type: "button", class: v === sort ? "active" : "", onclick: () => { savePref("champSort", v); draw(); } }, label)));
    const latest = (e) => h("div", { class: "ch-latest" }, ...e.games.slice(0, 10).map((m) =>
      h("button", { type: "button", class: "ch-game", onclick: () => openMatch(m.id) },
        h("b", { class: m.result === "win" ? "up" : m.result === "loss" ? "down" : "dim" }, m.result === "win" ? "W" : m.result === "loss" ? "L" : "–"),
        h("span", { class: "num" }, `${m.kills} / ${m.deaths} / ${m.assists}`),
        h("span", { class: "dim" }, queueKey(m)),
        h("span", { class: "dim num" }, shortDate(m.started_at)))));
    body.replaceChildren(seg,
      h("div", { class: "ch-row ch-headrow dim" }, h("span", {}, "Champion"), h("span", {}, "Games"), h("span", {}, "Win rate"), h("span", {}, "KDA"), h("span", {}, "CS / min"), h("span", {}, "Last played")),
      ...rows.flatMap((e) => {
        const wr = winPct(e.w, e.l);
        const row = h("button", { type: "button", class: "ch-row" + (open === e.name ? " open" : ""), onclick: () => { state.openChamp = open === e.name ? "" : e.name; draw(); } },
          h("span", { class: "ch-name" }, champIcon(e.name), h("b", {}, e.name)),
          h("span", { class: "num" }, String(e.games.length)),
          h("span", { class: "num" }, wr === null ? "–" : h("span", { class: wr >= 50 ? "up" : "down" }, wr + "%"), h("span", { class: "dim ch-wl" }, ` ${e.w}W ${e.l}L`)),
          h("span", { class: "num" }, kdaOf(e.k, e.d, e.a), h("span", { class: "dim ch-avg" }, ` ${(e.k / e.games.length).toFixed(1)} / ${(e.d / e.games.length).toFixed(1)} / ${(e.a / e.games.length).toFixed(1)}`)),
          h("span", { class: "num" }, e.secs ? (e.cs / (e.secs / 60)).toFixed(1) : "–"),
          h("span", { class: "dim num" }, shortDate(e.games[0].started_at)));
        return open === e.name ? [row, latest(e)] : [row];
      }),
      h("div", { class: "dim ch-note" }, "Click a champion for its latest games. CS per minute counts games whose length is known (your own recordings, and games the client's match history filled in)."));
  };
  draw();
  const card = RiftInsights.card("Champions", `${all.length} played`, body);
  card.classList.add("ins-wide");
  return card;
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

/** Ranks kept by Riftclips, loaded once (then on each visit to Match history). */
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

// ---- the Insights page

/** What the desktop adds to the shared Insights page: the ranks Riftclips
 *  kept, the last session, the Champions table, and names that look players up. */
async function insightsOptions() {
  await Promise.all([loadMatches(), loadRanks()]);
  const byId = new Map(state.matches.map((m) => [m.id, m]));
  const rows = (games) => games.map((g) => byId.get(g.id)).filter(Boolean);
  const region = (state.matches.find((m) => m.region) || {}).region || "NA";
  return {
    champIcon: (name, cls) => { wantIcons([name]); return champIcon(name, cls); },
    ranks: state.ranks || [],
    refreshRanks: async (btn) => {
      btn.disabled = true; btn.textContent = "Reading …";
      try {
        const n = await invoke("refresh_ranks");
        toast(n ? `Rank updated (${n} change${n === 1 ? "" : "s"})` : "Rank is up to date");
        if (state.tab === "insights") await loadInsights();
      } catch (e) { fail(e); btn.disabled = false; btn.textContent = "Refresh"; }
    },
    top: () => sessionRecap(state.matches.filter((m) => isLeague(m))),
    cards: (games) => championsCard(rows(games)),
    player: (id) => h("a", { href: "#", class: "hr-link", title: `Look up ${id}`, onclick: (e) => playerMenu(e, region, id) }, id.split("#")[0]),
  };
}
