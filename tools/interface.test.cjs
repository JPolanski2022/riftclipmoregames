// Run with node --test tools/interface.test.cjs. No live media, Tauri or server.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const Footage = require("../app/ui/footage.js");
const read = (file) => fs.readFileSync(path.resolve(__dirname, "..", file), "utf8");
const desktop = read("app/ui/navigation.js") + "\n" + read("app/ui/app.js");
const mobile = read("web/site/app.js");
const clips = [{ id: 5, match_id: 1, start: 120, end: 140 }, { id: 6, match_id: 1, start: 300, end: 325 }];
const details = { match: { id: 1 }, clips };

function element() {
  return {
    children: [], dataset: {}, style: { setProperty() {} }, classList: { add() {}, remove() {}, toggle() {} },
    append(...nodes) { this.children.push(...nodes); },
    replaceChildren(...nodes) { this.children = nodes; },
    querySelector: element, querySelectorAll: () => [], addEventListener() {}, setAttribute() {},
  };
}
function desktopApp(context) {
  const document = { body: element(), documentElement: element(), getElementById: element,
    createElementNS: element, createElement: element, createTextNode: String, addEventListener() {}, querySelectorAll: () => [] };
  const window = { __TAURI__: { core: {} }, addEventListener() {} };
  const run = vm.createContext({ window, document, Footage, setInterval() {}, ...context });
  vm.runInContext(desktop.slice(0, desktop.lastIndexOf("(async () => {")), run);
  return (code) => vm.runInContext(code, run);
}

test("Quick find searches match summaries, caps results and only offers live champ select", () => {
  const games = Array.from({ length: 9 }, (_, id) => ({
    id, champion: id ? "Gwen" : "Senna", queue: "Ranked Solo", result: "win", account: "Player#NA",
  }));
  const run = desktopApp({ games });
  assert.equal(run('Nav.search("", games, false).filter(x => x.match).length'), 3);
  assert.equal(run('Nav.search("GWEN ranked  player", games, false).filter(x => x.match).length'), 6);
  assert.equal(run('Nav.search("champ select", games, false)[0].page'), undefined);
  assert.equal(run('Nav.search("champ select", games, true)[0].page'), "champselect");
  assert.equal(run('Nav.search("  first blood  ", games, false)[0].term'), "first blood");
});

function navigationApp() {
  const ids = new Map();
  function control() {
    const handlers = {}, classes = new Set();
    return Object.assign(element(), {
      id: "", value: "", attrs: {}, nodeType: 1, hidden: true,
      addEventListener(k, fn) { handlers[k] = fn; },
      emit(k, key) { handlers[k]({ key, preventDefault() {} }); },
      setAttribute(k, v) { this.attrs[k] = v; }, removeAttribute(k) { delete this.attrs[k]; },
      classList: {
        contains: (k) => classes.has(k),
        toggle(k, on) { if (on) classes.add(k); else classes.delete(k); },
      },
      showModal() { this.open = true; }, close() { this.open = false; },
      focus() { this.focused = true; }, scrollIntoView() {},
    });
  }
  const html = read("app/ui/index.html");
  for (const [, id] of html.matchAll(/\bid="([^"]+)"/g)) ids.set(id, control());
  const buttons = {};
  for (const [, tab] of html.matchAll(/data-tab="(\w+)"/g)) {
    buttons[tab] = control();
    buttons[tab].dataset.tab = tab;
  }
  const prefs = new Map();
  const run = desktopApp({ ids, buttons, control, clearTimeout, localStorage: {
    getItem: k => prefs.get(k) ?? null, setItem: (k, v) => prefs.set(k, v),
  } });
  run(`
    document.getElementById = id => ids.get(id);
    document.createElement = control;
    document.documentElement = control();
    document.querySelectorAll = sel => sel === "#rail [data-tab]" ? Object.values(buttons) : [];
    window.matchMedia = () => ({ matches: true, addEventListener() {} });
    wantIcons = () => {};
    loadClips = async () => {};
    Nav.init();
  `);
  return { run, buttons, get: id => ids.get(id), prefs };
}

test("the compact sidebar remembers expansion and Clips stays selected under the Favorites filter", () => {
  const { run, buttons, get, prefs } = navigationApp();
  assert.equal(get("rail-toggle").attrs["aria-expanded"], "false");
  get("rail-toggle").emit("click");
  assert.equal(prefs.get("riftclip.compactRail"), "false");
  assert.equal(buttons.favorites, undefined, "no Favorites entry in the sidebar");
  run("state.clipCounts = [102, 7]; renderCounts()");
  run('showTab("favorites")');
  assert.equal(get("clips-total").textContent, "7 total");
  assert.equal(get("clips-title").textContent, "Favorites");
  assert.equal(buttons.clips.attrs["aria-current"], "page");
  run('state.matchFrom = "clips"; showTab("matches")');
  assert.equal(buttons.clips.attrs["aria-current"], "page");
  run("showTab(state.matchFrom)");
  buttons.clips.emit("click");
  assert.equal(run("state.clipFilter"), "all");
  assert.equal(buttons.clips.attrs["aria-current"], "page");
});

test("Quick find supports keyboard selection, dismissal and a fresh clip search", () => {
  const { run, get } = navigationApp();
  const input = get("find-input");
  run('state.matches = [{id: 42, champion: "Gwen", started_at: 1000}]; openMatch = id => state.selectedId = id; Nav.recent()');
  get("recent-games").children[0].emit("click");
  assert.equal(run("state.selectedId"), 42);
  get("quick-open").emit("click");
  input.emit("keydown", "Escape");
  assert.equal(get("quick-find").open, false);
  run('state.clipFilter = "fav"; $("clip-event").value = "victim"; Nav.open()');
  input.value = "Gwen";
  input.emit("input");
  // The champion's own page, then the match, then the clip search.
  input.emit("keydown", "ArrowDown");
  input.emit("keydown", "ArrowDown");
  assert.equal(input.attrs["aria-activedescendant"], "result-2");
  input.emit("keydown", "Enter");
  assert.equal(get("quick-find").open, false);
  assert.equal(get("clip-search").value, "Gwen");
  assert.equal(get("clip-event").value, "");
  assert.equal(run("state.tab"), "clips");
  assert.equal(run("state.clipFilter"), "all");
});

test("returning to Matches restores a date jump and loaded pages", async () => {
  const { run, get } = navigationApp();
  run(`
    state.tab = "history";
    state.matches = Array.from({length: 128}, (_, id) => ({ id, started_at: 1000 }));
    renderHistoryFilters = fillPlayers = () => {};
    historySummary = () => null;
    historyRow = m => m;
    const make = document.createElement;
    document.createElement = () => Object.assign(make(), { before() {} });
    loadMatches = async () => {};
    renderHistory(43, 103);
    const focusedRow = control();
    focusedRow.dataset.match = "64";
    document.activeElement = { closest: () => focusedRow };
    document.querySelector = selector => selector === '#hist-list [data-match="64"]' ? focusedRow : null;
    $("view-history").scrollTop = 1200;
    showTab("matches");
    $("view-history").scrollTop = 0;
    showTab("history");
  `);
  await new Promise(setImmediate);
  assert.equal(run("focusedRow.focused"), true);
  assert.equal(run("hist.start"), 43);
  assert.equal(run("hist.shown"), 103);
  assert.equal(get("view-history").scrollTop, 1200);
});

const fight = [
  { type: "champion_kill", rec_time: 104, game_time: 80, involvement: "killer", detail: "Gwen killed Vi" },
  { type: "champion_kill", rec_time: 108, game_time: 84, involvement: "killer", detail: "Gwen killed Lulu" },
  { type: "multikill", rec_time: 108, game_time: 84, involvement: "killer", detail: "Double kill by Gwen" },
  { type: "champion_kill", rec_time: 115, game_time: 91, involvement: "killer", detail: "Gwen killed Jinx" },
  { type: "multikill", rec_time: 115, game_time: 91, involvement: "killer", detail: "Triple kill by Gwen" },
];

test("Watch groups a growing fight once and preserves unrelated events in order", () => {
  const run = desktopApp({ fight });
  run(`
    const objective = { type: "dragon", rec_time: 106, involvement: "team", detail: "Dragon" };
    const entries = momentEntries(visibleEvents([...fight, objective]));
  `);
  assert.equal(run("entries.length"), 2);
  assert.equal(run("entries[0].event.detail"), "Triple kill by Gwen");
  assert.deepEqual(Array.from(run("entries[0].kills.map(k => k.rec_time)")), [104,108,115]);
  assert.equal(run("entries[1].event"), run("objective"));
  assert.equal(run('state.filters.delete("kills"); momentEntries(visibleEvents([...fight, objective])).length'), 1);
});

test("a fight with missing footage seeks the first available kill and clips span the entire fight", () => {
  const run = desktopApp({ fight });
  run(`
    const kills = momentEntries(fight)[0].kills;
    video = { duration: 180 };
    state.details = { match: {}, clips: [{start: 107, end: 110}] };
  `);
  assert.equal(run("fightTarget(kills).rec_time"), 108);
  assert.equal(run("momentTitle(kills[1], true)"), "Game 01:24 · Recording 01:48 · Gwen killed Lulu");
  assert.equal(run("state.details.clips = []; playable(fightTarget(kills).rec_time)"), false);
  run(`
    state.details.match.recording_path = "demo.mp4";
    renderClipBar = renderSelection = seek = () => {};
    document.getElementById = () => null;
    selectAround(kills[0], kills.at(-1), fight.at(-1).detail);
  `);
  assert.equal(run("state.sel.start"), 92);
  assert.equal(run("state.sel.end"), 121);
});

test("filtering updates the list and timeline without resetting playback or collapsing open fights", () => {
  const { run, get } = navigationApp();
  run(`
    ids.set("side", control());
    ids.set("moment-list", control());
    ids.set("moment-count", control());
    document.createElement = () => Object.assign(control(), { hidden: false });
    state.details = { match: {recording_path: "match.mp4"}, events: ${JSON.stringify(fight)}, clips: [] };
    video = { currentTime: 30, playbackRate: 1.5, volume: 0.35 };
    let redraws = 0;
    renderTimeline = () => redraws++;
    const side = $("side");
    fillMoments(side);
    const filters = momentFilters();
    const group = $("moment-list").children[0];
    const toggle = group.children[0].children.at(-1);
    toggle.emit("click");
  `);
  assert.equal(get("moment-count").textContent,"1");
  assert.equal(run("group.children[1].hidden"), false);
  assert.equal(run("group.children[1].children.length"), 3);
  run('filters.children[0].emit("click")');
  assert.equal(get("moment-count").textContent,"0");
  run('filters.children[0].emit("click")');
  assert.equal(run('$("moment-list").children[0].children[1].hidden'), false);
  assert.equal(run("redraws"), 2);
  assert.equal(run("video.currentTime"), 30);
  assert.equal(run("video.playbackRate"), 1.5);
  assert.equal(run("video.volume"), 0.35);
});

test("Home requests summaries and counts without opening a player", async () => {
  const calls = [];
  const run = desktopApp({ invokeTest: async (cmd) => {
    calls.push(cmd);
    return cmd === "list_matches" ? [{ id: 1 }] : [55743, 2];
  } });
  await run('tauri.core.invoke = invokeTest; wantIcons = () => {}; state.tab = "home"; loadMatches()');
  assert.deepEqual(calls.sort(), ["clip_counts", "list_matches"]);
  assert.equal(run("state.selectedId"), null);
});

test("opening a clip from Review shows Watch and restores the Clips origin", async () => {
  const played = [];
  const run = desktopApp({ details, played });
  await run(`
    state.tab = "clips";
    state.matchMode = "review";
    loadPref = () => "review";
    showTab = (tab) => { state.tab = tab; };
    selectMatch = async () => { state.details = details; video = { readyState: 1 }; };
    playClip = (c) => played.push(c.id);
    openInMatch(details.clips[1]);
  `);
  assert.equal(run("state.matchMode"), "watch");
  assert.equal(run("state.matchFrom"), "clips");
  assert.deepEqual(played, [6]);
});

test("a gap never jumps forward, and lead-in stays within a clip", () => {
  const played = [];
  const run = desktopApp({ details, played });
  run(`
    state.details = details;
    video = {};
    state.clipFile = true;
    toast = () => played.push("unavailable");
    playClip = (c, opts) => played.push(c.id, opts.at);
    goTo(200, 6);
    goTo(302, 6);
  `);
  assert.deepEqual(played, ["unavailable", 6, 300]);
  assert.equal(Footage.available(details, 200), false);
  assert.equal(Footage.available({ match: { recording_path: "full.mp4" }, clips }, 200), true);
});

test("clock mapping uses a nearby event after a reconnect", () => {
  const events = [{ game_time: 275, rec_time: 350 }, { game_time: 510, rec_time: 540 }];
  assert.equal(Footage.recordingTime(events, 275), 350);
  assert.equal(Footage.recordingTime(events, 512), 542);
});

test("mobile parent navigation carries the selected clip", () => {
  const parse = vm.runInNewContext(mobile.slice(mobile.indexOf("function parse(hash)"), mobile.indexOf("const curScreen")) + ";parse");
  assert.equal(parse("#/m/42?clip=37").clip, 37);
  assert.equal(parse("#/m/42").id, 42);
});

test("mobile thumbnails wait for the viewport before requesting more", async () => {
  const requests = [];
  let intersect;
  const scr = { el: element(), body: element() };
  const context = {
    scr, clipFilter: "all", data: { index: [] }, loadIndex: async () => [],
    h: (tag, props) => Object.assign(element(), props), largeTitle: element, put() {},
    clipCard: element, dayLabel: () => "Today",
    loadClips: async () => Array.from({ length: 121 }, (_, id) => ({ id, thumb: String(id) })),
    fileUrls: async (paths) => { requests.push(paths.length); return new Map(); },
    IntersectionObserver: class { constructor(fn) { intersect = fn; } disconnect() {} observe() {} },
  };
  await vm.runInNewContext(mobile.slice(mobile.indexOf("async function buildClips("), mobile.indexOf("async function buildClip(")) + ";buildClips(scr)", context);
  await new Promise(setImmediate);
  assert.deepEqual(requests, [40]);
  for (let i = 0; i < 3; i++) { intersect([{ isIntersecting: true }]); await new Promise(setImmediate); }
  assert.deepEqual(requests, [40, 40, 40, 1]);
});

test("a delayed media load cannot play over another match", () => {
  const run = desktopApp({});
  const n = run(`
    let completions = 0, ready;
    video = { src: "first", addEventListener: (_, callback) => { ready = callback; } };
    whenReady(() => completions++);
    video.src = "second";
    ready();
    whenReady(() => completions++);
    video = { src: "third" };
    ready();
    completions;
  `);
  assert.equal(n, 0);
});

test("gold swings compare one minute, interpolate odd intervals and skip recording gaps", () => {
  const run = desktopApp({});
  run(`
    const points = Array.from({ length: 12 }, (_, i) => ({ t: i * 6, diff: i * 60 }));
    points[10].t = 61;
    points[10].diff = 650;
    const later = Array.from({ length: 11 }, (_, i) => ({ t: 125 + i * 6, diff: -2000 - i * 30 }));
    const swings = goldSwings(points.concat(later));
  `);
  assert.equal(run("swings[0].start"), 1);
  assert.equal(run("swings[0].before"), 10);
  assert.equal(run("swings[0].delta"), 640);
  assert.equal(run("swings[1].delta"), -300);
  assert.equal(run("goldSwings(points.slice(0, 9)).length"), 0);
  assert.equal(run("goldSwings([{t:0,diff:0}, {t:60,diff:4000}]).length"), 0);
});

test("postgame picks merge nearby deaths, retain a multikill and use the playable kill", () => {
  const run = desktopApp({ details });
  run(`
    const events = [
      { type: "champion_kill", involvement: "killer", detail: "Gwen killed Vi", rec_time: 117, game_time: 62 },
      { type: "champion_kill", involvement: "killer", detail: "Gwen killed Jhin", rec_time: 123, game_time: 68 },
      { type: "multikill", involvement: "killer", detail: "Double kill by Gwen", rec_time: 123, game_time: 68 },
      { type: "champion_kill", involvement: "victim", detail: "Vi killed Gwen", rec_time: 311, game_time: 256 }
    ];
    const report = { deaths: [{ t: 256, kind: "lane", overstayed: true }, { t: 270, kind: "lane" }] };
    const plays = reviewPlays({ ...details, events }, report);
  `);
  assert.equal(run("plays.length"), 2);
  assert.equal(run("plays[0].title"), "Double kill");
  assert.equal(run("plays[0].event.rec_time"), 123);
  assert.equal(run("plays[1].event.rec_time"), 311);
  assert.equal(run("plays[1].lead"), 24);
  assert.equal(run("reviewPlays({ ...details, events }, null)[1].title"), "Vi killed Gwen");
  assert.equal(run("reviewPlays({ ...details, events: [], clips: [] }, report)[0].available"), false);
});

test("pattern counts use only known timelines and count overlapping deaths separately", () => {
  const run = desktopApp({});
  run(`const groups = patternStats([
    { id: 3, f: {} },
    { id: 1, f: { dk: [1, 1, 0, 0, 0, 0], ov: 1 }, started_at: 10 },
    { id: 2, f: { dk: [0, 1, 0, 0, 0, 0], ov: 0 }, started_at: 20 },
    { id: 4, f: { dk: [0, 0, 0, 0, 0, 0], ov: 0 } }
  ]);`);
  assert.equal(run("groups.length"), 2);
  assert.equal(run("groups[0].n"), 3);
  assert.equal(run("groups[0].hits.length"), 1);
  assert.equal(run("groups[1].total"), 3);
  assert.equal(run("groups[1].hits[0].id"), 2);
  assert.equal(run("reviewQueue([{f:{}}])"), null);
});

test("pattern trends compare equal recent windows, including games without a death", () => {
  const run = desktopApp({});
  run(`const games = Array.from({ length: 24 }, (_, i) => ({
    started_at: i, f: { dk: [0, 0, 0, 0, 0, 0], ov: i < 14 ? 1 : 0 }
  }));`);
  assert.equal(run("patternStats(games.slice(0,9))[0].trend"), null);
  assert.equal(run("patternStats(games.slice(0,11))[0].trend.size"), 5);
  assert.equal(run("patternStats(games)[0].trend.prior"), 10);
  assert.equal(run("patternStats(games)[0].trend.recent"), 0);
});

test("an example search stops if filters change during a match lookup", async () => {
  const run = desktopApp({ details });
  await run(`
    state.tab = "insights";
    const action = { isConnected: true };
    let checked = 0;
    tauri.core.invoke = async cmd => {
      if (cmd === "match_details") {
        action.isConnected = false;
        checked++;
        return { ...details, events: [] };
      }
      return { report: { deaths: [{ t: 310, kind: "collapse" }] } };
    };
    openMatch = () => { throw Error("stale scan opened a match"); };
    findExamples([{id: 1}, {id: 2}], reviewPatterns[3], action, {});
  `);
  assert.equal(run("checked"), 1);
});

test("review examples skip gaps and use the selected games", async () => {
  const opened = [];
  const run = desktopApp({ details, opened, element });
  await run(`
    state.tab = "insights";
    tauri.core.invoke = async (cmd) => cmd === "match_details" ? { ...details, events: [] } :
      { report: { deaths: [{ t: 200, overstayed: true }, { t: 310, overstayed: true }, { t: 312, overstayed: false }] } };
    openMatch = (id, opts) => opened.push(id, opts.event.rec_time);
    findExamples([{ id: 1 }], reviewPatterns[0], { isConnected: true }, {});
  `);
  assert.deepEqual(opened, [1, 310]);
});

test("example playback uses the setup before a saved clip and respects clip-only boundaries", () => {
  const run = desktopApp({ details });
  run(`
    state.details = { ...details, match: { recording_path: "full" } };
    state.matchMode = "watch";
    video = {};
    let destination;
    leaveClipTo = t => destination = t;
    playClip = (c, opts) => destination = opts.at;
    watchReview(125, 24);
  `);
  assert.equal(run("destination"), 101);
  assert.equal(run("state.details = details; watchReview(125, 24); destination"), 120);
});

test("Review shows only the tabs a match has something for", () => {
  const run = desktopApp({});
  const tabs = (details, more = "") => { run(`state.details = ${JSON.stringify(details)}; state.goldline = null; state.par = null; state.buildPath = null; ${more}`); return run("reviewTabs().map(([k]) => k).join()"); };
  const build = { stats_v: 2 };
  const me = { is_me: true, team: "ORDER", position: "TOP", build }, foe = { team: "CHAOS", position: "TOP", build };
  assert.equal(tabs({ players: [me, foe] }), "summary,laning,fights,team,build");
  // ARAM: no positions, and a gold line for the teams only.
  assert.equal(tabs({ players: [{ ...me, position: "" }, { ...foe, position: "" }] }, "state.goldline = { points: [{ t: 0, team: 0 }, { t: 60, team: 5 }] };"), "summary,fights,team,build");
  // Imported from Outplayed: nobody known.
  assert.equal(tabs({ players: [] }), "summary,fights");
  // Too short for a verdict, but the lane was measured.
  assert.equal(tabs({ players: [], lead: null }, 'state.goldline = { opponent: "Zed", points: [{ t: 0, gold: 0 }, { t: 60, gold: 90 }] };'), "summary,laning,fights");
});

test("a death report that arrives late refreshes the match once", async () => {
  let info = { state: "waiting" };
  const run = desktopApp({ look: () => Promise.resolve(info) });
  run(`tauri.core.invoke = look; state.details = { match: { id: 7 } }; state.goldline = {}; var refreshed = 0, seen = [], waits = 0;
    refreshDetails = () => { refreshed++; }; withDeathReport((r) => seen.push(r), () => waits++);`);
  await new Promise(setImmediate);
  assert.equal(run("waits"), 1);
  // A second card on the page waits for the same report.
  run("withDeathReport((r) => seen.push(r), () => waits++);");
  await new Promise(setImmediate);
  assert.equal(run("waits"), 2);
  run("reportWaiting.load();");
  await new Promise(setImmediate);
  assert.equal(run("waits"), 4, "both hear how it is going");
  info = { report: { deaths: [] } };
  run("reportWaiting.load();");
  await new Promise(setImmediate);
  assert.equal(run("refreshed"), 1);
  assert.equal(run("seen.length"), 2);
  assert.equal(run("reportWaiting"), null);
  // Known now: no more asking.
  assert.equal(run("var again = 0; withDeathReport(() => again++); again"), 1);
});

test("the phone's settings screen has its own address under Me", () => {
  const parse = vm.runInNewContext(mobile.slice(mobile.indexOf("function parse(hash)"), mobile.indexOf("const curScreen")) + ";parse");
  assert.equal(parse("#/me/settings").kind, "settings");
  assert.equal(parse("#/me").tab, "me");
});

test("champ select sums up a record and links to counters", () => {
  const run = desktopApp({});
  const games = [{ r: "loss", f: { opp: "Camille" } }, { r: "win", f: { opp: "Darius" } }, { r: "loss", f: { opp: "Darius" } }, { r: "" }];
  assert.deepEqual({ ...run(`champRecord(${JSON.stringify(games)})`) }, { w: 1, l: 2, n: 4, wr: 33 });
  assert.equal(run(`wrText(champRecord(${JSON.stringify(games.slice(1, 3))}))`), "50% · 1W 1L");
  assert.equal(run(`wrText(champRecord([{ r: "" }]))`), "1 game");
  assert.equal(run('uggCounters("Kai\'Sa")'), "https://u.gg/lol/champions/kaisa/counter");
});

test("Insights opens on a page it has, and its findings point to one", () => {
  const nodes = [];
  const el = () => Object.assign(element(), { nodeType: 1, style: { cssText: "" }, contains: () => false, focus() {}, scrollIntoView() {} });
  const stored = { "rc.ins.section": "gone" };
  const run = vm.createContext({ window: {}, localStorage: { getItem: (k) => stored[k] ?? null, setItem: (k, v) => { stored[k] = v; } },
    document: { head: el(), createElement: (tag) => { const n = Object.assign(el(), { tag }); nodes.push(n); return n; }, createTextNode: String } });
  vm.runInContext(read("app/ui/insights.js"), run);
  const { RiftInsights } = run.window;
  const game = (i) => ({ id: i, started_at: 1.7e9 + i * 86400, c: "Gwen", q: "Ranked Solo/Duo", r: i % 3 ? "loss" : "win", k: 3, d: 5, a: 4, dur: 1800,
    f: { opp: "Darius", pos: "TOP", cs: 180, l10: -400, dk: [1, 1, 0, 0, 0, 0], dg: [[8, "top"]], ov: 1, al: [], en: [], rk: ["GOLD", "II", 20] } });
  const games = Array.from({ length: 24 }, (_, i) => game(i));
  const root = el();
  RiftInsights.render(root, games, { tabsClass: "review-tabs" });
  assert.equal(root.children.length, 3); // tabs, filters, page
  assert.deepEqual(root.children[0].children.map((b) => b.className), ["on active", "", "", "", ""]);
  const notes = RiftInsights.highlights(games);
  assert.ok(notes.length >= 2);
  assert.ok(notes.every((n) => ["", "overview", "performance", "laning", "matchups", "habits"].includes(n.sec)));
});

test("the queue filter offers every queue, and forgets one that is gone", () => {
  const run = desktopApp({ games: [{ queue: "Ranked Flex", champion: "Gwen" }, { queue: "ARAM", champion: "Ashe" }, { queue: "Ranked Solo/Duo", champion: "Gwen" }] });
  run('state.matches = games; stdQueue = (q) => q; hist.queue = "Clash"; renderHistoryFilters();');
  assert.equal(run("hist.queue"), "all");
  run('hist.queue = "ranked"; renderHistoryFilters();');
  assert.equal(run("hist.queue + histMatches().length"), "ranked2");
  run('state.matches = games.slice(1, 2); renderHistoryFilters();');
  assert.equal(run("hist.queue"), "all");
});

test("a pressed key gets the name the hotkey reader knows", () => {
  const run = desktopApp({});
  const name = (e) => run(`keyName(${JSON.stringify({ key: "", code: "", ...e })})`);
  assert.equal(name({ code: "F10", key: "F10" }), "F10");
  assert.equal(name({ code: "KeyQ", key: "a" }), "A"); // AZERTY
  assert.equal(name({ code: "Digit7", key: "&" }), "7");
  assert.equal(name({ code: "Numpad3", key: "3" }), "Numpad3");
  assert.equal(name({ code: "ArrowUp", key: "ArrowUp" }), "Up");
  assert.equal(name({ code: "Tab", key: "Tab" }), null); // the scoreboard
  assert.equal(name({ code: "Enter", key: "Enter" }), null);
  assert.equal(run('keyMods({ ctrlKey: true, shiftKey: true }).join("+")'), "Ctrl+Shift");
  assert.equal(run('keyClash(["F9", "F7", " f9 "])'), " f9 ");
  assert.equal(run('keyClash(["F9", "F7", "Ctrl+F9"])'), null);
  // Every name it can give is one engine/hotkey.rs reads.
  const rust = read("crates/engine/src/hotkey.rs");
  for (const code of ["Space", "Insert", "Delete", "Home", "End", "PageUp", "PageDown", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Pause", "ScrollLock"])
    assert.ok(rust.includes(`"${name({ code }).toLowerCase()}" =>`), code);
});

test("deaths that cost an objective lead the plays to review, and patterns skip games without records", () => {
  const run = desktopApp({});
  run('RiftInsights = { takenText: (l) => l.join("+") }; window.RiftInsights = RiftInsights;'.replace("RiftInsights = {", "var RiftInsights = {"));
  const details = { match: { recording_path: "r.mp4", duration: 2000 }, clips: [], events: [{ type: "game_start", rec_time: 0, game_time: 0 }] };
  const report = { deaths: [{ t: 300, kind: "lane", by: ["Zed"], lost: ["turret"] }, { t: 900, kind: "pick", by: ["Zed"], lost: ["turret", "baron"] }] };
  const plays = run(`reviewPlays(${JSON.stringify(details)}, ${JSON.stringify(report)}).map((p) => p.title)`);
  assert.deepEqual([...plays], ["Lane fight", "Died, then lost baron"]);
  const games = [{ started_at: 2, f: { dk: [1, 0, 0, 0, 0, 0], ov: 0, dc: [1, 0, 0] } }, { started_at: 1, f: { dk: [1, 0, 0, 0, 0, 0], ov: 0 } }];
  const row = run(`patternStats(${JSON.stringify(games)}).find((r) => r.pattern.label === "Gave something away")`);
  assert.deepEqual([row.total, row.n], [1, 1]);
});

test("what was taken reads as a sentence", () => {
  const run = vm.createContext({ window: {}, document: { head: element(), createElement: element, createTextNode: String } });
  vm.runInContext(read("app/ui/insights.js"), run);
  const { takenText } = run.window.RiftInsights;
  assert.equal(takenText(["dragon"]), "a dragon");
  assert.equal(takenText(["turret", "dragon", "turret", "baron"]), "2 towers, a dragon and Baron");
  assert.equal(takenText([]), "");
});

test("the game's picture keeps every face near its time, without overlaps", () => {
  const run = vm.createContext({ window: {}, document: { ...element(), head: element(), createElement: element }, localStorage: { getItem() {}, setItem() {} } });
  vm.runInContext(read("app/ui/insights.js"), run);
  const { layoutFaces } = run.window.RiftInsights;
  // Where the moments of a real 28-kill-and-death game fell, as a share of its length.
  const busy = [180, 203, 292, 322, 357, 430, 470, 493, 511, 575, 622, 636, 683, 730, 735, 781, 812, 820, 895, 968, 977, 1043, 1052, 1112, 1250, 1300, 1420, 1590].map((x) => (x - 58) / 1543);
  for (const [w, size, near] of [[1543, 30, 25], [1080, 30, 25], [326, 30, 25]]) {
    const want = busy.map((f) => f * w), at = layoutFaces(want, w, size);
    assert.equal(at.length, busy.length);
    at.forEach((a, i) => {
      const goal = Math.min(w - size / 2, Math.max(size / 2, want[i]));
      assert.ok(Math.abs(a.x - goal) <= near, `${w}px: face ${i} is ${Math.round(a.x - goal)}px off`);
      assert.ok(a.x >= size / 2 - 1 && a.x <= w - size / 2 + 1, `${w}px: face ${i} is inside`);
      at.slice(0, i).forEach((b) => assert.ok(a.row !== b.row || Math.abs(a.x - b.x) >= size, `${w}px: faces overlap`));
    });
  }
  assert.equal(Math.max(...layoutFaces([100, 300, 500], 1000, 34).map((a) => a.row)), 0, "a calm game stays on one row");
  const fight = layoutFaces([400, 404, 408, 412], 1000, 34);
  assert.equal(Math.max(...fight.map((a) => a.row)), 1, "four kills in one fight take two rows, not a tower");
  assert.equal(layoutFaces([], 500, 34).length, 0);
});

test("timeline portraits name the other champion, and leave turrets and minions as badges", () => {
  const run = desktopApp({ details: { match: { id: 1 }, clips: [], players: [{ champion: "Gwen" }, { champion: "Vi" }] } });
  run("state.details = details");
  const who = (detail, involvement, type = "champion_kill") => run(`eventChampion(${JSON.stringify({ type, detail, involvement })})`);
  assert.equal(who("Gwen killed Vi", "killer"), "Vi");
  assert.equal(who("Vi killed Gwen", "victim"), "Vi");
  assert.equal(who("Enemy turret killed Gwen", "victim"), null);
  assert.equal(who("Dragon", "team", "dragon"), null);
  run("state.details = { ...details, players: [] }"); // an imported match
  assert.equal(who("Vi killed Gwen", "victim"), "Vi");
  assert.equal(who("A minion killed Gwen", "victim"), null);
});

test("a multikill's circle is cut into one slice for each champion", () => {
  const run = vm.createContext({ window: {}, document: { ...element(), head: element(), createElement: element }, localStorage: { getItem() {}, setItem() {} } });
  vm.runInContext(read("app/ui/insights.js"), run);
  const area = (p) => Math.abs(p.reduce((a, [x, y], i) => { const [u, v] = p[(i + 1) % p.length]; return a + x * v - u * y; }, 0)) / 2;
  for (const n of [2, 3, 4, 5]) {
    const slices = Array.from({ length: n }, (_, i) => run.window.RiftInsights.slice(i, n));
    slices.forEach((s) => {
      assert.ok(Math.abs(area(s.points) - Math.PI * 2500 / n) < 60, `${n}: equal slices`);
      s.points.forEach(([x, y]) => assert.ok(x >= s.left - 0.1 && x <= s.left + s.side + 0.1 && y >= s.top - 0.1 && y <= s.top + s.side + 0.1, `${n}: the portrait fills its slice`));
    });
    assert.ok(slices[0].out[0] < 0, `${n}: the first kill is on the left`);
  }
});

// ---------------------------------------------------------------- champions

const lane = (r, o = {}) => ({ id: 1, c: "Irelia", r, k: 5, d: 4, a: 5, dur: 1800, started_at: 1000, f: { pos: "TOP", opp: "Camille", l10: 0, ...o } });
function championApp() {
  const run = desktopApp({});
  run(read("app/ui/insights.js").replace("document.head.append(style)", "") + ";globalThis.RiftInsights = window.RiftInsights;");
  run(read("app/ui/champion-cards.js") + ";globalThis.ChampionCards = window.ChampionCards;");
  return run;
}

test("a champion's findings name the lane that costs most games and need enough of them", () => {
  const run = championApp();
  const many = (n, r, o) => Array.from({ length: n }, () => lane(r, o));
  const games = [...many(2, "win", { l10: -300 }), ...many(6, "loss", { l10: -300 }), // Camille 2-6
    ...many(1, "win", { opp: "Renekton" }), ...many(3, "loss", { opp: "Renekton" }), // a worse rate over fewer games
    ...many(5, "win", { opp: "Aatrox" }), ...many(1, "loss", { opp: "Aatrox" })];
  const notes = JSON.parse(run(`JSON.stringify(ChampionCards.notes("Irelia", ${JSON.stringify(games)}, []))`));
  assert.equal(notes[0].text, "Camille is your hardest lane: 2 wins in 8 games, 300 gold behind at 10 minutes.");
  assert.equal(notes[0].tone, "down");
  assert.ok(notes.some((n) => n.tone === "up" && n.text.startsWith("Aatrox is your best matchup: 5 wins in 6")));
  assert.equal(run(`ChampionCards.notes("Irelia", ${JSON.stringify(many(3, "loss"))}, []).length`), 0);
});

test("a champion's deaths are compared with the other champions' only with enough of both", () => {
  const run = championApp();
  const g = (dk, n) => Array.from({ length: n }, () => lane("win", { opp: "", dk }));
  const find = (mine, others) => JSON.parse(run(`JSON.stringify(ChampionCards.notes("Irelia", ${JSON.stringify(mine)}, ${JSON.stringify(others)}))`)).map((n) => n.text);
  assert.ok(find(g([1, 0, 3, 0, 0, 0], 10), g([3, 0, 1, 0, 0, 0], 10)).includes("Lane fights are 75% of your deaths on Irelia, against 25% on your other champions."));
  assert.ok(!find(g([1, 0, 3, 0, 0, 0], 10), g([3, 0, 1, 0, 0, 0], 3)).some((t) => /of your deaths/.test(t)));
});

test("matchup portraits never cover each other, even on one spot, and stay on the map", () => {
  const run = championApp();
  const pts = [{ x: 300, y: 150 }, { x: 300, y: 150 }, { x: 302, y: 151 }, { x: 0, y: 0 }, { x: 640, y: 330 }, { x: 320, y: 160 }];
  const at = JSON.parse(run(`JSON.stringify(ChampionCards.spread(${JSON.stringify(pts)}, 640, 330, 46))`));
  for (const [i, a] of at.entries()) {
    assert.ok(a.x >= 22.9 && a.x <= 617.1 && a.y >= 22.9 && a.y <= 307.1, `on the map: ${JSON.stringify(a)}`);
    for (const b of at.slice(i + 1)) assert.ok(Math.abs(a.x - b.x) > 44 || Math.abs(a.y - b.y) > 44, `${JSON.stringify(a)} covers ${JSON.stringify(b)}`);
  }
});

test("Quick find offers a champion's page from the start of the name", () => {
  const run = desktopApp({ games: [{ id: 1, champion: "Gwen" }, { id: 2, champion: "Gwen" }, { id: 3, champion: "Garen" }] });
  assert.equal(run('Nav.search("gw", games, false).filter(x => x.champion).map(x => x.champion).join()'), "Gwen");
  assert.equal(run('Nav.search("g", games, false).filter(x => x.champion).length'), 0);
  assert.equal(run('Nav.search("wen", games, false).filter(x => x.champion).length'), 0);
});

test("the website's copies of the shared scripts are the app's own", () => {
  for (const file of ["insights.js", "champion-cards.js", "champion-cards.css"]) assert.equal(read("web/site/" + file), read("app/ui/" + file), file + ": run web/build.mjs");
});

test("a match row is asked for again until its game's record has been read", async () => {
  const asked = [], drawn = [];
  const answer = { 1: [{ champion: "Gwen", is_me: true }], 2: [{ champion: "Jax", is_me: true, build: {} }] };
  const fakeInvoke = async (_, { ids }) => { asked.push(...ids); return ids.map((id) => [id, answer[id]]); };
  const run = desktopApp({ drawn, fakeInvoke, row: () => ({ replaceWith() {} }) });
  run("window.__TAURI__.core.invoke = fakeInvoke; wantIcons = () => {};");
  const fill = () => run("fillPlayers([{ id: 1 }, { id: 2 }], [row(), row()], (m) => { drawn.push([m.id, rowComplete(m.id)].join()); return row(); })");
  await fill();
  assert.deepEqual(asked, [1, 2]);
  answer[1] = [{ ...answer[1][0], build: {} }]; // the record arrives after the row was drawn
  await fill();
  assert.deepEqual(asked, [1, 2, 1], "only the row without a record is asked for");
  assert.deepEqual(drawn, ["1,false", "2,true", "1,true", "2,true"]);
  await fill();
  assert.equal(asked.length, 3, "and not again once it is complete");
});

test("styles shared with the website keep to their own class names", () => {
  // insights.js adds its styles to whole pages: a plain name such as "split"
  // would also restyle whatever else on the page uses it.
  const source = read("app/ui/insights.js"), start = source.indexOf("const css = `") + 13;
  const css = source.slice(start, source.indexOf("`;", start)).replace(/\/\*[\s\S]*?\*\//g, "").replace(/@(media|container)[^{]*\{/g, "");
  const own = /^(ins|dm|gs|pf|lp)-/;
  for (const [, selectors] of css.matchAll(/([^{}]+)\{/g)) for (const selector of selectors.split(/,(?![^(]*\))/)) {
    const classes = [...selector.matchAll(/\.([a-zA-Z][\w-]*)/g)].map((m) => m[1]);
    if (classes.length) assert.ok(classes.some((c) => own.test(c)), `"${selector.trim()}" could restyle other parts of the page`);
  }
});
