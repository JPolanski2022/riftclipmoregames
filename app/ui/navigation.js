"use strict";

// Shared desktop navigation. Match search uses the summaries already in memory.
// Clip titles stay in SQLite and are searched only after the Clips action.
const Nav = (() => {
  const labels = { home: "Home", history: "Matches", clips: "Clips",
    champions: "Champions", insights: "Insights", champselect: "Champ select", storage: "Storage", settings: "Settings" };
  const shapes = {
    home: "M3 10 12 3l9 7v10H15v-6H9v6H3Z",
    history: "M3 5h18v14H3z M3 9h18 M8 9v10 M3 14h5",
    clips: "M4 4h16v16H4z M10 9l5 3-5 3z",
    favorites: "m12 3 2.8 5.8 6.4.9-4.6 4.5 1.1 6.3-5.7-3-5.7 3 1.1-6.3-4.6-4.5 6.4-.9z",
    champions: "M12 3l7 3v5c0 4.4-3 8.2-7 10-4-1.8-7-5.6-7-10V6z",
    insights: "M4 4v16h16 M8 15l4-5 3 2 5-7",
    champselect: "M3 20v-2a5 5 0 0 1 5-5h2a5 5 0 0 1 5 5v2 M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0 M17 4a3.5 3.5 0 0 1 0 7 M18 14q3 1 3 5",
    storage: "M3 14l3-9h12l3 9v5H3z M3 14h18 M16.5 16.5h1",
    settings: "M4 7h5m5 0h6M4 17h9m5 0h2 M14 7a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0 M18 17a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0",
    find: "M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0 M15 15l6 6",
    update: "M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4",
    panel: "M3 4h18v16H3z M9 4v16",
    live: "M12 3a9 9 0 1 1 0 18 9 9 0 0 1 0-18 M10 8.5l5 3.5-5 3.5z",
  };
  function symbol(name) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("class", "nav-symbol");
    const p = document.createElementNS(svg.namespaceURI, "path");
    p.setAttribute("d", shapes[name]);
    svg.append(p);
    return svg;
  }

  function destination(tab, from, filter) {
    const page = tab === "matches" ? from || "history" : tab;
    return page;
  }

  function sync() {
    // The match being played lights its own entry (the champ select one,
    // which follows the game), wherever it was opened from.
    const watchingLive = state.tab === "matches" && state.status.match_id != null && state.selectedId === state.status.match_id;
    const active = watchingLive ? "champselect" : destination(state.tab, state.matchFrom, state.clipFilter);
    for (const b of document.querySelectorAll("#rail [data-tab]")) {
      const on = b.dataset.tab === active;
      b.classList.toggle("active", on);
      if (on) b.setAttribute("aria-current", "page");
      else b.removeAttribute("aria-current");
    }
    for (const b of $("clip-filter").children) {
      const selected = b.dataset.filter === state.clipFilter;
      b.classList.toggle("active", selected);
      b.setAttribute("aria-pressed", String(selected));
    }
    const favorites = state.clipFilter === "fav";
    $("clips-title").textContent = favorites ? "Favorites" : "Clips";
    $("clips-total").textContent = state.clipCounts[favorites ? 1 : 0].toLocaleString() + " total";
  }

  function recent() {
    const games = state.matches.slice(0, 3);
    $("rail-recent").hidden = !games.length;
    $("recent-games").replaceChildren(...games.map((m) => {
      const result = m.result === "win" ? "W" : m.result === "loss" ? "L" : "";
      const kda = [m.kills, m.deaths, m.assists];
      const caption = [matchName(m), queueKey(m), dateText(m.started_at), result,
        kda.every(Number.isFinite) ? kda.join("/") : ""].filter(Boolean).join(" · ");
      return h("button", { class: result === "W" ? "win" : result === "L" ? "loss" : "", title: caption, "aria-label": caption, onclick: () => openMatch(m.id) },
        champIcon(m.champion), h("span", { class: "recent-name" }, matchName(m),
          h("small", {}, [shortDate(m.started_at), queueKey(m)].filter(Boolean).join(" · "))),
        result && h("span", { class: result === "W" ? "up" : "down" }, result));
    }));
  }

  function visit(page) {
    // During a game the champ select entry leads to the match being played.
    if (page === "champselect" && state.status.match_id != null) return openMatch(state.status.match_id);
    if (page === "clips" && state.clipFilter === "fav") {
      state.clipFilter = "all";
      state.gridDirty = true;
    }
    showTab(page);
  }

  function search(term, games, live) {
    const q = term.toLowerCase().trim();
    // The live entry is named for where the game is (Champ select, Live game).
    const named = Object.entries(labels).map(([id, label]) => [id, id === "champselect" ? $("live-label")?.textContent || label : label]);
    const pages = named.filter(([id, label]) =>
      (id !== "champselect" || live) && label.toLowerCase().includes(q));
    const words = q.split(/\s+/);
    const matches = [];
    for (const m of games) {
      const fields = [matchName(m), queueKey(m), m.game_mode, m.account, m.result].join(" ").toLowerCase();
      if (!q || words.every((word) => fields.includes(word))) matches.push(m);
      if (matches.length === (q ? 6 : 3)) break;
    }
    // A champion's own page, from the first letters of the name.
    const champs = q.length < 2 ? [] : [...new Set(games.map((m) => m.champion))].filter((c) => c && c.toLowerCase().startsWith(q)).slice(0, 3);
    return [
      ...pages.map(([page, title]) => ({ page, title })),
      ...champs.map((champion) => ({ champion, title: champion })),
      ...matches.map((match) => ({ match, title: matchName(match) })),
      ...(q ? [{ term: term.trim(), title: "Search all clips for “" + term.trim() + "”" }] : []),
    ];
  }

  let options = [], selected = 0;
  function pick(index) {
    const rows = $("find-list").children;
    if (!rows.length) return;
    selected = (index + rows.length) % rows.length;
    for (const row of rows) row.setAttribute("aria-selected", String(row === rows[selected]));
    $("find-input").setAttribute("aria-activedescendant", rows[selected].id);
    rows[selected].scrollIntoView({ block: "nearest" });
  }

  function choose(option) {
    if (!option) return;
    $("quick-find").close();
    if (option.page) return visit(option.page);
    if (option.champion) return Champ.open(option.champion);
    if (option.match) return openMatch(option.match.id);
    clearTimeout(searchTimer);
    for (const id of ["clip-champ", "clip-event", "clip-date"]) $(id).value = "";
    $("clip-search").value = option.term;
    state.clipFilter = "all";
    state.gridDirty = true;
    showTab("clips");
    $("clip-search").focus();
  }

  function draw() {
    options = search($("find-input").value, state.matches, !!livePhase);
    wantIcons(options.map((o) => o.champion || o.match?.champion).filter(Boolean));
    $("find-list").replaceChildren(...options.map((option, i) => {
      const m = option.match;
      return h("div", { class: "find-row", role: "option", id: "result-" + i,
        onclick: () => choose(option) },
        m || option.champion ? champIcon(option.champion || m.champion) : symbol(option.page || "clips"),
        h("span", {}, option.title),
        h("small", {}, m ? [m.queue, dateText(m.started_at)].filter(Boolean).join(" · ") : option.page ? "Page" : option.champion ? "Champion" : "Clips"));
    }));
    pick(0);
  }

  function open() {
    if (!$("modal").hidden) return;
    const dialog = $("quick-find");
    $("find-input").value = "";
    if (!dialog.open) dialog.showModal();
    $("find-input").focus();
    draw();
  }

  function compact(value) {
    document.documentElement.classList.toggle("compact-rail", value);
    const button = $("rail-toggle");
    button.title = (value ? "Expand" : "Collapse") + " sidebar (Ctrl+\\)";
    button.setAttribute("aria-label", button.title);
    button.setAttribute("aria-expanded", String(!value));
  }

  // Closing and opening: the width slides while every icon keeps its place
  // and the labels fade, cut off by the closing edge (navigation.css).
  const SLIDE = 260;
  let run = 0;
  function animateTo(value) {
    const root = document.documentElement;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return compact(value);
    const mine = ++run;
    root.classList.add("rail-moving");
    compact(value);
    setTimeout(() => { if (mine === run) root.classList.remove("rail-moving"); }, SLIDE + 20);
  }

  function toggle() {
    const value = !document.documentElement.classList.contains("compact-rail");
    savePref("compactRail", value);
    animateTo(value);
  }

  function init() {
    for (const el of document.querySelectorAll("[data-symbol]")) el.append(symbol(el.dataset.symbol));
    for (const b of document.querySelectorAll("#rail [data-tab]")) {
      b.title = labels[b.dataset.tab];
      b.setAttribute("aria-label", b.title);
      b.addEventListener("click", () => visit(b.dataset.tab));
    }
    $("rail-toggle").append(symbol("panel"));
    $("rail-toggle").addEventListener("click", toggle);
    const narrow = window.matchMedia("(max-width: 1059px)");
    const fit = () => compact(loadPref("compactRail", null) ?? narrow.matches);
    narrow.addEventListener("change", fit);
    fit();
    $("quick-open").addEventListener("click", open);
    $("find-input").addEventListener("input", draw);
    $("find-dismiss").addEventListener("click", () => $("quick-find").close());
    $("quick-find").addEventListener("click", (e) => {
      if (e.target === e.currentTarget) e.currentTarget.close();
    });
    $("find-input").addEventListener("keydown", (e) => {
      if (e.isComposing) return;
      if (e.key === "Escape") { e.preventDefault(); $("quick-find").close(); return; }
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        pick(selected + (e.key === "ArrowDown" ? 1 : -1));
      }
      if (e.key === "Enter") { e.preventDefault(); choose(options[selected]); }
    });
  }
  return { init, sync, recent, open, toggle, search, symbol };
})();
