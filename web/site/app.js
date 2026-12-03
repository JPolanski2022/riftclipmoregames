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
function ago(unix) {
  const s = Date.now() / 1000 - unix;
  if (s < 3600) return Math.max(1, Math.round(s / 60)) + " min ago";
  if (s < 86400) return Math.round(s / 3600) + " h ago";
  if (s < 7 * 86400) return new Date(unix * 1000).toLocaleDateString([], { weekday: "long" });
  return new Date(unix * 1000).toLocaleDateString([], { month: "short", day: "numeric", year: s > 300 * 86400 ? "numeric" : undefined });
}
const dateText = (unix) => new Date(unix * 1000).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
const queueKey = (m) => m.q || (m.gm === "ARAM" ? "ARAM" : m.gm === "OUTPLAYED" ? "Imported" : "Other");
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

// ================================================================ sign-in

function showSignIn(message) {
  $("sign-out").hidden = true;
  let email = pref("email", "");
  const err = h("div", { class: "err", hidden: !message }, message || "");
  const box = h("div", { class: "card signin" });
  const fail = (e) => { err.textContent = e.message || String(e); err.hidden = false; };
  const askEmail = () => {
    const input = h("input", { type: "email", required: true, value: email, placeholder: "Your email", autocomplete: "email" });
    const send = h("button", { class: "primary", type: "submit" }, "Email me a link");
    box.replaceChildren(h("h1", {}, "Riftclip"), h("p", {}, "Sign in to see your match history."),
      h("form", { onsubmit: async (e) => {
        e.preventDefault();
        send.disabled = true; err.hidden = true;
        email = input.value.trim(); setPref("email", email);
        const { error } = await sb.auth.signInWithOtp({ email, options: { emailRedirectTo: location.origin + location.pathname, shouldCreateUser: false } });
        send.disabled = false;
        if (error) fail(error); else askCode();
      } }, input, send), err);
  };
  const askCode = () => {
    const input = h("input", { type: "text", inputmode: "numeric", autocomplete: "one-time-code", placeholder: "Code from the email" });
    const go = h("button", { class: "primary", type: "submit" }, "Sign in");
    box.replaceChildren(h("h1", {}, "Check your email"),
      h("p", {}, `A sign-in link went to ${email}. Open it on this device, or type the code from the email here.`),
      h("form", { onsubmit: async (e) => {
        e.preventDefault();
        go.disabled = true; err.hidden = true;
        const { error } = await sb.auth.verifyOtp({ email, token: input.value.replace(/\s/g, ""), type: "email" });
        go.disabled = false;
        if (error) fail(error); else route();
      } }, input, go),
      h("div", { class: "alt" }, h("button", { class: "ghost", type: "button", onclick: askEmail }, "Use another email")), err);
    input.focus();
  };
  askEmail();
  main.replaceChildren(box);
}

$("sign-out").addEventListener("click", async () => {
  await sb.auth.signOut();
  data.index = null;
  showSignIn();
});

// ================================================================ data

const data = { index: null, players: new Map(), details: new Map() };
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

// ================================================================ match history

const hist = { queue: pref("queue", "all"), champ: "", shown: 0 };
const BATCH = 30;

async function showHistory() {
  const scroll = hist.restore;
  const index = await loadIndex();
  if (!index.length) {
    main.replaceChildren(h("div", { class: "card empty" }, "No matches online yet. In Riftclip on your PC: Settings > Online history > sign in, and it uploads your library."));
    return;
  }
  const list = index.filter((m) => (hist.queue === "all" || queueKey(m) === hist.queue) && (!hist.champ || m.c === hist.champ));

  const count = (key) => index.reduce((n, m) => n.set(key(m), (n.get(key(m)) || 0) + 1), new Map());
  const queues = [...count(queueKey)].sort((x, y) => y[1] - x[1]).slice(0, 4).map(([q]) => q);
  if (hist.queue !== "all" && !queues.includes(hist.queue)) queues.push(hist.queue);
  const champs = [...count((m) => m.c || "")].filter(([c]) => c).sort((x, y) => x[0].localeCompare(y[0]));
  const filters = h("div", { class: "filters" },
    h("div", { class: "chips" }, ...["all", ...queues].map((q) => h("button", { class: q === hist.queue ? "on" : "", onclick: () => {
      hist.queue = q; setPref("queue", q); showHistory();
    } }, q === "all" ? "All queues" : q))),
    h("select", { "aria-label": "Champion", onchange: (e) => { hist.champ = e.target.value; showHistory(); } },
      h("option", { value: "" }, "All champions"),
      ...champs.map(([c, n]) => h("option", { value: c, selected: c === hist.champ }, `${c} (${n})`))));

  const rows = h("div", { class: "rows" });
  const more = h("button", { class: "more", type: "button", onclick: () => addBatch() });
  hist.shown = 0;
  const addBatch = async (upTo) => {
    const next = list.slice(hist.shown, Math.max(hist.shown + BATCH, upTo || 0));
    hist.shown += next.length;
    const els = next.map(matchRow);
    rows.append(...els);
    more.hidden = hist.shown >= list.length;
    more.textContent = `Show more (${(list.length - hist.shown).toLocaleString()} left)`;
    try {
      await loadPlayers(next.map((m) => m.id));
      next.forEach((m, i) => els[i].replaceWith(matchRow(m)));
    } catch { /* rows stay without teams */ }
  };
  main.replaceChildren(filters, summary(list), list.length ? rows : h("div", { class: "empty" }, "No matches with these filters."), more);
  await addBatch(scroll ? scroll.shown : 0);
  if (scroll) { window.scrollTo(0, scroll.y); hist.restore = null; }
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
  const ring = h("div", { class: "ring" });
  ring.innerHTML = `<svg viewBox="0 0 64 64" aria-hidden="true"><circle cx="32" cy="32" r="${r}" class="track"/>` +
    (decided ? `<circle cx="32" cy="32" r="${r}" class="loss"/><circle cx="32" cy="32" r="${r}" class="win" stroke-dasharray="${(w / decided * c).toFixed(1)} ${c.toFixed(1)}" transform="rotate(-90 32 32)"/>` : "") + "</svg>";
  ring.append(h("b", { class: "num" }, pct === null ? "–" : pct + "%"));
  const top = [...by].sort((x, y) => y[1].n - x[1].n).slice(0, 3);
  return h("div", { class: "card summary" },
    ring,
    h("div", { class: "s-row" },
      h("div", {}, h("div", { class: "s-l" }, `Last ${plural(n, "game")}`),
        h("div", { class: "s-v num" }, h("span", { class: "up" }, w + "W"), " ", h("span", { class: "down" }, l + "L"))),
      h("div", {}, h("div", { class: "s-l" }, "Average K / D / A"),
        h("div", { class: "s-v num" }, `${(k / n).toFixed(1)} / `, h("span", { class: "down" }, (d / n).toFixed(1)), ` / ${(a / n).toFixed(1)}`))),
    top.length ? h("div", { class: "top3" }, ...top.map(([name, e]) => h("div", {},
      champ(name, "sm"),
      h("div", {}, h("b", {}, name), h("span", { class: "num" }, h("span", { class: e.w >= e.l ? "up" : "down" }, `${Math.round(100 * e.w / Math.max(1, e.w + e.l))}%`), ` · ${plural(e.n, "game")} · ${kdaText(e.k, e.d, e.a)} KDA`))))) : null);
}

function matchRow(m) {
  const players = data.players.get(m.id) || [];
  const win = m.r === "win", loss = m.r === "loss";
  const me = players.find((p) => p.is_me);
  const teams = [...new Set(players.map((p) => p.team))];
  if (me) teams.sort((x, y) => (y === me.team) - (x === me.team));
  const team = (t) => h("div", {}, ...players.filter((p) => p.team === t).map((p) =>
    h("div", { class: p.is_me ? "me" : "" }, champ(p.champion), (p.riot_id || p.name || p.champion || "").split("#")[0])));
  const open = () => { hist.restore = { y: window.scrollY, shown: hist.shown }; location.hash = `#/m/${m.id}`; };
  return h("a", { class: "mrow" + (win ? " win" : loss ? " loss" : ""), href: `#/m/${m.id}`, onclick: (e) => { e.preventDefault(); open(); } },
    champ(m.c, "md"),
    h("div", { class: "who" },
      h("div", {}, h("b", {}, m.c || "Unknown champion"), h("span", { class: "res " + (win ? "up" : loss ? "down" : "dim") }, win ? "Victory" : loss ? "Defeat" : "")),
      h("div", { class: "meta num" }, [queueKey(m), ago(m.started_at), m.dur ? clock(m.dur) : ""].filter(Boolean).join(" · "))),
    h("div", { class: "kda num" },
      h("b", {}, `${m.k ?? 0} / `, h("span", { class: "down" }, String(m.d ?? 0)), ` / ${m.a ?? 0}`),
      h("div", {}, kdaText(m.k || 0, m.d || 0, m.a || 0) + " KDA")),
    h("div", { class: "teams" }, ...(teams.length === 2 ? teams.map(team) : [])));
}

// ================================================================ one match

async function showMatch(id) {
  main.replaceChildren(h("div", { class: "loading" }, "Loading …"));
  const d = await loadDetails(id);
  const back = h("button", { class: "ghost back", type: "button", onclick: () => history.length > 1 ? history.back() : (location.hash = "#/") }, "‹ Matches");
  if (!d) {
    main.replaceChildren(back, h("div", { class: "card empty" }, "This match is not online (it may have been deleted)."));
    return;
  }
  const m = d.match, s = d.stats || {}, players = d.players || [], opgg = d.opgg || {};
  const me = players.find((p) => p.is_me);
  const win = m.result === "win", loss = m.result === "loss";
  const queue = m.queue || (m.game_mode === "ARAM" ? "ARAM" : m.game_mode === "OUTPLAYED" ? "Imported" : "");
  const tile = (value, label, cls) => h("div", { class: "tile" }, h("b", { class: "num " + (cls || "") }, value), h("span", {}, label));
  const k = s.kills ?? me?.kills ?? 0, de = s.deaths ?? me?.deaths ?? 0, a = s.assists ?? me?.assists ?? 0;

  const head = h("div", { class: "card" },
    h("div", { class: "mhead" },
      champ(m.champion, "lg"),
      h("div", {},
        h("h1", {}, m.champion || "Unknown champion"),
        h("div", {}, h("span", { class: "res " + (win ? "up" : loss ? "down" : "dim") }, win ? "Victory" : loss ? "Defeat" : "No result"),
          h("span", { class: "meta num" }, " · " + [queue, dateText(m.started_at), m.duration ? clock(m.duration) : ""].filter(Boolean).join(" · "))))),
    h("div", { class: "tiles" },
      h("div", { class: "tile" }, h("b", { class: "num" }, `${k} / `, h("span", { class: "down" }, String(de)), ` / ${a}`), h("span", {}, kdaText(k, de, a) + " KDA")),
      tile(s.cs_per_min != null ? s.cs_per_min.toFixed(1) : me?.cs ? String(me.cs) : "—", s.cs_per_min != null ? `CS / min (${me?.cs ?? s.cs})` : "CS"),
      tile(s.kill_share != null ? Math.round(s.kill_share * 100) + "%" : "—", "Kill share"),
      tile(s.gold_final != null ? signedShort(s.gold_final) : "—", "Gold lead at end", s.gold_final != null ? side(s.gold_final) : "")),
    (opgg.allies || opgg.enemies) ? h("div", { class: "links" },
      opgg.allies ? h("a", { href: opgg.allies, target: "_blank", rel: "noopener" }, "Your team on op.gg") : null,
      opgg.enemies ? h("a", { href: opgg.enemies, target: "_blank", rel: "noopener" }, "Enemy team on op.gg") : null) : null);

  main.replaceChildren(back, h("div", { class: "stack" }, head, teamsCard(players, opgg.players || []), h("div", { class: "two" }, goldCard(s, m), timelineCard(d.events || []))));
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
    return h("div", { class: "prow" + (p.is_me ? " me" : "") },
      champ(p.champion, "sm"),
      h("div", { class: "info" },
        link ? h("a", { class: "nm", href: link, target: "_blank", rel: "noopener", title: "Open on op.gg" }, name) : h("div", { class: "nm" }, name),
        h("div", { class: "sub" }, emblem(p.rank_tier), rankText(p),
          p.losses > 0 && games ? ` · ${Math.round(100 * p.wins / games)}% of ${games}` : "",
          POSITIONS[p.position] ? ` · ${POSITIONS[p.position]}` : "")),
      h("div", { class: "sc num" }, `${p.kills} / ${p.deaths} / ${p.assists}`, h("div", {}, `${p.cs} CS`)));
  };
  return h("div", { class: "card" }, h("h3", {}, "Players"),
    h("div", { class: "teams-grid" }, ...sides.map((t, i) => h("div", { class: "team" },
      h("h4", {}, (me ? (i === 0 ? "Your team" : "Enemy team") : `Team ${i + 1}`) + ` · ${teamKills(t)} kills`),
      ...players.filter((p) => p.team === t).map(row)))));
}

function goldCard(s, m) {
  const g = s.gold || [];
  const head = h("h3", {}, "Gold lead", g.length ? h("span", { class: "r num " + side(s.gold_final) }, `peak ${signedShort(s.gold_peak)} · end ${signedShort(s.gold_final)}`) : null);
  if (g.length < 2) return h("div", { class: "card" }, head, h("div", { class: "dim" }, "Not recorded for this match."));
  const W = 400, H = 112;
  const len = m.duration || g[g.length - 1].t || 1;
  const lo = Math.min(0, ...g.map((p) => p.diff)), hi = Math.max(0, ...g.map((p) => p.diff));
  const pad = (hi - lo) * 0.12 || 500;
  const Y = (v) => H - ((v - (lo - pad)) / ((hi + pad) - (lo - pad))) * H;
  const X = (t) => clamp(t / len, 0, 1) * W;
  const zero = Y(0);
  const line = g.map((p) => `${X(p.t).toFixed(1)},${Y(p.diff).toFixed(1)}`).join(" ");
  const area = `${X(g[0].t).toFixed(1)},${zero.toFixed(1)} ${line} ${X(g[g.length - 1].t).toFixed(1)},${zero.toFixed(1)}`;
  const box = h("div", { class: "chartbox" });
  box.innerHTML = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" class="chart" role="img" aria-label="Gold lead over the game">
    <defs><clipPath id="ab"><rect x="0" y="0" width="${W}" height="${zero}"/></clipPath><clipPath id="be"><rect x="0" y="${zero}" width="${W}" height="${H}"/></clipPath>
    <linearGradient id="gp" x1="0" y1="0" x2="0" y2="1"><stop offset="0" style="stop-color:var(--up)" stop-opacity=".4"/><stop offset="1" style="stop-color:var(--up)" stop-opacity="0"/></linearGradient>
    <linearGradient id="gn" x1="0" y1="1" x2="0" y2="0"><stop offset="0" style="stop-color:var(--down)" stop-opacity=".4"/><stop offset="1" style="stop-color:var(--down)" stop-opacity="0"/></linearGradient></defs>
    <line x1="0" x2="${W}" y1="${zero}" y2="${zero}" stroke="rgba(255,255,255,.25)" stroke-dasharray="3 4" vector-effect="non-scaling-stroke"/>
    <polygon points="${area}" fill="url(#gp)" clip-path="url(#ab)"/><polygon points="${area}" fill="url(#gn)" clip-path="url(#be)"/>
    <polyline points="${line}" fill="none" style="stroke:var(--up)" stroke-width="2" clip-path="url(#ab)" vector-effect="non-scaling-stroke"/>
    <polyline points="${line}" fill="none" style="stroke:var(--down)" stroke-width="2" clip-path="url(#be)" vector-effect="non-scaling-stroke"/></svg>`;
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
    const chips = h("div", { class: "chips" }, ...[[false, "Mine"], [true, "All"]].map(([all, label]) =>
      h("button", { class: all === timelineAll ? "on" : "", onclick: () => { timelineAll = all; setPref("timelineAll", all ? "1" : "0"); draw(); } }, label)));
    card.replaceChildren(h("h3", { class: "tl-head" }, "Timeline", chips),
      shown.length ? h("ul", { class: "tl" }, ...shown.map(([e, k]) => h("li", { class: k },
        h("span", { class: "t num" }, clock(e.game_time)), h("span", { class: "dot" }), h("span", {}, e.detail || e.type))))
        : h("div", { class: "dim" }, events.length ? "Nothing of yours on the timeline. Choose All to see every kill." : "No timeline for this match."));
  };
  draw();
  return card;
}

// ================================================================ routing

async function route() {
  const { data: { session } } = await sb.auth.getSession();
  if (!session) return showSignIn();
  $("sign-out").hidden = false;
  const m = location.hash.match(/^#\/m\/(\d+)$/);
  try {
    if (m) await showMatch(Number(m[1]));
    else await showHistory();
  } catch (e) {
    if (e && (e.status === 401 || /JWT/i.test(e.message || ""))) return showSignIn("Signed out. Sign in again.");
    main.replaceChildren(h("div", { class: "card empty" }, "Could not load your matches: " + (e.message || e),
      h("div", { style: "margin-top:12px" }, h("button", { type: "button", onclick: route }, "Try again"))));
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
