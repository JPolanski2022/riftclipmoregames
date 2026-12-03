// Links to League stats and guide sites, shared by both looks of the
// library window. Each site's link format was checked against the live
// site; a site without a page for something returns null for it.
/* exported RC_LINKS */
"use strict";

const RC_LINKS = (() => {
  // The League client's region ("NA", "na1", "EUW1", ...) as op.gg-style
  // codes (also used by League of Graphs and Porofessor) and as Riot
  // platform ids (used by u.gg).
  const CODES = {
    na: ["na", "na1"], na1: ["na", "na1"], euw: ["euw", "euw1"], euw1: ["euw", "euw1"], eune: ["eune", "eun1"], eun1: ["eune", "eun1"],
    kr: ["kr", "kr"], jp: ["jp", "jp1"], jp1: ["jp", "jp1"], br: ["br", "br1"], br1: ["br", "br1"], lan: ["lan", "la1"], la1: ["lan", "la1"],
    las: ["las", "la2"], la2: ["las", "la2"], oce: ["oce", "oc1"], oc1: ["oce", "oc1"], tr: ["tr", "tr1"], tr1: ["tr", "tr1"], ru: ["ru", "ru"],
    me: ["me", "me1"], me1: ["me", "me1"], sg: ["sg", "sg2"], sg2: ["sg", "sg2"], tw: ["tw", "tw2"], tw2: ["tw", "tw2"], vn: ["vn", "vn2"],
    vn2: ["vn", "vn2"], ph: ["ph", "ph2"], ph2: ["ph", "ph2"], th: ["th", "th2"], th2: ["th", "th2"],
  };
  const region = (r) => CODES[(r || "").trim().toLowerCase()] || CODES.na;
  const enc = encodeURIComponent;
  /** "Name#TAG" → [name, tag], or null without a tag. */
  const split = (riotId) => {
    const i = (riotId || "").lastIndexOf("#");
    if (i <= 0) return null;
    const name = riotId.slice(0, i).trim(), tag = riotId.slice(i + 1).trim();
    return name && tag ? [name, tag] : null;
  };

  // ------------------------------------------------------------ players

  const PLAYER_SITES = [
    { id: "opgg", name: "op.gg", profile: (r, n, t) => `https://www.op.gg/summoners/${region(r)[0]}/${enc(n)}-${enc(t)}` },
    { id: "ugg", name: "u.gg", profile: (r, n, t) => `https://u.gg/lol/profile/${region(r)[1]}/${enc(n.toLowerCase())}-${enc(t.toLowerCase())}/overview` },
    { id: "log", name: "League of Graphs", profile: (r, n, t) => `https://www.leagueofgraphs.com/summoner/${region(r)[0]}/${enc(n)}-${enc(t)}` },
    { id: "moba", name: "Mobalytics", profile: (r, n, t) => `https://mobalytics.gg/lol/profile/${region(r)[0]}/${enc(n)}-${enc(t)}/overview` },
    { id: "poro", name: "Porofessor (live game)", profile: (r, n, t) => `https://porofessor.gg/live/${region(r)[0]}/${enc(n)}-${enc(t)}` },
  ];

  /** A player's page on a site; null without a full Riot ID. */
  function profile(site, reg, riotId) {
    const s = PLAYER_SITES.find((x) => x.id === site);
    const id = split(riotId);
    return s && id ? s.profile(reg, id[0], id[1]) : null;
  }

  /** Several players on one page: op.gg's or u.gg's multi-search; null without names. */
  function team(site, reg, riotIds) {
    const ids = riotIds.map(split).filter(Boolean);
    if (!ids.length) return null;
    if (site === "ugg") return `https://u.gg/lol/multisearch?summoners=${enc(ids.map(([n, t]) => `${n}-${t}`).join(","))}&region=${region(reg)[1]}`;
    return `https://www.op.gg/multisearch/${region(reg)[0]}?summoners=${enc(ids.map(([n, t]) => `${n}#${t}`).join(","))}`;
  }

  // ------------------------------------------------------------ champions

  /** "Kai'Sa" → "kaisa", "Nunu & Willump" → "nunu", "Renata Glasc" → "renata". */
  const slug = (champion) => {
    const s = nameOf(champion).toLowerCase().replace(/[^a-z0-9]/g, "");
    return { nunuwillump: "nunu", renataglasc: "renata" }[s] || s;
  };
  // The client's positions as each site names them.
  const UGG_ROLE = { top: "top", jungle: "jungle", middle: "mid", bottom: "adc", utility: "support" };
  const OPGG_ROLE = { top: "top", jungle: "jungle", middle: "mid", bottom: "adc", utility: "support" };
  const LOLA_LANE = { top: "top", jungle: "jungle", middle: "middle", bottom: "bottom", utility: "support" };
  // A champion is its display name, or { name, key } with Riot's id
  // ("Kaisa", "MonkeyKing"), which op.gg and Onetricks.gg use in links.
  const nameOf = (c) => (c && typeof c === "object" ? c.name : c) || "";
  const keyOf = (c) => (c && typeof c === "object" && c.key) || "";
  const KEYS = { wukong: "MonkeyKing", nunuwillump: "Nunu", renataglasc: "Renata", kaisa: "Kaisa", khazix: "Khazix", chogath: "Chogath",
    velkoz: "Velkoz", belveth: "Belveth", leblanc: "Leblanc", reksai: "RekSai", ksante: "KSante", kogmaw: "KogMaw", drmundo: "DrMundo" };
  /** Riot's id: from the client when known, else worked out from the name. */
  const riotKey = (c) => keyOf(c) || KEYS[nameOf(c).toLowerCase().replace(/[^a-z0-9]/g, "")] || nameOf(c).replace(/[^A-Za-z0-9]/g, "");
  const opggSlug = (c) => riotKey(c).toLowerCase();
  const ONETRICKS_ROLE = { top: "top", jungle: "jungle", middle: "mid", bottom: "bot", utility: "supp" };
  /** "?role=…" for Onetricks.gg; build pages show mid without one. */
  const onetricksRole = (pos, build) => {
    const r = ONETRICKS_ROLE[pos];
    return !r || (build && r === "mid") ? "" : `?role=${r}`;
  };
  const onetricksName = riotKey;

  // Each site: a build or guide page, a matchup page (my champion against
  // the enemy), and a counters page; null where the site has none.
  const CHAMP_SITES = [
    { id: "opgg", name: "op.gg",
      build: (c, pos) => `https://op.gg/lol/champions/${opggSlug(c)}/build${OPGG_ROLE[pos] ? "/" + OPGG_ROLE[pos] : ""}`,
      matchup: (c, o, pos) => `https://op.gg/lol/champions/${opggSlug(c)}/counters${OPGG_ROLE[pos] ? "/" + OPGG_ROLE[pos] : ""}?target_champion=${opggSlug(o)}`,
      counters: (c, pos) => `https://op.gg/lol/champions/${opggSlug(c)}/counters${OPGG_ROLE[pos] ? "/" + OPGG_ROLE[pos] : ""}` },
    { id: "ugg", name: "u.gg",
      build: (c, pos) => `https://u.gg/lol/champions/${slug(c)}/build${UGG_ROLE[pos] ? "/" + UGG_ROLE[pos] : ""}`,
      matchup: (c, o) => `https://u.gg/lol/champions/${slug(c)}/build?opp=${slug(o)}`,
      counters: (c) => `https://u.gg/lol/champions/${slug(c)}/counter` },
    { id: "mobalytics", name: "Mobalytics",
      build: (c, pos) => `https://mobalytics.gg/lol/champions/${slug(c)}/build${OPGG_ROLE[pos] ? "/" + OPGG_ROLE[pos] : ""}`,
      matchup: (c, o, pos) => `https://mobalytics.gg/lol/champions/${slug(c)}/counters/${OPGG_ROLE[pos] || "mid"}/vs-${slug(o)}`,
      counters: (c, pos) => `https://mobalytics.gg/lol/champions/${slug(c)}/counters${OPGG_ROLE[pos] ? "/" + OPGG_ROLE[pos] : ""}` },
    { id: "lolalytics", name: "Lolalytics",
      build: (c, pos) => `https://lolalytics.com/lol/${slug(c)}/build/${LOLA_LANE[pos] ? "?lane=" + LOLA_LANE[pos] : ""}`,
      matchup: (c, o) => `https://lolalytics.com/lol/${slug(c)}/vs/${slug(o)}/build/`,
      counters: (c) => `https://lolalytics.com/lol/${slug(c)}/counters/` },
    { id: "coachless", name: "Coachless",
      build: (c) => `https://coachless.gg/builds/${slug(c)}`,
      matchup: null, counters: null },
    { id: "mobafire", name: "MOBAFire",
      build: (c) => `https://www.mobafire.com/league-of-legends/${slug(c)}-guide`,
      matchup: null, counters: null },
    // Onetricks.gg's role names: top, jungle, mid, bot, supp ("support"
    // gives a 404). On build pages mid is the plain page, without a role.
    { id: "onetricks", name: "Onetricks.gg",
      build: (c, pos) => `https://www.onetricks.gg/champions/builds/${onetricksName(c)}${onetricksRole(pos, true)}`,
      matchup: (c, o, pos) => `https://www.onetricks.gg/champions/builds/${onetricksName(c)}?matchup=${onetricksName(o)}${onetricksRole(pos, true).replace("?", "&")}`,
      counters: (c, pos) => `https://www.onetricks.gg/champions/counter/${onetricksName(c)}${onetricksRole(pos, false)}` },
  ];

  /** `kind` is "build", "matchup" or "counters"; null when the site has no such page. */
  function champ(site, kind, champion, opponent, position) {
    const s = CHAMP_SITES.find((x) => x.id === site);
    if (!s || !nameOf(champion) || !s[kind] || (kind === "matchup" && !nameOf(opponent))) return null;
    return s[kind](champion, kind === "matchup" ? opponent : position, position);
  }

  return { PLAYER_SITES, CHAMP_SITES, profile, team, champ, split };
})();
