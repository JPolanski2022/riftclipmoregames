"use strict";

// Champions: every champion I play, and a page for each. The numbers come
// from the same facts as Insights (insights.js), and the cards are shared with
// the website (champion-cards.js); this is the page around them.
const Champ = (() => {
  const plural = (n, one, many) => `${n.toLocaleString()} ${n === 1 ? one : many || one + "s"}`;
  const pct = (x) => Math.round(100 * x) + "%";
  const wl = (r) => `${r.w}W ${r.l}L`;

  // ------------------------------------------------------------ matchup notes

  const noteCache = new Map(); // champion -> { opponent: note }, or null while it loads
  /** My notes for a champion; `then` runs once they have been read. */
  function notesFor(champion, then) {
    if (noteCache.has(champion)) return noteCache.get(champion) || {};
    noteCache.set(champion, null);
    invoke("matchup_notes", { champion }).then((n) => { noteCache.set(champion, n || {}); then?.(); }).catch(() => noteCache.delete(champion));
    return {};
  }

  function noteBox(champion, opponent) {
    const box = h("div", { class: "ch-note" });
    const show = () => {
      const text = notesFor(champion, () => { if (box.isConnected && !box.querySelector("textarea")) show(); })[opponent];
      box.replaceChildren(...(text
        ? [h("div", { class: "ch-note-h dim" }, h("span", {}, "Your note"), h("button", { type: "button", class: "ghost", onclick: edit }, "Edit")), h("p", {}, text)]
        : [h("button", { type: "button", class: "ghost ch-note-add", onclick: edit }, "Add a note for this matchup"), h("p", { class: "dim" }, `It also shows in champ select when you face ${opponent}.`)]));
    };
    const edit = () => {
      const before = notesFor(champion)[opponent] || "";
      const area = h("textarea", { rows: 3, maxLength: 600, "aria-label": `Note for ${champion} against ${opponent}`, placeholder: "What works here, and what to avoid" });
      area.value = before;
      const save = async () => {
        const text = area.value.trim();
        try {
          await invoke("set_matchup_note", { champion, opponent, note: text });
          const all = { ...notesFor(champion) };
          if (text) all[opponent] = text; else delete all[opponent];
          noteCache.set(champion, all);
          show();
          box.querySelector("button")?.focus();
        } catch (e) { fail(e); }
      };
      area.addEventListener("keydown", (e) => {
        if (e.key === "Escape") { e.stopPropagation(); show(); box.querySelector("button")?.focus(); }
        if (e.key === "Enter" && e.ctrlKey) { e.preventDefault(); save(); }
      });
      box.replaceChildren(area, h("div", { class: "ch-note-b" }, h("button", { type: "button", class: "primary", onclick: save }, "Save note"), h("button", { type: "button", class: "ghost", onclick: show }, "Cancel")));
      area.focus();
    };
    show();
    return box;
  }

  // ------------------------------------------------------------ the page

  let ui = null, all = [], version = 0, scroll = 0;
  const prefs = () => (ui ??= { champ: loadPref("champ", ""), queue: loadPref("champQueue", ""), period: loadPref("champPeriod", "all"), mode: loadPref("champMatchups", "map"), sort: loadPref("champSort", "games"), opp: "", list: false });

  /** Load the games and draw. */
  async function show() {
    const mine = ++version;
    prefs();
    const view = $("view-champions");
    view.onscroll = () => view.classList.toggle("scrolled", view.scrollTop > 40);
    view.scrollTop = 0;
    const games = await invoke("insight_matches");
    if (mine !== version || state.tab !== "champions") return;
    all = games.filter((m) => m.c && !isPractice({ game_mode: m.gm, queue: m.q }));
    if (!ui.queue) ui.queue = RiftInsights.defaultQueue(all);
    if (ui.wanted) { choose(ui.wanted); ui.wanted = null; }
    draw();
  }

  /** Open one champion's page from anywhere. */
  function open(name) { prefs().wanted = name; showTab("champions"); }

  /** Pick a champion, widening the filters when they leave it no games. */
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

  function draw() {
    const box = $("champions"), bar = filters(), scope = inScope(), list = ChampionCards.roster(scope);
    wantIcons(list.map((c) => c.name));
    if (!all.length || !list.length || ui.list) {
      setArt("");
      box.replaceChildren(h("div", { class: "page-head" }, h("h1", {}, "Champions"), h("span", { class: "page-meta num" }, list.length ? `${list.length} played` : ""), all.length ? bar : ""),
        list.length ? champTable(list) : h("div", { class: "empty" }, all.length ? "No games in this selection." : "No matches yet. Play a game and your champions show up here."));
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
    box.replaceChildren(...[
      h("header", { class: "ch-head" }, champIcon(me.name, "portrait"),
        h("div", {}, h("h1", {}, me.name), h("p", { class: "num" }, `${plural(games.length, "game")}${roleName ? `, ${role[1] === games.length ? "all" : "mostly"} ${roleName}` : ""}. Last played ${shortDate(me.last)}.`))),
      h("div", { class: "ch-bar" },
        h("nav", { class: "ch-tabs", "aria-label": "Your champions" }, ...top.map((c) => h("button", { type: "button", class: c === me ? "active" : "", "aria-current": c === me ? "page" : null, onclick: () => { choose(c.name); draw(); } },
          champIcon(c.name), h("span", {}, c.name), h("small", { class: "num" }, String(c.games.length))))),
        list.length > 1 ? h("button", { type: "button", class: "ch-all", onclick: () => { ui.list = true; draw(); $("view-champions").scrollTop = 0; } }, `See all ${list.length}`) : null,
        bar),
      h("div", { class: "ch-top" }, ChampionCards.going(me.name, games, others), ChampionCards.standsOut(me.name, games, others)),
      matchups(me.name, games),
      h("div", { class: "ch-three" }, ...[ChampionCards.dying(games, others), ChampionCards.leading(games), ChampionCards.winning(games)].filter(Boolean)),
      clipsRow(me.name),
      recent(me.name, games)].filter(Boolean));
  }

  /** The champion's splash art behind the top of the page, fading into it. */
  let artName = "";
  function setArt(name) {
    if (name === artName) return;
    artName = name;
    const box = $("champion-art"), view = $("view-champions");
    view.classList.toggle("no-art", !name);
    const leave = [...box.children];
    const gone = () => leave.forEach((el) => { el.classList.remove("on"); setTimeout(() => el.remove(), 600); });
    if (!name) return gone();
    invoke("champion_art", { name }).then((path) => {
      if (artName !== name) return;
      if (!path) { view.classList.add("no-art"); return gone(); }
      const img = h("img", { alt: "", decoding: "async", draggable: false });
      img.addEventListener("load", () => {
        if (artName !== name) return;
        gone();
        box.append(img);
        img.getBoundingClientRect(); // from invisible, so it fades in
        img.classList.add("on");
      });
      img.addEventListener("error", () => { if (artName === name) { view.classList.add("no-art"); gone(); } });
      img.src = fileUrl(path);
    }).catch(() => { if (artName === name) { artName = ""; view.classList.add("no-art"); gone(); } });
  }

  function matchups(name, games) {
    wantIcons(games.map((m) => m.f?.opp).filter(Boolean));
    return ChampionCards.matchups(name, games, { icon: champIcon, date: shortDate, note: noteBox, at: ui, changed: (mode) => savePref("champMatchups", mode),
      open: (m) => openMatch(m.id, { mode: "review" }),
      watch: (opponent, died, hint) => {
        const b = h("button", { type: "button", class: "primary", onclick: () => findExamples(died, { label: `Against ${opponent}`, matches: () => true, lead: 15 }, b, hint) }, icon("play"), "Watch these deaths");
        return b;
      } });
  }

  /** Clips on this champion: starred ones first, then the ones I made, then the newest. */
  function clipsRow(name) {
    const box = h("section", { class: "ch-clips" });
    const load = async () => {
      const rows = await invoke("clip_page", { query: { filter: "all", search: "", champion: name, involvement: "", since: 0, until: 0, offset: 0 } }).catch(() => []);
      if (!box.isConnected || !rows?.length) return box.replaceChildren();
      const best = [...rows].sort((a, b) => Number(b.favorite) - Number(a.favorite) || Number(a.auto) - Number(b.auto) || b.created_at - a.created_at).slice(0, 4);
      const opp = new Map(all.map((m) => [m.id, m.f?.opp]));
      box.replaceChildren(h("div", { class: "sec-title" }, h("h2", {}, "Clips on " + name), h("button", { class: "ghost link", onclick: () => allClips(name) }, rows.length > 120 ? "All clips" : `All ${plural(rows.length, "clip")}`, icon("chevr"))),
        h("div", { class: "cards" }, ...best.map((c) => clipCard(c, { events: null, champion: name, open: () => openClipPlayer(c), after: load, onStar: () => {},
          sub: [opp.get(c.match_id) ? "vs " + opp.get(c.match_id) : "", shortDate(c.created_at)].filter(Boolean).join(" · ") }))));
    };
    load();
    return box;
  }
  function allClips(name) {
    const choice = $("clip-champ");
    if (![...choice.options].some((o) => o.value === name)) choice.append(h("option", { value: name }, name));
    choice.value = name;
    for (const id of ["clip-search", "clip-event", "clip-date"]) $(id).value = "";
    state.clipFilter = "all"; state.gridDirty = true;
    showTab("clips");
  }

  function recent(name, games) {
    const ids = new Map(state.matches.map((m) => [m.id, m]));
    const rows = games.map((m) => ids.get(m.id)).filter(Boolean), first = rows.slice(0, 5);
    if (!first.length) return null;
    const dated = (m) => historyRow(m, true), els = first.map(dated);
    fillPlayers(first, els, dated);
    return h("section", {}, h("div", { class: "sec-title" }, h("h2", {}, "Recent games"), h("button", { class: "ghost link", onclick: () => {
      hist.champ = name; hist.queue = ui.queue; hist.acct = ""; showTab("history");
    } }, ui.period === "all" ? `All ${plural(rows.length, "game")}` : "All games", icon("chevr"))), h("div", { class: "hist-list" }, ...els));
  }

  // ------------------------------------------------------------ every champion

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
        h("td", {}, h("button", { type: "button", class: "ghost ch-who", onclick: (e) => { e.stopPropagation(); go(c); } }, champIcon(c.name), c.name)),
        h("td", { class: "num" }, String(c.games.length)),
        h("td", { class: "num" }, h("span", { class: "ch-wrc" }, h("span", { class: "ch-wr", "aria-hidden": "true" }, h("i", { style: `width:${c.r.n ? 100 * c.r.wr : 0}%` })), h("b", {}, c.r.n ? pct(c.r.wr) : "—"), h("span", { class: "dim" }, wl(c.r)))),
        h("td", { class: "num" }, c.r.kda.toFixed(2)), h("td", { class: "num" }, c.r.csm === null ? "—" : c.r.csm.toFixed(1)),
        h("td", { class: "num" }, c.lane === null ? "—" : signed(c.lane) || "0"), h("td", { class: "num" }, lp(c)), h("td", { class: "num dim" }, shortDate(c.last)))))));
  }

  return { show, open, notesFor,
    leave() { scroll = $("view-champions").scrollTop; },
    back() { $("view-champions").scrollTop = scroll; } };
})();
