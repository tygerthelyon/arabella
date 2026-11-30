/* StockFisher client for Buzz Drill Database mode.
 * Pure, self-contained module: text folding / answer parsing (matching qbr/text.py),
 * FNV-1a sharded stock-index loader, local /api/qbr/profile + /api/qbr/anki-status hooks,
 * compact & full Stock Clues card renderer, and DOM-safe inline stock-clue highlighter.
 */
(function (global) {
  "use strict";

  // ---------- text folding & answer parsing (ported from qbr/text.py) ----------
  var ODD = {
    "\u00f8": "o", "\u00d8": "O", "\u0142": "l", "\u0141": "L",
    "\u0111": "d", "\u0110": "D", "\u00df": "ss", "\u00e6": "ae",
    "\u00c6": "AE", "\u0153": "oe", "\u0152": "OE", "\u00fe": "th",
    "\u00de": "Th", "\u00f0": "d", "\u00d0": "D", "\u0131": "i"
  };
  var ODD_RE = /[\u00f8\u00d8\u0142\u0141\u0111\u0110\u00df\u00e6\u00c6\u0153\u0152\u00fe\u00de\u00f0\u00d0\u0131]/g;
  var ART_RE = /^(?:the|a|an)\s+/;
  var TAG_RE = /\s*<[^<>]{0,60}>\s*$/;
  var GUIDE_RE = /\s*\(\s*(?:["\u201c][^"\u201c\u201d()]{1,90}["\u201d]|(?:uh\s+)+(?=[A-Za-z-]*[A-Z]{2})[A-Za-z-\s]{3,60}|(?=[A-Za-z-\s]*-[A-Za-z-\s]*)(?=[A-Za-z-\s]*[A-Z]{2})[A-Za-z]+(?:-[A-Za-z]+)+(?:\s+[A-Za-z]+(?:-[A-Za-z]+)*)*)\s*\)/g;
  var INNER_RE = /^([^\[(]+?)\s*\(([^()\[\]]{1,40})\)\s*([^\s\[(][^\[(]*)/;
  var POS_RE = /^(?:or|accept|also accept|accept also|also|and accept)\b[:,]?\s*/i;
  var NEG_RE = /^(?:prompt|anti-?prompt|do not|don'?t|reject|but do not|but prompt|not)\b/i;
  var WHEN_RE = /^(?:before|after|until|once|for)\b.*(?:,|\b(?:read|mentioned|mention|given)\b["\u201d']?)\s*$/i;
  var TRAIL_RE = /\s+(?:until|before|after|in place of|instead of|if|since|because|but|by asking|once)\b.*$/i;
  var VAGUE_RE = /\b(?:either|any|word forms?|equivalents?|synonyms?|answers?|descriptions?|clear[- ]knowledge|underlined|anything|translations?|reasonable|similar|indicating|mentioning|referring)\b/i;
  var UNDERLINED_META_RE = /^(?:either|any|both)\s+underlined?\s+(?:parts?|words?|names?|portions?|sections?|answers?|terms?)$/i;
  var DIRECTIVE_RE = /\b(?:do\s+not|don'?t|reject|anti-?prompt|prompt|also\s+accept|accept)\b/gi;
  var CONTINUES_RE = /\b(?:do\s+not|don'?t|not|never|or|nor|and|but)\s*$/i;
  var OR_RE = /,?\s+or\s+/;
  var ASIDE = {
    otherwise: 1, afterwards: 1, generously: 1, grudgingly: 1, begrudgingly: 1,
    reluctantly: 1, leniently: 1, liberally: 1, guess: 1
  };
  var SUFFIX = {
    jr: 1, sr: 1, i: 1, ii: 1, iii: 1, iv: 1, v: 1, vi: 1, vii: 1, viii: 1, ix: 1, x: 1, xi: 1, xii: 1
  };
  var STOP = {};
  ("a an the of in on at to for from by with as and or but nor so yet if then than that this these those " +
   "it its he him his she her they them their we our you your i me my who whom whose which what when where why how is are " +
   "was were be been being am do does did has have had having can could may might must shall should will would not no also " +
   "into onto over under after before during while about against between through one two three four five six seven eight " +
   "nine ten first second third other another each every some any many most more less much such only own same both all " +
   "there here very just up out off down again once s t points point name identify answer bonus tossup each")
    .split(" ").forEach(function (w) { STOP[w] = 1; });

  function decodeEntities(s) {
    if (!s || s.indexOf("&") < 0) return s || "";
    var el = decodeEntities._el || (decodeEntities._el = document.createElement("textarea"));
    el.innerHTML = s;
    return el.value;
  }

  function plainText(h) {
    return decodeEntities(String(h || "").replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim();
  }

  function noGuides(s) {
    return String(s || "").replace(GUIDE_RE, "");
  }

  function fold(s) {
    s = String(s || "");
    if (/[^\x00-\x7f]/.test(s)) {
      s = s.replace(ODD_RE, function (c) { return ODD[c] || c; });
      if (s.normalize) s = s.normalize("NFKD").replace(/[\u0300-\u036f]/g, "");
    }
    return s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  }

  function keyOf(s) {
    return fold(s).replace(ART_RE, "");
  }

  // Exact byte-for-byte match with Python FNV-1a 32-bit mod 256 over UTF-8 (akey is lowercase ASCII).
  function shardOf(akey) {
    var h = 0x811c9dc5;
    for (var i = 0; i < akey.length; i++) {
      h ^= akey.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return ((h >>> 0) & 255).toString(16).padStart(2, "0");
  }

  function inQuotes(s, pos) {
    var pre = s.slice(0, pos), post = s.slice(pos);
    var dq = (pre.match(/"/g) || []).length;
    if (dq % 2 === 1 && post.indexOf('"') >= 0) return true;
    var lo = (pre.match(/\u201c/g) || []).length;
    var hi = (pre.match(/\u201d/g) || []).length;
    return lo > hi && post.indexOf("\u201d") >= 0;
  }

  function splitClauses(body) {
    var out = [];
    String(body || "").split(/;["\u201d\u2019']*/).forEach(function (clause) {
      var cuts = [0];
      DIRECTIVE_RE.lastIndex = 0;
      var m;
      while ((m = DIRECTIVE_RE.exec(clause)) !== null) {
        if (m.index > 0 && !inQuotes(clause, m.index) && !CONTINUES_RE.test(clause.slice(0, m.index))) {
          cuts.push(m.index);
        }
      }
      cuts.push(clause.length);
      for (var i = 0; i < cuts.length - 1; i++) {
        var piece = clause.slice(cuts[i], cuts[i + 1]).replace(/^[\s,]+|[\s,]+$/g, "");
        if (piece) out.push(piece);
      }
    });
    return out;
  }

  function parseAnswer(san, htm) {
    var s = decodeEntities(noGuides(san || "")).replace(TAG_RE, "").trim();
    var extra = [];
    var m = INNER_RE.exec(s);
    if (m && !POS_RE.test(m[2]) && !NEG_RE.test(m[2])) {
      extra.push(m[1] + " " + m[2] + " " + m[3]);
      s = m[1] + " " + m[3] + s.slice(m[0].length);
    }
    var cutM = /\s[\[(]|\[/.exec(s);
    var main = cutM && cutM.index > 0 ? s.slice(0, cutM.index) : s;
    var tail = cutM && cutM.index > 0 ? s.slice(cutM.index) : "";
    main = main.replace(/\s+/g, " ").replace(/^[\s"\u201c\u201d.,;:]+|[\s"\u201c\u201d.,;:]+$/g, "");
    var head = String(htm || "").split("[")[0].replace(/\([^()]*\)/g, " ");
    var pieces = main.split(OR_RE);
    if (pieces.length > 1 && pieces[0].trim() && !/<u>[^<]*\sor\s[^<]*<\/u>/i.test(head)) {
      for (var i = 1; i < pieces.length; i++) {
        if (pieces[i].trim().split(/\s+/).length <= 6) extra.push(pieces[i]);
      }
      extra.push(main);
      main = pieces[0].replace(/^[\s"\u201c\u201d.,;:]+|[\s"\u201c\u201d.,;:]+$/g, "");
      head = head.split(OR_RE)[0];
    }
    var akey = keyOf(main) || fold(s);
    var accepts = akey ? [akey] : [];
    var seen = {};
    if (akey) seen[akey] = 1;
    extra.forEach(function (x) {
      var k = keyOf(x);
      if (k && !seen[k] && k.length <= 90) { seen[k] = 1; accepts.push(k); }
    });
    var bracketRe = /[\[(]([^\[\]()]*)[\])]/g;
    var bm;
    while ((bm = bracketRe.exec(tail)) !== null) {
      var ok = null;
      splitClauses(bm[1]).forEach(function (clause) {
        if (NEG_RE.test(clause)) { ok = false; return; }
        if (POS_RE.test(clause)) { ok = true; clause = clause.replace(POS_RE, ""); }
        else if (WHEN_RE.test(clause)) { return; }
        if (!ok) return;
        var alts = clause.replace(TRAIL_RE, "").split(/\s*,\s*(?:or\s+)?|\s+or\s+/);
        for (var j = 0; j < alts.length; j++) {
          var alt = alts[j].trim().replace(POS_RE, "");
          if (VAGUE_RE.test(alt)) {
            if (UNDERLINED_META_RE.test(alt)) continue;
            break;
          }
          var words = keyOf(alt).split(/\s+/).filter(function (w) { return w && !ASIDE[w]; });
          var k = words.join(" ");
          if (k && k.length > 1 && k.length <= 60 && words.length <= 8 && !SUFFIX[k] &&
              !seen[k] && !NEG_RE.test(alt) && !words.every(function (w) { return !!STOP[w]; })) {
            seen[k] = 1;
            accepts.push(k);
          }
        }
      });
    }
    var uParts = [];
    var uRe = /<u>([\s\S]*?)<\/u>/gi;
    var um;
    while ((um = uRe.exec(head)) !== null) uParts.push(um[1]);
    var rkey = fold(plainText(uParts.join(" "))) || akey;
    return { main: main || s, akey: akey, rkey: rkey, accepts: accepts.slice(0, 12) };
  }

  // ---------- audited labels & formatting (matching project_stockfisher_stats.md) ----------
  var DOT_MAP = {
    1: "MS", 2: "easy HS", 3: "HS", 4: "hard HS", 5: "HS nats",
    6: "\u25cf", 7: "\u25cf\u25cf", 8: "\u25cf\u25cf\u25cf", 9: "\u25cf\u25cf\u25cf\u25cf", 10: "open"
  };

  function dotDifficulty(d) {
    var n = Math.round(Number(d));
    return n ? (DOT_MAP[n] || String(n)) : "";
  }

  function dotRangeFromDist(dist) {
    if (!dist) return "";
    var keys = Object.keys(dist).map(Number).filter(function (k) { return k > 0 && dist[k] > 0; }).sort(function (a, b) { return a - b; });
    if (!keys.length) return "";
    // Show median or lo-hi span if wide
    var total = 0, i;
    for (i = 0; i < keys.length; i++) total += dist[keys[i]];
    var acc = 0, med = keys[0];
    for (i = 0; i < keys.length; i++) {
      acc += dist[keys[i]];
      if (acc >= total / 2) { med = keys[i]; break; }
    }
    if (keys.length === 1 || keys[0] === keys[keys.length - 1]) return dotDifficulty(med);
    return dotDifficulty(keys[0]) + "\u2013" + dotDifficulty(keys[keys.length - 1]);
  }

  function positionLabel(c) {
    var w = c.w || c.where || "";
    if (w === "bonus") return "Bonus only";
    if (w === "giveaway") return "Giveaway";
    if ((c.pw || c.power || 0) >= 0.5) return "In power";
    return w ? w.charAt(0).toUpperCase() + w.slice(1) : "";
  }

  var ANKI_STATES = {
    "studied": ["studied", "\u25cf Studied", "A note named this has a card you have reviewed."],
    "card": ["card", "\u25d0 Card, not studied", "A note named this has an active card you have not reviewed yet."],
    "suspended": ["suspended", "\u25cf Suspended", "A note is named this, but all its cards are suspended."],
    "on-note": ["on-note", "\u25d1 On its note", "Written on the answer's own note (back information), not a card of its own."],
    "on-note-suspended": ["suspended", "\u25d1 On its note (susp.)", "Written on the answer's own note, whose cards are all suspended."],
    "text": ["elsewhere", "\u25cb Other note", "Appears only in some other note's text. Not coverage."],
    "": ["missing", "\u25cb Missing", "Nowhere in your Anki collection."]
  };

  function fmtNum(n) {
    return Number(n || 0).toLocaleString();
  }

  // ---------- sharded index loader & cache ----------
  var INDEX_BASE = "stock-index/";
  var manifestPromise = null;
  var aliasesPromise = null;
  var shardCache = new Map();       // hh -> Promise<object|null>
  var profileCache = new Map();     // cacheKey -> entry
  var ankiCache = new Map();        // akey -> Promise<object|null>

  function loadManifest() {
    if (!manifestPromise) {
      manifestPromise = fetch(INDEX_BASE + "manifest.json", { cache: "default" })
        .then(function (r) { return r.ok ? r.json() : null; })
        .catch(function () { return null; });
    }
    return manifestPromise;
  }

  function loadAliases() {
    if (!aliasesPromise) {
      aliasesPromise = fetch(INDEX_BASE + "aliases.json", { cache: "default" })
        .then(function (r) { return r.ok ? r.json() : {}; })
        .catch(function () { return {}; });
    }
    return aliasesPromise;
  }

  var SHARD_CACHE_MAX = 20;
  function loadShard(hh) {
    if (shardCache.has(hh)) {
      var hit = shardCache.get(hh);
      shardCache.delete(hh);
      shardCache.set(hh, hit);
      return hit;
    }
    var p = fetch(INDEX_BASE + hh + ".json", { cache: "default" })
      .then(function (r) { return r.ok ? r.json() : null; })
      .catch(function () { return null; });
    shardCache.set(hh, p);
    if (shardCache.size > SHARD_CACHE_MAX) {
      var oldest = shardCache.keys().next().value;
      shardCache.delete(oldest);
    }
    return p;
  }

  function isLocalServer() {
    return !!(global.BuzzDrillBridge && global.BuzzDrillBridge.isLocalServer && global.BuzzDrillBridge.isLocalServer());
  }

  function normalizeShardEntry(akey, raw, activeSplit, allSplits) {
    if (!raw) return null;
    return {
      found: true,
      source: "shard",
      akey: akey,
      name: raw.name || akey,
      q: raw.q || 0,
      t: raw.t || 0,
      b: raw.b || 0,
      sets: raw.sets || 0,
      y: raw.y || [0, 0],
      cat: raw.cat || "",
      d: raw.d || {},
      lines: raw.lines || [],
      splits: allSplits || raw.splits || [],
      activeSplit: activeSplit || "",
      c: raw.c || [],
      f: raw.f || []
    };
  }

  async function lookupInShards(rawQuery, preferredCat) {
    var manifest = await loadManifest();
    if (!manifest) return null;
    var parsed = parseAnswer(rawQuery);
    var candidates = [];
    if (parsed.akey) candidates.push(parsed.akey);
    var directKey = keyOf(rawQuery);
    if (directKey && candidates.indexOf(directKey) < 0) candidates.push(directKey);
    if (parsed.rkey && candidates.indexOf(parsed.rkey) < 0) candidates.push(parsed.rkey);

    var aliases = await loadAliases();
    var tried = {};
    for (var i = 0; i < candidates.length; i++) {
      var k = candidates[i];
      if (!k) continue;
      var canonical = (aliases && aliases[k]) || k;
      if (tried[canonical]) continue;
      tried[canonical] = 1;
      var shard = await loadShard(shardOf(canonical));
      if (!shard) continue;
      var base = shard[canonical];
      if (!base && canonical !== k) {
        var s2 = await loadShard(shardOf(k));
        if (s2 && s2[k]) { shard = s2; base = s2[k]; canonical = k; }
      }
      if (base) {
        var splits = base.splits || [];
        if (preferredCat && splits.indexOf(preferredCat) >= 0 && shard[canonical + "::" + preferredCat]) {
          return normalizeShardEntry(canonical, shard[canonical + "::" + preferredCat], preferredCat, splits);
        }
        return normalizeShardEntry(canonical, base, "", splits);
      }
    }
    return null;
  }

  async function fetchLocalProfile(rawQuery, opts) {
    opts = opts || {};
    var qs = new URLSearchParams();
    qs.set("q", rawQuery);
    if (opts.cat) qs.set("cat", opts.cat);
    if (opts.diff) qs.set("diff", opts.diff);
    if (opts.year) qs.set("year", opts.year);
    if (opts.sets) qs.set("sets", opts.sets);
    if (opts.kind) qs.set("kind", opts.kind);
    qs.set("sort", opts.sort || "spec");
    qs.set("top", String(opts.top || 30));
    qs.set("anki", opts.anki === false ? "0" : "1");
    var r = await fetch("/api/qbr/profile?" + qs.toString());
    if (!r.ok) return null;
    var j = await r.json();
    if (!j || !j.found) return null;
    return j;
  }

  async function lookupAnswer(rawQuery, preferredCat, opts) {
    opts = opts || {};
    var q = String(rawQuery || "").trim();
    if (!q) return null;
    var hasCustomFilters = !!(opts.diff || opts.year || opts.sets || opts.kind);
    var cacheKey = keyOf(q) + "|" + (preferredCat || "") + "|" + (hasCustomFilters ? JSON.stringify(opts) : "");
    if (!opts.bypassCache && profileCache.has(cacheKey)) {
      return profileCache.get(cacheKey);
    }

    var entry = null;
    if (!hasCustomFilters && !opts.forceLocal) {
      entry = await lookupInShards(q, preferredCat);
    }
    if (!entry && opts.useLocalFallback !== false && isLocalServer()) {
      try {
        entry = await fetchLocalProfile(q, {
          cat: preferredCat || opts.cat || "",
          diff: opts.diff || "",
          year: opts.year || "",
          sets: opts.sets || "",
          kind: opts.kind || "",
          sort: opts.sort || "spec",
          top: opts.top || 30,
          anki: true
        });
      } catch (_) {
        entry = null;
      }
    }
    if (entry) {
      if (profileCache.size > 160) profileCache.clear();
      profileCache.set(cacheKey, entry);
    }
    return entry;
  }

  function enrichAnki(entry) {
    if (!entry || !isLocalServer()) return Promise.resolve(null);
    if (entry.source === "local" && entry.anki !== undefined) return Promise.resolve(null);
    var ck = entry.akey + "|" + (entry.activeSplit || "");
    if (!ankiCache.has(ck)) {
      var body = {
        answer: entry.name,
        lines: entry.lines || [],
        clues: (entry.c || []).map(function (c) { return { k: c.k, v: c.v || [] }; })
      };
      var p = fetch("/api/qbr/anki-status", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body)
      })
        .then(function (r) { return r.ok ? r.json() : null; })
        .catch(function () { return null; });
      ankiCache.set(ck, p);
    }
    return ankiCache.get(ck).then(function (res) {
      if (!res || !res.ok) return null;
      entry.anki = res.answer;
      entry.ankiStale = res.stale || "";
      (entry.c || []).forEach(function (c) {
        if (res.clues && res.clues[c.k] !== undefined) c.anki = res.clues[c.k];
      });
      return res;
    });
  }

  // ---------- sorting & CSV export ----------
  function sortClues(clues, sortMode) {
    var list = (clues || []).slice();
    if (sortMode === "n") {
      list.sort(function (a, b) { return (b.n - a.n) || ((b.sc || 0) - (a.sc || 0)); });
    } else if (sortMode === "pyramid") {
      list.sort(function (a, b) {
        var ab = (a.w === "bonus") ? 1 : 0;
        var bb = (b.w === "bonus") ? 1 : 0;
        return (ab - bb) || ((a.pos || 0) - (b.pos || 0)) || (b.n - a.n);
      });
    } else {
      list.sort(function (a, b) { return ((b.sc || 0) - (a.sc || 0)) || (b.n - a.n); });
    }
    return list;
  }

  function pyramidGroups(clues) {
    var groups = [
      { name: "Power", items: [], test: function (c) { return c.w !== "bonus" && c.w !== "giveaway" && (c.pw || 0) >= 0.5; } },
      { name: "After power", items: [], test: function (c) { return c.w !== "bonus" && c.w !== "giveaway"; } },
      { name: "Giveaway", items: [], test: function (c) { return c.w === "giveaway"; } },
      { name: "Bonuses only", items: [], test: function () { return true; } }
    ];
    sortClues(clues, "pyramid").forEach(function (c) {
      for (var i = 0; i < groups.length; i++) {
        if (groups[i].test(c)) { groups[i].items.push(c); break; }
      }
    });
    return groups.filter(function (g) { return g.items.length > 0; });
  }

  function csvCell(v) {
    var s = String(v == null ? "" : v);
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  function exportCluesCsv(entry, sortMode) {
    var rows = [["Clue", "Kind", "Questions", "Mentions", "Unique%", "Lift", "Importance", "Position", "Power%", "DiffMin", "DiffMed", "DiffMax", "Variants", "Anki"]];
    var kindLabel = { T: "title", N: "name", P: "phrase" };
    sortClues(entry.c, sortMode).forEach(function (c) {
      var d = c.d || [0, 0, 0];
      rows.push([
        c.t, kindLabel[c.kind] || "phrase", c.n, c.m || 0,
        Math.round((c.tied || 0) * 100), c.lift || 0, c.sc || 0,
        positionLabel(c), Math.round((c.pw || 0) * 100),
        dotDifficulty(d[0]), dotDifficulty(d[1]), dotDifficulty(d[2]),
        (c.v || []).join("; "), c.anki || ""
      ]);
    });
    var csv = rows.map(function (r) { return r.map(csvCell).join(","); }).join("\r\n");
    var blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    var a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "stock-clues-" + fold(entry.name).replace(/\s+/g, "-") + ".csv";
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }

  // ---------- Stock Clues card renderer ----------
  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function ankiBadgeNode(stateKey, compact) {
    var info = ANKI_STATES[stateKey || ""] || ANKI_STATES[""];
    var cls = info[0], label = info[1], help = info[2];
    if (compact) {
      // Short crisp label on compact rows
      var shortLbl = stateKey === "studied" ? "\u25cf Studied"
        : stateKey === "card" ? "\u25d0 Card"
        : stateKey === "suspended" ? "\u25cf Susp."
        : stateKey === "on-note" ? "\u25d1 On note"
        : stateKey === "on-note-suspended" ? "\u25d1 Note (s)"
        : stateKey === "text" ? "\u25cb Other"
        : "\u25cb Missing";
      var sp = el("span", "db-anki " + cls, shortLbl);
      sp.title = help;
      return sp;
    }
    var sp2 = el("span", "db-anki " + cls, label);
    sp2.title = help;
    return sp2;
  }

  function renderStockCard(container, entry, opts) {
    opts = opts || {};
    var state = {
      expanded: !!opts.expanded,
      sort: opts.sort || "spec",
      activeClueKey: opts.activeClueKey || "",
      entry: entry,
      filteredMode: !!opts.filteredMode
    };

    function draw() {
      var e = state.entry;
      container.textContent = "";
      if (!e || !e.found) return;

      var card = el("div", "panel db-stock-card" + (state.expanded ? " is-expanded" : ""));

      // Header row
      var head = el("div", "db-stock-head");
      var titleBox = el("div", "db-stock-title-wrap");
      var kLine = el("div", "db-stock-kicker-row");
      kLine.appendChild(el("span", "label", "Stock clues"));
      if (e.cat) kLine.appendChild(el("span", "db-stock-cat", e.cat));
      if (e.anki !== undefined) kLine.appendChild(ankiBadgeNode(e.anki, false));
      if (state.filteredMode) kLine.appendChild(el("span", "db-badge", "Filtered scope"));
      titleBox.appendChild(kLine);

      var h3 = el("h3", "db-stock-name", e.name);
      titleBox.appendChild(h3);

      var metaBits = [fmtNum(e.q) + " questions"];
      if (e.t || e.b) metaBits.push(fmtNum(e.t) + " TU \u00b7 " + fmtNum(e.b) + " B");
      if (e.sets) metaBits.push(fmtNum(e.sets) + " sets");
      if (e.y && e.y[0] && e.y[1]) metaBits.push(e.y[0] === e.y[1] ? String(e.y[0]) : e.y[0] + "\u2013" + e.y[1]);
      var dr = dotRangeFromDist(e.d);
      if (dr) metaBits.push(dr);
      titleBox.appendChild(el("div", "meta db-stock-meta", metaBits.join(" \u00b7 ")));

      var actions = el("div", "db-stock-actions");
      if (opts.onBack) {
        var backBtn = el("button", "btn ghost sm", opts.backLabel || "\u2190 Top answers");
        backBtn.type = "button";
        backBtn.onclick = opts.onBack;
        actions.appendChild(backBtn);
      }
      if (opts.onSearchAnswer) {
        var srchBtn = el("button", "btn ghost sm", "Search answer");
        srchBtn.type = "button";
        srchBtn.onclick = function () { opts.onSearchAnswer(e.name); };
        actions.appendChild(srchBtn);
      }
      var toggleBtn = el("button", "btn ghost sm", state.expanded ? "Compact view" : "Full profile");
      toggleBtn.type = "button";
      toggleBtn.onclick = function () {
        state.expanded = !state.expanded;
        if (opts.onToggleExpand) opts.onToggleExpand(state.expanded);
        draw();
      };
      actions.appendChild(toggleBtn);
      if (opts.onClose) {
        var closeBtn = el("button", "btn ghost sm db-icon-btn", "\u00d7");
        closeBtn.type = "button";
        closeBtn.title = "Close stock clues";
        closeBtn.setAttribute("aria-label", "Close stock clues");
        closeBtn.onclick = opts.onClose;
        actions.appendChild(closeBtn);
      }
      head.appendChild(titleBox);
      head.appendChild(actions);
      card.appendChild(head);

      // Homonym disambiguation bar when answer spans >= 2 distinct top-level categories
      if (e.splits && e.splits.length >= 2) {
        var splitBar = el("div", "db-split-bar");
        splitBar.appendChild(el("span", "label", "Category"));
        var pills = [""].concat(e.splits);
        pills.forEach(function (catName) {
          var b = el("button", "chip db-split-chip", catName || "All");
          b.type = "button";
          b.setAttribute("aria-pressed", (e.activeSplit || "") === catName ? "true" : "false");
          b.onclick = async function () {
            if ((e.activeSplit || "") === catName) return;
            b.disabled = true;
            var next = await lookupAnswer(e.name, catName, { useLocalFallback: true });
            if (next) {
              state.entry = next;
              if (opts.onEntryChange) opts.onEntryChange(next);
              draw();
              if (isLocalServer() && next.source === "shard") {
                enrichAnki(next).then(function (r) { if (r) draw(); });
              }
            }
          };
          splitBar.appendChild(b);
        });
        card.appendChild(splitBar);
      }

      // Expanded toolbar: sort control + local filter toggle + CSV export
      if (state.expanded) {
        var bar = el("div", "db-stock-toolbar");
        var seg = el("div", "seg");
        seg.setAttribute("role", "group");
        seg.setAttribute("aria-label", "Sort stock clues");
        [
          { id: "spec", label: "Importance" },
          { id: "n", label: "Frequency" },
          { id: "pyramid", label: "Pyramid" }
        ].forEach(function (sOpt) {
          var sb = el("button", "", sOpt.label);
          sb.type = "button";
          sb.setAttribute("aria-pressed", state.sort === sOpt.id ? "true" : "false");
          sb.onclick = function () { state.sort = sOpt.id; draw(); };
          seg.appendChild(sb);
        });
        bar.appendChild(seg);

        var rightTools = el("div", "row");
        var hasAnkiClues = (e.c || []).some(function (c) { return c.anki !== undefined; });
        if (hasAnkiClues) {
          var missBtn = el("button", "btn ghost sm", state.missingOnly ? "All clues" : "Missing in Anki");
          missBtn.type = "button";
          missBtn.setAttribute("aria-pressed", state.missingOnly ? "true" : "false");
          missBtn.title = "Show only stock clues not yet covered by your Anki cards";
          missBtn.onclick = function () { state.missingOnly = !state.missingOnly; draw(); };
          rightTools.appendChild(missBtn);
        }
        if (isLocalServer() && opts.getActiveFilters) {
          var af = opts.getActiveFilters();
          var hasF = !!(af && (af.cat || af.diff || af.year || af.sets || af.kind));
          if (hasF || state.filteredMode) {
            var fltBtn = el("button", "btn ghost sm", state.filteredMode ? "All-time stock" : "Use search filters");
            fltBtn.type = "button";
            fltBtn.title = "Recompute clues live against your active search filters";
            fltBtn.onclick = async function () {
              fltBtn.disabled = true;
              fltBtn.textContent = "Computing\u2026";
              if (state.filteredMode) {
                var base = await lookupAnswer(e.name, e.activeSplit || "", { useLocalFallback: true });
                if (base) { state.entry = base; state.filteredMode = false; }
              } else {
                var live = await fetchLocalProfile(e.name, Object.assign({ sort: state.sort, top: 30, anki: true }, af));
                if (live) { state.entry = live; state.filteredMode = true; }
              }
              draw();
            };
            rightTools.appendChild(fltBtn);
          }
        }
        var csvBtn = el("button", "btn ghost sm", "Export CSV");
        csvBtn.type = "button";
        csvBtn.onclick = function () { exportCluesCsv(e, state.sort); };
        rightTools.appendChild(csvBtn);
        bar.appendChild(rightTools);
        card.appendChild(bar);
      }

      // Clues body
      var clues = e.c || [];
      if (state.missingOnly) {
        clues = clues.filter(function (c) { return c.anki === false || c.anki === 0; });
      }
      if (!clues.length) {
        card.appendChild(el("p", "note", state.missingOnly ? "Every stock clue for this answer is already in your Anki cards." : "No recurring stock clues recorded for this answer."));
      } else if (!state.expanded) {
        // Compact view: top 10 clues in a clean 2-col scannable grid
        var grid = el("div", "db-clue-grid");
        sortClues(clues, "spec").slice(0, 10).forEach(function (c) {
          grid.appendChild(buildClueItem(c, false));
        });
        card.appendChild(grid);
        if (clues.length > 10) {
          var foot = el("div", "db-stock-more-row");
          var moreBtn = el("button", "db-link-btn", "Show all " + clues.length + " clues & foils \u2192");
          moreBtn.type = "button";
          moreBtn.onclick = function () { state.expanded = true; draw(); };
          foot.appendChild(moreBtn);
          card.appendChild(foot);
        }
      } else {
        // Expanded view: up to 30 clues
        var listWrap = el("div", "db-clue-list");
        sortClues(clues, state.sort).slice(0, 30).forEach(function (c) {
          listWrap.appendChild(buildClueItem(c, true));
        });
        card.appendChild(listWrap);

        // Foils
        if (e.f && e.f.length) {
          var foilBox = el("div", "db-foils");
          foilBox.appendChild(el("div", "label", "Confusable / related answers (foils)"));
          var fRow = el("div", "db-foil-list");
          e.f.forEach(function (f) {
            var fname = f[0], fn = f[1], fshared = f[2] || [];
            var fb = el("button", "db-foil-btn");
            fb.type = "button";
            fb.appendChild(el("span", "db-foil-name", fname));
            if (fn) fb.appendChild(el("span", "db-foil-n", fmtNum(fn)));
            if (fshared.length) {
              fb.title = "Shared clues: " + fshared.join(", ");
              fb.appendChild(el("span", "db-foil-shared", fshared.slice(0, 2).join(" \u00b7 ")));
            }
            fb.onclick = function () { if (opts.onFoilClick) opts.onFoilClick(fname); };
            fRow.appendChild(fb);
          });
          foilBox.appendChild(fRow);
          card.appendChild(foilBox);
        }

        // Audited footnote for home-made Importance score
        var footNotes = [];
        if (state.sort === "spec") {
          footNotes.push("Importance is a home-made n \u00d7 uniqueness score; quizbowl has no standard clue-importance stat.");
        }
        if (e.ankiStale) footNotes.push(e.ankiStale);
        if (footNotes.length) {
          card.appendChild(el("div", "db-stock-footnote", footNotes.join(" ")));
        }
      }

      container.appendChild(card);
    }

    function buildClueItem(c, detailed) {
      var isAct = state.activeClueKey && state.activeClueKey === c.k;
      var row = el("button", (detailed ? "db-clue-row" : "db-clue-cell") + (isAct ? " is-active" : ""));
      row.type = "button";
      row.setAttribute("aria-pressed", isAct ? "true" : "false");

      var top = el("div", "db-clue-top");
      var nameEl = el("span", "db-clue-text");
      if (c.kind === "T") nameEl.appendChild(el("em", "", c.t));
      else nameEl.textContent = c.t;
      top.appendChild(nameEl);

      var stats = el("span", "db-clue-stats");
      var pos = positionLabel(c);
      if (pos) {
        var posEl = el("span", "db-pos " + pos.cls, pos.text);
        stats.appendChild(posEl);
      }
      var pct = Math.round((c.tied || 0) * 100);
      var numEl = el("span", "db-clue-num", fmtNum(c.n) + "q \u00b7 " + pct + "%");
      numEl.title = fmtNum(c.n) + " questions on this answer (" + pct + "% of all questions holding this clue)";
      stats.appendChild(numEl);
      if (c.anki !== undefined) {
        stats.appendChild(ankiBadgeNode(c.anki, !detailed));
      }
      top.appendChild(stats);
      row.appendChild(top);

      if (detailed) {
        if (c.ex) row.appendChild(el("div", "db-clue-ex", c.ex));
        if (c.v && c.v.length) {
          var shown = c.v.slice(0, 5).join("; ");
          row.appendChild(el("div", "db-clue-var", "Also worded: " + shown + (c.v.length > 5 ? " (+" + (c.v.length - 5) + ")" : "")));
        }
      }

      row.onclick = function () {
        state.activeClueKey = (state.activeClueKey === c.k) ? "" : c.k;
        draw();
        if (opts.onClueClick) opts.onClueClick(state.activeClueKey ? c : null);
      };
      return row;
    }

    draw();

    // Non-blocking Anki enrichment on local PC when loaded from precomputed shard
    if (isLocalServer() && entry && entry.source === "shard" && entry.anki === undefined) {
      enrichAnki(entry).then(function (res) {
        if (res && container.isConnected) draw();
      });
    }

    return {
      setActiveClueKey: function (k) { state.activeClueKey = k || ""; draw(); },
      getEntry: function () { return state.entry; }
    };
  }

  // ---------- DOM-safe inline stock-clue highlighter ----------
  function escapeRe(s) {
    return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  // Build accent-tolerant word regex for a clue key/variant (safe on English + diacritics).
  var DIAC_MAP = {
    a: "[a\u00e0-\u00e5\u0101]", c: "[c\u00e7\u010d\u0107]", e: "[e\u00e8-\u00eb\u0113]",
    i: "[i\u00ec-\u00ef\u012b\u0131]", n: "[n\u00f1\u0144]", o: "[o\u00f2-\u00f6\u00f8\u014d]",
    s: "[s\u0161\u015b\u00df]", u: "[u\u00f9-\u00fc\u016b]", y: "[y\u00fd\u00ff]", z: "[z\u017e\u017a]"
  };

  function termPattern(phrase) {
    var words = fold(phrase).split(/\s+/).filter(Boolean);
    if (!words.length) return "";
    return words.map(function (w) {
      var out = "";
      for (var i = 0; i < w.length; i++) {
        var ch = w[i];
        out += DIAC_MAP[ch] || escapeRe(ch);
      }
      return out;
    }).join("[^A-Za-z0-9\\u00c0-\\u024f]+");
  }

  var matcherCache = new WeakMap();

  function compileEntryMatcher(entry) {
    if (!entry || !entry.c || !entry.c.length) return null;
    if (matcherCache.has(entry)) return matcherCache.get(entry);
    var terms = [];
    var byNorm = {};
    entry.c.slice(0, 25).forEach(function (c) {
      var forms = [c.t, c.k].concat(c.v || []);
      forms.forEach(function (f) {
        var nf = fold(f);
        if (!nf || nf.length < 3 || byNorm[nf]) return;
        // Skip ultra-short 3-char generic words unless exact title/name
        if (nf.length <= 3 && c.kind === "P") return;
        byNorm[nf] = c;
        terms.push({ norm: nf, clue: c, pat: termPattern(nf) });
      });
    });
    if (!terms.length) { matcherCache.set(entry, null); return null; }
    // Longest phrases first so "Black Square" wins over "Square"
    terms.sort(function (a, b) { return b.norm.length - a.norm.length; });
    var big = terms.map(function (t) { return t.pat; }).filter(Boolean).join("|");
    var re;
    try {
      re = new RegExp("(?<![A-Za-z0-9\\u00c0-\\u024f])(" + big + ")(?![A-Za-z0-9\\u00c0-\\u024f])", "gi");
    } catch (_) {
      // Fallback for older browsers without lookbehind
      re = new RegExp("\\b(" + big + ")\\b", "gi");
    }
    var compiled = { re: re, byNorm: byNorm };
    matcherCache.set(entry, compiled);
    return compiled;
  }

  function formatClueTooltip(c) {
    var bits = [c.t, fmtNum(c.n) + "q", Math.round((c.tied || 0) * 100) + "% unique"];
    if (c.anki !== undefined) {
      var st = ANKI_STATES[c.anki || ""] || ANKI_STATES[""];
      bits.push(st[1]);
    }
    return bits.join(" \u00b7 ");
  }

  // Stop-words skipped when highlighting standalone search terms (still highlighted inside multi-word phrases)
  var HIGHLIGHT_STOP = {};
  ("a an the of in on at to for from by with as and or but nor so yet if then than that this these those " +
   "it its he him his she her they them their we our you your i me my who whom whose which what when where why how " +
   "is are was were be been being am do does did has have had having can could may might must shall should will would " +
   "not no into onto over under after before during while about against between through up out off down per via vs")
    .split(" ").forEach(function (w) { HIGHLIGHT_STOP[w] = 1; });

  function highlightQueryInElement(rootEl, terms, regexPattern) {
    if (!rootEl) return 0;
    var re = null;
    if (regexPattern) {
      try { re = new RegExp(regexPattern, "gi"); } catch (_) { return 0; }
    } else {
      var seen = {};
      var pats = [];
      (terms || []).forEach(function (item) {
        var raw = typeof item === "string" ? item : (item && item.text) || "";
        var exactOnly = !!(item && item.exact);
        var star = raw.endsWith("*");
        var nf = fold(raw.replace(/\*$/, ""));
        if (!nf) return;
        var words = nf.split(/\s+/).filter(Boolean);
        if (!words.length) return;
        if (words.length > 1) {
          // Multi-word phrase: always highlight the full phrase (even if it contains "of", e.g. "Jack of Diamonds")
          if (!seen[nf]) {
            seen[nf] = 1;
            var pp = termPattern(nf) + (star ? "[A-Za-z0-9\\u00c0-\\u024f]*" : "");
            if (pp) pats.push({ len: nf.length, pat: pp });
          }
          // When not exact-phrase/quoted, also highlight individual meaningful words (skipping small/stop words)
          if (!exactOnly) {
            words.forEach(function (w) {
              if (w.length < 2 || HIGHLIGHT_STOP[w] || seen[w]) return;
              seen[w] = 1;
              var wp = termPattern(w);
              if (wp) pats.push({ len: w.length, pat: wp });
            });
          }
        } else {
          var w0 = words[0];
          if ((w0.length < 2 || HIGHLIGHT_STOP[w0]) && !star) return;
          if (!seen[w0 + (star ? "*" : "")]) {
            seen[w0 + (star ? "*" : "")] = 1;
            var sp = termPattern(w0) + (star ? "[A-Za-z0-9\\u00c0-\\u024f]*" : "");
            if (sp) pats.push({ len: w0.length, pat: sp });
          }
        }
      });
      if (!pats.length) return 0;
      pats.sort(function (a, b) { return b.len - a.len; });
      var big = pats.map(function (p) { return p.pat; }).join("|");
      try {
        re = new RegExp("(?<![A-Za-z0-9\\u00c0-\\u024f])(" + big + ")(?![A-Za-z0-9\\u00c0-\\u024f])", "gi");
      } catch (_) {
        re = new RegExp("\\b(" + big + ")\\b", "gi");
      }
    }

    var walker = document.createTreeWalker(rootEl, NodeFilter.SHOW_TEXT, {
      acceptNode: function (node) {
        if (!node.nodeValue || !node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
        var p = node.parentNode;
        while (p && p !== rootEl) {
          if (p.classList && (p.classList.contains("db-q-mark") || p.classList.contains("db-star"))) {
            return NodeFilter.FILTER_REJECT;
          }
          p = p.parentNode;
        }
        return NodeFilter.FILTER_ACCEPT;
      }
    });
    var nodes = [];
    var cur;
    while ((cur = walker.nextNode())) nodes.push(cur);

    var hits = 0;
    nodes.forEach(function (textNode) {
      var txt = textNode.nodeValue;
      re.lastIndex = 0;
      var m, last = 0, frag = null;
      while ((m = re.exec(txt)) !== null) {
        var matchedStr = m[0];
        if (!matchedStr) { re.lastIndex++; continue; }
        if (regexPattern) {
          var nf = fold(matchedStr);
          if (nf && nf.indexOf(" ") < 0 && (nf.length < 2 || HIGHLIGHT_STOP[nf])) continue;
        }
        if (!frag) frag = document.createDocumentFragment();
        if (m.index > last) frag.appendChild(document.createTextNode(txt.slice(last, m.index)));
        var mark = document.createElement("mark");
        mark.className = "db-q-mark";
        mark.textContent = matchedStr;
        frag.appendChild(mark);
        last = m.index + matchedStr.length;
        hits++;
      }
      if (frag) {
        if (last < txt.length) frag.appendChild(document.createTextNode(txt.slice(last)));
        textNode.parentNode.replaceChild(frag, textNode);
      }
    });
    return hits;
  }

  function highlightStockInElement(rootEl, entry, activeClueKey, onClueClick) {
    if (!rootEl || !entry) return 0;
    var matcher = compileEntryMatcher(entry);
    if (!matcher) return 0;

    // Collect text nodes first so DOM mutation never invalidates traversal
    var walker = document.createTreeWalker(rootEl, NodeFilter.SHOW_TEXT, {
      acceptNode: function (node) {
        if (!node.nodeValue || !node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
        var p = node.parentNode;
        if (!p || p.classList && (p.classList.contains("db-sclue") || p.classList.contains("db-q-mark"))) {
          return NodeFilter.FILTER_REJECT;
        }
        return NodeFilter.FILTER_ACCEPT;
      }
    });
    var nodes = [];
    var cur;
    while ((cur = walker.nextNode())) nodes.push(cur);

    var hits = 0;
    nodes.forEach(function (textNode) {
      var txt = textNode.nodeValue;
      matcher.re.lastIndex = 0;
      var m, last = 0, frag = null;
      while ((m = matcher.re.exec(txt)) !== null) {
        var matchedStr = m[0];
        var nf = fold(matchedStr);
        var clue = matcher.byNorm[nf];
        if (!clue) continue;
        if (!frag) frag = document.createDocumentFragment();
        if (m.index > last) frag.appendChild(document.createTextNode(txt.slice(last, m.index)));
        var span = document.createElement("span");
        span.className = "db-sclue" + (activeClueKey && clue.k === activeClueKey ? " is-focus" : "");
        span.dataset.ckey = clue.k;
        span.title = formatClueTooltip(clue);
        span.textContent = matchedStr;
        if (onClueClick) {
          span.tabIndex = 0;
          span.setAttribute("role", "button");
          span.onclick = (function (cl) {
            return function (ev) { ev.stopPropagation(); onClueClick(cl); };
          })(clue);
        }
        frag.appendChild(span);
        last = m.index + matchedStr.length;
        hits++;
      }
      if (frag) {
        if (last < txt.length) frag.appendChild(document.createTextNode(txt.slice(last)));
        textNode.parentNode.replaceChild(frag, textNode);
      }
    });
    return hits;
  }

  global.StockClues = {
    fold: fold,
    keyOf: keyOf,
    shardOf: shardOf,
    plainText: plainText,
    parseAnswer: parseAnswer,
    dotDifficulty: dotDifficulty,
    dotRangeFromDist: dotRangeFromDist,
    positionLabel: positionLabel,
    ANKI_STATES: ANKI_STATES,
    loadManifest: loadManifest,
    lookupAnswer: lookupAnswer,
    fetchLocalProfile: fetchLocalProfile,
    enrichAnki: enrichAnki,
    sortClues: sortClues,
    pyramidGroups: pyramidGroups,
    renderStockCard: renderStockCard,
    highlightStockInElement: highlightStockInElement,
    highlightQueryInElement: highlightQueryInElement,
    termPattern: termPattern,
    HIGHLIGHT_STOP: HIGHLIGHT_STOP,
    formatClueTooltip: formatClueTooltip
  };
})(window);
