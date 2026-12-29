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

  /** Numbers side by side, split by hairlines: [value, label, tone, small print, tip]. */
  function strip(items) {
    return h("div", { class: "ins-strip" }, ...items.filter(Boolean).map(([value, label, tone, small, tip]) => h("div", { title: tip || null },
      h("b", { class: "num " + (tone || "") }, value), h("span", {}, label), small ? h("small", { class: "num" }, small) : null)));
  }

  /** A line chart: points [{x, y}], with an optional reference line and labelled bands. */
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
    const svg = svgEl(`<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" class="ins-chart" style="height:${H}px" role="img" aria-label="${opts.label || ""}">${bands}${ref}<polygon points="0,${H} ${line} ${W},${H}"/><polyline points="${line}" vector-effect="non-scaling-stroke"/></svg>`);
    const dot = h("i", { class: "ins-end", style: `top:${Y(ys[ys.length - 1]).toFixed(1)}px` });
    if (!opts.bandName) return h("div", { class: "ins-plot" }, svg, dot);
    return h("div", { class: "ins-banded ins-plot" }, svg, dot, ...opts.bands.map((b) => h("span", { class: "ins-band-n", style: `top:${Y(b).toFixed(1)}px` }, opts.bandName(b))));
  }

  /** Rolling mean of `value(m)` over `win` games (skipping games without a value). */
  function rolling(games, value, win) {
    const out = [], buf = [];
    for (const m of games) {
      const v = value(m);
      if (v === null || v === undefined || Number.isNaN(v)) continue;
      buf.push(v);
      if (buf.length > win) buf.shift();
      if (buf.length === win) out.push({ x: out.length, y: mean(buf), m });
    }
    return out;
  }

  // ------------------------------------------------------------ rank
  const TIERS = ["IRON", "BRONZE", "SILVER", "GOLD", "PLATINUM", "EMERALD", "DIAMOND"];
  const APEX = ["MASTER", "GRANDMASTER", "CHALLENGER"];
  const DIVS = { IV: 0, III: 100, II: 200, I: 300 };
  /** One number for a rank: 400 per tier, 100 per division, plus LP; Master and above share one ladder. */
  function ladder([tier, div, lp]) {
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

  /** The games whose LP change was recorded, by queue, most played first. */
  function lpByQueue(games) {
    const by = new Map();
    for (const m of [...games].sort((a, b) => a.started_at - b.started_at)) {
      if (!m.f || m.f.lp === undefined || m.f.lp === null) continue;
      by.set(queueOf(m), [...(by.get(queueOf(m)) || []), m]);
    }
    return [...by].sort((a, b) => b[1].length - a[1].length);
  }
  const netLp = (xs) => xs.reduce((n, m) => n + m.f.lp, 0);
  const signedLp = (n) => (n > 0 ? "+" : n < 0 ? "−" : "±") + Math.abs(n) + " LP";
  /** One queue's LP: rank now, net LP lately, average win and loss. */
  function lpTiles(list) {
    const wins = list.filter((m) => m.f.lp > 0), losses = list.filter((m) => m.f.lp < 0);
    const avg = (xs) => (xs.length ? Math.round(netLp(xs) / xs.length) : null);
    const last = list.slice(-10);
    const now = list[list.length - 1].f.lpv;
    return strip([
      now !== null && now !== undefined ? [rankName(now), "Now"] : null,
      [signedLp(netLp(last)), last.length === 1 ? "Last game" : `Last ${last.length} games`, netLp(last) >= 0 ? "up" : "down"],
      avg(wins) !== null ? [signedLp(avg(wins)), "Average win", "up"] : null,
      avg(losses) !== null ? [signedLp(avg(losses)), "Average loss", "down"] : null,
    ]);
  }
  /** One queue's net LP by champion, most played first. */
  function lpChampions(list) {
    const champs = new Map();
    for (const m of list) { const e = champs.get(m.c) || { n: 0, lp: 0 }; e.n++; e.lp += m.f.lp; champs.set(m.c, e); }
    const top = [...champs].sort((a, b) => b[1].n - a[1].n).slice(0, 5);
    return h("div", {}, h("h4", {}, "By champion"), h("div", { class: "lp-champs" }, ...top.map(([c, e]) => h("div", {}, h("span", {}, c), h("span", { class: "dim num" }, `${e.n} game${e.n === 1 ? "" : "s"}`),
      h("b", { class: "num " + (e.lp >= 0 ? "up" : "down") }, signedLp(e.lp))))));
  }

  // ------------------------------------------------------------ sections
  function overview(games) {
    const r = rec(games);
    const lane = mean(games.map((m) => m.f && m.f.l10).filter((v) => v !== null && v !== undefined));
    const len = mean(games.filter((m) => m.dur).map((m) => m.dur / 60));
    const scored = games.filter((m) => m.f && typeof m.f.sc === "number");
    const mvp = scored.filter((m) => m.f.sb === "MVP").length, ace = scored.filter((m) => m.f.sb === "ACE").length;
    const known = r.n < r.games ? `${r.n} of ${r.games} results known` : null;
    const tone = r.wr === null || r.n < 5 ? "" : r.wr >= 0.53 ? "up" : r.wr <= 0.47 ? "down" : "";
    return h("section", { class: "card ins-card" }, strip([
      [pct(r.wr), `Win rate · ${r.w}W ${r.l}L`, tone, known],
      [r.kda.toFixed(2), "KDA"],
      [r.csm === null ? "—" : r.csm.toFixed(1), "CS / min"],
      // Our score, when games have one; else the average game length.
      scored.length ? [mean(scored.map((m) => m.f.sc)).toFixed(1), "Average score" + (mvp || ace ? ` · ${[mvp ? mvp + " MVP" : "", ace ? ace + " ACE" : ""].filter(Boolean).join(", ")}` : ""), "", null, "Riftclips score: 0 to 10 against the rest of the lobby, weighed for your role"]
        : [len === null ? "—" : `${Math.round(len)} min`, "Average game"],
      [lane === null ? "—" : signed(lane), "Lane gold at 10", lane === null ? "" : lane > 0 ? "up" : lane < 0 ? "down" : ""],
    ]));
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
    // What deaths gave away, and won fights that led nowhere.
    const macro = games.filter((m) => m.f && m.f.dc);
    if (macro.length >= 8) {
      const x = macroTotals(macro);
      if (x.deaths >= 20 && x.cost / x.deaths >= 0.3) say(`${Math.round((100 * x.cost) / x.deaths)}% of your deaths gave them a tower or objective while you were dead (${x.cost} of ${x.deaths}).`, "down", "laning");
      if (x.won >= 10 && x.used / x.won <= 0.5) say(`${x.won - x.used} of the ${x.won} fights you won after laning led to no tower or objective.`, "down", "laning");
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
      if (best.r.wr - worst.r.wr >= 0.1) say(`You win ${pct(best.r.wr)} ${best.when} and ${pct(worst.r.wr)} ${worst.when}.`, "", "habits");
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
    return parts.map(([label, from, to]) => ({ label, when: label === "Night" ? "at night" : "in the " + label.toLowerCase(), r: rec(games.filter((m) => { const hr = new Date(m.started_at * 1000).getHours(); return hr >= from && hr < to; })) }));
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
        lineChart(form, { ref: 0.5, lo: 0.3, hi: 0.7, height: 120, label: "Win rate over time" }),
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
          h("span", { class: "num " + (fmt(Math.abs(delta)) === fmt(0) ? "dim" : delta > 0 ? "up" : "down"), title: "Change over this period" }, (delta >= 0 ? "+" : "−") + fmt(Math.abs(delta)).replace(/^[+−±]/, ""))),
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
  /** Rank over time, one line per account. `rows`: { acct, x (time), y (ladder) }. */
  function rankLines(rows) {
    const byAcct = new Map();
    for (const r of rows) byAcct.set(r.acct || "", [...(byAcct.get(r.acct || "") || []), r]);
    const accts = [...byAcct].filter(([, pts]) => pts.length >= 2).sort((a, b) => b[1].length - a[1].length);
    return accts.map(([acct, pts]) => {
      pts.sort((a, b) => a.x - b.x);
      const first = pts[0].y, last = pts[pts.length - 1].y, peak = Math.max(...pts.map((p) => p.y));
      // A line per division while the rank stays close, else per tier.
      const low = Math.min(...pts.map((p) => p.y)), step = peak - low <= 300 ? 100 : 400;
      const lo = Math.floor(low / step) * step, hi = Math.ceil((peak + 1) / step) * step;
      const bands = []; for (let b = lo; b <= hi; b += step) bands.push(b);
      return h("div", { class: "ins-rank" },
        accts.length > 1 ? h("h4", {}, name(acct) || "Unknown account") : null,
        h("div", { class: "ins-mhead" }, h("b", {}, rankName(last)), h("span", { class: "num " + (last > first ? "up" : last < first ? "down" : "dim") }, `${signed(last - first)} LP`), h("span", { class: "dim" }, `peak ${rankName(peak)}`)),
        lineChart(pts, { bands, lo, hi, height: 130, label: "Rank over time", bandName: (b) => rankName(b).split(" · ")[0] }),
        h("div", { class: "ins-axis num" }, h("span", {}, fmtDate(pts[0].x)), h("span", {}, fmtDate(pts[pts.length - 1].x))));
    });
  }

  const SOLO = "Ranked Solo/Duo";
  /** Rank and LP, each queue on its own: Solo/Duo and Flex are separate
   *  ladders. The Solo/Duo rank is known at the start of every game (`all`),
   *  other queues' only from the games whose LP was recorded. */
  function rankLpCard(games, all, queue) {
    const lp = new Map(lpByQueue(games));
    // Another ranked queue was chosen: the Solo/Duo rank isn't about it.
    const otherRanked = queue !== SOLO && queue !== "ranked" && /ranked/i.test(queue || "");
    const solo = otherRanked ? [] : rankLines(all.map((m) => ({ acct: m.acct, x: m.started_at, y: m.f ? ladder(m.f.rk) : null })).filter((r) => r.y !== null));
    const names = [...(solo.length || lp.has(SOLO) ? [SOLO] : []), ...[...lp.keys()].filter((q) => q !== SOLO)];
    if (!names.length) return card("Rank & LP", null, h("div", { class: "dim ins-empty" }, "Ranks are recorded from the League client at the start of each game; none yet for this selection."));
    const parts = names.map((q) => {
      const list = lp.get(q);
      const lines = q === SOLO ? solo : rankLines(list.map((m) => ({ acct: m.acct, x: m.started_at, y: m.f.lpv })).filter((r) => r.y !== null && r.y !== undefined));
      const note = [list ? `LP from ${plural(list.length, "game")}` : "", q === SOLO && lines.length ? (list ? "rank" : "Rank") + " at the start of each game" : ""].filter(Boolean).join(" · ");
      return { title: QUEUE_SHORT[q] || q, note, body: [list ? lpTiles(list) : null, lines.length ? h("div", { class: "ins-ranks" }, ...lines) : null, list ? lpChampions(list) : null] };
    });
    if (parts.length === 1) return card("Rank & LP", [parts[0].title, parts[0].note].filter(Boolean).join(" · "), ...parts[0].body);
    return card("Rank & LP", null, ...parts.map((p) => h("div", { class: "ins-ladder" }, h("h4", {}, p.title, h("span", { class: "ins-h4r" }, p.note)), ...p.body)));
  }

  /** Lane opponents; and champions with me or against me, with my roles. */
  function matchupCards(games, opts) {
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
    return {
      lanes: card("Lane opponents", null, h("div", { class: "ins-sub" }, seg), body),
      champions: allies.length >= 3 ? card("Champions in your games", null, h("div", { class: "ins-two" },
        h("div", {}, h("h4", {}, "Best to have on your team"), list(allies)),
        h("div", {}, h("h4", {}, "Hardest to face"), list(enemies)))) : null,
      roles: roles.length > 1 ? card("Roles", null, wrRows(roles)) : null,
    };
  }

  /** How much of the fight I carried and what I made of my gold, from each
   *  game's end-of-game numbers: averages, wins against losses, and how the
   *  share of damage turns into wins. */
  function performanceCards(games, opts) {
    const withPf = games.filter((m) => m.f && m.f.pf && m.f.pf.tdm > 0);
    if (withPf.length < 3) return {};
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
    const split = wins.length >= 2 && losses.length >= 2;
    const cell = (gs, f, fmt) => { const v = avg(gs, f); return h("td", { class: "num" }, v === null ? "—" : fmt(v)); };
    const table = h("table", { class: "ins-table" },
      h("tr", {}, h("th", {}), h("th", {}, "All"), split ? h("th", { class: "up" }, "Wins") : null, split ? h("th", { class: "down" }, "Losses") : null),
      ...STATS.map(([label, f, fmt, tip]) => h("tr", { title: tip }, h("th", {}, label), cell(withPf, f, fmt), split ? cell(wins, f, fmt) : null, split ? cell(losses, f, fmt) : null)));
    // Win rate by damage share.
    const share = (m) => m.f.pf.dm / m.f.pf.tdm;
    const shareRows = [["30% or more", 0.3, 2], ["25–30%", 0.25, 0.3], ["20–25%", 0.2, 0.25], ["Under 20%", 0, 0.2]]
      .map(([label, lo, hi]) => ({ label, r: rec(withPf.filter((m) => share(m) >= lo && share(m) < hi)) })).filter((x) => x.r.games);
    // Against the lane opponent.
    const vs = withPf.filter((m) => m.f.pf.odm > 0);
    const laneRows = vs.length >= 3 ? [
      { label: "Dealt more", r: rec(vs.filter((m) => m.f.pf.dm > m.f.pf.odm)) },
      { label: "Dealt less", r: rec(vs.filter((m) => m.f.pf.dm <= m.f.pf.odm)) },
    ] : null;
    // By champion (when not already looking at one).
    const byChamp = new Map();
    for (const m of withPf) { const e = byChamp.get(m.c) || []; e.push(m); byChamp.set(m.c, e); }
    const champs = [...byChamp].filter(([, gs]) => gs.length >= 2).sort((a, b) => b[1].length - a[1].length).slice(0, 8);
    const peak = Math.max(0.01, ...champs.map(([, gs]) => avg(gs, share)));
    const champRows = champs.length >= 2 ? h("div", { class: "pf-champs" },
      h("div", { class: "pf-ch pf-chh dim" }, h("span", {}), h("span", {}, "Damage share"), h("span", {}, "Damage / min"), h("span", {}, "Per 1k gold"), h("span", {}, "Kill part.")),
      ...champs.map(([c, gs]) => {
        const sh = avg(gs, share);
        return h("div", { class: "pf-ch" },
          h("span", { class: "pf-who" }, opts.champIcon ? opts.champIcon(c, "ins-ic") : null, h("span", {}, c, h("small", { class: "dim" }, plural(gs.length, "game")))),
          h("span", { class: "pf-share" }, h("span", { class: "ins-bar pf-bar" }, h("i", { style: `width:${Math.round((100 * sh) / peak)}%` })), h("b", { class: "num" }, pct(sh))),
          h("span", { class: "num" }, Math.round(avg(gs, STATS[2][1])).toLocaleString()),
          h("span", { class: "num" }, Math.round(avg(gs, STATS[3][1]) || 0).toLocaleString()),
          h("span", { class: "num" }, pct(avg(gs, STATS[1][1]))));
      })) : null;
    return {
      numbers: card("Damage & efficiency", plural(withPf.length, "game"), table),
      share: shareRows.length ? card("Win rate by damage share", null, wrRows(shareRows, { min: 3 })) : null,
      lane: laneRows ? card("Damage against your lane opponent", null, wrRows(laneRows, { min: 3 })) : null,
      champions: champRows ? card("By champion", null, champRows) : null,
    };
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
      return { label, sub: `${Math.round((100 * gs.length) / known.length)}% of games · ${sub}`, r: rec(gs) };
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
    return card("Leads into wins", null,
      h("div", { class: "ins-two" },
        h("div", {}, h("h4", {}, "Your lane at 10 min"), wrRows(lane)),
        h("div", {}, h("h4", {}, "Your team at 15 min"), wrRows(team))));
  }

  function teammatesCards(games, opts = {}) {
    const label = (id) => (opts.player ? opts.player(id) : name(id));
    const mates = teammates(games).sort((a, b) => b.r.games - a.r.games);
    const foes = (() => {
      const by = new Map();
      for (const m of games) for (const [id] of (m.f && m.f.en) || []) { if (!id) continue; const e = by.get(id) || []; e.push(m); by.set(id, e); }
      return [...by].filter(([, gs]) => gs.length >= 2).map(([id, gs]) => ({ id, r: rec(gs) })).sort((a, b) => b.r.games - a.r.games);
    })();
    const rows = mates.slice(0, 8).map((t) => ({
      label: label(t.id), sub: [...t.champs].sort((a, b) => b[1] - a[1]).slice(0, 2).map(([c]) => c).join(", "), r: t.r,
    }));
    return [card("Teammates", "Played with at least twice",
      rows.length ? wrRows(rows, { min: 4 }) : h("div", { class: "dim ins-empty" }, "Nobody shows up on your team more than once in this selection.")),
    foes.length ? card("Opponents you met again", null, wrRows(foes.slice(0, 8).map((f) => ({ label: label(f.id), r: f.r })), { min: 3 })) : null];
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

  function lengthCard(games) {
    const lengths = [[0, 20, "Under 20 min"], [20, 25, "20–25 min"], [25, 30, "25–30 min"], [30, 35, "30–35 min"], [35, 999, "35 min or more"]]
      .map(([a, b, label]) => ({ label, r: rec(games.filter((m) => m.dur && m.dur / 60 >= a && m.dur / 60 < b)) })).filter((x) => x.r.games);
    return lengths.length > 1 ? card("Game length", null, wrRows(lengths)) : null;
  }

  /** When you play: time of day and day of the week. */
  function whenCard(games) {
    const days = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((label, i) => ({ label, r: rec(games.filter((m) => (new Date(m.started_at * 1000).getDay() + 6) % 7 === i)) }));
    return card("When you play", null,
      h("h4", {}, "Time of day"), wrRows(dayParts(games).filter((x) => x.r.games)),
      h("h4", {}, "Day of the week"), wrRows(days.filter((x) => x.r.games)));
  }

  const SECTIONS = [["overview", "Overview"], ["performance", "Performance"], ["laning", "Laning & deaths"], ["matchups", "Matchups"], ["habits", "Habits"]];
  /** "What stands out": a sentence each, with a way to its section. */
  function findingsCard(notes, goTo) {
    const TONE = { up: "Going well", down: "Worth fixing", "": "Worth knowing" };
    return card("What stands out", null, h("ul", { class: "ins-notes" }, ...notes.slice(0, 6).map((n) => h("li", { class: "tone-" + (n.tone || "flat") }, n.text,
      h("div", { class: "ins-note-k dim" }, TONE[n.tone || ""],
        n.sec ? h("button", { type: "button", class: "ghost ins-note-go", onclick: () => goTo(n.sec) }, `See ${SECTIONS.find(([k]) => k === n.sec)[1]}`) : null)))));
  }

  /** Two columns side by side on wide screens (each stacking its cards), one under the other on narrow ones. */
  function cols(left, right) {
    const l = left.filter(Boolean), r = right.filter(Boolean);
    if (!l.length || !r.length) return [...l, ...r];
    return [h("div", { class: "ins-cols" }, h("div", {}, ...l), h("div", {}, ...r))];
  }

  function segmented(options, value, onchange) {
    return h("div", { class: "ins-seg", role: "group" }, ...options.map(([v, label]) =>
      h("button", { type: "button", class: v === value ? "on" : "", "aria-pressed": String(v === value), onclick: () => onchange(v) }, label)));
  }

  // ------------------------------------------------------------ page
  const PERIODS = [["30", "30 days"], ["90", "90 days"], ["365", "1 year"], ["all", "All time"]];

  /**
   * Draw the analytics into `root`. `opts`: { champIcon(name, cls), tabsClass,
   * reviewQueue(games) }. The tabs come first and look like the page's own.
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
    if (!SECTIONS.some(([k]) => k === state.section)) state.section = "overview";
    const body = h("div", { class: "ins-body", role: "tabpanel" });
    const filters = h("div", { class: "ins-filters" });
    const goTo = (sec, focus) => {
      state.section = sec; setPref("section", sec); draw();
      const b = tabs.children[SECTIONS.findIndex(([k]) => k === sec)];
      if (focus) b.focus({ preventScroll: true });
      b.scrollIntoView?.({ block: "nearest", inline: "nearest" }); // only when it is out of sight
    };
    const tabs = h("div", { class: opts.tabsClass || "ins-seg", role: "tablist", "aria-label": "Insights" }, ...SECTIONS.map(([k, label], i) =>
      h("button", { type: "button", role: "tab", onclick: () => goTo(k), onkeydown: (e) => {
        const to = { ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: SECTIONS.length - 1 }[e.key];
        if (to === undefined || !SECTIONS[to]) return;
        e.preventDefault(); goTo(SECTIONS[to][0], true);
      } }, label)));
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

      for (const [i, b] of [...tabs.children].entries()) {
        const on = SECTIONS[i][0] === state.section;
        b.className = on ? "on active" : ""; b.setAttribute("aria-selected", String(on)); b.tabIndex = on ? 0 : -1;
      }
      // Redrawn with their counts; the one being used keeps the focus.
      const focused = filters.contains(document.activeElement) ? document.activeElement.getAttribute("aria-label") : null;
      filters.replaceChildren(...[
        select("Queue", [["all", "All queues"], ...(rankedCount ? [["ranked", `Ranked (${rankedCount})`]] : []), ...queues.map(([q, n]) => [q, `${QUEUE_SHORT[q] || q} (${n})`])], state.queue, (v) => { state.queue = v; setPref("queue", v); draw(); }),
        select("Period", PERIODS, state.period, (v) => { state.period = v; setPref("period", v); draw(); }),
        select("Champion", [["", "All champions"], ...champs.map(([c, n]) => [c, `${c} (${n})`])], state.champ, (v) => { state.champ = v; draw(); }),
        accts.length > 1 ? select("Account", [["", "All accounts"], ...accts.map(([a]) => [a, name(a)])], state.acct, (v) => { state.acct = v; setPref("acct", v); draw(); }) : null,
        practiceCount ? select("Practice Tool", [["out", "Without practice"], ["in", `With practice (${practiceCount})`]], state.practice, (v) => {
          state.practice = v; setPref("practice", v);
          matches = v === "in" ? allMatches : allMatches.filter((m) => !isPractice(m));
          draw();
        }) : null,
        h("span", { class: "ins-count dim num", role: "status" }, plural(games.length, "game"))].filter(Boolean));
      if (focused) filters.querySelector(`[aria-label="${focused}"]`)?.focus();

      if (!games.length) {
        body.replaceChildren(h("div", { class: "card empty" }, "No games in this selection."));
        return;
      }
      const sessions = sessionsOf(habitGames);
      const notes = findings(games, scoped, sessions);
      const rankGames = scoped.filter((m) => !state.champ || m.c === state.champ);
      // Ranks kept from the League client after each game (desktop app).
      const snaps = (opts.ranks || []).filter((r) => (state.period === "all" || now - r.at < Number(state.period) * 86400) && (!state.acct || r.account === state.acct));
      const SECTION_BODY = {
        overview: () => [overview(games), ...(opts.top ? [].concat(opts.top(games, scoped) || []) : []),
          ...cols([formCard(games), ...(opts.cards ? [].concat(opts.cards(games, scoped) || []) : [])], [notes.length ? findingsCard(notes, goTo) : null]),
          rankLpCard(games, rankGames, state.queue), rankCard(rankGames, snaps, pref("rankQueue", "RANKED_SOLO_5x5"), opts.refreshRanks)],
        performance: () => { const p = performanceCards(games, o); return [...cols([p.numbers, p.share], [trends(games), p.lane]), p.champions]; },
        laning: () => [opts.reviewQueue?.(games), macroCard(games), ...cols([leadsCard(games)], [lanePhaseCard(games)]), deathsInsight(games)],
        matchups: () => { const x = matchupCards(games, o), [mates, foes] = teammatesCards(games, opts); return cols([x.lanes, x.roles, mates], [x.champions, foes]); },
        habits: () => cols([sessionsCard(habitGames), lengthCard(habitGames)], [whenCard(habitGames)]),
      };
      const parts = (SECTION_BODY[state.section] || SECTION_BODY.overview)().filter(Boolean);
      body.replaceChildren(...(parts.length ? parts : [h("div", { class: "card empty" }, "Nothing to show here for this selection yet.")]));
    };
    draw();
    root.replaceChildren(tabs, filters, body);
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
    box.innerHTML = `<svg viewBox="0 0 100 100" role="group" aria-label="Where you died">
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
  const TAKEN = { dragon: ["a dragon", "dragons"], baron: ["Baron", "Barons"], herald: ["the Herald", "Heralds"], voidgrubs: ["the Voidgrubs", "Voidgrubs"], atakhan: ["Atakhan", "Atakhan"],
    turret: ["a tower", "towers"], inhibitor: ["an inhibitor", "inhibitors"], win: ["the game", "the game"] };
  /** "a dragon, 2 towers and Baron", in the order they first fell. */
  function takenText(list) {
    const n = new Map();
    for (const x of list || []) n.set(x, (n.get(x) || 0) + 1);
    const parts = [...n].map(([x, c]) => { const [one, many] = TAKEN[x] || [x, x]; return c === 1 ? one : `${c} ${many}`; });
    return parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
  }
  /** The bigger picture of a death: what it gave away, and what it started from. */
  function deathCost(d) {
    const bits = [
      d.lost?.length ? h("b", { class: "down" }, `They took ${takenText(d.lost)} while you were dead`) : null,
      d.got?.length ? h("span", {}, `your team took ${takenText(d.got)}`) : null,
      d.down > 0 ? h("span", {}, d.down === 1 ? "a teammate was already dead" : `${d.down} players down already`) : null,
      d.levels >= 2 ? h("span", {}, `about ${d.levels} levels behind`) : null,
    ].filter(Boolean);
    return bits.length ? h("div", { class: "dm-cost dim" }, ...bits.flatMap((b, i) => (i ? [" · ", b] : [b]))) : null;
  }

  /** Fights won after laning, and what came of each. */
  function fightsCard(report, o = {}) {
    const fights = report?.objectives ? report.fights || [] : [];
    if (!fights.length) return null;
    const used = fights.filter((f) => f.took.length).length;
    return card("Fights you won after laning", `${used} of ${fights.length} turned into something`,
      h("ul", { class: "dm-list" }, ...fights.map((f) => h("li", { class: "dm-fight" },
        h("span", { class: "dm-t num" }, clockOf(o.timeOf ? o.timeOf(f.t) : f.t)),
        h("span", { class: "dm-what" }, h("b", { class: "num" }, `${f.ours} for ${f.theirs}`), " · ",
          f.took.length ? h("span", { class: "up" }, f.took.includes("win") ? "ended the game" : `then ${takenText(f.took)}`) : h("span", { class: "dim" }, "nothing taken in the minute after")),
        o.onWatch && (!o.available || o.available(f)) ? h("button", { class: "ghost", type: "button", onclick: () => o.onWatch(f) }, "Watch") : null))));
  }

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
        h("span", { class: "dm-t num" }, clockOf(o.timeOf ? o.timeOf(d.t) : d.t)),
        h("span", { class: "dm-what" }, h("b", { title: why }, label), d.by.length ? ` by ${d.by.join(" + ")}` : "", h("span", { class: "dim" }, notes.length ? ` · ${notes.join(" · ")}` : ""), deathCost(d)),
        o.available && !o.available(d) ? h("span", { class: "dim" }, "Footage unavailable") :
          o.onWatch ? h("button", { class: "ghost", type: "button", onclick: () => o.onWatch(d) }, "Watch") : null);
    }));
    const tile = (label, value, cls) => h("div", { class: "dm-hb" }, h("b", { class: "num " + (cls || "") }, value), h("span", {}, label));
    const signedN = (n) => (n > 0 ? "+" : n < 0 ? "−" : "±") + Math.abs(n).toLocaleString("en-US");
    // `habits: false` when the page shows these elsewhere.
    const habits = o.habits === false ? null : h("div", { class: "dm-habits" },
      hb.cs10 != null ? tile("CS at 10", String(hb.cs10)) : null,
      hb.cs_diff10 != null ? tile("CS lead at 10", signedN(hb.cs_diff10), hb.cs_diff10 >= 0 ? "up" : "down") : null,
      hb.gold_diff10 != null ? tile("Gold lead at 10", signedN(hb.gold_diff10), hb.gold_diff10 >= 0 ? "up" : "down") : null,
      hb.gold_diff15 != null ? tile("Gold lead at 15", signedN(hb.gold_diff15), hb.gold_diff15 >= 0 ? "up" : "down") : null,
      hb.wards_placed != null ? tile("Wards placed", String(hb.wards_placed)) : null,
      hb.wards_killed != null ? tile("Wards killed", String(hb.wards_killed)) : null,
      hb.roam_minutes != null ? tile("Minutes roaming (3–14)", String(hb.roam_minutes)) : null);
    const paid = deaths.filter((d) => d.lost?.length).length;
    return card("Deaths", deaths.length ? `${deaths.length} death${deaths.length === 1 ? "" : "s"}` + (report.objectives ? ` · ${paid || "none"} gave something away` : "") : "No deaths",
      counts.length ? h("div", { class: "dm-counts" }, ...counts.map(([label, color, n]) => h("span", {}, h("i", { style: `background:${color}` }), `${label} ${n}`))) : null,
      deaths.length ? h("div", { class: "dm-body" }, minimap(deaths, pick), rows) : h("p", { class: "dim note" }, "You didn't die this game."),
      habits);
  }

  /** What deaths gave away and what won fights led to, over the games
   *  whose objectives were recorded. */
  function macroCard(games) {
    const known = games.filter((m) => m.f && m.f.dc);
    if (known.length < 5) return null;
    const x = macroTotals(known);
    return card("What your deaths and fights led to", plural(known.length, "game") + " with a timeline", strip([
      x.deaths ? [pct(x.cost / x.deaths), "Deaths that gave something away", "", null, `${x.cost} of ${x.deaths}: a tower or objective taken while you were dead`] : null,
      [(x.major / known.length).toFixed(1), "Costly deaths per game", "", null, "They took more than a tower while you were dead: a dragon, Baron, Herald, Voidgrubs, Atakhan or an inhibitor"],
      x.deaths ? [pct(x.down / x.deaths), "Deaths with a teammate already dead", "", null, `${x.down} of ${x.deaths}: your team had fewer players alive than theirs when the fight began`] : null,
      x.won ? [pct(x.used / x.won), "Won fights that led to something", "", null, `${x.used} of ${x.won}. Fights after laning, two or more kills ahead, with a tower or objective in the minute after`] : null,
    ]));
  }
  function macroTotals(known) {
    const sum = (f) => known.reduce((n, m) => n + f(m.f), 0);
    return { deaths: sum((f) => (f.dk || []).reduce((a, b) => a + b, 0)), cost: sum((f) => f.dc[0]), major: sum((f) => f.dc[1]), down: sum((f) => f.dc[2]), won: sum((f) => f.wf?.[0] || 0), used: sum((f) => f.wf?.[1] || 0) };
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
    const sum = (k) => per(withTl.reduce((n, m) => n + (m.f[k] || 0), 0));
    return card("How you die", plural(withTl.length, "game") + " with a timeline",
      h("div", { class: "dm-cols" },
        h("div", {}, h("h4", {}, "What happened"),
          ...DEATH_KINDS.map(([, label, color], i) => bar(label, totals[i], Math.max(1, ...totals), color))),
        h("div", {}, h("h4", {}, "When ganks and roams catch you"), ...buckets.map((b) => bar(`${b.label} min`, b.n, peakB))),
        h("div", {}, h("h4", {}, "Where they catch you"), ...zones.map((z) => bar(z.z[0].toUpperCase() + z.z.slice(1), z.n, peakZ)))),
      all && laning ? h("p", { class: "dim note" }, `While laning, ${Math.round((100 * (totals[0] + totals[1])) / laning)}% of your deaths are ganks or roams.`) : null,
      all ? null : h("p", { class: "dim note" }, "No deaths in these games."),
      h("h4", {}, "Per game"),
      strip([
        [sum("ov"), "Deaths right after a kill"],
        [sum("dp"), "Deaths on their side"],
        wp !== null ? [wp.toFixed(1), "Wards placed"] : null,
        c10 !== null ? [(c10 >= 0 ? "+" : "−") + Math.abs(c10).toFixed(1), "CS lead at 10", c10 >= 0.05 ? "up" : c10 <= -0.05 ? "down" : ""] : null,
        rm !== null ? [rm.toFixed(1), "Minutes roaming while laning"] : null,
      ]));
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
.dm-cost { margin-top: 1px; font-size: 12.5px; }
.dm-cost b { font-weight: 550; }
.dm-list li.dm-fight { grid-template-columns: 44px minmax(0, 1fr) auto; }
.dm-list button { padding: 2px 10px; min-height: 0; font-size: 12px; }
.dm-habits { display: grid; grid-template-columns: repeat(auto-fill, minmax(130px, 1fr)); gap: 14px 16px; margin-top: 14px; }
.dm-hb { display: grid; gap: 2px; }
.dm-hb b { font-size: 18px; font-weight: 600; }
.dm-hb span { font-size: 12px; color: var(--dim); }
.dm-cols { display: grid; gap: 20px 32px; }
@container (min-width: 720px) { .dm-cols { grid-template-columns: repeat(3, minmax(0, 1fr)); } }
.dm-cols + .note { margin: 14px 0 0; }
.dm-cols h4 { margin: 0 0 8px; font-size: 13px; font-weight: 600; color: var(--dim); }
.dm-bar { display: grid; grid-template-columns: 96px minmax(0, 1fr) 28px; gap: 8px; align-items: center; font-size: 12.5px; margin: 4px 0; }
.dm-track { height: 8px; border-radius: 4px; background: var(--s3, rgba(127,127,127,.15)); overflow: hidden; }
.dm-track i { display: block; height: 100%; background: var(--text); opacity: .7; border-radius: 4px; }
.dm-bar b { text-align: right; font-weight: 600; }

.ins-filters { display: flex; align-items: center; gap: 8px; margin-bottom: 14px; }
.ins-filters select { flex: none; width: auto; max-width: 200px; }
[role=tablist] > [role=tab] { scroll-margin: 72px 24px; }
.ins-count { margin-left: auto; padding-left: 8px; font-size: 13px; white-space: nowrap; }
@media (max-width: 640px) { .ins-filters { overflow-x: auto; scrollbar-width: none; margin-top: 10px; } .ins-filters::-webkit-scrollbar { display: none; } .ins-count { display: none; } }
.ins-strip { display: flex; flex-wrap: wrap; gap: 14px 0; }
.ins-strip > div { display: flex; flex-direction: column; gap: 2px; flex: 1 1 auto; min-width: 128px; padding: 0 20px; border-left: 1px solid var(--line); }
.ins-strip > div:first-child { padding-left: 0; border-left: 0; }
.ins-strip b { font-size: 21px; font-weight: 550; line-height: 1.25; white-space: nowrap; }
.ins-strip span, .ins-strip small { font-size: 12px; color: var(--dim); }
@container (max-width: 560px) { .ins-strip { display: grid; grid-template-columns: 1fr 1fr; gap: 14px 16px; } .ins-strip > div { padding: 0; border: 0; min-width: 0; } .ins-strip b { font-size: 18px; white-space: normal; } }
@container (max-width: 420px) { .ins-metrics .ins-mhead > span:first-child { flex-basis: 100%; } .ins-metrics .ins-mhead { row-gap: 0; } }
.ins-table { width: 100%; border-collapse: collapse; font-size: 14px; }
.ins-table :is(th, td) { height: 36px; padding: 0 0 0 12px; border-top: 1px solid var(--line); text-align: right; font-weight: 400; }
.ins-table :is(th, td):first-child { padding-left: 0; text-align: left; }
.ins-table td:nth-child(2) { font-weight: 600; }
.ins-table tr:first-child th { height: 24px; border-top: 0; font-size: 12px; }
.ins-table tr:first-child th:not(.up, .down) { color: var(--dim); }
.ins-seg { display: flex; gap: 2px; overflow-x: auto; scrollbar-width: none; padding: 3px; background: var(--glass, var(--s1)); border: 1px solid var(--line); border-radius: 12px; max-width: 100%; }
.ins-seg::-webkit-scrollbar { display: none; }
.ins-seg button { flex: none; min-height: 32px; background: transparent; border: 0; color: var(--dim); padding: 0 12px; border-radius: 9px; font-size: 13px; font-weight: 550; cursor: pointer; }
.ins-seg button.on { background: var(--s3); color: var(--text); }
.ins-sub .ins-seg { padding: 2px; }
.ins-sub .ins-seg button { min-height: 28px; padding: 0 10px; font-size: 12.5px; }
.ins-card > h3 { display: flex; flex-wrap: wrap; align-items: baseline; gap: 2px 10px; margin: 0 0 10px; font-size: 16px; }
.ins-body > * + * { margin-top: 12px; }
.ins-lead-sum { margin: 0 0 10px; font-size: 13.5px; line-height: 1.5; color: var(--dim); }
.ins-lead-sum b { color: var(--text); } .ins-lead-sum b.down { color: var(--down); }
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
@media (max-width: 640px) { .pf-ch { grid-template-columns: minmax(0, 1.3fr) minmax(70px, 1.4fr) repeat(3, minmax(40px, .6fr)); gap: 8px; font-size: 12.5px; } .pf-who .ins-ic { display: none; } .pf-chh { white-space: normal; align-items: end; font-size: 11px; line-height: 1.25; } }
.ins-card h4 { margin: 18px 0 6px; font-size: 13px; font-weight: 600; color: var(--dim); }
.ins-card h3 .r { margin-left: auto; font-weight: 500; font-size: 12.5px; text-align: right; }
.ins-sub { display: flex; margin-bottom: 8px; }
.ins-two { display: grid; gap: 18px 20px; }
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
.ins-card > h3 + h4, .ins-card > h3 + div > h4:first-child, .ins-two h4, .dm-cols h4 { margin-top: 0; }
.ins-chart { display: block; width: 100%; margin-top: 6px; overflow: visible; }
.ins-banded { position: relative; margin-top: 6px; } .ins-banded .ins-chart { margin: 0; }
.ins-band-n { position: absolute; right: 0; transform: translateY(-100%); font-size: 11px; line-height: 14px; color: var(--dim); pointer-events: none; }
.ins-chart polyline { fill: none; stroke: var(--accent); stroke-width: 2; }
.ins-chart polygon { fill: var(--accent); opacity: .08; }
.ins-plot { position: relative; margin-top: 6px; } .ins-plot .ins-chart { margin: 0; }
.ins-end { position: absolute; right: -4px; width: 8px; height: 8px; margin-top: -4px; border-radius: 50%; background: var(--accent); box-shadow: 0 0 0 2px var(--s1); }
.ins-chart .ref { stroke: var(--dim); stroke-dasharray: 3 4; opacity: .6; }
.ins-chart .band { stroke: var(--line); }
.ins-axis { display: flex; justify-content: space-between; color: var(--faint); font-size: 11px; margin-top: 4px; }
.ins-metrics { display: grid; grid-template-columns: 1fr 1fr; gap: 14px 16px; margin-top: 14px; }
.ins-metric .ins-mhead, .ins-rank .ins-mhead { display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap; font-size: 13px; color: var(--dim); }
.ins-metric .ins-mhead b, .ins-rank .ins-mhead b { color: var(--text); font-size: 16px; font-weight: 600; }
.ins-ranks { display: grid; gap: 20px 32px; margin-top: 18px; }
@container (min-width: 720px) { .ins-ranks:has(> :nth-child(2)) { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
.ins-rank h4 { margin-top: 0; }
.ins-notes { list-style: none; margin: 0; padding: 0; }
.ins-notes li { padding: 8px 0 8px 18px; border-top: 1px solid var(--line); position: relative; font-size: 14px; line-height: 1.45; }
.ins-notes li:first-child { border-top: 0; }
.ins-notes li::before { content: ""; position: absolute; left: 2px; top: 15px; width: 7px; height: 7px; border-radius: 50%; background: var(--accent); }
.ins-notes li.tone-up::before { background: var(--up); } .ins-notes li.tone-down::before { background: var(--down); }
.ins-note-k { display: flex; align-items: center; gap: 10px; margin-top: 2px; font-size: 12px; }
.ins-note-k .ins-note-go { min-height: 0; padding: 2px 6px; font-size: 12px; font-weight: 550; text-decoration: underline; text-decoration-color: var(--line2); text-underline-offset: 3px; }
.ins-empty { font-size: 13px; padding: 4px 0; }
.ins-more { margin-top: 6px; }
.ins-card { container-type: inline-size; }
.lp-champs { display: grid; gap: 0 32px; font-size: 13px; }
@container (min-width: 720px) { .lp-champs { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
.lp-champs > div { display: grid; grid-template-columns: minmax(0, 1fr) auto 80px; gap: 10px; align-items: baseline; padding: 6px 0; border-top: 1px solid var(--line); }
.lp-champs b { text-align: right; }
@container (min-width: 520px) { .ins-two { grid-template-columns: 1fr 1fr; } }
.ins-cols { display: grid; gap: 12px; align-items: start; }
.ins-cols > div { display: flex; flex-direction: column; gap: 12px; min-width: 0; }
@media (min-width: 1000px) { .ins-cols { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); } }
.ins-results { display: flex; flex-wrap: wrap; gap: 3px; }
.ins-results i { width: 14px; height: 22px; border-radius: 3px; background: var(--track); }
.ins-results i.w { background: var(--up); } .ins-results i.l { background: var(--down); opacity: .8; }
.ins-h4r { float: right; font-weight: 500; }
.ins-ladder + .ins-ladder { margin-top: 22px; padding-top: 6px; border-top: 1px solid var(--line); }
.ins-results i { flex: 1 1 10px; max-width: 22px; }

.gs-plot { position: relative; height: 104px; }
.gs-plot:empty { height: 0; }
.gs-plot.seek { cursor: pointer; } .gs-plot { touch-action: pan-y; }
.gs-plot svg { display: block; width: 100%; height: 100%; overflow: visible; }
.gs-plot polyline { fill: none; stroke-width: 2; stroke-linejoin: round; vector-effect: non-scaling-stroke; }
.gs-up { stroke: var(--up); } .gs-down { stroke: var(--down); }
.gs-zero { stroke: var(--line2); vector-effect: non-scaling-stroke; }
.gs-dot { position: absolute; width: 10px; height: 10px; margin: -5px 0 0 -5px; border-radius: 50%; background: var(--text); box-shadow: 0 0 0 3px var(--s1); pointer-events: none; }
.gs-dot.up { background: var(--up); } .gs-dot.down { background: var(--down); }
.gs-cursor { position: absolute; inset-block: 0; width: 1px; background: var(--dim); opacity: .6; pointer-events: none; }
.gs-marks { position: relative; height: 9px; margin-top: 4px; }
.gs-marks i { position: absolute; top: 1px; width: 7px; height: 7px; margin-left: -3.5px; border-radius: 2px; transform: rotate(45deg); background: var(--gs-gold, #c08532); }
.gs-marks i.theirs { background: transparent; box-shadow: inset 0 0 0 1.5px var(--gs-gold, #c08532); }
.gs-axis { display: flex; justify-content: space-between; margin-top: 6px; font-size: 12px; color: var(--dim); }
.gs-faces { --gs: 34px; position: relative; height: 65px; margin-top: 4px; }
.gs-faces.many { --gs: 30px; }
.gs-stems { position: absolute; inset: 0; width: 100%; height: 100%; overflow: visible; pointer-events: none; }
.gs-stems path { fill: none; stroke: var(--line2); }
:root:root:root .gs-face.gs-face { position: absolute; width: var(--gs); height: var(--gs); min-height: 0; margin: 0 0 0 calc(var(--gs) / -2); padding: 0; border: 0; border-radius: 10px; background: var(--s1); box-shadow: 0 0 0 2px var(--up); transition: transform .16s cubic-bezier(.2, .8, .2, 1); }
:root:root:root .gs-face.gs-face.death { box-shadow: 0 0 0 2px var(--down); }
.gs-face::after { content: ""; position: absolute; inset: -5px; }
.gs-face .champ { width: 100%; height: 100%; border-radius: 10px; background-size: 112%; pointer-events: none; }
.gs-face.death .champ { filter: grayscale(.75); }
.gs-face:is(.off, :disabled) > * { opacity: .5; }
:root:root:root .gs-face.gs-face:is(.off, :disabled) { opacity: 1; box-shadow: 0 0 0 2px color-mix(in srgb, var(--up) 45%, var(--s1)); }
:root:root:root .gs-face.gs-face.death:is(.off, :disabled) { box-shadow: 0 0 0 2px color-mix(in srgb, var(--down) 45%, var(--s1)); }
.gs-face > :is(.badge-ev, .ev-badge, .gs-n) { position: absolute; right: -6px; bottom: -6px; width: 17px; height: 17px; border-radius: 6px; box-shadow: 0 0 0 2px var(--s1); }
.gs-face > :is(.badge-ev, .ev-badge) .ico { width: 10px; height: 10px; }
.gs-face > .gs-n { width: auto; min-width: 20px; padding: 0 3px; display: grid; place-items: center; font-size: 11px; font-weight: 700; background: var(--text); color: var(--bg, var(--night)); }
/* A multikill: one circle, a slice for each champion, a little larger. */
.gs-face.multi { --gs: 42px; } .many .gs-face.multi { --gs: 38px; }
:root:root:root .gs-face.gs-face.multi { border-radius: 50%; }
.gs-split { position: relative; display: block; width: 100%; height: 100%; border-radius: 50%; overflow: hidden; background: var(--s1); }
.gs-split > span { position: absolute; inset: 0; }
.gs-split i { position: absolute; }
.gs-face.multi > .gs-n { right: -3px; bottom: -5px; }
:root .gs-split.gs-split.gs-split .champ { display: grid; width: 100%; height: 100%; border-radius: 0; filter: none; }
@media (hover: hover) { :root:root:root .gs-face.gs-face:hover:not(:disabled) { transform: translateY(-3px); z-index: 2; } }
@media (prefers-reduced-motion: reduce) { .gs-face { transition: none !important; } }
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

  // ------------------------------------------------------------ the game as a picture
  /** Where faces `size` wide go on a line `w` wide, given where each wants to
   *  be (in order): as few rows as keep every face near its own time.
   *  Returns [{ x, row }], x being the face's centre. */
  function layoutFaces(want, w, size) {
    const room = size + 10, lo = size / 2, hi = Math.max(lo, w - size / 2);
    const goal = want.map((x) => clampTo(x, lo, hi));
    let best = null;
    for (let rows = 1; rows <= 6; rows++) {
      // Each face takes the highest row with room at its time, else the one freed first.
      const free = Array(rows).fill(-Infinity), row = goal.map((x) => {
        let r = free.findIndex((f) => f <= x + 1);
        if (r < 0) r = free.indexOf(Math.min(...free));
        free[r] = Math.max(x, free[r]) + room;
        return r;
      });
      // Within a row, faces that would touch spread evenly around their times.
      const x = Array(goal.length);
      let fits = true;
      for (let r = 0; r < rows; r++) {
        const mine = goal.map((_, i) => i).filter((i) => row[i] === r), groups = [];
        if (mine.length && (mine.length - 1) * room > hi - lo + 1) { fits = false; break; }
        for (const i of mine) {
          groups.push({ sum: goal[i], ids: [i] });
          for (;;) {
            const b = groups[groups.length - 1], a = groups[groups.length - 2], wide = (b.ids.length - 1) * room;
            b.start = clampTo(b.sum / b.ids.length - wide / 2, lo, hi - wide);
            if (!a || a.start + a.ids.length * room <= b.start + 0.01) break;
            a.sum += b.sum; a.ids.push(...b.ids); groups.pop();
          }
        }
        for (const g of groups) g.ids.forEach((id, k) => { x[id] = g.start + k * room; });
      }
      if (!fits) continue;
      const off = Math.max(0, ...x.map((v, i) => Math.abs(v - goal[i])));
      if (!best || off < best.off - 1) best = { off, out: x.map((v, i) => ({ x: v, row: row[i] })) };
      if (off <= size * 0.8) break; // near enough to its time to read as there
    }
    // More faces than six rows hold: spread them evenly.
    return best ? best.out : want.map((_, i) => ({ x: lo + (hi - lo) * i / Math.max(1, want.length - 1), row: i % 6 }));
  }
  const clampTo = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

  /** Where slice `i` of `n` in a circle lies, in percent of its box: the
   *  outline, and the square its portrait fills so the face is in view.
   *  Two are halves side by side; three meet in a Y; four are quarters. */
  function slice(i, n) {
    const turn = 360 / n, from = (n === 2 ? 90 : 270 - turn) + i * turn, points = [[50, 50]];
    for (let k = 0; k <= 12; k++) {
      const a = ((from + (turn * k) / 12) * Math.PI) / 180;
      points.push([50 + 50 * Math.cos(a), 50 + 50 * Math.sin(a)]);
    }
    const xs = points.map((p) => p[0]), ys = points.map((p) => p[1]);
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys), side = Math.max(x1 - x0, y1 - y0);
    const mid = ((from + turn / 2) * Math.PI) / 180;
    return { points, side, left: (x0 + x1 - side) / 2, top: (y0 + y1 - side) / 2, out: [Math.cos(mid), Math.sin(mid)] };
  }
  /** Several portraits as one circle, a slice each, clockwise from the left. */
  function splitFace(portraits) {
    return h("span", { class: "gs-split" }, ...portraits.map((p, i) => {
      const s = slice(i, portraits.length);
      return h("span", { style: `clip-path:polygon(${s.points.map(([x, y]) => `${x.toFixed(1)}% ${y.toFixed(1)}%`).join(",")});transform:translate(${s.out.map((v) => (v * 0.9).toFixed(2) + "px").join(",")})` },
        h("i", { style: `left:${s.left.toFixed(1)}%;top:${s.top.toFixed(1)}%;width:${s.side.toFixed(1)}%;height:${s.side.toFixed(1)}%` }, p));
    }));
  }

  let strips = 0;
  /** The whole game in one picture: the gold lead over time, objectives on
   *  its edge, and the champions I killed or died to standing under the
   *  moment it happened. `points` ({ t, v }), `moments` ({ t, death }) and
   *  `marks` ({ t, ours, label }) share one clock; `length` is its end.
   *  o.face(x): a moment's nodes; o.label(x): its words; o.off(x): faded;
   *  o.disabled(x); o.onPick(x); o.onSeek(t); o.onHover(point or null, x, y);
   *  o.onFace(x or null, element); o.tick(t): an axis label; o.ticks: how many. */
  function gameStrip({ points, length, moments, marks = [], ...o }) {
    const n = ++strips, W = 1000, H = 100, len = Math.max(length, 1);
    const X = (t) => clampTo(t / len, 0, 1);
    const plot = h("div", { class: "gs-plot" + (o.onSeek ? " seek" : "") });
    if (points.length > 1) {
      const lo = Math.min(0, ...points.map((p) => p.v)), hi = Math.max(0, ...points.map((p) => p.v));
      const pad = (hi - lo) * 0.1 || 500;
      const Y = (v) => H - ((v - (lo - pad)) / ((hi + pad) - (lo - pad))) * H;
      const zero = Y(0).toFixed(1), last = points[points.length - 1];
      const line = points.map((p) => `${(X(p.t) * W).toFixed(1)},${Y(p.v).toFixed(1)}`).join(" ");
      const area = `${(X(points[0].t) * W).toFixed(1)},${zero} ${line} ${(X(last.t) * W).toFixed(1)},${zero}`;
      const fade = (id, y1, y2, c) => `<linearGradient id="${id}" x1="0" x2="0" y1="${y1}" y2="${y2}"><stop offset="0" style="stop-color:var(${c})" stop-opacity=".32"/><stop offset="1" style="stop-color:var(${c})" stop-opacity=".03"/></linearGradient>`;
      plot.innerHTML = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true"><defs>
        <clipPath id="gs${n}a"><rect width="${W}" height="${zero}"/></clipPath><clipPath id="gs${n}b"><rect y="${zero}" width="${W}" height="${H}"/></clipPath>
        ${fade(`gs${n}u`, 0, 1, "--up")}${fade(`gs${n}d`, 1, 0, "--down")}</defs>
        <polygon points="${area}" fill="url(#gs${n}u)" clip-path="url(#gs${n}a)"/><polygon points="${area}" fill="url(#gs${n}d)" clip-path="url(#gs${n}b)"/>
        <line x1="0" x2="${W}" y1="${zero}" y2="${zero}" class="gs-zero"/>
        <polyline points="${line}" class="gs-up" clip-path="url(#gs${n}a)"/><polyline points="${line}" class="gs-down" clip-path="url(#gs${n}b)"/></svg>`;
      const dot = (cls, p) => h("i", { class: `gs-dot ${cls} ${p.v > 0 ? "up" : p.v < 0 ? "down" : ""}`, "aria-hidden": "true", style: `left:${100 * X(p.t)}%;top:${Y(p.v)}%` });
      plot.append(dot("end", last));
      if (o.onHover || o.onSeek) {
        const cursor = h("i", { class: "gs-cursor", hidden: true });
        let shown = null;
        plot.append(cursor);
        const at = (e) => { const r = plot.getBoundingClientRect(); return clampTo((e.clientX - r.left) / Math.max(1, r.width), 0, 1) * len; };
        const move = (e) => {
          const t = at(e), p = points.reduce((a, b) => (Math.abs(b.t - t) < Math.abs(a.t - t) ? b : a));
          cursor.hidden = false;
          cursor.style.left = 100 * X(p.t) + "%";
          shown?.remove();
          plot.append(shown = dot("here", p));
          o.onHover?.(p, e.clientX, plot.getBoundingClientRect().top);
        };
        const stop = () => { cursor.hidden = true; shown?.remove(); shown = null; o.onHover?.(null); };
        plot.addEventListener("pointerdown", (e) => { if (e.pointerType !== "mouse") { plot.setPointerCapture(e.pointerId); move(e); } });
        plot.addEventListener("pointermove", (e) => { if (e.pointerType === "mouse" || plot.hasPointerCapture(e.pointerId)) move(e); });
        for (const ev of ["pointerup", "pointercancel"]) plot.addEventListener(ev, (e) => { if (e.pointerType !== "mouse") stop(); });
        plot.addEventListener("pointerleave", (e) => { if (e.pointerType === "mouse") stop(); });
        if (o.onSeek) plot.addEventListener("click", (e) => o.onSeek(at(e)));
      }
    }
    const edge = marks.length ? h("div", { class: "gs-marks" }, ...marks.map((m) => h("i", { class: m.ours ? "ours" : "theirs", title: m.label, style: `left:${100 * X(m.t)}%` }))) : null;
    const ns = "http://www.w3.org/2000/svg", stems = document.createElementNS(ns, "svg");
    stems.setAttribute("class", "gs-stems");
    stems.setAttribute("aria-hidden", "true");
    const faces = moments.map((x) => {
      const b = h("button", { type: "button", class: `gs-face ${x.death ? "death" : "kill"}${x.all?.length > 1 ? " multi" : ""}${o.off?.(x) ? " off" : ""}`, disabled: !!o.disabled?.(x), "aria-label": o.label(x), onclick: () => o.onPick(x) }, ...o.face(x));
      if (o.onFace) {
        for (const ev of ["mouseenter", "focus"]) b.addEventListener(ev, () => o.onFace(x, b));
        for (const ev of ["mouseleave", "blur"]) b.addEventListener(ev, () => o.onFace(null, b));
      } else b.title = o.label(x);
      return b;
    });
    const row = h("div", { class: "gs-faces" + (faces.length > 16 ? " many" : "") }, stems, ...faces);
    const place = () => {
      const w = row.clientWidth;
      if (!w || !faces.length) return;
      const size = Math.min(...faces.map((f) => f.offsetWidth)), step = size + 9, want = moments.map((x) => X(x.t) * w);
      const at = layoutFaces(want, w, size);
      row.style.height = 22 + step * (1 + Math.max(...at.map((a) => a.row))) + "px";
      stems.replaceChildren(...at.map((a, i) => {
        const p = document.createElementNS(ns, "path");
        p.setAttribute("d", `M${want[i].toFixed(1)} 0V6L${a.x.toFixed(1)} 14V${18 + a.row * step}`);
        return p;
      }));
      faces.forEach((f, i) => { f.style.left = at[i].x + "px"; f.style.top = 18 + at[i].row * step + (size - f.offsetHeight) / 2 + "px"; });
    };
    new ResizeObserver(place).observe(row);
    const ticks = (o.ticks || 5) - 1;
    return h("div", { class: "game-strip" }, plot, edge,
      h("div", { class: "gs-axis num" }, ...Array.from({ length: ticks + 1 }, (_, i) => h("span", {}, o.tick(len * i / ticks)))),
      faces.length ? row : null);
  }

  return { gameStrip, layoutFaces, slice, splitFace, render, ladder, rankName, rec, sessionsOf, card, h, highlights, deathsCard, fightsCard, takenText, DEATH_KINDS, LEAD_ROWS, rankLpCard, findings, queueName, queueOf, inQueue, defaultQueue, opponents };
})();
