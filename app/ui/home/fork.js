// The fork's extras in the Home look (his library window): the right-click
// menu on a match, Fill from Riot and Set mode, Audio / Insights Capture /
// Other games / Riot API settings, Re-cut and Fix drift, and the champions
// card, session recap and LP on Insights. The features themselves live in
// ../extras.js (shared with the New and Classic looks); this file only
// hooks them into his app.js, which stays as he wrote it apart from the
// Look menu and the updater.
/* global h, $, invoke, toast, fail, confirmBox, closeModal, openModal, state, tauri, RiftInsights, RC_LINKS,
   renderSettings, renderHistory, loadMatches, loadDetails, deleteMatch, selectMatch, queueKey, actionMenu,
   matchActions, modeFixRow, riotCard, audioCard, insightsCard, otherGamesCard, renderCustomGames, loadWindows,
   loadAudioDevices, recutDialog, driftCard, insightsOptions, showWhatsNew */
"use strict";

// ---- helpers the shared code expects from a look

const QUEUE_ALIASES = { "Ranked Solo": "Ranked Solo/Duo", "Ranked Solo/Duo 5v5": "Ranked Solo/Duo", "Ranked Flex 5v5": "Ranked Flex", "ARAM Mayhem": "ARAM: Mayhem", "Classic": "League Classic", "CLASSIC": "League Classic", "classic": "League Classic", "Other Game Modes": "Other" };
const tidyQueue = (q) => { const t = q.replace(/_ /g, ": ").trim(); return QUEUE_ALIASES[t] || t; };
const GAME_NAMES = { r6: "Rainbow Six Siege", cs2: "Counter-Strike 2", valorant: "Valorant", deadlock: "Deadlock" };
const trashDays = () => (state.settings ? state.settings.trash_days : 30);
const isLeague = (m) => !m.game || m.game === "league";
const gameName = (m) => (isLeague(m) ? "League of Legends" : m.game === "custom" ? m.champion || "Other game" : GAME_NAMES[m.game] || m.game);
const modeOf = (m) => (m.queue ? tidyQueue(m.queue) : m.game_mode || "");

function closeSiteMenuOutside(e) { const m = $("site-menu"); if (m && !m.contains(e.target)) closeSiteMenu(); }
function closeSiteMenu() {
  const m = document.getElementById("site-menu");
  if (m) m.remove();
  document.removeEventListener("pointerdown", closeSiteMenuOutside, true);
}

/** Look a player up on op.gg, u.gg and so on. */
function playerMenu(e, region, riotId) {
  actionMenu(e, `Look up ${riotId.split("#")[0]} on`, RC_LINKS.PLAYER_SITES.map((s) => ({ label: s.name, run: () => invoke("open_opgg", { url: RC_LINKS.profile(s.id, region, riotId) }) })));
}

/** Delete from the menu: his own delete, for the match the menu was opened on. */
function deleteDialog() { return deleteMatch(); }

/** Say what a match's video is: a full game, highlights or a clip. */
function editVideoKind(m) {
  return new Promise((resolve) => {
    const done = () => { closeModal(); resolve(); };
    const pick = async (kind) => {
      try {
        await invoke("set_video_kind", { matchId: m.id, kind });
        done();
        await loadMatches();
      } catch (e) { fail(e); }
    };
    const onlyClips = !m.recording_path;
    const current = m.video_kind || (onlyClips ? "clip" : "full");
    const option = (kind, label, hint) => h("button", { class: kind === current ? "primary" : "", style: "display:block;width:100%;text-align:left;margin:6px 0", onclick: () => pick(kind) },
      h("b", {}, label), h("span", { class: "dim" }, " · " + hint));
    openModal(false, h("h3", {}, "What is this video?"),
      onlyClips ? null : option("full", "Full game", "the whole game is recorded"),
      option("highlight", "Highlights", onlyClips ? "its clips, played in order as the game's highlights" : "a highlight reel of the game"),
      option("clip", onlyClips ? "Clips" : "Clip", onlyClips ? "just the clips that were kept" : "a short part of the game"),
      h("div", { class: "btns" }, h("button", { onclick: done }, "Cancel")));
  });
}

// ---- right-click a match anywhere (Matches, Home)

/** The menu works on the match it was opened on, without leaving the page. */
window.forkMenuOpen = async (id) => {
  state.selectedId = id;
  await loadDetails(id);
};

document.addEventListener("contextmenu", (e) => {
  const row = e.target.closest && e.target.closest("[data-match]");
  if (!row) return;
  const m = state.matches.find((x) => x.id === Number(row.dataset.match));
  if (!m) return;
  e.preventDefault();
  matchActions(e, m).catch(fail);
});

// ---- Matches: after changes, and the "mode not known" row

const hisLoadMatches = loadMatches;
loadMatches = async function (...args) {
  await hisLoadMatches(...args);
  if (state.tab === "history") renderHistory();
};

const hisRenderHistory = renderHistory;
renderHistory = function (...args) {
  const r = hisRenderHistory(...args);
  const unknown = state.matches.filter((m) => isLeague(m) && !m.source && !m.queue);
  const row = unknown.length ? modeFixRow("Mode not known", unknown) : null;
  if (row) $("hist-summary").prepend(row);
  return r;
};

// ---- Settings: the fork's cards, read back on Save

const hisRenderSettings = renderSettings;
renderSettings = function (info) {
  hisRenderSettings(info);
  const s = state.settings;
  const grid = document.querySelector("#settings-form .settings-grid");
  if (!grid) return;
  const check = (id, checked) => h("input", { type: "checkbox", id, checked });
  const num = (id, value, min, max, step) => h("input", { type: "number", id, value, min, max, step: step || 1 });
  const field = (label, hint, control, indent) => h("div", { class: "field" + (indent ? " indent" : "") },
    h("label", { class: "name", htmlFor: control.id }, label, hint && h("span", { class: "hint" }, hint)), control);
  const card = (title, ...fields) => h("div", { class: "card" }, h("h3", {}, title), ...fields);
  const after = (title) => [...grid.children].find((c) => (c.querySelector("h3") || {}).textContent === title);
  const recording = card("More recording",
    field("Record League of Legends", "Off: League matches are still added with their moments and the overlay works, but without video.", check("s-rec-league", (s.record_games || {}).league !== false)),
    field("Recordings folder", "Where new recordings and clips go. Empty: the usual place.",
      h("input", { type: "text", id: "s-recdir", value: s.recordings_dir || "", placeholder: info && info.data_folder, style: "width:240px" })),
    field("Keep deleted items in the Trash for (days)", "Deleted matches, recordings and clips can be restored from the Trash (in the New look) until then. 0 deletes at once.", num("s-trash", s.trash_days ?? 30, 0, 365)),
    field("Discord upload limit", "Clips copied for Discord are made smaller than this when they are bigger.",
      h("select", { id: "s-discord" }, ...[[10, "10 MB (free)"], [50, "50 MB (Nitro Basic)"], [500, "500 MB (Nitro)"]]
        .map(([v, l]) => h("option", { value: v, selected: (s.discord_limit_mb || 10) === v }, l)))));
  const fix = card("Fix old recordings",
    field("Re-cut clips in sync", "Cuts clips again from their match's full recording (fixing drift in it first), so the sound is in step with the picture. Clips from Insights stay as they are.",
      h("button", { type: "button", onclick: () => recutDialog().catch(fail) }, "Re-cut clips …")),
    driftCard());
  const rec = after("Recording");
  if (rec) rec.after(recording, audioCard(card, field, check)); else grid.prepend(recording, audioCard(card, field, check));
  grid.append(insightsCard(card, field, check), otherGamesCard(card, field, check), riotCard(card, field, s), fix);
  renderCustomGames();
  loadWindows().catch(() => {});
  loadAudioDevices().catch(() => {});
};

// Runs before his Save handler, which copies state.settings and adds his fields.
document.addEventListener("submit", (e) => {
  if (!e.target || e.target.id !== "settings-form" || !$("s-rec-league")) return;
  const s = state.settings;
  const n = (id) => Number($(id).value);
  s.record_games = { ...s.record_games, league: $("s-rec-league").checked };
  s.recordings_dir = $("s-recdir").value.trim().replace(/^"|"$/g, "") || null;
  s.trash_days = Math.max(0, Math.round(n("s-trash")));
  s.discord_limit_mb = Number($("s-discord").value) || 10;
  s.riot_api_key = $("s-riot-key").value.trim();
  s.insights = { ...(s.insights || {}), enabled: $("s-ins-on").checked, valorant_names: $("s-ins-val").value.split(/[\n,]/).map((x) => x.trim()).filter(Boolean),
    db_path: $("s-ins-db").value.trim().replace(/^"|"$/g, "") || null };
  if ($("s-au-sound")) {
    s.audio = { desktop: $("s-au-sound").value === "desktop", output_device: $("s-au-out").value, mic: $("s-au-mic").checked,
      mic_device: $("s-au-mic-dev").value, mic_volume: Math.max(0, Math.min(400, Math.round(n("s-au-vol")))) };
  }
  s.custom_games = state.customGames.map((g, i) => ({ ...g, name: ($(`s-cg-name-${i}`)?.value ?? g.name).trim(), enabled: $(`s-cg-on-${i}`)?.checked ?? g.enabled }));
}, true);

// ---- Insights: champions card, session recap, LP and player lookups

const hisRender = RiftInsights.render;
RiftInsights.render = (root, matches, opts) => {
  insightsOptions()
    .then((mine) => hisRender(root, matches, { ...opts, ...mine, queueName: tidyQueue }))
    .catch(() => hisRender(root, matches, opts));
};

// ---- What's new after an update

setTimeout(() => showWhatsNew().catch(() => {}), 1500);
