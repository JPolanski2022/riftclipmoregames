// Riftclips Insights: analytics over every match, shared by the desktop
// window and the website (web/site/insights.js is a copy; web/build.mjs
// refreshes it). Works from a list of matches:
//   { id, started_at, c, q, gm, r, k, d, a, dur, acct,
//     f: { pos, opp, cs, rk: [tier, div, lp], al: [[id, champ]], en: [[id, champ]],
//          l10, l15, g10, g15, ge } }
// Times of day use the viewer's own clock.
"use strict";

window.RiftInsights = (() => {
  // ------------------------------------------------------------ helpers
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
  const svgEl = (html) => { const d = h("div"); d.innerHTML = html; return d.firstElementChild; };
  const pref = (k, d) => { try { return localStorage.getItem("rc.ins." + k) ?? d; } catch { return d; } };
  const setPref = (k, v) => { try { localStorage.setItem("rc.ins." + k, v); } catch { /* private mode */ } };
  const plural = (n, one, many) => `${n.toLocaleString()} ${n === 1 ? one : many || one + "s"}`;
  const signed = (n) => (n > 0 ? "+" : n < 0 ? "−" : "±") + Math.abs(Math.round(n)).toLocaleString("en-US");
  const pct = (x) => (x === null || x === undefined ? "—" : Math.round(x * 100) + "%");
  const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
  // The desktop passes its own queue names (one name per queue, see `opts.queueName`).
  const QUEUE_SHORT = { "Ranked Solo/Duo": "Solo/Duo", "Ranked Flex": "Flex", "Normal Draft": "Draft", "Normal Blind": "Blind" };
  /** A Practice Tool game: not a real match, left out of the numbers unless asked for. */
  const isPractice = (m) => m.gm === "PRACTICETOOL" || /practice/i.test(m.q || "");
  /** One name per queue, whether it came from the client's match history
   *  ("Ranked Flex") or from the game being played ("5v5 Ranked Flex games"). */
  const QUEUE_NAMES = [[/ranked solo/i, "Ranked Solo/Duo"], [/ranked flex/i, "Ranked Flex"], [/draft pick/i, "Normal Draft"], [/blind pick/i, "Normal Blind"],
    [/\baram\b/i, "ARAM"], [/quickplay|swiftplay/i, "Quickplay"], [/clash/i, "Clash"], [/arena/i, "Arena"]];
  const queueName = (q) => (QUEUE_NAMES.find(([re]) => re.test(q || "")) || [null, q])[1];
  const queueOf = (m) => (m.q ? queueName(m.q) : m.gm === "ARAM" ? "ARAM" : m.gm === "OUTPLAYED" ? "Imported" : "Other");
  /** Any ranked queue (Solo/Duo, Flex and any other ranked 5v5). */
  const isRanked = (m) => /ranked/i.test(queueOf(m));
  /** Whether a game is in the queue chosen: one queue, "ranked" for all of them, or "all". */
  const inQueue = (m, q) => q === "all" || (q === "ranked" ? isRanked(m) : queueOf(m) === q);
  const ROLES = { TOP: "Top", JUNGLE: "Jungle", MIDDLE: "Mid", BOTTOM: "Bot", UTILITY: "Support" };
  const name = (id) => (id || "").split("#")[0];

  /** Wins, losses and the rest of a set of games. */
  function rec(games) {
    let w = 0, l = 0, k = 0, d = 0, a = 0, cs = 0, mins = 0;
    for (const m of games) {
      w += m.r === "win"; l += m.r === "loss";
      k += m.k || 0; d += m.d || 0; a += m.a || 0;
      if (m.f && m.f.cs && m.dur) { cs += m.f.cs; mins += m.dur / 60; }
    }
    const n = w + l;
    return { n, w, l, wr: n ? w / n : null, kda: (k + a) / Math.max(1, d), csm: mins ? cs / mins : null, games: games.length };
  }

  /** A win rate, coloured only when it is clearly above or below even and based on enough games. */
  function wrText(r, min = 5) {
    if (r.wr === null) return h("span", { class: "dim" }, "—");
    const cls = r.n < min ? "dim" : r.wr >= 0.53 ? "up" : r.wr <= 0.47 ? "down" : "";
    return h("span", { class: "num " + cls }, pct(r.wr));
  }

  /** A bar for a win rate, with a mark at 50%. */
  function wrBar(r) {
    return h("span", { class: "ins-bar", "aria-hidden": "true" },
      h("i", { style: `width:${r.wr === null ? 0 : Math.round(r.wr * 100)}%` }), h("b"));
  }

  function card(title, sub, ...body) {
    return h("section", { class: "card ins-card" },
      h("h3", {}, title, sub ? h("span", { class: "r dim" }, sub) : null), ...body);
  }

  /** A line chart: points [{x, y}], with optional reference line. */
  function lineChart(points, opts = {}) {
    const W = 320, H = opts.height || 96;
    if (points.length < 2) return h("div", { class: "dim ins-empty" }, "Not enough games yet.");
    const xs = points.map((p) => p.x), ys = points.map((p) => p.y);
    let lo = Math.min(...ys, opts.ref ?? Infinity), hi = Math.max(...ys, opts.ref ?? -Infinity);
    if (opts.lo !== undefined) lo = Math.min(lo, opts.lo);
    if (opts.hi !== undefined) hi = Math.max(hi, opts.hi);
    const pad = (hi - lo) * 0.1 || 1;
    lo -= pad; hi += pad;
    const X = (x) => ((x - xs[0]) / Math.max(1e-9, xs[xs.length - 1] - xs[0])) * W;
    const Y = (y) => H - ((y - lo) / (hi - lo)) * H;
    const line = points.map((p) => `${X(p.x).toFixed(1)},${Y(p.y).toFixed(1)}`).join(" ");
    const ref = opts.ref !== undefined ? `<line x1="0" x2="${W}" y1="${Y(opts.ref)}" y2="${Y(opts.ref)}" class="ref" vector-effect="non-scaling-stroke"/>` : "";
    const bands = (opts.bands || []).map((b) => `<line x1="0" x2="${W}" y1="${Y(b)}" y2="${Y(b)}" class="band" vector-effect="non-scaling-stroke"/>`).join("");
    return svgEl(`<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" class="ins-chart" role="img" aria-label="${opts.label || ""}">${bands}${ref}<polyline points="${line}" vector-effect="non-scaling-stroke"/></svg>`);
  }

  /** Rolling mean of `value(m)` over `win` games (skipping games without a value). */
  function rolling(games, value, win) {
    const out = [], buf = [];
    for (const m of games) {
      const v = value(m);
      if (v === null || v === undefined || Number.isNaN(v)) continue;
      buf.push(v);
      if (buf.length > win) buf.shift();
      if (buf.length === win) out.push({ x: m.started_at, y: mean(buf), m });
    }
    return out;
  }

  // ------------------------------------------------------------ rank
  const TIERS = ["IRON", "BRONZE", "SILVER", "GOLD", "PLATINUM", "EMERALD", "DIAMOND"];
  const APEX = ["MASTER", "GRANDMASTER", "CHALLENGER"];
  const DIVS = { IV: 0, III: 100, II: 200, I: 300 };
  /** One number for a rank: 400 per tier, 100 per division, plus LP; Master and above share one ladder. */
  function ladder(rank) {
    if (!rank) return null;
    const [tier, div, lp] = rank;
    const t = (tier || "").toUpperCase();
    const i = TIERS.indexOf(t);
    if (i >= 0) return i * 400 + (DIVS[div] ?? 0) + (lp || 0);
    if (APEX.includes(t)) return TIERS.length * 400 + (lp || 0);
    return null;
  }
  function rankName(v) {
    if (v >= TIERS.length * 400) return `Master+ ${Math.round(v - TIERS.length * 400)} LP`;
    const t = Math.floor(v / 400), rest = v - t * 400, d = Math.floor(rest / 100);
    const tier = TIERS[Math.max(0, t)];
    return `${tier[0]}${tier.slice(1).toLowerCase()} ${["IV", "III", "II", "I"][d]} · ${Math.round(rest - d * 100)} LP`;
  }

  /** LP over the ranked games whose change was recorded: rank now, net LP
   *  lately, average win and loss, and net LP by champion. */
  function lpCard(games) {
    const tracked = games.filter((m) => m.f && m.f.lp !== undefined && m.f.lp !== null);
    if (!tracked.length) return null;
    const byQueue = new Map();
    for (const m of tracked) byQueue.set(m.q, [...(byQueue.get(m.q) || []), m]);
    const [queue, list] = [...byQueue].sort((a, b) => b[1].length - a[1].length)[0];
    list.sort((a, b) => a.started_at - b.started_at);
    const net = (xs) => xs.reduce((n, m) => n + m.f.lp, 0);
    const signedLp = (n) => (n > 0 ? "+" : n < 0 ? "−" : "±") + Math.abs(n) + " LP";
    const wins = list.filter((m) => m.f.lp > 0), losses = list.filter((m) => m.f.lp < 0);
    const avg = (xs) => (xs.length ? Math.round(net(xs) / xs.length) : null);
    const last = list.slice(-10);
    const tile = (value, label, cls) => h("div", { class: "tile" }, h("b", { class: "num " + (cls || "") }, value), h("span", {}, label));
    const now = list[list.length - 1].f.lpv;
    // The rank after each game, as a line.
    const vals = list.map((m) => m.f.lpv).filter((v) => v !== null && v !== undefined);
    let chart = null;
    if (vals.length >= 2) {
      const W = 400, H = 70, lo = Math.min(...vals), hi = Math.max(...vals), pad = Math.max(20, (hi - lo) * 0.15);
      const X = (i) => (i / (vals.length - 1)) * W, Y = (v) => H - ((v - (lo - pad)) / ((hi + pad) - (lo - pad))) * H;
      chart = h("div", { class: "lp-chart", title: `${rankName(vals[0])} → ${rankName(vals[vals.length - 1])}` });
      chart.innerHTML = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none"><polyline points="${vals.map((v, i) => `${X(i).toFixed(1)},${Y(v).toFixed(1)}`).join(" ")}" fill="none" style="stroke:var(--accent-text, currentColor)" stroke-width="2" vector-effect="non-scaling-stroke"/></svg>`;
    }
    const champs = new Map();
    for (const m of list) { const e = champs.get(m.c) || { n: 0, lp: 0 }; e.n++; e.lp += m.f.lp; champs.set(m.c, e); }
    const top = [...champs].sort((a, b) => b[1].n - a[1].n).slice(0, 5);
    return card("LP", `${queue} · ${list.length} game${list.length === 1 ? "" : "s"} tracked`,
      h("div", { class: "ins-tiles" },
        now !== null && now !== undefined ? tile(rankName(now).split(" · ")[0], "Now" + (rankName(now).split(" · ")[1] ? " · " + rankName(now).split(" · ")[1] : "")) : null,
        tile(signedLp(net(last)), `Last ${last.length} games`, net(last) >= 0 ? "up" : "down"),
        avg(wins) !== null ? tile(signedLp(avg(wins)), "Average win", "up") : null,
        avg(losses) !== null ? tile(signedLp(avg(losses)), "Average loss", "down") : null),
      chart,
      top.length ? h("div", { class: "lp-champs" }, ...top.map(([c, e]) => h("div", {}, h("span", {}, c), h("span", { class: "dim num" }, `${e.n} game${e.n === 1 ? "" : "s"}`),
        h("b", { class: "num " + (e.lp >= 0 ? "up" : "down") }, signedLp(e.lp))))) : null);
  }

  // ------------------------------------------------------------ sections
  function overview(games) {
    const r = rec(games);
    const lane = mean(games.map((m) => m.f && m.f.l10).filter((v) => v !== null && v !== undefined));
    const len = mean(games.filter((m) => m.dur).map((m) => m.dur / 60));
    const scored = games.filter((m) => m.f && typeof m.f.sc === "number");
    const mvp = scored.filter((m) => m.f.sb === "MVP").length, ace = scored.filter((m) => m.f.sb === "ACE").length;
    const tile = (value, label) => h("div", { class: "tile" }, h("b", { class: "num" }, value), h("span", {}, label));
    return h("div", { class: "ins-tiles" },
      tile(r.games.toLocaleString(), "Games"),
      h("div", { class: "tile" }, h("b", {}, wrText(r)), h("span", { class: "num" }, `${r.w}W ${r.l}L` + (r.n < r.games ? ` · ${r.n} of ${r.games} results known` : ""))),
      tile(r.kda.toFixed(2), "KDA"),
      tile(r.csm === null ? "—" : r.csm.toFixed(1), "CS / min"),
      // Our score, when games have one; else the average game length.
      scored.length ? h("div", { class: "tile", title: "Riftclips score: 0 to 10 against the rest of the lobby, weighed for your role" },
        h("b", { class: "num" }, mean(scored.map((m) => m.f.sc)).toFixed(1)),
        h("span", {}, "Average score"),
        mvp || ace ? h("small", { class: "ins-tile-sub num" }, [mvp ? mvp + " MVP" : "", ace ? ace + " ACE" : ""].filter(Boolean).join(" · ")) : null)
        : tile(len === null ? "—" : `${Math.round(len)} min`, "Average game"),
      h("div", { class: "tile" }, h("b", { class: "num " + (lane === null ? "" : lane > 0 ? "up" : lane < 0 ? "down" : "") }, lane === null ? "—" : signed(lane)), h("span", {}, "Lane gold at 10")));
  }

  /** Short sentences about what stands out, each backed by enough games. */
  function findings(games, all, sessions) {
    const out = [];
    const base = rec(games);
    if (base.n < 15) return out;
    const say = (text, tone, sec) => out.push({ text, tone, sec });
    // Ganks while laning, from the games with a timeline.
    const tlGames = games.filter((m) => m.f && m.f.dk);
    if (tlGames.length >= 8) {
      const t = [0, 0, 0, 0, 0, 0];
      for (const m of tlGames) m.f.dk.forEach((n, i) => { t[i] += n; });
      const laning = t[0] + t[1] + t[2];
      const share = laning ? (t[0] + t[1]) / laning : 0;
      if (laning >= 10 && share >= 0.4) {
        const g = tlGames.flatMap((m) => m.f.dg || []);
        const zone = ["top", "mid", "bot", "river", "jungle"].map((z) => [z, g.filter(([, zz]) => zz === z).length]).sort((a, b) => b[1] - a[1])[0];
        const mins = g.map(([mn]) => mn).sort((a, b) => a - b);
        const mid = mins.length ? mins[Math.floor(mins.length / 2)] : null;
        say(`${Math.round(share * 100)}% of your deaths while laning are ganks or roams${zone && zone[1] ? `, most often ${zone[0]}` : ""}${mid !== null ? `, typically around minute ${mid}` : ""}.`, "down", "laning");
      }
      const ov = tlGames.reduce((n, m) => n + (m.f.ov || 0), 0) / tlGames.length;
      if (ov >= 0.5) say(`You died within 20 seconds of a kill ${ov.toFixed(1)} times per game across ${tlGames.length} games with timelines.`, "down", "laning");
    }
    // Tilt: after two losses in a row.
    const after = { loss2: [], other: [] };
    for (const s of sessions) for (let i = 2; i < s.length; i++) (s[i - 1].r === "loss" && s[i - 2].r === "loss" ? after.loss2 : after.other).push(s[i]);
    const t2 = rec(after.loss2), to = rec(after.other);
    if (t2.n >= 8 && to.n >= 8 && to.wr - t2.wr >= 0.08) say(`After two losses in a row you win ${pct(t2.wr)} (${t2.n} games), compared with ${pct(to.wr)} in ${to.n} other games from the third game of a session onward.`, "down", "habits");
    // Session length.
    const late = rec(sessions.flatMap((s) => s.slice(3))), early = rec(sessions.flatMap((s) => s.slice(0, 3)));
    if (late.n >= 10 && early.n >= 10 && Math.abs(early.wr - late.wr) >= 0.08)
      say(`From the 4th game of a session on you win ${pct(late.wr)}, against ${pct(early.wr)} in the first three.`, late.wr < early.wr ? "down" : "up", "habits");
    // Lane lead converts.
    const ahead = rec(games.filter((m) => m.f && m.f.l10 >= 300)), behind = rec(games.filter((m) => m.f && m.f.l10 <= -300));
    if (ahead.n >= 8 && behind.n >= 8) say(`Ahead in lane at 10 minutes (300+ gold) you win ${pct(ahead.wr)}; behind, ${pct(behind.wr)}.`, "", "laning");
    // Time of day.
    const parts = dayParts(games).filter((p) => p.r.n >= 12);
    if (parts.length >= 2) {
      parts.sort((a, b) => b.r.wr - a.r.wr);
      const best = parts[0], worst = parts[parts.length - 1];
      if (best.r.wr - worst.r.wr >= 0.1) say(`You win ${pct(best.r.wr)} in the ${best.label.toLowerCase()} and ${pct(worst.r.wr)} at ${worst.label === "Night" ? "night" : "in the " + worst.label.toLowerCase()}.`, "", "habits");
    }
    // Duo.
    const mates = teammates(games).filter((t) => t.r.n >= 6);
    if (mates.length) {
      const best = mates.reduce((a, b) => (b.r.wr > a.r.wr ? b : a));
      if (best.r.wr - base.wr >= 0.08) say(`With ${name(best.id)} you win ${pct(best.r.wr)} over ${best.r.n} games (${pct(base.wr)} overall).`, "up", "matchups");
    }
    // Hardest lane opponent.
    const opps = opponents(games).filter((o) => o.r.n >= 5);
    if (opps.length) {
      const worst = opps.reduce((a, b) => (b.r.wr < a.r.wr ? b : a));
      if (worst.r.wr <= 0.4) say(`${worst.champ} is your hardest lane opponent: ${pct(worst.r.wr)} over ${worst.r.n} games${worst.lane !== null ? `, ${signed(worst.lane)} gold at 10` : ""}.`, "down", "matchups");
    }
    // Rank change.
    const ranks = all.filter((m) => m.f && ladder(m.f.rk) !== null).sort((a, b) => a.started_at - b.started_at);
    if (ranks.length >= 5) {
      const d = ladder(ranks[ranks.length - 1].f.rk) - ladder(ranks[0].f.rk);
      if (Math.abs(d) >= 50) say(`Your rank moved ${signed(d)} LP over this period, to ${rankName(ladder(ranks[ranks.length - 1].f.rk))}.`, d > 0 ? "up" : "down", "");
    }
    return out;
  }

  function opponents(games) {
    const by = new Map();
    for (const m of games) {
      if (!m.f || !m.f.opp) continue;
      const e = by.get(m.f.opp) || [];
      e.push(m); by.set(m.f.opp, e);
    }
    return [...by].map(([champ, gs]) => ({ champ, r: rec(gs), lane: mean(gs.map((m) => m.f.l10).filter((v) => v !== null && v !== undefined)) }));
  }

  function teammates(games) {
    const by = new Map();
    for (const m of games) for (const [id, champ] of (m.f && m.f.al) || []) {
      if (!id) continue;
      const e = by.get(id) || { id, games: [], champs: new Map(), last: 0 };
      e.games.push(m); e.champs.set(champ, (e.champs.get(champ) || 0) + 1); e.last = Math.max(e.last, m.started_at);
      by.set(id, e);
    }
    return [...by.values()].filter((e) => e.games.length >= 2).map((e) => ({ ...e, r: rec(e.games) }));
  }

  function sessionsOf(games) {
    const asc = [...games].sort((a, b) => a.started_at - b.started_at);
    const out = [];
    let cur = [], end = -Infinity;
    for (const m of asc) {
      if (m.started_at - end > 45 * 60) { if (cur.length) out.push(cur); cur = []; }
      cur.push(m);
      end = m.started_at + (m.dur || 1800);
    }
    if (cur.length) out.push(cur);
    return out;
  }

  function dayParts(games) {
    const parts = [["Morning", 6, 12], ["Afternoon", 12, 18], ["Evening", 18, 24], ["Night", 0, 6]];
    return parts.map(([label, from, to]) => ({ label, r: rec(games.filter((m) => { const hr = new Date(m.started_at * 1000).getHours(); return hr >= from && hr < to; })) }));
  }

  /** Rows of label · games · win rate bar · win rate. */
  function wrRows(rows, opts = {}) {
    return h("div", { class: "ins-rows" }, ...rows.map((x) => h(x.onclick ? "button" : "div", { class: "ins-row", type: x.onclick ? "button" : null, onclick: x.onclick },
      x.icon || null,
      h("span", { class: "lbl" }, x.label, x.sub ? h("small", { class: "dim" }, x.sub) : null),
      h("span", { class: "n num dim" }, opts.nLabel ? opts.nLabel(x) : x.r.n.toLocaleString()),
      wrBar(x.r),
      h("span", { class: "wr" }, wrText(x.r, opts.min || 5)),
      x.extra || null)));
  }

  /** Form: the rolling win rate, the last results one by one, and by month. */
  function formCard(games) {
    const asc = [...games].sort((a, b) => a.started_at - b.started_at);
    const win = asc.length >= 120 ? 20 : asc.length >= 40 ? 10 : 5;
    const form = rolling(asc, (m) => (m.r === "win" ? 1 : m.r === "loss" ? 0 : null), win);
    const first = asc[0], last = asc[asc.length - 1];
    const recent = asc.slice(-20);
    const months = new Map();
    for (const m of asc) {
      const d = new Date(m.started_at * 1000), key = `${d.getFullYear()}-${String(d.getMonth()).padStart(2, "0")}`;
      const e = months.get(key) || { label: d.toLocaleDateString([], { month: "short", year: "numeric" }), games: [] };
      e.games.push(m); months.set(key, e);
    }
    const monthRows = [...months.values()].reverse().slice(0, 6).map((e) => ({ label: e.label, r: rec(e.games) }));
    const rr = rec(recent);
    return card("Form", `${win}-game average`,
      form.length >= 2 ? h("div", { class: "ins-metric" },
        h("div", { class: "ins-mhead" }, h("span", {}, "Win rate"), h("b", { class: "num" }, pct(form[form.length - 1].y))),
        lineChart(form, { ref: 0.5, lo: 0.3, hi: 0.7, label: "Win rate over time" }),
        h("div", { class: "ins-axis num" }, h("span", {}, fmtDate(first.started_at)), h("span", {}, fmtDate(last.started_at)))) : h("div", { class: "dim ins-empty" }, "Play a few more games to see your form."),
      h("h4", {}, `Last ${recent.length}`, h("span", { class: "num ins-h4r" }, `${rr.w}W ${rr.l}L`)),
      h("div", { class: "ins-results", role: "img", "aria-label": recent.map((m) => (m.r === "win" ? "win" : m.r === "loss" ? "loss" : "no result")).join(", ") },
        ...recent.map((m) => h("i", { class: m.r === "win" ? "w" : m.r === "loss" ? "l" : "", title: `${m.c || "?"} · ${m.r || "no result"} · ${fmtDate(m.started_at)}` }))),
      monthRows.length > 1 ? h("div", {}, h("h4", {}, "By month"), wrRows(monthRows)) : null);
  }

  /** How the numbers that make a game have moved: rolling averages. */
  function trends(games) {
    const asc = [...games].sort((a, b) => a.started_at - b.started_at);
    const win = asc.length >= 120 ? 20 : asc.length >= 40 ? 10 : 5;
    const metric = (label, value, fmt, signedVals) => {
      const pts = rolling(asc, value, win);
      if (pts.length < 2) return null;
      const first = pts[0].y, last = pts[pts.length - 1].y, delta = last - first;
      return h("div", { class: "ins-metric" },
        h("div", { class: "ins-mhead" }, h("span", {}, label), h("b", { class: "num" }, fmt(last)),
          h("span", { class: "num " + (Math.abs(delta) < 1e-9 ? "dim" : delta > 0 ? "up" : "down"), title: "Change over this period" }, (delta >= 0 ? "+" : "−") + fmt(Math.abs(delta)).replace(/^[+−±]/, ""))),
        lineChart(pts, { height: 56, ref: signedVals ? 0 : undefined, label }));
    };
    const ms = [
      metric("Score", (m) => (m.f && typeof m.f.sc === "number" ? m.f.sc : null), (v) => v.toFixed(1)),
      metric("KDA", (m) => (m.k + m.a) / Math.max(1, m.d), (v) => v.toFixed(2)),
      metric("CS / min", (m) => (m.f && m.f.cs && m.dur ? m.f.cs / (m.dur / 60) : null), (v) => v.toFixed(1)),
      metric("Damage share", (m) => (m.f?.pf?.tdm ? m.f.pf.dm / m.f.pf.tdm : null), (v) => pct(v)),
      metric("Damage per 1k gold", (m) => (m.f?.pf?.gd ? (1000 * m.f.pf.dm) / m.f.pf.gd : null), (v) => Math.round(v).toLocaleString()),
      metric("Lane gold at 10", (m) => (m.f ? m.f.l10 : null), (v) => signed(v), true),
      metric("Team gold at 15", (m) => (m.f ? m.f.g15 : null), (v) => signed(v), true),
    ].filter(Boolean);
    if (!ms.length) return null;
    return card("Trends", `${win}-game average`, h("div", { class: "ins-metrics" }, ...ms));
  }

  const fmtDate = (t) => new Date(t * 1000).toLocaleDateString([], { month: "short", day: "numeric", year: "2-digit" });

  /** Rank over time per account: the rank at the start of each game, plus
   *  (in the desktop app) every change kept while the League client was open
   *  (`snaps`: [{ at, account, queue, tier, division, lp }]). */
  /** A ranked queue's name ("RANKED_FLEX_SR" -> "Flex"; newer queues such as
   *  Ranked 5s by their own name). */
  const RANKED_NAMES = { RANKED_SOLO_5x5: "Solo/Duo", RANKED_FLEX_SR: "Flex" };
  const rankedName = (q) => RANKED_NAMES[q] || (/5S|5V5|5X5|TEAM|PREMADE/i.test(q) ? "Ranked 5s"
    : q.replace(/^RANKED_/, "").replace(/_/g, " ").toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase()));
  function rankCard(all, snaps = [], queue = "RANKED_SOLO_5x5", refresh = null) {
    const queues = ["RANKED_SOLO_5x5", ...[...new Set(snaps.map((r) => r.queue))].filter((q) => q !== "RANKED_SOLO_5x5")
      .sort((a, b) => (a === "RANKED_FLEX_SR" ? -1 : b === "RANKED_FLEX_SR" ? 1 : a.localeCompare(b)))];
    if (!queues.includes(queue)) queue = "RANKED_SOLO_5x5";
    const byAcct = new Map();
    const add = (acct, x, v) => { const e = byAcct.get(acct || "") || []; e.push({ x, y: v }); byAcct.set(acct || "", e); };
    if (queue === "RANKED_SOLO_5x5") for (const m of all) {
      const v = m.f ? ladder(m.f.rk) : null;
      if (v !== null) add(m.acct, m.started_at, v);
    }
    for (const r of snaps) {
      const v = r.queue === queue ? ladder([r.tier, r.division, r.lp]) : null;
      if (v !== null) add(r.account, r.at, v);
    }
    // One reading is enough to show the rank; a line needs two.
    const accts = [...byAcct].filter(([, pts]) => pts.length >= 1).sort((a, b) => b[1].length - a[1].length);
    // The desktop app can read the rank again from the League client now.
    const again = refresh ? h("button", { class: "ghost ins-refresh", type: "button", title: "Read your rank from the League client now", onclick: (e) => refresh(e.currentTarget) }, "Refresh") : null;
    const seg = queues.length > 1 ? segmented(queues.map((q) => [q, rankedName(q)]), queue, (v) => {
      setPref("rankQueue", v);
      const next = rankCard(all, snaps, v, refresh);
      self.replaceWith(next);
    }) : null;
    const switcher = seg || again ? h("div", { class: "ins-rank-tools" }, seg, again) : null;
    const sub = snaps.length ? rankedName(queue) + ", each time it changed" : "Solo/Duo, at the start of each game";
    let self;
    if (!accts.length) {
      self = card("Rank", sub, switcher, h("div", { class: "dim ins-empty" }, snaps.length || queue !== "RANKED_SOLO_5x5"
        ? "No rank kept for this selection yet. Riftclip keeps your rank while the League client is open."
        : "Ranks are recorded from the League client at the start of each game; none yet for this selection."));
      return self;
    }
    self = card("Rank", sub, switcher, ...accts.map(([acct, pts]) => {
      pts.sort((a, b) => a.x - b.x);
      const first = pts[0].y, last = pts[pts.length - 1].y, peak = Math.max(...pts.map((p) => p.y));
      const lo = Math.floor(Math.min(...pts.map((p) => p.y)) / 400) * 400, hi = Math.ceil((peak + 1) / 400) * 400;
      const bands = []; for (let b = lo; b <= hi; b += 400) bands.push(b);
      return h("div", { class: "ins-rank" },
        accts.length > 1 ? h("h4", {}, name(acct) || "Unknown account") : null,
        h("div", { class: "ins-mhead" }, h("b", {}, rankName(last)), pts.length > 1 ? h("span", { class: "num " + (last > first ? "up" : last < first ? "down" : "dim") }, `${signed(last - first)} LP`) : null, pts.length > 1 ? h("span", { class: "dim" }, `peak ${rankName(peak)}`) : null),
        pts.length > 1 ? lineChart(pts, { bands, lo, hi, height: 110, label: "Rank over time" }) : h("div", { class: "dim ins-empty" }, `Read ${fmtDate(pts[0].x)}. The line starts once the rank changes.`),
        pts.length > 1 ? h("div", { class: "ins-axis num" }, h("span", {}, fmtDate(pts[0].x)), h("span", {}, fmtDate(pts[pts.length - 1].x))) : null);
    }));
    return self;
  }

  /** Rank over time and the LP of the games whose change was recorded, in one card. */
  function rankLpCard(games, all) {
    const lp = lpCard(games), rank = rankCard(all);
    const kids = (c) => (c ? [...c.children].slice(1) : []);
    const lpBits = kids(lp).filter((el) => !el.classList.contains("lp-chart"));
    const rankBits = kids(rank);
    const sub = [rank && rank.querySelector("h3 .r") ? rank.querySelector("h3 .r").textContent : "", lp && lp.querySelector("h3 .r") ? lp.querySelector("h3 .r").textContent : ""].filter(Boolean)[0] || null;
    return card("Rank & LP", sub, ...lpBits.slice(0, 1), ...rankBits, ...lpBits.slice(1).map((el) => { el.classList.add("ins-lp-champs"); return el; }));
  }

  function matchupCard(games, opts) {
    const icon = (c) => (opts.champIcon ? opts.champIcon(c, "ins-ic") : null);
    const opps = opponents(games).filter((o) => o.r.n >= 2);
    const sort = pref("oppSort", "games");
    const sorted = [...opps].sort(sort === "hard" ? (a, b) => (a.r.n >= 3) - (b.r.n >= 3) || a.r.wr - b.r.wr : sort === "easy" ? (a, b) => (b.r.n >= 3) - (a.r.n >= 3) || b.r.wr - a.r.wr : (a, b) => b.r.n - a.r.n);
    const body = h("div");
    let showAll = false;
    const draw = () => {
      const rows = (showAll ? sorted : sorted.slice(0, 10)).map((o) => ({
        icon: icon(o.champ), label: o.champ, r: o.r,
        sub: o.lane === null ? null : `${signed(o.lane)} gold at 10`,
      }));
      body.replaceChildren(...[rows.length ? wrRows(rows, { min: 3 }) : h("div", { class: "dim ins-empty" }, "Lane opponents show up for Summoner's Rift games played with Riftclips running (positions come from the game)."),
        sorted.length > 10 ? h("button", { class: "ghost ins-more", type: "button", onclick: () => { showAll = !showAll; draw(); } }, showAll ? "Show fewer" : `Show all ${sorted.length}`) : null].filter(Boolean));
    };
    draw();
    const seg = segmented([["games", "Most played"], ["hard", "Hardest"], ["easy", "Easiest"]], sort, (v) => { setPref("oppSort", v); opts.redraw(); });
    // Champions with you and against you, anywhere on the map.
    const side = (key) => {
      const by = new Map();
      for (const m of games) for (const [, c] of (m.f && m.f[key]) || []) { if (!c) continue; const e = by.get(c) || []; e.push(m); by.set(c, e); }
      return [...by].map(([c, gs]) => ({ c, r: rec(gs) })).filter((x) => x.r.n >= 5);
    };
    const allies = side("al").sort((a, b) => b.r.wr - a.r.wr), enemies = side("en").sort((a, b) => a.r.wr - b.r.wr);
    const list = (xs) => wrRows(xs.slice(0, 5).map((x) => ({ icon: icon(x.c), label: x.c, r: x.r })));
    // Roles.
    const roles = Object.entries(ROLES).map(([k, label]) => ({ label, r: rec(games.filter((m) => m.f && m.f.pos === k)) })).filter((x) => x.r.games > 0);
    return card("Matchups", null,
      h("div", { class: "ins-sub" }, h("h4", {}, "Lane opponents"), seg), body,
      roles.length > 1 ? h("div", {}, h("h4", {}, "Roles"), wrRows(roles)) : null,
      allies.length >= 3 ? h("div", { class: "ins-two" },
        h("div", {}, h("h4", {}, "Best to have on your team"), list(allies)),
        h("div", {}, h("h4", {}, "Hardest to face"), list(enemies))) : null);
  }

  /** How much of the fight I carried and what I made of my gold, from each
   *  game's end-of-game numbers: averages, wins against losses, and how the
   *  share of damage turns into wins. */
  function performanceCard(games, opts) {
    const withPf = games.filter((m) => m.f && m.f.pf && m.f.pf.tdm > 0);
    if (withPf.length < 3) return null;
    const mins = (m) => Math.max(1, (m.dur || 0) / 60);
    const STATS = [
      ["Damage share", (m) => m.f.pf.dm / m.f.pf.tdm, pct, "Your part of your team's damage to champions"],
      ["Kill participation", (m) => (m.f.pf.tkl ? (m.k + m.a) / m.f.pf.tkl : null), pct, "Kills you took part in, of your team's"],
      ["Damage / min", (m) => m.f.pf.dm / mins(m), (v) => Math.round(v).toLocaleString(), "Damage to champions a minute"],
      ["Damage per 1k gold", (m) => (m.f.pf.gd ? (1000 * m.f.pf.dm) / m.f.pf.gd : null), (v) => Math.round(v).toLocaleString(), "What your gold turned into"],
      ["Damage taken share", (m) => (m.f.pf.ttk ? m.f.pf.tk / m.f.pf.ttk : null), pct, "Your part of what your team took (and blocked)"],
      ["Vision / min", (m) => m.f.pf.vs / mins(m), (v) => v.toFixed(2), "Vision score a minute"],
    ];
    const avg = (gs, f) => mean(gs.map(f).filter((v) => v !== null && Number.isFinite(v)));
    const wins = withPf.filter((m) => m.r === "win"), losses = withPf.filter((m) => m.r === "loss");
    const tiles = h("div", { class: "ins-tiles pf-tiles" }, ...STATS.map(([label, f, fmt, tip]) => {
      const all = avg(withPf, f), w = avg(wins, f), l = avg(losses, f);
      return h("div", { class: "tile", title: tip },
        h("b", { class: "num" }, all === null ? "—" : fmt(all)), h("span", {}, label),
        wins.length >= 2 && losses.length >= 2 && w !== null && l !== null
          ? h("small", { class: "pf-wl num" }, h("span", { class: "up" }, "W " + fmt(w)), h("span", { class: "down" }, "L " + fmt(l))) : null);
    }));
    // Win rate by damage share.
    const share = (m) => m.f.pf.dm / m.f.pf.tdm;
    const shareRows = [["30% or more", 0.3, 2], ["25–30%", 0.25, 0.3], ["20–25%", 0.2, 0.25], ["Under 20%", 0, 0.2]]
      .map(([label, lo, hi]) => ({ label, r: rec(withPf.filter((m) => share(m) >= lo && share(m) < hi)) })).filter((x) => x.r.games);
    // Against the lane opponent.
    const vs = withPf.filter((m) => m.f.pf.odm > 0);
    const laneRows = vs.length >= 3 ? [
      { label: "Ahead", sub: "in damage", r: rec(vs.filter((m) => m.f.pf.dm > m.f.pf.odm)) },
      { label: "Behind", sub: "in damage", r: rec(vs.filter((m) => m.f.pf.dm <= m.f.pf.odm)) },
    ] : null;
    // By champion (when not already looking at one).
    const byChamp = new Map();
    for (const m of withPf) { const e = byChamp.get(m.c) || []; e.push(m); byChamp.set(m.c, e); }
    const champs = [...byChamp].filter(([, gs]) => gs.length >= 2).sort((a, b) => b[1].length - a[1].length).slice(0, 8);
    const peak = Math.max(0.01, ...champs.map(([, gs]) => avg(gs, share)));
    const champRows = champs.length >= 2 ? h("div", { class: "pf-champs" },
      h("div", { class: "pf-ch pf-chh dim" }, h("span", {}), h("span", {}, "Damage share"), h("span", {}, "Dmg / min"), h("span", {}, "/ 1k gold"), h("span", {}, "KP")),
      ...champs.map(([c, gs]) => {
        const sh = avg(gs, share);
        return h("div", { class: "pf-ch" },
          h("span", { class: "pf-who" }, opts.champIcon ? opts.champIcon(c, "ins-ic") : null, h("span", {}, c, h("small", { class: "dim" }, plural(gs.length, "game")))),
          h("span", { class: "pf-share" }, h("span", { class: "ins-bar pf-bar" }, h("i", { style: `width:${Math.round((100 * sh) / peak)}%` })), h("b", { class: "num" }, pct(sh))),
          h("span", { class: "num" }, Math.round(avg(gs, STATS[2][1])).toLocaleString()),
          h("span", { class: "num" }, Math.round(avg(gs, STATS[3][1]) || 0).toLocaleString()),
          h("span", { class: "num" }, pct(avg(gs, STATS[1][1]))));
      })) : null;
    return card("Damage & efficiency", `${plural(withPf.length, "game")} with end-of-game numbers`,
      tiles,
      h("div", { class: "ins-two" },
        shareRows.length ? h("div", {}, h("h4", {}, "Win rate by damage share"), wrRows(shareRows, { min: 3 })) : null,
        laneRows ? h("div", {}, h("h4", {}, "Damage against your lane opponent"), wrRows(laneRows, { min: 3 })) : null),
      champRows ? h("div", {}, h("h4", {}, "By champion"), champRows) : null);
  }

  /** What usually becomes of my leads and deficits on my lane opponent,
   *  and how each way turns out (from the timelines read). */
  const LEAD_ROWS = [
    ["pressed", "Pressed the lead", "built a lead and grew it"],
    ["held", "Held some of the lead", "built a lead, kept part of it"],
    ["gave_back", "Gave the lead back", "was well ahead, lost it"],
    ["came_back", "Came back", "was well behind, caught up"],
    ["stayed_behind", "Stayed behind", "fell behind, stayed there"],
    ["even", "Even lane", "no big lead either way"],
  ];
  function leadsCard(games) {
    const known = games.filter((m) => m.f && m.f.lv);
    if (known.length < 5) return null;
    const rows = LEAD_ROWS.map(([k, label, sub]) => {
      const gs = known.filter((m) => m.f.lv === k);
      return { label, sub: `${sub} · ${Math.round((100 * gs.length) / known.length)}% of games`, r: rec(gs) };
    }).filter((x) => x.r.games);
    const ahead = known.filter((m) => ["pressed", "held", "gave_back"].includes(m.f.lv));
    const thrown = ahead.filter((m) => m.f.lv === "gave_back").length;
    const used = (gs) => mean(gs.map((m) => m.f.lu).filter((v) => typeof v === "number"));
    const uw = used(known.filter((m) => m.r === "win")), ul = used(known.filter((m) => m.r === "loss"));
    return card("What you do with a lead", `${plural(known.length, "game")} with a timeline`,
      ahead.length >= 3 ? h("p", { class: "ins-lead-sum" },
        `When you get well ahead of your lane opponent, you give the lead back in `, h("b", { class: thrown / ahead.length >= 0.3 ? "down" : "" }, pct(thrown / ahead.length)), ` of games (${thrown} of ${ahead.length}).`,
        uw !== null && ul !== null ? ` Damage for your gold: ${uw.toFixed(2)}× in wins, ${ul.toFixed(2)}× in losses.` : "") : null,
      wrRows(rows, { min: 3 }));
  }

  function lanePhaseCard(games) {
    const bucket = (key, lo, hi) => rec(games.filter((m) => m.f && m.f[key] !== null && m.f[key] !== undefined && m.f[key] >= lo && m.f[key] < hi));
    const rows = (key, step) => [
      { label: `Ahead ${step}+`, r: bucket(key, step, Infinity) },
      { label: "About even", r: bucket(key, -step, step) },
      { label: `Behind ${step}+`, r: bucket(key, -Infinity, -step) },
    ];
    const lane = rows("l10", 300), team = rows("g15", 1500);
    if (lane.every((x) => !x.r.n) && team.every((x) => !x.r.n)) return null;
    return card("Leads into wins", "how gold leads turn into results",
      h("div", { class: "ins-two" },
        h("div", {}, h("h4", {}, "Your lane at 10 min"), wrRows(lane)),
        h("div", {}, h("h4", {}, "Your team at 15 min"), wrRows(team))));
  }

  function teammatesCard(games, opts = {}) {
    const mates = teammates(games).sort((a, b) => b.r.games - a.r.games);
    const foes = (() => {
      const by = new Map();
      for (const m of games) for (const [id] of (m.f && m.f.en) || []) { if (!id) continue; const e = by.get(id) || []; e.push(m); by.set(id, e); }
      return [...by].filter(([, gs]) => gs.length >= 2).map(([id, gs]) => ({ id, r: rec(gs) })).sort((a, b) => b.r.games - a.r.games);
    })();
    const label = (id) => (opts.player ? opts.player(id) : name(id));
    const rows = mates.slice(0, 12).map((t) => ({
      label: label(t.id), sub: [...t.champs].sort((a, b) => b[1] - a[1]).slice(0, 2).map(([c]) => c).join(", "), r: t.r,
    }));
    return card("Teammates", "played with at least twice",
      rows.length ? wrRows(rows, { min: 4 }) : h("div", { class: "dim ins-empty" }, "Nobody shows up on your team more than once in this selection."),
      foes.length ? h("div", {}, h("h4", {}, "Opponents you met again"), wrRows(foes.slice(0, 8).map((f) => ({ label: label(f.id), r: f.r })), { min: 3 })) : null);
  }

  /** Sessions: which game of a session, and what follows a win or losses. */
  function sessionsCard(games) {
    const sessions = sessionsOf(games);
    const nth = [1, 2, 3, 4, 5].map((n) => ({ label: n === 5 ? "5th game and later" : ["1st", "2nd", "3rd", "4th"][n - 1] + " game", r: rec(sessions.flatMap((s) => (n === 5 ? s.slice(4) : s.slice(n - 1, n)))) }));
    const after = { win: [], loss: [], loss2: [] };
    for (const s of sessions) for (let i = 1; i < s.length; i++) {
      if (s[i - 1].r === "win") after.win.push(s[i]);
      if (s[i - 1].r === "loss") after.loss.push(s[i]);
      if (i >= 2 && s[i - 1].r === "loss" && s[i - 2].r === "loss") after.loss2.push(s[i]);
    }
    const nthRows = nth.filter((x) => x.r.games);
    const afterRows = [
      { label: "After a win", r: rec(after.win) }, { label: "After a loss", r: rec(after.loss) }, { label: "After 2 losses in a row", r: rec(after.loss2) },
    ].filter((x) => x.r.games);
    return card("Sessions", `${plural(sessions.length, "session")} · games under 45 min apart`,
      nthRows.length ? h("div", {}, h("h4", {}, "Game of the session"), wrRows(nthRows)) : null,
      afterRows.length ? h("div", {}, h("h4", {}, "After the last game"), wrRows(afterRows))
        : h("p", { class: "dim ins-empty" }, "Play a few games in a row to see how one game leads into the next."));
  }

  /** When you play: time of day, day of the week, and how long games last. */
  function whenCard(games) {
    const days = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((label, i) => ({ label, r: rec(games.filter((m) => (new Date(m.started_at * 1000).getDay() + 6) % 7 === i)) }));
    const lengths = [[0, 20, "Under 20 min"], [20, 25, "20–25 min"], [25, 30, "25–30 min"], [30, 35, "30–35 min"], [35, 999, "35 min or more"]]
      .map(([a, b, label]) => ({ label, r: rec(games.filter((m) => m.dur && m.dur / 60 >= a && m.dur / 60 < b)) })).filter((x) => x.r.games);
    return card("When you play", null,
      h("h4", {}, "Time of day"), wrRows(dayParts(games).filter((x) => x.r.games)),
      h("h4", {}, "Day of the week"), wrRows(days.filter((x) => x.r.games)),
      lengths.length > 1 ? h("div", {}, h("h4", {}, "Game length"), wrRows(lengths)) : null);
  }

  /** "What stands out": each finding a tile, with a link to its section. */
  const SECTIONS = [["overview", "Overview"], ["performance", "Performance"], ["laning", "Laning & deaths"], ["matchups", "Matchups"], ["habits", "Habits"]];
  function findingsCard(notes, goTo) {
    const TONE = { up: "Going well", down: "Worth fixing", "": "Worth knowing" };
    return card("What stands out", null, h("div", { class: "ins-finds" }, ...notes.slice(0, 6).map((n) => h("div", { class: "ins-find tone-" + (n.tone || "flat") },
      h("span", { class: "ins-find-k" }, h("i"), TONE[n.tone || ""]),
      h("p", {}, n.text),
      n.sec && goTo ? h("button", { type: "button", class: "ghost ins-find-go", onclick: () => goTo(n.sec) }, `${SECTIONS.find(([k]) => k === n.sec)[1]} →`) : null))));
  }

  /** Two columns side by side on wide screens (each stacking its cards), one under the other on narrow ones. */
  function cols(left, right) {
    const l = left.filter(Boolean), r = right.filter(Boolean);
    if (!l.length || !r.length) return [...l, ...r];
    return [h("div", { class: "ins-cols" }, h("div", {}, ...l), h("div", {}, ...r))];
  }

  function segmented(options, value, onchange) {
    return h("div", { class: "ins-seg", role: "tablist" }, ...options.map(([v, label]) =>
      h("button", { type: "button", role: "tab", class: v === value ? "on" : "", "aria-selected": String(v === value), onclick: () => onchange(v) }, label)));
  }

  // ------------------------------------------------------------ page
  const PERIODS = [["30", "30 days"], ["90", "90 days"], ["365", "1 year"], ["all", "All time"]];

  /**
   * Draw the analytics into `root`. `opts`: { champIcon(name, cls), filtersClass }.
   * Returns nothing; filters redraw in place.
   */
  function render(root, allMatches, opts = {}) {
    const state = {
      queue: pref("queue", ""), period: pref("period", "all"), acct: pref("acct", ""), champ: "", section: pref("section", "overview"),
      practice: pref("practice", "out"),
    };
    const practiceCount = allMatches.filter(isPractice).length;
    let matches = state.practice === "in" ? allMatches : allMatches.filter((m) => !isPractice(m));
    const queues = [...matches.reduce((n, m) => n.set(queueOf(m), (n.get(queueOf(m)) || 0) + 1), new Map())].sort((a, b) => b[1] - a[1]);
    const rankedCount = matches.filter(isRanked).length;
    if (!state.queue || (state.queue === "ranked" ? !rankedCount : state.queue !== "all" && !queues.some(([q]) => q === state.queue))) state.queue = defaultQueue(matches);
    const accts = [...matches.reduce((n, m) => (m.acct ? n.set(m.acct, (n.get(m.acct) || 0) + 1) : n), new Map())].sort((a, b) => b[1] - a[1]);
    if (state.acct && !accts.some(([a]) => a === state.acct)) state.acct = "";
    const body = h("div", { class: "ins-body" });
    const filters = h("div", { class: "ins-filters " + (opts.filtersClass || "") });
    const o = { ...opts, redraw: () => draw() };

    const draw = () => {
      const now = Date.now() / 1000;
      const inPeriod = (m) => state.period === "all" || now - m.started_at < Number(state.period) * 86400;
      const inAcct = (m) => !state.acct || m.acct === state.acct;
      const scoped = matches.filter((m) => inPeriod(m) && inAcct(m));
      const games = scoped.filter((m) => inQueue(m, state.queue) && (!state.champ || m.c === state.champ));
      // Habits look at whole sessions, so they ignore the champion filter.
      const habitGames = scoped.filter((m) => inQueue(m, state.queue));
      const champs = [...scoped.reduce((n, m) => (m.c ? n.set(m.c, (n.get(m.c) || 0) + 1) : n), new Map())].sort((a, b) => b[1] - a[1]);

      // Every queue in one list (buttons ran off the side with many queues).
      filters.replaceChildren(
        h("div", { class: "ins-selects" },
          select("Queue", [["all", "All queues"], ...(rankedCount ? [["ranked", `All ranked (${rankedCount})`]] : []), ...queues.map(([q, n]) => [q, `${q} (${n})`])], state.queue, (v) => { state.queue = v; setPref("queue", v); draw(); }),
          select("Period", PERIODS, state.period, (v) => { state.period = v; setPref("period", v); draw(); }),
          select("Champion", [["", "All champions"], ...champs.map(([c, n]) => [c, `${c} (${n})`])], state.champ, (v) => { state.champ = v; draw(); }),
          accts.length > 1 ? select("Account", [["", "All accounts"], ...accts.map(([a]) => [a, name(a)])], state.acct, (v) => { state.acct = v; setPref("acct", v); draw(); }) : null,
          practiceCount ? select("Practice Tool", [["out", `Practice games excluded (${practiceCount})`], ["in", "Practice games included"]], state.practice, (v) => {
            state.practice = v; setPref("practice", v);
            matches = v === "in" ? allMatches : allMatches.filter((m) => !isPractice(m));
            draw();
          }) : null));

      if (!games.length) {
        body.replaceChildren(h("div", { class: "card empty" }, "No games in this selection."));
        return;
      }
      const sessions = sessionsOf(habitGames);
      const notes = findings(games, scoped, sessions);
      const snaps = (opts.ranks || []).filter((r) => (state.period === "all" || now - r.at < Number(state.period) * 86400) && (!state.acct || r.account === state.acct));
      const goTo = (sec) => { state.section = sec; setPref("section", sec); draw(); root.scrollIntoView?.({ block: "start", behavior: "smooth" }); };
      const tabs = h("div", { class: "ins-sections" }, segmented(SECTIONS, state.section, goTo));
      const rankGames = scoped.filter((m) => !state.champ || m.c === state.champ);
      const SECTION_BODY = {
        overview: () => [overview(games), ...(opts.top ? [].concat(opts.top(games, scoped) || []) : []), notes.length ? findingsCard(notes, goTo) : null,
          ...cols([lpCard(games), rankCard(rankGames, snaps, pref("rankQueue", "RANKED_SOLO_5x5"), opts.refreshRanks)], [formCard(games), ...(opts.cards ? [].concat(opts.cards(games, scoped) || []) : [])])],
        performance: () => [performanceCard(games, o), ...cols([trends(games)], [leadsCard(games)])],
        laning: () => [opts.reviewQueue?.(games), lanePhaseCard(games), deathsInsight(games)],
        matchups: () => cols([matchupCard(games, o)], [teammatesCard(games)]),
        habits: () => cols([sessionsCard(habitGames)], [whenCard(habitGames)]),
      };
      const parts = (SECTION_BODY[state.section] || SECTION_BODY.overview)().filter(Boolean);
      body.replaceChildren(tabs, ...(parts.length ? parts : [h("div", { class: "card empty" }, "Nothing to show here for this selection yet.")]));
    };
    draw();
    root.replaceChildren(filters, body);
  }

  // ------------------------------------------------------------ deaths
  // From the game's timeline (read from the League client after the game).
  const DEATH_KINDS = [
    ["gank", "Ganked", "var(--down)", "The enemy jungler took part, while laning"],
    ["roam", "Roamed on", "#c08532", "Another enemy laner came over, while laning"],
    ["lane", "Lane fight", "var(--assist)", "Only your lane opponent(s)"],
    ["collapse", "Collapsed on", "#8b6fd6", "Three or more enemies at once"],
    ["pick", "Picked off", "var(--faint)", "One or two enemies, after laning"],
    ["executed", "Executed", "var(--dim)", "A tower, minion or monster, no enemy champion"],
  ];
  const kindOf = (k) => DEATH_KINDS.find((d) => d[0] === k) || DEATH_KINDS[4];
  const MAPSIZE = 14870;
  const clockOf = (t) => `${String(Math.floor(t / 60)).padStart(2, "0")}:${String(Math.floor(t % 60)).padStart(2, "0")}`;

  /** Summoner's Rift, drawn simply (lanes, river, bases), with a dot per death. */
  function minimap(deaths, onPick) {
    const sx = (x) => (x / MAPSIZE) * 100, sy = (y) => 100 - (y / MAPSIZE) * 100;
    const dots = deaths.map((d, i) => `<g class="dm-dot" data-i="${i}" tabindex="0" role="button" aria-label="${clockOf(d.t)} ${kindOf(d.kind)[1]}"><circle cx="${sx(d.x).toFixed(1)}" cy="${sy(d.y).toFixed(1)}" r="3.4" style="fill:${kindOf(d.kind)[2]}"/><text x="${sx(d.x).toFixed(1)}" y="${(sy(d.y) + 1.3).toFixed(1)}">${i + 1}</text><title>${clockOf(d.t)} · ${kindOf(d.kind)[1]}${d.by.length ? " by " + d.by.join(" + ") : ""}</title></g>`).join("");
    const box = h("div", { class: "dm-map" });
    box.innerHTML = `<svg viewBox="0 0 100 100" role="img" aria-label="Where you died">
      <rect x="0" y="0" width="100" height="100" rx="4" class="dm-bg"/>
      <path d="M0 0 L100 100" class="dm-river"/>
      <path d="M8 92 L92 8" class="dm-lane"/>
      <path d="M7 80 L7 7 L80 7" class="dm-lane"/>
      <path d="M20 93 L93 93 L93 20" class="dm-lane"/>
      <circle cx="8" cy="92" r="6" class="dm-base blue"/><circle cx="92" cy="8" r="6" class="dm-base red"/>
      ${dots}</svg>`;
    if (onPick) box.addEventListener("click", (e) => { const g = e.target.closest(".dm-dot"); if (g) onPick(Number(g.dataset.i)); });
    return box;
  }

  /** A match's deaths: the map, each death with who and where, and habits.
   *  `o.onWatch(death)` adds a Watch button; `o.myTeam` "ORDER" or "CHAOS". */
  function deathsCard(report, o = {}) {
    if (!report) return card("Deaths", null, typeof o.pending === "object" && o.pending ? o.pending : h("p", { class: "dim note" }, o.pending || "Appears once Riftclips has read this game's timeline from the League client (it does so by itself after the game, while the client is open)."));
    const deaths = report.deaths || [];
    const hb = report.habits || {};
    const counts = DEATH_KINDS.map(([k, label, color]) => [label, color, deaths.filter((d) => d.kind === k).length]).filter((x) => x[2] > 0);
    const rows = h("ol", { class: "dm-list" });
    const pick = (i) => {
      for (const [j, li] of [...rows.children].entries()) li.classList.toggle("on", j === i);
      rows.children[i]?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    };
    rows.append(...deaths.map((d, i) => {
      const [, label, color, why] = kindOf(d.kind);
      const notes = [d.zone, d.deep ? "on their side" : "", d.overstayed ? "right after your kill" : ""].filter(Boolean);
      return h("li", {},
        h("span", { class: "dm-n num", style: `background:${color}` }, String(i + 1)),
        h("span", { class: "dm-t num" }, clockOf(d.t)),
        h("span", { class: "dm-what" }, h("b", { title: why }, label), d.by.length ? ` by ${d.by.join(" + ")}` : "", h("span", { class: "dim" }, notes.length ? ` · ${notes.join(" · ")}` : "")),
        o.available && !o.available(d) ? h("span", { class: "dim" }, "Footage unavailable") :
          o.onWatch ? h("button", { class: "ghost", type: "button", onclick: () => o.onWatch(d) }, "Watch") : null);
    }));
    const tile = (label, value, cls) => h("div", { class: "dm-hb" }, h("b", { class: "num " + (cls || "") }, value), h("span", {}, label));
    const signedN = (n) => (n > 0 ? "+" : n < 0 ? "−" : "±") + Math.abs(n).toLocaleString("en-US");
    const habits = h("div", { class: "dm-habits" },
      hb.cs10 != null ? tile("CS at 10", String(hb.cs10)) : null,
      hb.cs_diff10 != null ? tile("CS lead at 10", signedN(hb.cs_diff10), hb.cs_diff10 >= 0 ? "up" : "down") : null,
      hb.gold_diff10 != null ? tile("Gold lead at 10", signedN(hb.gold_diff10), hb.gold_diff10 >= 0 ? "up" : "down") : null,
      hb.gold_diff15 != null ? tile("Gold lead at 15", signedN(hb.gold_diff15), hb.gold_diff15 >= 0 ? "up" : "down") : null,
      hb.wards_placed != null ? tile("Wards placed", String(hb.wards_placed)) : null,
      hb.wards_killed != null ? tile("Wards killed", String(hb.wards_killed)) : null,
      hb.roam_minutes != null ? tile("Minutes roaming (3–14)", String(hb.roam_minutes)) : null);
    return card("Deaths", deaths.length ? `${deaths.length} death${deaths.length === 1 ? "" : "s"}` : "No deaths",
      counts.length ? h("div", { class: "dm-counts" }, ...counts.map(([label, color, n]) => h("span", {}, h("i", { style: `background:${color}` }), `${label} ${n}`))) : null,
      deaths.length ? h("div", { class: "dm-body" }, minimap(deaths, pick), rows) : h("p", { class: "dim note" }, "You didn't die this game."),
      habits);
  }

  /** Deaths and habits across the games that have a timeline. */
  function deathsInsight(games) {
    const withTl = games.filter((m) => m.f && m.f.dk);
    if (withTl.length < 3) return null;
    const totals = [0, 0, 0, 0, 0, 0];
    for (const m of withTl) m.f.dk.forEach((n, i) => { totals[i] += n; });
    const all = totals.reduce((a, b) => a + b, 0);
    const laning = totals[0] + totals[1] + totals[2];
    const ganks = withTl.flatMap((m) => m.f.dg || []);
    const buckets = [[0, 4], [4, 6], [6, 8], [8, 10], [10, 14]].map(([a, b]) => ({ label: `${a}–${b}`, n: ganks.filter(([mn]) => mn >= a && mn < b).length }));
    const zones = ["top", "mid", "bot", "river", "jungle"].map((z) => ({ z, n: ganks.filter(([, zz]) => zz === z).length }));
    const peakB = Math.max(1, ...buckets.map((b) => b.n)), peakZ = Math.max(1, ...zones.map((z) => z.n));
    const avg = (f) => { const xs = withTl.map(f).filter((v) => v !== null && v !== undefined); return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null; };
    const per = (n) => (n / withTl.length).toFixed(1);
    const bar = (label, n, peak, color) => h("div", { class: "dm-bar" }, h("span", {}, label), h("span", { class: "dm-track" }, h("i", { style: `width:${Math.round((100 * n) / peak)}%;${color ? "background:" + color : ""}` })), h("b", { class: "num" }, String(n)));
    const c10 = avg((m) => m.f.c10), wp = avg((m) => m.f.wp), rm = avg((m) => m.f.rm);
    return card("Deaths & habits", `${withTl.length} games with a timeline`,
      h("div", { class: "dm-cols" },
        h("div", {}, h("h4", {}, "How you die"),
          ...DEATH_KINDS.map(([, label, color], i) => bar(label, totals[i], Math.max(1, ...totals), color)),
          h("p", { class: "dim note" }, laning ? `While laning, ${Math.round((100 * (totals[0] + totals[1])) / laning)}% of your deaths are ganks or roams.` : "")),
        h("div", {}, h("h4", {}, "When ganks and roams catch you"), ...buckets.map((b) => bar(`${b.label} min`, b.n, peakB)),
          h("h4", {}, "Where"), ...zones.map((z) => bar(z.z[0].toUpperCase() + z.z.slice(1), z.n, peakZ)))),
      h("div", { class: "dm-habits" },
        h("div", { class: "dm-hb" }, h("b", { class: "num" }, per(withTl.reduce((n, m) => n + (m.f.ov || 0), 0))), h("span", {}, "Deaths right after your own kill, per game")),
        h("div", { class: "dm-hb" }, h("b", { class: "num" }, per(withTl.reduce((n, m) => n + (m.f.dp || 0), 0))), h("span", {}, "Deaths on their side, per game")),
        wp !== null ? h("div", { class: "dm-hb" }, h("b", { class: "num" }, wp.toFixed(1)), h("span", {}, "Wards placed per game")) : null,
        c10 !== null ? h("div", { class: "dm-hb" }, h("b", { class: "num " + (c10 >= 0 ? "up" : "down") }, (c10 >= 0 ? "+" : "−") + Math.abs(c10).toFixed(1)), h("span", {}, "CS lead at 10")) : null,
        rm !== null ? h("div", { class: "dm-hb" }, h("b", { class: "num" }, rm.toFixed(1)), h("span", {}, "Minutes roaming while laning")) : null),
      all ? null : h("p", { class: "dim note" }, "No deaths in these games."));
  }

  function select(label, options, value, onchange) {
    return h("select", { "aria-label": label, onchange: (e) => onchange(e.target.value) },
      ...options.map(([v, l]) => h("option", { value: v, selected: v === value }, l)));
  }

  // Styles, built on the colour tokens both pages define.
  const css = `
.dm-counts { display: flex; flex-wrap: wrap; gap: 6px 14px; font-size: 12.5px; color: var(--dim); margin-bottom: 10px; }
.dm-counts span { display: inline-flex; align-items: center; gap: 6px; }
.dm-counts i { width: 10px; height: 10px; border-radius: 50%; display: inline-block; }
.dm-body { display: grid; grid-template-columns: minmax(180px, 280px) minmax(0, 1fr); gap: 16px; align-items: start; }
@media (max-width: 640px) { .dm-body { grid-template-columns: 1fr; } .dm-map { max-width: 320px; margin: 0 auto; } }
.dm-map svg { width: 100%; height: auto; display: block; }
.dm-bg { fill: var(--s2, rgba(127,127,127,.08)); }
.dm-river { stroke: var(--assist); stroke-opacity: .35; stroke-width: 5; fill: none; }
.dm-lane { stroke: var(--line2, rgba(127,127,127,.3)); stroke-width: 3; fill: none; stroke-linecap: round; stroke-linejoin: round; }
.dm-base.blue { fill: var(--assist); fill-opacity: .35; } .dm-base.red { fill: var(--down); fill-opacity: .3; }
.dm-dot { cursor: pointer; }
.dm-dot circle { stroke: var(--glass, var(--s1, #fff)); stroke-width: .8; }
.dm-dot text { font-size: 3.4px; font-weight: 700; text-anchor: middle; fill: #fff; pointer-events: none; }
.dm-list { list-style: none; margin: 0; padding: 0; display: grid; max-height: 300px; overflow-y: auto; }
.dm-list li { display: grid; grid-template-columns: 22px 44px minmax(0, 1fr) auto; gap: 8px; align-items: center; padding: 6px 4px; border-top: 1px solid var(--line); font-size: 13px; }
.dm-list li:first-child { border-top: 0; }
.dm-list li.on { background: var(--s2, rgba(127,127,127,.1)); border-radius: 6px; }
.dm-n { width: 20px; height: 20px; border-radius: 50%; display: grid; place-items: center; color: #fff; font-size: 11px; font-weight: 700; }
.dm-t { color: var(--dim); font-size: 12px; }
.dm-what b { font-weight: 650; }
.dm-list button { padding: 2px 10px; min-height: 0; font-size: 12px; }
.dm-habits { display: grid; grid-template-columns: repeat(auto-fill, minmax(130px, 1fr)); gap: 8px; margin-top: 12px; }
.dm-hb { display: grid; gap: 2px; padding: 10px 12px; border-radius: 8px; background: var(--s2, rgba(127,127,127,.08)); }
.dm-hb b { font-size: 18px; font-weight: 600; }
.dm-hb span { font-size: 12px; color: var(--dim); }
.dm-cols { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 20px; }
@media (max-width: 640px) { .dm-cols { grid-template-columns: 1fr; } }
.dm-cols h4 { margin: 0 0 8px; font-size: 13px; font-weight: 600; color: var(--dim); }
.dm-cols h4:not(:first-child) { margin-top: 14px; }
.dm-bar { display: grid; grid-template-columns: 96px minmax(0, 1fr) 28px; gap: 8px; align-items: center; font-size: 12.5px; margin: 4px 0; }
.dm-track { height: 8px; border-radius: 4px; background: var(--s3, rgba(127,127,127,.15)); overflow: hidden; }
.dm-track i { display: block; height: 100%; background: var(--text); opacity: .7; border-radius: 4px; }
.dm-bar b { text-align: right; font-weight: 600; }

.ins-filters { display: flex; flex-direction: column; gap: 8px; margin-bottom: 4px; }
.ins-seg { display: flex; gap: 2px; overflow-x: auto; scrollbar-width: none; padding: 3px; background: var(--glass, var(--s1)); border: 1px solid var(--line); border-radius: 12px; max-width: 100%; }
.ins-seg::-webkit-scrollbar { display: none; }
.ins-seg button { flex: none; min-height: 32px; background: transparent; border: 0; color: var(--dim); padding: 0 12px; border-radius: 9px; font-size: 13px; font-weight: 550; cursor: pointer; }
.ins-seg button.on { background: var(--s3); color: var(--text); }
.ins-sub .ins-seg { padding: 2px; }
.ins-sub .ins-seg button { min-height: 28px; padding: 0 10px; font-size: 12.5px; }
.ins-card > h3 { display: flex; align-items: baseline; gap: 10px; margin: 0 0 10px; font-size: 16px; }
.ins-selects { display: flex; gap: 8px; flex-wrap: wrap; }
.ins-selects select { flex: 1 1 140px; min-width: 0; }
.ins-body > * + * { margin-top: 12px; }
.ins-tiles { display: grid; grid-template-columns: repeat(2, 1fr); gap: 8px; }
@media (min-width: 640px) { .ins-tiles { grid-template-columns: repeat(3, 1fr); } }
@media (min-width: 1000px) { .ins-tiles { grid-template-columns: repeat(6, 1fr); } }
.ins-tiles .tile { background: var(--track); border-radius: 12px; padding: 10px 12px; min-width: 0; }
.ins-tiles .tile b { display: block; font-size: 20px; font-weight: 550; white-space: nowrap; }
.ins-tiles .tile > span { color: var(--dim); font-size: 12px; }
.ins-tile-sub { display: block; margin-top: 2px; color: var(--gold, #e8b34b); font-size: 11.5px; font-weight: 600; }
.ins-grid { display: grid; gap: 12px; }
.ins-tiles.pf-tiles { grid-template-columns: repeat(3, minmax(0, 1fr)); }
@media (max-width: 420px) { .ins-tiles.pf-tiles { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
.pf-tiles .tile { cursor: default; }
.ins-lead-sum { margin: 0 0 10px; font-size: 13.5px; line-height: 1.5; color: var(--dim); }
.ins-lead-sum b { color: var(--text); } .ins-lead-sum b.down { color: var(--down); }
.pf-wl { display: flex; gap: 8px; margin-top: 4px; font-size: 11.5px; font-weight: 550; }
.pf-champs { display: flex; flex-direction: column; }
.pf-ch { display: grid; grid-template-columns: minmax(120px, 1.4fr) minmax(110px, 2fr) repeat(3, minmax(56px, .7fr)); gap: 12px; align-items: center; min-height: 38px; padding: 4px 0; border-top: 1px solid var(--line); font-size: 13.5px; }
.pf-ch > .num { text-align: right; }
.pf-chh { min-height: 0; border-top: 0; font-size: 12px; white-space: nowrap; }
.pf-chh > span:not(:first-child):not(:nth-child(2)) { text-align: right; }
.pf-who { display: flex; align-items: center; gap: 8px; min-width: 0; }
.pf-who > span { display: flex; flex-direction: column; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.pf-who small { font-size: 11.5px; }
.pf-share { display: grid; grid-template-columns: minmax(0, 1fr) 38px; gap: 8px; align-items: center; }
.pf-share b { text-align: right; font-weight: 600; }
.pf-bar b { display: none; }
@media (max-width: 640px) { .pf-ch { grid-template-columns: minmax(0, 1.3fr) minmax(70px, 1.4fr) repeat(3, minmax(40px, .6fr)); gap: 8px; font-size: 12.5px; } .pf-who .ins-ic { display: none; } }
.ins-card h4 { margin: 14px 0 6px; font-size: 13px; font-weight: 600; color: var(--dim); }
.ins-card h3 .r { margin-left: auto; font-weight: 500; font-size: 12.5px; text-align: right; }
.ins-sub { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
.ins-sub h4 { margin-top: 0; }
.ins-two { display: grid; gap: 4px 20px; }
.ins-rows { display: flex; flex-direction: column; }
.ins-row { display: grid; grid-template-columns: auto minmax(0, 1fr) 34px minmax(40px, 24%) 40px; gap: 10px; align-items: center; min-height: 38px; padding: 4px 0; border-top: 1px solid var(--line); font-size: 14px; text-align: left; background: none; border-left: 0; border-right: 0; border-bottom: 0; border-radius: 0; color: inherit; width: 100%; }
.ins-row:first-child { border-top: 0; }
.ins-row .lbl { min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ins-row .lbl small { display: block; font-size: 12px; line-height: 1.3; overflow: hidden; text-overflow: ellipsis; }
.ins-row .n { text-align: right; font-size: 12.5px; }
.ins-row .wr { text-align: right; font-weight: 600; }
.ins-row > :first-child:not(.ins-ic):not(.champ) { grid-column: 1 / 3; }
.ins-ic { width: 26px; height: 26px; border-radius: 8px; }
.ins-bar { position: relative; height: 6px; border-radius: 3px; background: var(--track); overflow: hidden; }
.ins-bar i { position: absolute; inset: 0 auto 0 0; background: var(--accent); opacity: .55; border-radius: 3px; }
.ins-bar b { position: absolute; left: 50%; top: -2px; bottom: -2px; width: 1px; background: var(--dim); opacity: .7; }
.ins-chart { display: block; width: 100%; height: auto; margin-top: 6px; overflow: visible; }
.ins-chart polyline { fill: none; stroke: var(--accent); stroke-width: 2; }
.ins-chart .ref { stroke: var(--dim); stroke-dasharray: 3 4; opacity: .6; }
.ins-chart .band { stroke: var(--line); }
.ins-axis { display: flex; justify-content: space-between; color: var(--faint); font-size: 11px; margin-top: 4px; }
.ins-metrics { display: grid; grid-template-columns: 1fr 1fr; gap: 14px 16px; margin-top: 14px; }
.ins-metric .ins-mhead, .ins-rank .ins-mhead { display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap; font-size: 13px; color: var(--dim); }
.ins-metric .ins-mhead b, .ins-rank .ins-mhead b { color: var(--text); font-size: 16px; font-weight: 600; }
.ins-rank + .ins-rank { margin-top: 16px; }
.ins-notes { list-style: none; margin: 0; padding: 0; }
.ins-notes li { padding: 8px 0 8px 18px; border-top: 1px solid var(--line); position: relative; font-size: 14px; line-height: 1.45; }
.ins-notes li:first-child { border-top: 0; }
.ins-notes li::before { content: ""; position: absolute; left: 2px; top: 15px; width: 7px; height: 7px; border-radius: 50%; background: var(--accent); }
.ins-notes li.tone-up::before { background: var(--up); } .ins-notes li.tone-down::before { background: var(--down); }
.ins-empty { font-size: 13px; padding: 4px 0; }
.ins-more { margin-top: 6px; }
.ins-card { container-type: inline-size; }
.lp-chart { height: 70px; margin: 12px 0 4px; }
.lp-chart svg { width: 100%; height: 100%; display: block; }
.lp-champs { display: grid; gap: 4px; margin-top: 10px; font-size: 13px; }
.lp-champs > div { display: grid; grid-template-columns: minmax(0, 1fr) auto 80px; gap: 10px; align-items: baseline; padding: 3px 0; border-top: 1px solid var(--line); }
.lp-champs b { text-align: right; }
@container (min-width: 520px) { .ins-two { grid-template-columns: 1fr 1fr; } }
@media (min-width: 640px) {
  .ins-filters .ins-seg { flex-wrap: wrap; width: fit-content; }
  .ins-selects select { flex: 0 1 220px; min-width: 150px; }
}
@media (min-width: 1100px) { .ins-grid { grid-template-columns: 1fr 1fr; align-items: start; } }
.ins-sections { margin-bottom: 4px; }
.ins-sections .ins-seg { width: 100%; }
@media (min-width: 640px) { .ins-sections .ins-seg { width: fit-content; } .ins-sections .ins-seg button { min-height: 36px; padding: 0 16px; font-size: 14px; } }
.ins-cols { display: grid; gap: 12px; align-items: start; }
.ins-cols > div { display: flex; flex-direction: column; gap: 12px; min-width: 0; }
@media (min-width: 1000px) { .ins-cols { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); } }
.ins-finds { display: grid; gap: 10px; }
@container (min-width: 620px) { .ins-finds { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
@container (min-width: 960px) { .ins-finds { grid-template-columns: repeat(3, minmax(0, 1fr)); } }
.ins-find { display: flex; flex-direction: column; gap: 6px; padding: 12px 14px; border-radius: 12px; background: var(--track); min-width: 0; }
.ins-find p { margin: 0; font-size: 14px; line-height: 1.45; }
.ins-find-k { display: inline-flex; align-items: center; gap: 6px; font-size: 11.5px; font-weight: 600; letter-spacing: .04em; text-transform: uppercase; color: var(--dim); }
.ins-find-k i { width: 7px; height: 7px; border-radius: 50%; background: var(--dim); }
.ins-find.tone-up .ins-find-k i { background: var(--up); } .ins-find.tone-down .ins-find-k i { background: var(--down); }
.ins-find-go { align-self: flex-start; margin-top: auto; padding: 2px 0; min-height: 0; font-size: 13px; }
.ins-results { display: flex; flex-wrap: wrap; gap: 3px; }
.ins-results i { width: 14px; height: 22px; border-radius: 3px; background: var(--track); }
.ins-results i.w { background: var(--up); } .ins-results i.l { background: var(--down); opacity: .8; }
.ins-h4r { float: right; font-weight: 500; }
.ins-lp-champs { margin-top: 14px; }
.ins-card .ins-tiles:not(.pf-tiles) { grid-template-columns: repeat(auto-fit, minmax(120px, 1fr)); }
.ins-card .ins-tiles + .ins-rank { margin-top: 16px; }
.ins-results i { flex: 1 1 10px; max-width: 22px; }
`;
  const style = document.createElement("style");
  style.textContent = css;
  document.head.append(style);

  /** The top findings for a library, with the page's default selection
   * (Solo/Duo when there are 20 games of it, else every queue). */
  function highlights(matches) {
    const q = defaultQueue(matches);
    const games = matches.filter((m) => inQueue(m, q));
    return findings(games, matches, sessionsOf(games));
  }

  /** The queue the page starts on: Solo/Duo with 20 games of it, else all
   *  ranked games with 20 of them, else every queue. */
  function defaultQueue(matches) {
    if (matches.filter((m) => queueOf(m) === "Ranked Solo/Duo").length >= 20) return "Ranked Solo/Duo";
    if (matches.filter(isRanked).length >= 20) return "ranked";
    return "all";
  }

  return { render, ladder, rankName, rec, sessionsOf, card, h, highlights, deathsCard, DEATH_KINDS, lpCard, queueName };
})();
