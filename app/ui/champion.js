"use strict";

// Champions: every champion I play, and a page for each. The numbers come
// from the same facts as Insights (insights.js); the page draws them for one
// champion, next to my other ones.
const Champ = (() => {
  const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
  const known = (games, f) => games.map(f).filter((v) => Number.isFinite(v));
  const pct = (x) => Math.round(100 * x) + "%";
  const plural = (n, one, many) => `${n.toLocaleString()} ${n === 1 ? one : many || one + "s"}`;
  const lane10 = (m) => m.f?.l10 ?? NaN;
  const wl = (r) => `${r.w}W ${r.l}L`;
  const lower = (s) => s[0].toLowerCase() + s.slice(1);

  // ------------------------------------------------------------ the numbers

  /** Deaths by kind (as DEATH_KINDS) over the games with a timeline. */
  function deathKinds(games) {
    const read = games.filter((m) => m.f?.dk);
    const by = [0, 0, 0, 0, 0, 0];
    for (const m of read) m.f.dk.forEach((n, i) => { by[i] += n; });
    return { games: read.length, by, all: by.reduce((a, b) => a + b, 0) };
  }

  /** The kinds in the order of DEATH_KINDS, as the start of a sentence. */
  const DEATHS = ["Ganks", "Enemy roams", "Lane fights", "Collapses by three or more", "Picks after laning", "Executions"];

  /** One line per champion, most played first. */
  function roster(games) {
    const by = new Map();
    for (const m of games) by.set(m.c, [...(by.get(m.c) || []), m]);
    return [...by].map(([name, gs]) => ({ name, games: gs, r: RiftInsights.rec(gs), last: Math.max(...gs.map((m) => m.started_at)),
      lane: mean(known(gs, lane10)), lp: known(gs, (m) => m.f?.lp ?? NaN).reduce((a, b) => a + b, 0), lpGames: known(gs, (m) => m.f?.lp ?? NaN).length }))
      .sort((a, b) => b.games.length - a.games.length || b.last - a.last);
  }

  /** What is worth knowing about my games on a champion, against my games on
   *  the others: at most three, what to fix first. */
  function notes(name, games, others) {
    const bad = [], good = [];
    const opps = RiftInsights.opponents(games);
    const worst = opps.filter((o) => o.r.n >= 4 && o.r.wr <= 0.4).sort((a, b) => (b.r.l - b.r.w) - (a.r.l - a.r.w) || a.r.wr - b.r.wr)[0];
    if (worst) bad.push(`${worst.champ} is your hardest lane: ${plural(worst.r.w, "win")} in ${worst.r.n} games${worst.lane !== null && Math.abs(worst.lane) >= 100 ? `, ${worst.lane > 0 ? "though you're usually " : ""}${Math.abs(Math.round(worst.lane)).toLocaleString()} gold ${worst.lane < 0 ? "behind" : "ahead"} at 10 minutes` : ""}.`);
    const mine = deathKinds(games), rest = deathKinds(others);
    if (mine.all >= 25 && rest.all >= 25) {
      const more = DEATHS.map((label, i) => ({ label, a: mine.by[i] / mine.all, b: rest.by[i] / rest.all })).sort((x, y) => (y.a - y.b) - (x.a - x.b))[0];
      if (more.a - more.b >= 0.05) bad.push(`${more.label} are ${pct(more.a)} of your deaths on ${name}, against ${pct(more.b)} on your other champions.`);
    }
    const ahead = games.filter((m) => ["pressed", "held", "gave_back"].includes(m.f?.lv));
    const lost = ahead.filter((m) => m.f.lv === "gave_back").length;
    if (ahead.length >= 6 && lost / ahead.length >= 0.35) bad.push(`You gave the lead back in ${lost} of the ${ahead.length} games where you got well ahead in lane.`);
    const best = opps.filter((o) => o.r.n >= 4 && o.r.wr >= 0.65).sort((a, b) => (b.r.w - b.r.l) - (a.r.w - a.r.l) || b.r.wr - a.r.wr)[0];
    if (best) good.push(`${best.champ} is your best matchup: ${plural(best.r.w, "win")} in ${best.r.n} games.`);
    const pressed = RiftInsights.rec(games.filter((m) => m.f?.lv === "pressed"));
    if (pressed.n >= 4 && pressed.wr >= 0.65) good.push(`When you press a lead you win ${pressed.w} of ${pressed.n} games.`);
    const a = RiftInsights.rec(games), b = RiftInsights.rec(others);
    if (a.n >= 10 && b.n >= 10 && Math.abs(a.wr - b.wr) >= 0.05) (a.wr > b.wr ? good : bad).push(`You win ${pct(a.wr)} on ${name}, against ${pct(b.wr)} on your other champions.`);
    const down = bad.slice(0, good.length ? 2 : 3);
    return [...down.map((text) => ({ text, tone: "down" })), ...good.slice(0, 3 - down.length).map((text) => ({ text, tone: "up" }))];
  }

  /** Move portraits `size` wide apart where they would cover each other,
   *  each staying as near its own place as it can, inside `w` by `h`. */
  function spread(points, w, h, size) {
    const at = points.map((p) => ({ x: p.x, y: p.y }));
    const half = size / 2, keep = (v, max) => Math.min(max - half, Math.max(half, v));
    for (let round = 0; round < 80; round++) {
      let moved = false;
      for (let i = 0; i < at.length; i++) for (let j = i + 1; j < at.length; j++) {
        const dx = at[j].x - at[i].x, dy = at[j].y - at[i].y;
        const ox = size - Math.abs(dx), oy = size - Math.abs(dy);
        if (ox <= 0.5 || oy <= 0.5) continue;
        moved = true;
        // Sideways when it is the shorter way, or when they sit on one spot.
        if (ox <= oy) { const s = (dx < 0 ? -1 : 1) * ox / 2; at[i].x -= s; at[j].x += s; }
        else { const s = (dy < 0 ? -1 : 1) * oy / 2; at[i].y -= s; at[j].y += s; }
      }
      for (const a of at) { a.x = keep(a.x, w); a.y = keep(a.y, h); }
      if (!moved) break;
    }
    return at;
  }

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
    const box = $("champions"), bar = filters(), scope = inScope(), list = roster(scope);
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
      h("div", { class: "ch-top" }, going(me.name, games, others), standsOut(me.name, games, others)),
      matchups(me.name, games),
      h("div", { class: "ch-three" }, ...[dying(games, others), leading(games), winning(games)].filter(Boolean)),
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

  // ------------------------------------------------------------ cards

  function cardOf(cls, title, aside, ...body) {
    return h("section", { class: "card " + cls }, h("h3", {}, title, aside ? h("span", { class: "r dim" }, aside) : null), ...body);
  }

  function going(name, games, others) {
    const r = RiftInsights.rec(games), o = others.length >= 5 ? RiftInsights.rec(others) : null;
    const than = (a, b, digits, unit = "") => {
      if (!o || a === null || b === null) return ["", ""];
      const d = Number((a - b).toFixed(digits));
      return d ? [`${Math.abs(d).toFixed(digits)}${unit} ${d > 0 ? "higher" : "lower"}`, d > 0 ? "up" : "down"] : ["same as your others", ""];
    };
    const kpi = (label, value, [sub, cls] = ["", ""], tone = "") => h("div", { class: "ch-kpi num" }, h("span", {}, label), h("b", { class: tone }, value),
      h("small", { class: cls }, cls ? h("i", { class: "tri " + cls, "aria-hidden": "true" }) : null, sub));
    const score = (gs) => mean(known(gs, (m) => m.f?.sc ?? NaN)), avg = (k) => mean(games.map((m) => m[k] || 0)).toFixed(1);
    const lpGames = games.filter((m) => Number.isFinite(m.f?.lp)), lp = lpGames.reduce((n, m) => n + m.f.lp, 0), late = lpGames.slice(0, 10).reduce((n, m) => n + m.f.lp, 0);
    const lane = mean(known(games, lane10)), dmg = (gs) => mean(known(gs, (m) => (m.f?.pf?.tdm ? 100 * m.f.pf.dm / m.f.pf.tdm : NaN)));
    const sign = (n) => (n > 0 ? "+" : n < 0 ? "−" : "±") + Math.abs(n);
    return cardOf("ch-going", "How it's going", o ? "compared with your other champions" : null, h("div", { class: "ch-kpis" }, ...[
      kpi("Win rate", r.n ? pct(r.wr) : "—", [`${plural(r.w, "win")}, ${plural(r.l, "loss", "losses")}`, ""]),
      lpGames.length ? kpi(`LP on ${name}`, sign(lp), [lpGames.length > 10 ? `last 10 games ${sign(late)}` : `over ${plural(lpGames.length, "game")}`, ""], sideClass(lp))
        : dmg(games) !== null ? kpi("Damage share", Math.round(dmg(games)) + "%", than(dmg(games), dmg(others), 0, " points")) : null,
      score(games) !== null ? kpi("Score", score(games).toFixed(1), than(score(games), score(others), 1)) : null,
      kpi("K / D / A", `${avg("k")} / ${avg("d")} / ${avg("a")}`, than(r.kda, o && o.kda, 2, " KDA")),
      r.csm !== null ? kpi("CS / min", r.csm.toFixed(1), than(r.csm, o && o.csm, 1)) : null,
      lane !== null ? kpi("Lane gold at 10", signed(lane) || "0", [Math.abs(lane) < 75 ? "about even" : (games.length > 1 ? "usually " : "") + (lane > 0 ? "ahead" : "behind"), ""]) : null].filter(Boolean)));
  }

  function standsOut(name, games, others) {
    const found = notes(name, games, others);
    return cardOf("ch-notes", "What stands out", null, found.length
      ? h("ul", { class: "ins-notes" }, ...found.map((n) => h("li", { class: "tone-" + n.tone }, n.text)))
      : h("p", { class: "dim" }, `Nothing clear yet. This fills in after a few more games on ${name}.`));
  }

  /** Lane opponents: on a map of gold at 10 minutes against win rate, or as
   *  a list, with one of them up close beside it. */
  function matchups(name, games) {
    const opps = RiftInsights.opponents(games).filter((o) => o.r.games).sort((a, b) => b.r.games - a.r.games || a.champ.localeCompare(b.champ));
    if (!opps.length) return null;
    wantIcons(opps.map((o) => o.champ));
    // A single game says too little to place an opponent by.
    const placed = opps.filter((o) => o.r.n >= 2 && o.lane !== null).slice(0, 16), canMap = placed.length >= 4;
    if (!opps.some((o) => o.champ === ui.opp)) ui.opp = opps[0].champ;
    const main = h("div", { class: "ch-mu-main" }), side = h("div", { class: "ch-mu-side" });
    const mark = () => { for (const b of main.querySelectorAll("[data-opp]")) { const on = b.dataset.opp === ui.opp; b.classList.toggle("on", on); b.setAttribute("aria-pressed", String(on)); } };
    const pick = (champ) => { ui.opp = champ; mark(); side.replaceChildren(...upClose(name, opps.find((o) => o.champ === champ), games)); };
    const fill = () => {
      const map = canMap && ui.mode === "map";
      main.replaceChildren(...(map ? matchupMap(placed, opps.length - placed.length, pick) : [h("div", { class: "ch-mu-list" }, ...opps.map((o) => matchupRow(o, pick)))]));
      mark();
    };
    const modes = canMap ? h("div", { class: "seg", role: "group", "aria-label": "Show matchups as" }, ...[["map", "Map"], ["list", "List"]].map(([v, label]) =>
      h("button", { type: "button", class: ui.mode === v ? "active" : "", "aria-pressed": String(ui.mode === v), onclick: (e) => {
        ui.mode = v; savePref("champMatchups", v);
        for (const b of e.currentTarget.parentElement.children) { const on = b === e.currentTarget; b.classList.toggle("active", on); b.setAttribute("aria-pressed", String(on)); }
        fill();
      } }, label))) : null;
    fill(); pick(ui.opp);
    return h("section", { class: "card ch-matchups" }, h("h3", {}, "Your matchups", opps.length > 1 ? h("span", { class: "dim" }, "Pick a champion to see your games against it") : null, modes),
      opps.length > 1 ? h("div", { class: "ch-mu" }, main, side) : side);
  }

  function matchupMap(opps, hidden, pick) {
    const reach = Math.max(300, Math.ceil(Math.max(...opps.map((o) => Math.abs(o.lane))) / 100) * 100);
    const plot = h("div", { class: "ch-map", role: "group", "aria-label": "Matchups by lane gold and win rate" },
      ...[100, 75, 50, 25, 0].map((v) => h("i", { class: "ch-line" + (v === 50 ? " mid" : ""), style: `top:${100 - v}%`, "aria-hidden": "true" }, h("span", {}, v + "%"))),
      h("i", { class: "ch-even", "aria-hidden": "true" }),
      h("span", { class: "ch-q tl" }, "Behind in lane, still winning"), h("span", { class: "ch-q tr" }, "Ahead and winning"),
      h("span", { class: "ch-q bl" }, "Behind and losing"), h("span", { class: "ch-q br" }, "Ahead in lane, still losing"));
    const faces = opps.map((o) => h("button", { type: "button", class: "ch-pt", "data-opp": o.champ, onclick: () => pick(o.champ),
      title: `${o.champ}: ${wl(o.r)}, ${signed(o.lane) || "0"} gold at 10`, "aria-label": `${o.champ}, ${plural(o.r.w, "win")} and ${plural(o.r.l, "loss", "losses")}, ${signed(o.lane) || "0"} gold at 10 minutes` },
      champIcon(o.champ), h("b", { class: "num" }, String(o.r.games))));
    plot.append(...faces);
    new ResizeObserver(() => {
      const w = plot.clientWidth, hgt = plot.clientHeight;
      if (!w) return;
      spread(opps.map((o) => ({ x: (o.lane + reach) / (2 * reach) * w, y: (1 - o.r.wr) * hgt })), w, hgt, 46)
        .forEach((p, i) => { faces[i].style.left = p.x + "px"; faces[i].style.top = p.y + "px"; });
    }).observe(plot);
    return [plot, h("div", { class: "ch-axis num" }, h("span", {}, `${reach} gold behind at 10 minutes`), h("span", {}, "even"), h("span", {}, `${reach} ahead`)),
      h("p", { class: "dim ch-key" }, `Height is your win rate, the number is games played.${hidden ? ` ${plural(hidden, "more opponent")} in the list.` : ""}`)];
  }

  function matchupRow(o, pick) {
    return h("button", { type: "button", class: "ch-mr", "data-opp": o.champ, onclick: () => pick(o.champ) }, champIcon(o.champ), h("span", { class: "nm" }, o.champ),
      h("span", { class: "num dim" }, o.lane === null ? "" : `${signed(o.lane) || "0"} at 10`), h("span", { class: "ch-wr", "aria-hidden": "true" }, h("i", { style: `width:${o.r.n ? 100 * o.r.wr : 0}%` })),
      h("b", { class: "num" }, o.r.n ? pct(o.r.wr) : "—"), h("span", { class: "num dim" }, wl(o.r)));
  }

  /** One lane opponent: how it goes, the games, my note, and the deaths to watch. */
  function upClose(name, o, games) {
    const met = games.filter((m) => m.f?.opp === o.champ), d = deathKinds(met), top = d.by.indexOf(Math.max(...d.by));
    const kinds = RiftInsights.DEATH_KINDS, facts = [];
    if (o.lane !== null) facts.push(met.length > 1 ? "You're usually " : "You were ", h("b", {}, Math.abs(o.lane) < 75 ? "about even" : `${Math.abs(Math.round(o.lane)).toLocaleString()} gold ${o.lane < 0 ? "behind" : "ahead"}`), " at 10 minutes. ");
    if (d.all >= 3) facts.push(`Most common death: `, h("b", {}, lower(kinds[top][1])), ` (${d.by[top]} of ${d.all}).`);
    const row = (m) => h("button", { type: "button", class: "ch-met num", title: "Review this game", onclick: () => openMatch(m.id, { mode: "review" }) },
      h("b", { class: m.r === "win" ? "up" : m.r === "loss" ? "down" : "dim" }, m.r === "win" ? "W" : m.r === "loss" ? "L" : "–"), h("span", {}, `${m.k} / ${m.d} / ${m.a}`),
      h("span", { class: "dim" }, Number.isFinite(m.f.l10) ? `${signed(m.f.l10) || "0"} at 10` : ""), h("span", { class: "dim" }, shortDate(m.started_at)));
    const list = h("div", { class: "ch-mets" }, ...met.slice(0, 3).map(row));
    const more = met.length > 3 ? h("button", { type: "button", class: "ghost", onclick: () => { list.replaceChildren(...met.map(row)); list.classList.add("all"); more.remove(); } }, `All ${met.length} games`) : null;
    const hint = h("span", { class: "dim ch-hint", role: "status" });
    const died = met.filter((m) => (m.f.dk || []).some((n) => n > 0)).slice(0, 20);
    const watch = died.length ? h("button", { type: "button", class: "primary", onclick: () => findExamples(died, { label: `Against ${o.champ}`, matches: () => true, lead: 15 }, watch, hint) }, icon("play"), "Watch these deaths") : null;
    return [h("div", { class: "ch-foe" }, champIcon(o.champ, "lg"), h("div", {}, h("h4", {}, o.champ), h("p", { class: "dim num" }, `${plural(o.r.w, "win")}, ${plural(o.r.l, "loss", "losses")}`))),
      facts.length ? h("p", { class: "ch-facts" }, ...facts) : null, list, noteBox(name, o.champ),
      watch || more ? h("div", { class: "ch-btns" }, watch, more, hint) : null].filter(Boolean);
  }

  function dying(games, others) {
    const a = deathKinds(games), b = deathKinds(others);
    if (a.games < 3 || !a.all) return null;
    const compare = b.all >= 25, share = (d, i) => d.by[i] / d.all;
    const rows = RiftInsights.DEATH_KINDS.map(([, label, , why], i) => ({ label, why, a: share(a, i), b: compare ? share(b, i) : 0 }));
    const peak = Math.max(...rows.flatMap((r) => [r.a, r.b]));
    return cardOf("ch-dying", "How you die", plural(a.all, "death"), ...rows.map((r) => h("div", { class: "ch-share", title: r.why }, h("span", {}, r.label),
      h("span", { class: "ch-track" }, h("i", { style: `width:${100 * r.a / peak}%` }), compare ? h("u", { style: `left:${100 * r.b / peak}%`, title: `${pct(r.b)} on your other champions` }) : null), h("b", { class: "num" }, pct(r.a)))),
      compare ? h("p", { class: "dim ch-key" }, h("u", { "aria-hidden": "true" }), "your other champions") : null);
  }

  function leading(games) {
    const read = games.filter((m) => m.f?.lv);
    if (read.length < 5) return null;
    const rows = RiftInsights.LEAD_ROWS.map(([k, label, sub]) => ({ label, sub, r: RiftInsights.rec(read.filter((m) => m.f.lv === k)) })).filter((x) => x.r.n);
    const peak = Math.max(...rows.map((x) => x.r.n)), each = peak <= 20;
    // One bar per game while they fit, else one bar per result.
    const bars = (n, cls) => (each ? Array.from({ length: n }, () => h("i", { class: cls })) : n ? [h("i", { class: cls, style: `width:${100 * n / peak}%` })] : []);
    return cardOf("ch-leading", "What you do with a lead", plural(read.length, "game"), ...rows.map((x) => h("div", { class: "ch-lead", title: `You ${x.sub}` }, h("span", {}, x.label),
      h("span", { class: each ? "each" : "sum", "aria-hidden": "true" }, ...bars(x.r.w, "w"), ...bars(x.r.l, "l")), h("span", { class: "num" }, wl(x.r)))),
      each ? h("p", { class: "dim ch-key" }, "One bar for each game") : null);
  }

  function winning(games) {
    const w = games.filter((m) => m.r === "win"), l = games.filter((m) => m.r === "loss");
    if (w.length < 2 || l.length < 2) return null;
    const mins = (m) => Math.max(1, (m.dur || 0) / 60);
    const rows = [
      ["Lane gold at 10", lane10, (v) => signed(v) || "0"],
      ["CS / min", (m) => (m.f?.cs && m.dur ? m.f.cs / mins(m) : NaN), (v) => v.toFixed(1)],
      ["Deaths", (m) => m.d, (v) => v.toFixed(1)],
      ["Damage share", (m) => (m.f?.pf?.tdm ? m.f.pf.dm / m.f.pf.tdm : NaN), pct],
      ["Kill participation", (m) => (m.f?.pf?.tkl ? (m.k + m.a) / m.f.pf.tkl : NaN), pct],
      ["Damage / min", (m) => (m.f?.pf ? m.f.pf.dm / mins(m) : NaN), (v) => Math.round(v).toLocaleString()],
    ].map(([label, f, fmt]) => [label, mean(known(w, f)), mean(known(l, f)), fmt]).filter(([, a, b]) => a !== null && b !== null);
    return cardOf("ch-winning", "Wins against losses", null, h("table", { class: "ins-table" }, h("tr", {}, h("th", {}), h("th", {}, "In wins"), h("th", {}, "In losses")),
      ...rows.map(([label, a, b, fmt]) => h("tr", {}, h("th", {}, label), h("td", { class: "num" }, fmt(a)), h("td", { class: "num" }, fmt(b))))));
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

  return { show, open, notesFor, notes, spread, roster,
    leave() { scroll = $("view-champions").scrollTop; },
    back() { $("view-champions").scrollTop = scroll; } };
})();
