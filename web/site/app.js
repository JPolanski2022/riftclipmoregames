// Riftclip online: match history uploaded by the Riftclip app, read from the
// user's own Supabase project. Row level security keeps every row to the
// signed-in user; this page only reads.
"use strict";

const cfg = window.RIFTCLIP || {};
const sb = window.supabase.createClient(cfg.url, cfg.key, { auth: { flowType: "implicit", detectSessionInUrl: true, persistSession: true } });
const $ = (id) => document.getElementById(id);
const main = $("main");

// ================================================================ helpers

function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === false || v === null || v === undefined) continue;
    if (k === "class") el.className = v;
    else if (k === "style") el.style.cssText = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k in el) el[k] = v;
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
  const hrs = Math.floor(secs / 3600), m = Math.floor((secs % 3600) / 60), s = String(secs % 60).padStart(2, "0");
  return hrs ? `${hrs}:${String(m).padStart(2, "0")}:${s}` : `${String(m).padStart(2, "0")}:${s}`;
}
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const signed = (n) => (n > 0 ? "+" : n < 0 ? "−" : "") + Math.abs(Math.round(n)).toLocaleString("en-US");
const signedShort = (n) => Math.abs(n) >= 1000 ? (n > 0 ? "+" : "−") + (Math.abs(n) / 1000).toFixed(1) + "k" : signed(n);
const side = (n) => (n > 0 ? "up" : n < 0 ? "down" : "dim");
const kdaText = (k, d, a) => ((k + a) / Math.max(1, d)).toFixed(2);
const plural = (n, one, many) => `${n.toLocaleString()} ${n === 1 ? one : many || one + "s"}`;
/** Local calendar day of a time, for grouping ("2026-12-03"). */
const dayKey = (unix) => { const d = new Date(unix * 1000); return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`; };
/** "Today", "Yesterday", "Monday" within a week, else "Mon, Dec 1" (with the year when it is not this year). */
function dayLabel(unix) {
  const d = new Date(unix * 1000), today = new Date();
  const yesterday = new Date(today); yesterday.setDate(today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return "Today";
  if (d.toDateString() === yesterday.toDateString()) return "Yesterday";
  if ((today - d) / 86400000 < 6) return d.toLocaleDateString([], { weekday: "long" });
  return d.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric", year: d.getFullYear() === today.getFullYear() ? undefined : "numeric" });
}
const timeOfDay = (unix) => new Date(unix * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const minutes = (secs) => `${Math.max(1, Math.round(secs / 60))} min`;
const dateText = (unix) => new Date(unix * 1000).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
const queueKey = (m) => m.q || (m.gm === "ARAM" ? "ARAM" : m.gm === "OUTPLAYED" ? "Imported" : "Other");
/** Queue names short enough for a phone row or chip. */
const SHORT_QUEUES = { "Ranked Solo/Duo": "Solo/Duo", "Ranked Flex": "Flex", "Normal Draft": "Draft", "Normal Blind": "Blind" };
const shortQueue = (q) => SHORT_QUEUES[q] || q;
const ICONS = {
  back: '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  refresh: '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  out: '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
};
function icon(name) { const s = h("span", { class: "ic" }); s.innerHTML = ICONS[name]; return s; }
const POSITIONS = { TOP: "Top", JUNGLE: "Jungle", MIDDLE: "Mid", MID: "Mid", BOTTOM: "Bot", ADC: "Bot", UTILITY: "Support", SUPPORT: "Support" };
const TIERS = ["IRON", "BRONZE", "SILVER", "GOLD", "PLATINUM", "EMERALD", "DIAMOND", "MASTER", "GRANDMASTER", "CHALLENGER"];
const pref = (k, d) => { try { return localStorage.getItem("rc." + k) ?? d; } catch { return d; } };
const setPref = (k, v) => { try { localStorage.setItem("rc." + k, v); } catch { /* private mode */ } };

// ================================================================ icons (Riot's Data Dragon, CommunityDragon)

const icons = { version: null, ids: new Map() };
async function loadIcons() {
  try {
    const versions = await (await fetch("https://ddragon.leagueoflegends.com/api/versions.json")).json();
    const v = versions[0];
    let data = null;
    try { const c = JSON.parse(localStorage.getItem("rc.champs") || "null"); if (c && c.v === v) data = c.ids; } catch { /* none */ }
    if (!data) {
      const json = await (await fetch(`https://ddragon.leagueoflegends.com/cdn/${v}/data/en_US/champion.json`)).json();
      data = Object.values(json.data).map((c) => [c.name, c.id]);
      try { localStorage.setItem("rc.champs", JSON.stringify({ v, ids: data })); } catch { /* full */ }
    }
    icons.version = v;
    for (const [name, id] of data) { icons.ids.set(name.toLowerCase(), id); icons.ids.set(id.toLowerCase(), id); }
    for (const el of document.querySelectorAll("span.champ[data-name]")) paintChamp(el);
  } catch { /* letters instead of portraits */ }
}
function champUrl(name) {
  if (!icons.version || !name) return null;
  const id = icons.ids.get(name.toLowerCase()) || icons.ids.get(name.replace(/[^A-Za-z]/g, "").toLowerCase());
  return id ? `https://ddragon.leagueoflegends.com/cdn/${icons.version}/img/champion/${id}.png` : null;
}
function paintChamp(el) {
  const url = champUrl(el.dataset.name);
  if (url) { el.style.backgroundImage = `url("${url}")`; el.textContent = ""; }
}
function champ(name, cls) {
  const el = h("span", { class: "champ " + (cls || ""), title: name || "", "data-name": name || "" }, (name || "?").slice(0, 1));
  paintChamp(el);
  return el;
}
function emblem(tier) {
  const t = (tier || "").toUpperCase();
  if (!TIERS.includes(t)) return null;
  const el = h("span", { class: "emblem", title: t[0] + t.slice(1).toLowerCase() });
  el.style.backgroundImage = `url("https://raw.communitydragon.org/latest/plugins/rcp-fe-lol-static-assets/global/default/images/ranked-emblem/emblem-${t.toLowerCase()}.png")`;
  return el;
}
function rankText(p) {
  const t = (p.rank_tier || "").toUpperCase();
  if (!TIERS.includes(t)) return "Unranked";
  const name = t[0] + t.slice(1).toLowerCase();
  const apex = ["MASTER", "GRANDMASTER", "CHALLENGER"].includes(t);
  return `${name}${apex ? "" : " " + (p.rank_division || "")} · ${p.rank_lp} LP`;
}

// ================================================================ header

/** The top bar: the logo and a refresh button on the history, a back button on a match. */
function setTop(page) {
  const top = $("top");
  if (page === "match") {
    top.replaceChildren(h("button", { class: "ghost tb-back", type: "button", "aria-label": "Back to matches",
      onclick: () => (history.length > 1 && hist.cameFromList ? history.back() : (location.hash = "#/")) }, icon("back"), "Matches"));
  } else if (page === "history") {
    top.replaceChildren(logo(), h("button", { class: "ghost tb-icon", type: "button", "aria-label": "Refresh", title: "Refresh",
      onclick: () => refresh(true) }, icon("refresh")));
  } else {
    top.replaceChildren(logo());
  }
}
const logo = () => h("a", { class: "logo", href: "#/" }, h("img", { src: "icon.svg", alt: "", width: 22, height: 22 }), "Riftclip");

// ================================================================ sign-in

function showSignIn(message) {
  setTop("signin");
  let email = pref("email", "");
  const err = h("div", { class: "err", role: "alert", hidden: !message }, message || "");
  const box = h("div", { class: "card signin" });
  const fail = (e) => { err.textContent = e.message || String(e); err.hidden = false; };
  const askEmail = () => {
    const input = h("input", { type: "email", required: true, value: email, placeholder: "you@example.com", autocomplete: "email", "aria-label": "Email" });
    const send = h("button", { class: "primary", type: "submit" }, "Email me a sign-in link");
    box.replaceChildren(h("h1", {}, "Your match history"), h("p", {}, "Sign in with the email you use in Riftclip."),
      h("form", { onsubmit: async (e) => {
        e.preventDefault();
        send.disabled = true; send.textContent = "Sending …"; err.hidden = true;
        email = input.value.trim(); setPref("email", email);
        const { error } = await sb.auth.signInWithOtp({ email, options: { emailRedirectTo: location.origin + location.pathname, shouldCreateUser: false } });
        send.disabled = false; send.textContent = "Email me a sign-in link";
        if (error) fail(error); else askCode();
      } }, input, send), err);
  };
  const askCode = () => {
    const input = h("input", { type: "text", inputmode: "numeric", autocomplete: "one-time-code", placeholder: "6-digit code", "aria-label": "Code from the email", maxLength: 10 });
    const go = h("button", { class: "primary", type: "submit" }, "Sign in");
    box.replaceChildren(h("h1", {}, "Check your email"),
      h("p", {}, "We sent a link to ", h("b", {}, email), ". Open it on this phone, or type the code from the email."),
      h("form", { onsubmit: async (e) => {
        e.preventDefault();
        go.disabled = true; go.textContent = "Signing in …"; err.hidden = true;
        const { error } = await sb.auth.verifyOtp({ email, token: input.value.replace(/\s/g, ""), type: "email" });
        go.disabled = false; go.textContent = "Sign in";
        if (error) fail(error); else route();
      } }, input, go),
      h("button", { class: "ghost alt", type: "button", onclick: askEmail }, "Use another email"), err);
    input.focus();
  };
  askEmail();
  main.replaceChildren(box);
}

async function signOut() {
  await sb.auth.signOut();
  data.index = null;
  showSignIn();
}

// ================================================================ data

const data = { index: null, loadedAt: 0, players: new Map(), details: new Map() };
const COLS = "id,started_at,c:summary->>champion,q:summary->>queue,gm:summary->>game_mode,r:summary->>result,k:summary->kills,d:summary->deaths,a:summary->assists,dur:summary->duration,acct:summary->>account";

/** Every match, a few fields each, newest first (1,000 per request). */
async function loadIndex() {
  if (data.index) return data.index;
  const all = [];
  for (let from = 0; ; from += 1000) {
    const { data: rows, error } = await sb.from("matches").select(COLS).order("started_at", { ascending: false }).order("id", { ascending: false }).range(from, from + 999);
    if (error) throw error;
    all.push(...rows);
    if (rows.length < 1000) break;
  }
  data.index = all;
  data.loadedAt = Date.now();
  return all;
}

async function loadPlayers(ids) {
  const want = ids.filter((id) => !data.players.has(id));
  if (!want.length) return;
  const { data: rows, error } = await sb.from("matches").select("id,players").in("id", want);
  if (error) throw error;
  for (const id of want) data.players.set(id, []);
  for (const r of rows) data.players.set(r.id, r.players || []);
}

async function loadDetails(id) {
  if (data.details.has(id)) return data.details.get(id);
  const { data: row, error } = await sb.from("match_details").select("details").eq("id", id).maybeSingle();
  if (error) throw error;
  if (!row) return null;
  data.details.set(id, row.details);
  return row.details;
}

/** Fetch the list again (new games uploaded since), keeping the place on the page. */
async function refresh(manual) {
  if (!location.hash.match(/^#\/m\//)) hist.restore = { y: window.scrollY, shown: hist.shown };
  data.index = null;
  data.details.clear();
  if (manual) { const b = document.querySelector(".tb-icon"); if (b) b.classList.add("spin"); }
  await route();
}
// Back on the phone after a while (a game played since): look again.
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && data.index && Date.now() - data.loadedAt > 120000) refresh(false);
});

// ================================================================ match history

const hist = { queue: pref("queue", "all"), champ: "", shown: 0, restore: null, cameFromList: false };
const BATCH = 30;

function skeleton() {
  const row = () => h("div", { class: "mrow sk" }, h("span", { class: "champ md" }), h("div", {}, h("i", { style: "width:55%" }), h("i", { style: "width:80%" })), h("div", {}, h("i", { style: "width:56px" })));
  return h("div", { "aria-busy": "true", "aria-label": "Loading matches" }, h("div", { class: "card sk-card" }), h("div", { class: "rows" }, ...Array.from({ length: 6 }, row)));
}

async function showHistory() {
  setTop("history");
  hist.cameFromList = false;
  const scroll = hist.restore;
  hist.restore = null;
  if (!data.index) main.replaceChildren(skeleton());
  const index = await loadIndex();
  if (!index.length) {
    main.replaceChildren(h("div", { class: "card empty" }, h("h2", {}, "No matches online yet"),
      h("p", {}, "In Riftclip on your PC, open Settings › Online history and sign in with this email. Your library uploads by itself, then every new game shows up here."),
      footer()));
    return;
  }
  const list = index.filter((m) => (hist.queue === "all" || queueKey(m) === hist.queue) && (!hist.champ || m.c === hist.champ));

  const count = (key) => index.reduce((n, m) => n.set(key(m), (n.get(key(m)) || 0) + 1), new Map());
  const queues = [...count(queueKey)].sort((x, y) => y[1] - x[1]).slice(0, 4).map(([q]) => q);
  if (hist.queue !== "all" && !queues.includes(hist.queue)) queues.push(hist.queue);
  const champs = [...count((m) => m.c || "")].filter(([c]) => c).sort((x, y) => x[0].localeCompare(y[0]));
  const filters = h("div", { class: "filters" },
    h("div", { class: "chips", role: "tablist", "aria-label": "Queue" }, ...["all", ...queues].map((q) => h("button", { class: q === hist.queue ? "on" : "", role: "tab", "aria-selected": String(q === hist.queue), type: "button", onclick: () => {
      hist.queue = q; setPref("queue", q); showHistory(); window.scrollTo(0, 0);
    } }, q === "all" ? "All" : shortQueue(q)))),
    h("select", { "aria-label": "Champion", onchange: (e) => { hist.champ = e.target.value; showHistory(); window.scrollTo(0, 0); } },
      h("option", { value: "" }, "All champions"),
      ...champs.map(([c, n]) => h("option", { value: c, selected: c === hist.champ }, `${c} (${n})`))));

  // Wins and losses per day, over the whole filtered list (not just what is drawn).
  const days = new Map();
  for (const m of list) {
    const k = dayKey(m.started_at), e = days.get(k) || { w: 0, l: 0 };
    e.w += m.r === "win"; e.l += m.r === "loss";
    days.set(k, e);
  }
  const rows = h("div", { class: "rows" });
  const more = h("button", { class: "more", type: "button", onclick: () => addBatch() });
  let lastDay = null, loading = false;
  hist.shown = 0;
  const addBatch = async (upTo) => {
    if (loading || hist.shown >= list.length) return;
    loading = true;
    const next = list.slice(hist.shown, Math.max(hist.shown + BATCH, upTo || 0));
    hist.shown += next.length;
    const els = [];
    for (const m of next) {
      const k = dayKey(m.started_at);
      if (k !== lastDay) {
        lastDay = k;
        const e = days.get(k);
        rows.append(h("h3", { class: "day" }, h("span", {}, dayLabel(m.started_at)), h("span", { class: "num" }, h("span", { class: "up" }, `${e.w}W`), " ", h("span", { class: "down" }, `${e.l}L`))));
      }
      const el = matchRow(m);
      els.push(el);
      rows.append(el);
    }
    more.hidden = hist.shown >= list.length;
    more.textContent = `Show more (${(list.length - hist.shown).toLocaleString()} left)`;
    try {
      await loadPlayers(next.map((m) => m.id));
      next.forEach((m, i) => els[i].replaceWith(matchRow(m)));
    } catch { /* rows stay without teams */ }
    loading = false;
  };
  main.replaceChildren(filters, summary(list), list.length ? rows : h("div", { class: "empty" }, "No matches with these filters."), more, footer());
  await addBatch(scroll ? scroll.shown : 0);
  // Load the next batch as the end comes into view.
  if ("IntersectionObserver" in window) {
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) addBatch(); }, { rootMargin: "600px 0px" });
    io.observe(more);
  }
  if (scroll) window.scrollTo(0, scroll.y);
}

function footer() {
  return h("footer", { class: "foot" },
    h("span", { class: "dim" }, "Signed in as ", h("b", {}, sessionEmail || "you")),
    h("button", { class: "ghost", type: "button", onclick: signOut }, "Sign out"));
}

/** Win rate, average K/D/A and most played champions of the last 20 shown. */
function summary(list) {
  const recent = list.slice(0, 20);
  if (!recent.length) return null;
  let w = 0, l = 0, k = 0, d = 0, a = 0;
  const by = new Map();
  for (const m of recent) {
    w += m.r === "win"; l += m.r === "loss"; k += m.k || 0; d += m.d || 0; a += m.a || 0;
    if (!m.c) continue;
    const e = by.get(m.c) || { n: 0, w: 0, l: 0, k: 0, d: 0, a: 0 };
    e.n++; e.w += m.r === "win"; e.l += m.r === "loss"; e.k += m.k || 0; e.d += m.d || 0; e.a += m.a || 0;
    by.set(m.c, e);
  }
  const n = recent.length, decided = w + l;
  const pct = decided ? Math.round(100 * w / decided) : null;
  const r = 26, c = 2 * Math.PI * r;
  const ring = h("div", { class: "ring", role: "img", "aria-label": pct === null ? "No results" : `${pct}% win rate` });
  ring.innerHTML = `<svg viewBox="0 0 64 64" aria-hidden="true"><circle cx="32" cy="32" r="${r}" class="track"/>` +
    (decided ? `<circle cx="32" cy="32" r="${r}" class="loss"/><circle cx="32" cy="32" r="${r}" class="win" stroke-dasharray="${(w / decided * c).toFixed(1)} ${c.toFixed(1)}" transform="rotate(-90 32 32)"/>` : "") + "</svg>";
  ring.append(h("b", { class: "num", "aria-hidden": "true" }, pct === null ? "–" : pct + "%"));
  const top = [...by].sort((x, y) => y[1].n - x[1].n).slice(0, 3);
  return h("div", { class: "card summary" },
    ring,
    h("div", { class: "s-row" },
      h("div", {}, h("div", { class: "s-l" }, `Last ${n}`),
        h("div", { class: "s-v num" }, h("span", { class: "up" }, w + "W"), " ", h("span", { class: "down" }, l + "L"))),
      h("div", {}, h("div", { class: "s-l" }, "Avg K / D / A"),
        h("div", { class: "s-v num" }, `${(k / n).toFixed(1)} / `, h("span", { class: "down" }, (d / n).toFixed(1)), ` / ${(a / n).toFixed(1)}`))),
    top.length ? h("div", { class: "top3" }, ...top.map(([name, e]) => h("div", { class: "t3" },
      champ(name, "xs"),
      h("b", {}, name),
      h("span", { class: "num" }, h("span", { class: e.w >= e.l ? "up" : "down" }, `${Math.round(100 * e.w / Math.max(1, e.w + e.l))}%`), ` · ${plural(e.n, "game")}`, h("span", { class: "t3-kda" }, ` · ${kdaText(e.k, e.d, e.a)} KDA`))))) : null);
}

function matchRow(m) {
  const players = data.players.get(m.id) || [];
  const win = m.r === "win", loss = m.r === "loss";
  const me = players.find((p) => p.is_me);
  const teams = [...new Set(players.map((p) => p.team))];
  if (me) teams.sort((x, y) => (y === me.team) - (x === me.team));
  const team = (t) => h("div", {}, ...players.filter((p) => p.team === t).map((p) =>
    h("div", { class: p.is_me ? "me" : "" }, champ(p.champion), (p.riot_id || p.name || p.champion || "").split("#")[0])));
  const open = () => { hist.restore = { y: window.scrollY, shown: hist.shown }; hist.cameFromList = true; location.hash = `#/m/${m.id}`; };
  const result = win ? "Victory" : loss ? "Defeat" : "";
  return h("a", { class: "mrow" + (win ? " win" : loss ? " loss" : ""), href: `#/m/${m.id}`,
    "aria-label": `${m.c || "Unknown champion"}, ${result || "no result"}, ${m.k ?? 0} kills ${m.d ?? 0} deaths ${m.a ?? 0} assists, ${queueKey(m)}, ${timeOfDay(m.started_at)}`,
    onclick: (e) => { e.preventDefault(); open(); } },
    champ(m.c, "md"),
    h("div", { class: "who" },
      h("div", { class: "l1" }, h("b", {}, m.c || "Unknown"), result ? h("span", { class: "res " + (win ? "up" : "down") }, result) : null),
      h("div", { class: "meta num" }, [shortQueue(queueKey(m)), timeOfDay(m.started_at), m.dur ? minutes(m.dur) : ""].filter(Boolean).join(" · "))),
    h("div", { class: "kda num" },
      h("b", {}, `${m.k ?? 0} / `, h("span", { class: "down" }, String(m.d ?? 0)), ` / ${m.a ?? 0}`),
      h("div", {}, kdaText(m.k || 0, m.d || 0, m.a || 0) + " KDA")),
    h("div", { class: "teams", "aria-hidden": "true" }, ...(teams.length === 2 ? teams.map(team) : [])));
}

// ================================================================ one match

async function showMatch(id) {
  setTop("match");
  if (!data.details.has(id)) main.replaceChildren(h("div", { class: "card sk-card tall", "aria-busy": "true", "aria-label": "Loading match" }));
  const d = await loadDetails(id);
  if (!d) {
    main.replaceChildren(h("div", { class: "card empty" }, h("h2", {}, "Match not found"), h("p", {}, "It may have been deleted in Riftclip.")));
    return;
  }
  const m = d.match, s = d.stats || {}, players = d.players || [], opgg = d.opgg || {};
  const me = players.find((p) => p.is_me);
  const win = m.result === "win", loss = m.result === "loss";
  const queue = m.queue || (m.game_mode === "ARAM" ? "ARAM" : m.game_mode === "OUTPLAYED" ? "Imported" : "");
  document.title = `${m.champion || "Match"} · Riftclip`;
  const tile = (value, label, cls) => h("div", { class: "tile" }, h("b", { class: "num " + (cls || "") }, value), h("span", {}, label));
  const k = s.kills ?? me?.kills ?? 0, de = s.deaths ?? me?.deaths ?? 0, a = s.assists ?? me?.assists ?? 0;
  const ext = (href, label) => h("a", { href, target: "_blank", rel: "noopener", "aria-label": `${label} on op.gg` }, label, h("span", { class: "dim" }, "op.gg"), icon("out"));

  const head = h("div", { class: "card" },
    h("div", { class: "mhead" },
      champ(m.champion, "lg"),
      h("div", {},
        h("h1", {}, m.champion || "Unknown champion"),
        h("div", { class: "mh-res" }, h("span", { class: "res " + (win ? "up" : loss ? "down" : "dim") }, win ? "Victory" : loss ? "Defeat" : "No result"),
          queue ? h("span", { class: "dim" }, " · " + queue) : null),
        h("div", { class: "meta num" }, [dateText(m.started_at), m.duration ? clock(m.duration) : ""].filter(Boolean).join(" · ")))),
    h("div", { class: "tiles" },
      h("div", { class: "tile" }, h("b", { class: "num" }, `${k} / `, h("span", { class: "down" }, String(de)), ` / ${a}`), h("span", {}, kdaText(k, de, a) + " KDA")),
      tile(s.cs_per_min != null ? s.cs_per_min.toFixed(1) : me?.cs ? String(me.cs) : "—", s.cs_per_min != null ? `CS / min · ${me?.cs ?? s.cs}` : "CS"),
      tile(s.kill_share != null ? Math.round(s.kill_share * 100) + "%" : "—", "Kill share"),
      tile(s.gold_final != null ? signedShort(s.gold_final) : "—", "Gold lead at end", s.gold_final != null ? side(s.gold_final) : "")),
    (opgg.allies || opgg.enemies) ? h("div", { class: "links" },
      opgg.allies ? ext(opgg.allies, "Your team") : null,
      opgg.enemies ? ext(opgg.enemies, "Enemy team") : null) : null);

  main.replaceChildren(h("div", { class: "stack" }, head, teamsCard(players, opgg.players || []), h("div", { class: "two" }, goldCard(s, m), timelineCard(d.events || []))));
  window.scrollTo(0, 0);
}

function teamsCard(players, links) {
  if (!players.length) return h("div", { class: "card" }, h("h3", {}, "Players"), h("div", { class: "dim" }, "No player information for this match (imported from Outplayed)."));
  const me = players.find((p) => p.is_me);
  const sides = [...new Set(players.map((p) => p.team))];
  if (me) sides.sort((x, y) => (y === me.team) - (x === me.team));
  const teamKills = (t) => players.filter((p) => p.team === t).reduce((n, p) => n + p.kills, 0);
  const row = (p) => {
    const link = links[players.indexOf(p)];
    const name = (p.riot_id || p.name || "").split("#")[0] || p.champion;
    const games = p.wins + p.losses;
    const wr = p.losses > 0 && games ? Math.round(100 * p.wins / games) : null;
    const body = [
      champ(p.champion, "sm"),
      h("div", { class: "info" },
        h("div", { class: "nm" }, name),
        h("div", { class: "sub" }, POSITIONS[p.position] ? POSITIONS[p.position] + " · " : "", emblem(p.rank_tier), rankText(p), wr !== null ? ` · ${wr}%` : "")),
      h("div", { class: "sc num" }, `${p.kills} / ${p.deaths} / ${p.assists}`, h("div", {}, `${p.cs} CS`)),
    ];
    const title = [p.riot_id, p.champion, wr !== null ? `${wr}% win rate over ${games} ranked games` : ""].filter(Boolean).join(" · ");
    return link
      ? h("a", { class: "prow" + (p.is_me ? " me" : ""), href: link, target: "_blank", rel: "noopener", title: title + " · open on op.gg" }, ...body)
      : h("div", { class: "prow" + (p.is_me ? " me" : ""), title }, ...body);
  };
  return h("div", { class: "card" }, h("h3", {}, "Players", h("span", { class: "r dim" }, "Tap a player for op.gg")),
    h("div", { class: "teams-grid" }, ...sides.map((t, i) => h("div", { class: "team" },
      h("h4", {}, (me ? (i === 0 ? "Your team" : "Enemy team") : `Team ${i + 1}`), h("span", { class: "num" }, `${teamKills(t)} kills`)),
      ...players.filter((p) => p.team === t).map(row)))));
}

function goldCard(s, m) {
  const g = s.gold || [];
  const readout = h("span", { class: "r num " + side(s.gold_final) });
  const rest = () => { readout.className = "r num " + side(s.gold_final); readout.textContent = `peak ${signedShort(s.gold_peak)} · end ${signedShort(s.gold_final)}`; };
  const head = h("h3", {}, "Gold lead", g.length > 1 ? readout : null);
  if (g.length < 2) return h("div", { class: "card" }, head, h("div", { class: "dim" }, "Not recorded for this match."));
  rest();
  const W = 400, H = 112;
  const len = m.duration || g[g.length - 1].t || 1;
  const lo = Math.min(0, ...g.map((p) => p.diff)), hi = Math.max(0, ...g.map((p) => p.diff));
  const pad = (hi - lo) * 0.12 || 500;
  const Y = (v) => H - ((v - (lo - pad)) / ((hi + pad) - (lo - pad))) * H;
  const X = (t) => clamp(t / len, 0, 1) * W;
  const zero = Y(0);
  const line = g.map((p) => `${X(p.t).toFixed(1)},${Y(p.diff).toFixed(1)}`).join(" ");
  const area = `${X(g[0].t).toFixed(1)},${zero.toFixed(1)} ${line} ${X(g[g.length - 1].t).toFixed(1)},${zero.toFixed(1)}`;
  const box = h("div", { class: "chartbox", role: "img", "aria-label": `Gold lead over the game: peak ${signed(s.gold_peak)}, end ${signed(s.gold_final)}` });
  box.innerHTML = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" class="chart" aria-hidden="true">
    <defs><clipPath id="ab"><rect x="0" y="0" width="${W}" height="${zero}"/></clipPath><clipPath id="be"><rect x="0" y="${zero}" width="${W}" height="${H}"/></clipPath>
    <linearGradient id="gp" x1="0" y1="0" x2="0" y2="1"><stop offset="0" style="stop-color:var(--up)" stop-opacity=".4"/><stop offset="1" style="stop-color:var(--up)" stop-opacity="0"/></linearGradient>
    <linearGradient id="gn" x1="0" y1="1" x2="0" y2="0"><stop offset="0" style="stop-color:var(--down)" stop-opacity=".4"/><stop offset="1" style="stop-color:var(--down)" stop-opacity="0"/></linearGradient></defs>
    <line x1="0" x2="${W}" y1="${zero}" y2="${zero}" stroke="rgba(255,255,255,.25)" stroke-dasharray="3 4" vector-effect="non-scaling-stroke"/>
    <polygon points="${area}" fill="url(#gp)" clip-path="url(#ab)"/><polygon points="${area}" fill="url(#gn)" clip-path="url(#be)"/>
    <polyline points="${line}" fill="none" style="stroke:var(--up)" stroke-width="2" clip-path="url(#ab)" vector-effect="non-scaling-stroke"/>
    <polyline points="${line}" fill="none" style="stroke:var(--down)" stroke-width="2" clip-path="url(#be)" vector-effect="non-scaling-stroke"/>
    <line class="cursor" x1="0" x2="0" y1="0" y2="${H}" vector-effect="non-scaling-stroke" visibility="hidden"/></svg>`;
  // Drag across the chart (finger or mouse) to read the lead at any minute.
  const cursor = box.querySelector(".cursor");
  const at = (e) => {
    const r = box.getBoundingClientRect();
    const t = clamp((e.clientX - r.left) / r.width, 0, 1) * len;
    let best = g[0];
    for (const p of g) if (Math.abs(p.t - t) < Math.abs(best.t - t)) best = p;
    cursor.setAttribute("x1", X(best.t)); cursor.setAttribute("x2", X(best.t)); cursor.setAttribute("visibility", "visible");
    readout.className = "r num " + side(best.diff);
    readout.textContent = `${clock(best.t)} · ${signed(best.diff)}`;
  };
  const end = () => { cursor.setAttribute("visibility", "hidden"); rest(); };
  box.addEventListener("pointerdown", (e) => { box.setPointerCapture(e.pointerId); at(e); });
  box.addEventListener("pointermove", (e) => { if (e.pointerType === "mouse" || box.hasPointerCapture(e.pointerId)) at(e); });
  box.addEventListener("pointerup", end);
  box.addEventListener("pointercancel", end);
  box.addEventListener("pointerleave", (e) => { if (e.pointerType === "mouse") end(); });
  const q = (f) => clock(len * f);
  return h("div", { class: "card" }, head, box, h("div", { class: "axis num" }, h("span", {}, "00:00"), h("span", {}, q(1 / 3)), h("span", {}, q(2 / 3)), h("span", {}, clock(len))));
}

const OBJECTIVES = new Set(["dragon", "baron", "herald", "voidgrubs", "atakhan", "turret", "inhibitor"]);
let timelineAll = pref("timelineAll", "0") === "1";

function timelineCard(events) {
  const kind = (e) => {
    if (e.type === "champion_kill") return { killer: "kill", victim: "death", assist: "assist" }[e.involvement] || "other";
    if (OBJECTIVES.has(e.type)) return e.involvement === "enemy" ? "theirs" : "ours";
    if (e.type === "multikill" || e.type === "first_blood" || e.type === "ace") return e.involvement === "killer" ? "kill" : "other";
    if (e.type === "manual") return "mark";
    return null;
  };
  const card = h("div", { class: "card" });
  const draw = () => {
    const shown = events.map((e) => [e, kind(e)]).filter(([, k]) => k && (timelineAll || k !== "other"));
    const chips = h("div", { class: "chips sm", role: "tablist", "aria-label": "Which moments" }, ...[[false, "Mine"], [true, "All"]].map(([all, label]) =>
      h("button", { class: all === timelineAll ? "on" : "", role: "tab", "aria-selected": String(all === timelineAll), type: "button", onclick: () => { timelineAll = all; setPref("timelineAll", all ? "1" : "0"); draw(); } }, label)));
    card.replaceChildren(h("h3", { class: "tl-head" }, "Timeline", chips),
      shown.length ? h("ul", { class: "tl" }, ...shown.map(([e, k]) => h("li", { class: k },
        h("span", { class: "t num" }, clock(e.game_time)), h("span", { class: "dot", "aria-hidden": "true" }), h("span", {}, e.detail || e.type))))
        : h("div", { class: "dim" }, events.length ? "Nothing of yours on the timeline. Choose All to see every kill." : "No timeline for this match."));
  };
  draw();
  return card;
}

// ================================================================ routing

let sessionEmail = "";

async function route() {
  const { data: { session } } = await sb.auth.getSession();
  if (!session) return showSignIn();
  sessionEmail = session.user?.email || "";
  document.title = "Riftclip";
  const m = location.hash.match(/^#\/m\/(\d+)$/);
  try {
    if (m) await showMatch(Number(m[1]));
    else await showHistory();
  } catch (e) {
    if (e && (e.status === 401 || /JWT/i.test(e.message || ""))) return showSignIn("You were signed out. Sign in again.");
    const offline = !navigator.onLine || /fetch|network/i.test(e.message || "");
    main.replaceChildren(h("div", { class: "card empty" },
      h("h2", {}, offline ? "No connection" : "Couldn't load your matches"),
      h("p", {}, offline ? "Check your signal and try again." : String(e.message || e)),
      h("button", { type: "button", class: "primary", onclick: route }, "Try again")));
  }
}

window.addEventListener("hashchange", () => { if (!/access_token|error_description/.test(location.hash)) route(); });
sb.auth.onAuthStateChange((event) => { if (event === "SIGNED_OUT") { data.index = null; data.details.clear(); data.players.clear(); } });

if (!cfg.url || !cfg.key) main.replaceChildren(h("div", { class: "card empty" }, "This site is missing its Supabase settings (see web/SETUP.md)."));
else {
  loadIcons();
  // A sign-in link lands with its tokens in the address; supabase-js reads
  // them while starting, then the address is tidied for the match routes.
  sb.auth.getSession().then(({ data: { session } }) => {
    if (/access_token|error_description/.test(location.hash)) {
      const err = new URLSearchParams(location.hash.slice(1)).get("error_description");
      history.replaceState(null, "", location.pathname + location.search);
      if (!session && err) return showSignIn(err.replace(/\+/g, " "));
    }
    route();
  });
}
