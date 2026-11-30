/* Buzz Drill Database mode:
 *  - Subtab 1: Search (QBReader live CORS + local /api/qbr/search mirror + local/private packs,
 *    user-friendly Regex validation + cheat sheet, automatic Stock Clues / Top Answers panel,
 *    optional subtle inline stock-clue highlighting, Save to Saved, Drill these results)
 *  - Subtab 2: Sets (full pack browser merging stock-index/sets.json, live set-list, local packs,
 *    play progress & buzzpoints indicators, Play in Pack Analysis, and full Packet Reader).
 */
(function (global) {
  "use strict";

  var QBR_API = "https://www.qbreader.org/api/";

  // Standard QBReader category / subcategory hierarchy
  var CAT_GROUPS = [
    { cat: "Literature", subs: ["American Literature", "British Literature", "Classical Literature", "European Literature", "World Literature", "Other Literature"] },
    { cat: "History", subs: ["American History", "Ancient History", "European History", "World History", "Other History"] },
    { cat: "Science", subs: ["Biology", "Chemistry", "Physics", "Other Science", "Math", "Astronomy", "Computer Science", "Earth Science", "Engineering"] },
    { cat: "Fine Arts", subs: ["Visual Fine Arts", "Auditory Fine Arts", "Other Fine Arts", "Architecture", "Dance", "Film", "Jazz", "Musicals", "Opera", "Photography", "Theater"] },
    { cat: "Religion", subs: [] },
    { cat: "Mythology", subs: [] },
    { cat: "Philosophy", subs: [] },
    { cat: "Social Science", subs: ["Anthropology", "Economics", "Linguistics", "Psychology", "Sociology", "Other Social Science"] },
    { cat: "Current Events", subs: [] },
    { cat: "Geography", subs: [] },
    { cat: "Other Academic", subs: [] },
    { cat: "Pop Culture", subs: ["Movies", "Music", "Sports", "Television", "Video Games", "Other Pop Culture"] }
  ];
  var ALT_SUBS = {
    "Math": 1, "Astronomy": 1, "Computer Science": 1, "Earth Science": 1, "Engineering": 1,
    "Architecture": 1, "Dance": 1, "Film": 1, "Jazz": 1, "Musicals": 1, "Opera": 1, "Photography": 1, "Theater": 1,
    "Anthropology": 1, "Economics": 1, "Linguistics": 1, "Psychology": 1, "Sociology": 1, "Other Social Science": 1,
    "Movies": 1, "Music": 1, "Sports": 1, "Television": 1, "Video Games": 1, "Other Pop Culture": 1
  };
  var TOP_CATS = {};
  CAT_GROUPS.forEach(function (g) { TOP_CATS[g.cat] = 1; });

  var DIFF_LEVELS = [
    { n: 1, short: "MS", label: "1 \u00b7 Middle School" },
    { n: 2, short: "Easy HS", label: "2 \u00b7 Easy HS" },
    { n: 3, short: "HS", label: "3 \u00b7 Regular HS" },
    { n: 4, short: "Hard HS", label: "4 \u00b7 Hard HS" },
    { n: 5, short: "HS Nats", label: "5 \u00b7 HS Nationals" },
    { n: 6, short: "\u25cf", label: "6 \u00b7 \u25cf 1-dot College" },
    { n: 7, short: "\u25cf\u25cf", label: "7 \u00b7 \u25cf\u25cf 2-dot College" },
    { n: 8, short: "\u25cf\u25cf\u25cf", label: "8 \u00b7 \u25cf\u25cf\u25cf 3-dot College" },
    { n: 9, short: "\u25cf\u25cf\u25cf\u25cf", label: "9 \u00b7 \u25cf\u25cf\u25cf\u25cf 4-dot College" },
    { n: 10, short: "Open", label: "10 \u00b7 Open" }
  ];

  var DIFF_PRESETS = [
    { id: "all", label: "All", nums: [] },
    { id: "ms", label: "MS", nums: [1] },
    { id: "hs", label: "HS", nums: [2, 3, 4, 5] },
    { id: "college", label: "College \u25cf\u2013\u25cf\u25cf\u25cf\u25cf", nums: [6, 7, 8, 9] },
    { id: "lowcol", label: "\u25cf\u2013\u25cf\u25cf", nums: [6, 7] },
    { id: "highcol", label: "\u25cf\u25cf\u25cf\u2013\u25cf\u25cf\u25cf\u25cf", nums: [8, 9] },
    { id: "open", label: "Open", nums: [10] }
  ];

  var REGEX_GUIDE = [
    { pat: "a|b", desc: "Match either term (OR)", ex: "Suprematism|Constructivism", scope: "clue" },
    { pat: "(a|b) c", desc: "Group alternatives before a shared word", ex: "(Black|Red) Square", scope: "clue" },
    { pat: "colou?r", desc: "Optional character before ? (spelling variants)", ex: "Kaz?imir Malevich", scope: "answer" },
    { pat: "\\bword\\b", desc: "Whole word only (avoids partial matches)", ex: "\\bKant\\b", scope: "answer" },
    { pat: "a.*b", desc: "Term A followed later in the text by Term B", ex: "black square.*0\\.10", scope: "clue" },
    { pat: "^word / word$", desc: "Anchored to start (^) or end ($) of text", ex: "^This painter", scope: "clue" },
    { pat: "[abc]", desc: "Any single character in brackets (ranges like 5-9)", ex: "Symphony No\\. [5-9]", scope: "answer" }
  ];

  // ---------- helpers ----------
  function bridge() { return global.BuzzDrillBridge || {}; }
  function SC() { return global.StockClues; }
  function isLocal() { return !!(bridge().isLocalServer && bridge().isLocalServer()); }

  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function slugify(s) {
    return String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  }

  function fmtNum(n) { return Number(n || 0).toLocaleString(); }

  function dotShort(d) {
    var n = Math.round(Number(d));
    if (!n) return "";
    return SC() ? SC().dotDifficulty(n) : String(n);
  }

  function catShort(cat, sub) {
    var s = sub && sub !== cat ? (cat + " \u00b7 " + sub) : (cat || sub || "");
    return s.replace(/\bVisual Fine Arts\b/g, "VFA")
      .replace(/\bAuditory Fine Arts\b/g, "AFA")
      .replace(/\bOther Fine Arts\b/g, "OFA")
      .replace(/\bLiterature\b/g, "Lit");
  }

  // Allowlist HTML formatter: safely preserves <b>, <u>, <i>, <em>, <strong>, <sub>, <sup>, <br>
  // and styles (*) powermarks cleanly.
  var ALLOWED_TAGS = { B: 1, STRONG: 1, U: 1, I: 1, EM: 1, SUB: 1, SUP: 1, BR: 1 };

  function appendSanitizedText(parent, text) {
    if (!text) return;
    var parts = text.split("(*)");
    for (var i = 0; i < parts.length; i++) {
      if (parts[i]) parent.appendChild(document.createTextNode(parts[i]));
      if (i < parts.length - 1) {
        var star = document.createElement("span");
        star.className = "db-star";
        star.textContent = "(*)";
        parent.appendChild(star);
      }
    }
  }

  function renderFormatted(container, htmlStr, fallbackPlain) {
    container.textContent = "";
    var raw = htmlStr || fallbackPlain || "";
    if (!raw) return;
    if (raw.indexOf("<") < 0 && raw.indexOf("&") < 0) {
      appendSanitizedText(container, raw);
      return;
    }
    var tpl = document.createElement("template");
    tpl.innerHTML = raw;
    function walk(src, dst) {
      for (var n = src.firstChild; n; n = n.nextSibling) {
        if (n.nodeType === Node.TEXT_NODE) {
          appendSanitizedText(dst, n.nodeValue);
        } else if (n.nodeType === Node.ELEMENT_NODE) {
          var tag = n.tagName;
          if (ALLOWED_TAGS[tag]) {
            var copy = document.createElement(tag.toLowerCase());
            if (tag !== "BR") walk(n, copy);
            dst.appendChild(copy);
          } else {
            walk(n, dst);
          }
        }
      }
    }
    walk(tpl.content, container);
  }

  function friendlyRegexError(pat) {
    if (!pat) return "";
    try {
      new RegExp(pat, "i");
      return "";
    } catch (e) {
      var msg = (e && e.message) ? e.message : String(e);
      if (/unterminated group|missing \)/i.test(msg)) return "Unclosed parenthesis '(' \u2014 add a closing ')' or escape it as '\\('.";
      if (/unmatched \)/i.test(msg)) return "Extra closing ')' \u2014 remove it or escape it as '\\)'.";
      if (/unterminated character class/i.test(msg)) return "Unclosed bracket '[' \u2014 add a closing ']' or escape it as '\\['.";
      if (/nothing to repeat/i.test(msg)) return "Quantifier (*, +, ?) needs a character or group before it.";
      if (/\\ at end/i.test(msg)) return "Trailing backslash '\\' \u2014 add a character after it or use '\\\\'.";
      if (/range out of order/i.test(msg)) return "Character range inside [...] is out of order (use e.g. [0-9] or [a-z]).";
      return "Invalid regex: " + msg.replace(/^Invalid regular expression:\s*\/.*?\/i?:\s*/i, "");
    }
  }

  function diffSummary(nums) {
    if (!nums || !nums.length) return "All difficulties";
    var sorted = nums.slice().sort(function (a, b) { return a - b; });
    var key = sorted.join(",");
    for (var i = 0; i < DIFF_PRESETS.length; i++) {
      if (DIFF_PRESETS[i].nums.join(",") === key) return DIFF_PRESETS[i].label;
    }
    if (sorted.length <= 3) return sorted.map(dotShort).join(", ");
    return dotShort(sorted[0]) + "\u2013" + dotShort(sorted[sorted.length - 1]) + " (" + sorted.length + ")";
  }

  // ---------- module state ----------
  var S = {
    mounted: false,
    subtab: "search",          // "search" | "sets"
    // Search state
    q: "",
    scope: "all",              // "all" | "clue" | "answer"
    kind: "all",               // "all" | "tossup" | "bonus"
    cat: "",
    diffs: [],                 // array of ints 1..10
    minYear: "",
    maxYear: "",
    setFilter: "",
    exactPhrase: false,
    powerOnly: false,
    ignoreOrder: false,
    regex: false,
    regexGuideOpen: false,
    filtersOpenMobile: false,
    backend: "auto",           // "auto" | "mirror" | "live"
    sort: "auto",
    tossupsFirst: false,
    highlightStock: false,
    // Search results
    searching: false,
    searchError: "",
    abortCtrl: null,
    parsedQuery: null,
    filteredCount: false,
    page: 1,
    hasMore: false,
    totalQuestions: 0,
    totalTu: 0,
    totalBo: 0,
    results: [],               // normalized question objects
    localResults: [],          // matches from user's local/private packs
    topAnswers: [],            // [{ answer, akey, n, share }]
    stockEntry: null,          // currently shown StockClues entry
    stockMode: "auto",         // "auto" | "pinned" | "tally"
    stockExpanded: false,
    activeClue: null,          // clue object currently filtering/focusing results
    usedBackend: "",
    // Sets state
    setsLoaded: false,
    setsLoading: false,
    allSets: [],               // [{ name, year, diff, std, tu, bo, localId, private, playedTu, playedBo, hasBp }]
    setsQuery: "",
    setsYear: "",
    setsDiffs: [],
    setsQuick: "all",          // "all" | "played" | "bp" | "local"
    setsSort: "year",          // "year" | "name" | "diff" | "tu" | "bo" | "played"
    setsSortDir: -1,
    // Packet reader state
    reader: null               // null | { setName, localId, year, diff, packets, packetNum, kind, tossups, bonuses, loading, error, highlightStock, stockEntry }
  };

  var localPacksCache = null;  // cached loaded items for local search

  // ---------- sets catalog loader (sets.json + /api/qbr/sets + live set-list + local packs + buzzpoints) ----------
  var catalogPromise = null;

  async function loadSetsCatalog(force) {
    if (catalogPromise && !force) return catalogPromise;
    S.setsLoading = true;
    catalogPromise = (async function () {
      var byName = {};
      function upsert(name, data) {
        if (!name) return;
        var key = name.toLowerCase();
        var cur = byName[key];
        if (!cur) {
          cur = byName[key] = {
            name: name, year: 0, diff: 0, std: 1, tu: 0, bo: 0,
            localId: "", private: false, localOnly: false,
            playedTu: 0, playedBo: 0, hasBp: false
          };
        }
        if (data.year && !cur.year) cur.year = data.year;
        if (data.diff && !cur.diff) cur.diff = data.diff;
        if (data.tu && !cur.tu) cur.tu = data.tu;
        if (data.bo && !cur.bo) cur.bo = data.bo;
        if (data.std !== undefined) cur.std = data.std;
        if (data.localId) cur.localId = data.localId;
        if (data.private) cur.private = true;
        if (data.localOnly) cur.localOnly = true;
        if (data.playedTu) cur.playedTu = Math.max(cur.playedTu, data.playedTu);
        if (data.playedBo) cur.playedBo = Math.max(cur.playedBo, data.playedBo);
        if (data.hasBp) cur.hasBp = true;
      }

      // 1. Precomputed stock-index/sets.json (instant on CDN & local) OR local /api/qbr/sets
      var rawRows = null;
      try {
        var r1 = await fetch("stock-index/sets.json", { cache: "default" });
        if (r1.ok) rawRows = await r1.json();
      } catch (_) {}
      if (!rawRows && isLocal()) {
        try {
          var r2 = await fetch("/api/qbr/sets");
          if (r2.ok) {
            var j2 = await r2.json();
            rawRows = j2 && j2.sets;
          }
        } catch (_) {}
      }
      if (Array.isArray(rawRows)) {
        rawRows.forEach(function (row) {
          upsert(row[0], { year: row[1] || 0, diff: row[2] || 0, std: row[3], tu: row[4] || 0, bo: row[5] || 0 });
        });
      }

      // 2. Local / uploaded / played sets from BuzzDrillBridge
      if (bridge().getPlayedSets) {
        var played = bridge().getPlayedSets();
        Object.keys(played || {}).forEach(function (k) {
          var p = played[k];
          var cleanName = String(p.name || "").replace(/ \(browser\)$/, "");
          var yM = /\b((?:19|20)\d\d)\b/.exec(cleanName);
          var exists = !!byName[cleanName.toLowerCase()];
          upsert(cleanName, {
            year: yM ? +yM[1] : 0,
            tu: p.totalTu || 0,
            bo: p.totalBo || 0,
            localId: p.id || "",
            private: !!p.private,
            localOnly: !exists,
            playedTu: p.heardTu || 0,
            playedBo: p.heardBo || 0
          });
        });
      }

      // 3. Populate datalist & render immediately, then merge live QBReader set-list & buzzpoints in background
      S.allSets = Object.keys(byName).map(function (k) { return byName[k]; });
      S.setsLoaded = true;
      S.setsLoading = false;
      syncSetDatalist();
      if (S.subtab === "sets" && !S.reader) renderSetsBody();

      // Background merge: live QBReader set-list (for brand-new sets) + buzzpoints slugs
      Promise.all([
        fetch(QBR_API + "set-list").then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; }),
        bridge().getBuzzpointSlugs ? bridge().getBuzzpointSlugs().catch(function () { return []; }) : Promise.resolve([])
      ]).then(function (res) {
        var liveList = (res[0] && res[0].setList) || [];
        var bpList = res[1] || [];
        var changed = false;
        liveList.forEach(function (name) {
          if (!byName[name.toLowerCase()]) {
            var yM = /\b((?:19|20)\d\d)\b/.exec(name);
            upsert(name, { year: yM ? +yM[1] : 0 });
            changed = true;
          }
        });
        var bpSlugs = {};
        bpList.forEach(function (s) {
          if (typeof s === "string") bpSlugs[slugify(s)] = 1;
          else if (s) {
            if (s.name) bpSlugs[slugify(s.name)] = 1;
            if (s.slug) bpSlugs[slugify(s.slug)] = 1;
            if (s.id) bpSlugs[slugify(s.id)] = 1;
          }
        });
        Object.keys(byName).forEach(function (k) {
          var row = byName[k];
          if (bpSlugs[slugify(row.name)] || (row.localId && bpSlugs[slugify(row.localId)])) {
            if (!row.hasBp) { row.hasBp = true; changed = true; }
          }
        });
        if (changed) {
          S.allSets = Object.keys(byName).map(function (k) { return byName[k]; });
          syncSetDatalist();
          if (S.subtab === "sets" && !S.reader) renderSetsBody();
        }
      });

      return S.allSets;
    })();
    return catalogPromise;
  }

  function syncSetDatalist() {
    var dl = document.getElementById("db-sets-datalist");
    if (!dl) return;
    dl.textContent = "";
    S.allSets.slice().sort(function (a, b) {
      return (b.year - a.year) || a.name.localeCompare(b.name);
    }).forEach(function (s) {
      var o = document.createElement("option");
      o.value = s.name;
      dl.appendChild(o);
    });
  }

  // ---------- boolean query parser & evaluator (AND / OR / NOT / -exclude / "phrases") ----------
  var BOOL_OP_RE = /\b(?:AND|OR|NOT)\b|(?:^|\s)-(?:\w|")|"/;

  function parseSearchQuery(raw, opts) {
    opts = opts || {};
    var q = String(raw || "").trim();
    if (!q) return { raw: "", isBoolean: false, groups: [], highlightTerms: [], hasNot: false, hasQuoted: false, error: "" };
    if (opts.regex) {
      return { raw: q, isBoolean: false, regex: q, groups: [], highlightTerms: [], hasNot: false, hasQuoted: false, error: "" };
    }
    var hasOps = BOOL_OP_RE.test(q);
    if (!hasOps) {
      return {
        raw: q,
        isBoolean: false,
        groups: [{ must: [{ text: q, phrase: !!opts.exactPhrase, star: q.endsWith("*") }], mustNot: [] }],
        highlightTerms: [{ text: q, exact: !!opts.exactPhrase }],
        hasNot: false,
        hasQuoted: false,
        error: ""
      };
    }

    // Tokenize: -"quoted phrase", "quoted phrase", operators AND/OR/NOT, -word, bare words
    var tokRe = /-"([^"]+)"(\*?)|"([^"]+)"(\*?)|(\S+)/g;
    var tokens = [];
    var m;
    while ((m = tokRe.exec(q)) !== null) {
      if (m[1] !== undefined) {
        tokens.push({ kind: "not_term", text: m[1].trim(), phrase: true, star: !!m[2] });
      } else if (m[3] !== undefined) {
        tokens.push({ kind: "term", text: m[3].trim(), phrase: true, star: !!m[4] });
      } else {
        var w = m[5];
        if (w === "AND" || w === "OR" || w === "NOT") {
          tokens.push({ kind: "op", op: w });
        } else if (w.charAt(0) === "-" && w.length > 1) {
          var sub = w.slice(1).replace(/^"|"$/g, "");
          tokens.push({ kind: "not_term", text: sub.replace(/\*$/, ""), phrase: false, star: sub.endsWith("*") });
        } else {
          tokens.push({ kind: "term", text: w.replace(/\*$/, ""), phrase: false, star: w.endsWith("*") });
        }
      }
    }

    // Group into OR-separated clauses, each having { must: [], mustNot: [] }
    var groups = [{ must: [], mustNot: [] }];
    var cur = groups[0];
    var negateNext = false;
    var sawOperator = false;
    var hasNot = false;
    var hasQuoted = false;
    var highlightTerms = [];

    for (var i = 0; i < tokens.length; i++) {
      var tk = tokens[i];
      if (tk.kind === "op") {
        sawOperator = true;
        if (tk.op === "OR") {
          if (cur.must.length || cur.mustNot.length) {
            cur = { must: [], mustNot: [] };
            groups.push(cur);
          }
          negateNext = false;
        } else if (tk.op === "NOT") {
          negateNext = true;
          hasNot = true;
        } else if (tk.op === "AND") {
          // keep adding to current branch
        }
        continue;
      }
      if (!tk.text) continue;
      if (tk.phrase) hasQuoted = true;
      var item = { text: tk.text, phrase: !!tk.phrase, star: !!tk.star };
      if (tk.kind === "not_term" || negateNext) {
        sawOperator = true;
        hasNot = true;
        cur.mustNot.push(item);
        negateNext = false;
      } else {
        cur.must.push(item);
        highlightTerms.push({ text: tk.text + (tk.star ? "*" : ""), exact: !!(tk.phrase || opts.exactPhrase) });
      }
    }

    groups = groups.filter(function (g) { return g.must.length || g.mustNot.length; });
    if (!groups.length) {
      return { raw: q, isBoolean: false, groups: [], highlightTerms: [], hasNot: false, hasQuoted: false, error: "Nothing to search for in query." };
    }
    var anyPositive = groups.some(function (g) { return g.must.length > 0; });
    if (!anyPositive) {
      return { raw: q, isBoolean: true, groups: groups, highlightTerms: [], hasNot: true, hasQuoted: hasQuoted, error: "Include at least one search term before NOT / -." };
    }
    // Single quoted phrase with no boolean operators isn't multi-clause boolean, just exact phrase
    var isBoolean = sawOperator || groups.length > 1 || (groups[0].must.length > 1) || hasNot;
    return {
      raw: q,
      isBoolean: isBoolean,
      groups: groups,
      highlightTerms: highlightTerms,
      hasNot: hasNot,
      hasQuoted: hasQuoted,
      error: ""
    };
  }

  function foldedHasTerm(paddedFold, term, exactMode) {
    var nf = SC().fold(term.text || "");
    if (!nf) return true;
    if (term.star) {
      return paddedFold.indexOf(" " + nf) >= 0;
    }
    if (term.phrase || exactMode) {
      return paddedFold.indexOf(" " + nf + " ") >= 0;
    }
    var words = nf.split(/\s+/).filter(Boolean);
    return words.every(function (w) { return paddedFold.indexOf(" " + w + " ") >= 0; });
  }

  function matchesGroupInText(paddedFold, group, exactMode) {
    for (var i = 0; i < group.must.length; i++) {
      if (!foldedHasTerm(paddedFold, group.must[i], exactMode)) return false;
    }
    for (var j = 0; j < group.mustNot.length; j++) {
      // Exclusions always match whole word/phrase boundaries so NOT "art" doesn't exclude "part"
      if (foldedHasTerm(paddedFold, group.mustNot[j], true)) return false;
    }
    return true;
  }

  function matchesParsedText(rawText, parsed, exactMode) {
    if (!parsed || !parsed.raw) return true;
    if (parsed.regex) {
      try { return new RegExp(parsed.regex, "i").test(String(rawText || "")); } catch (_) { return false; }
    }
    if (!parsed.groups.length) return true;
    var pf = " " + SC().fold(rawText || "") + " ";
    for (var i = 0; i < parsed.groups.length; i++) {
      if (matchesGroupInText(pf, parsed.groups[i], exactMode)) return true;
    }
    return false;
  }

  function matchesParsedQuestion(qObj, parsed, scope, powerOnly, exactMode) {
    if (!parsed || !parsed.raw) return true;
    if (qObj.kind === "tossup") {
      var qTxt = qObj.question_sanitized || SC().plainText(qObj.question || "");
      if (powerOnly) {
        var starIdx = qTxt.indexOf("(*)");
        if (starIdx <= 0) return false;
        qTxt = qTxt.slice(0, starIdx);
      }
      var aTxt = qObj.answer_sanitized || SC().plainText(qObj.answer || "");
      var combined = scope === "answer" ? aTxt : (scope === "clue" ? qTxt : (qTxt + " " + aTxt));
      return matchesParsedText(combined, parsed, exactMode);
    } else {
      if (powerOnly) return false;
      var lead = qObj.leadin_sanitized || SC().plainText(qObj.leadin || "");
      var parts = qObj.parts_sanitized || (qObj.parts || []).map(function (p) { return SC().plainText(p); });
      var anss = qObj.answers_sanitized || (qObj.answers || []).map(function (a) { return SC().plainText(a); });
      var allTxt = scope === "answer" ? anss.join(" ")
        : scope === "clue" ? (lead + " " + parts.join(" "))
        : (lead + " " + parts.join(" ") + " " + anss.join(" "));
      if (!matchesParsedText(allTxt, parsed, exactMode)) return false;
      var matchedParts = [];
      for (var p = 0; p < parts.length; p++) {
        var unitTxt = scope === "answer" ? (anss[p] || "")
          : scope === "clue" ? (lead + " " + (parts[p] || ""))
          : (lead + " " + (parts[p] || "") + " " + (anss[p] || ""));
        if (matchesParsedText(unitTxt, parsed, exactMode)) matchedParts.push(p + 1);
      }
      qObj.matchedParts = matchedParts;
      return true;
    }
  }

  function cleanSetName(name) {
    return String(name || "").replace(/ \(browser\)$/i, "").trim().toLowerCase();
  }

  function isSetInQbrCatalog(name) {
    var clean = cleanSetName(name);
    if (!clean) return false;
    return S.allSets.some(function (s) {
      return s.name.toLowerCase() === clean && !s.private && !s.localOnly && (s.tu > 0 || s.bo > 0 || !s.localId);
    });
  }

  function questionFingerprint(qObj) {
    var body = qObj.kind === "tossup"
      ? (qObj.question_sanitized || SC().plainText(qObj.question || ""))
      : ((qObj.leadin_sanitized || "") + " " + ((qObj.parts_sanitized && qObj.parts_sanitized[0]) || SC().plainText((qObj.parts && qObj.parts[0]) || "")));
    return (qObj.kind || "tu") + "|" + SC().fold(body).slice(0, 120);
  }

  function dedupeLocalResults(localItems, remoteItems) {
    var seenId = {};
    var seenFp = {};
    (remoteItems || []).forEach(function (r) {
      if (r.id) seenId[String(r.id)] = 1;
      var fp = questionFingerprint(r);
      if (fp.length > 15) seenFp[fp] = 1;
    });
    var out = [];
    (localItems || []).forEach(function (it) {
      var idKey = it.id ? String(it.id) : "";
      var fp = questionFingerprint(it);
      if ((idKey && seenId[idKey]) || (fp.length > 15 && seenFp[fp])) return;
      if (idKey) seenId[idKey] = 1;
      if (fp.length > 15) seenFp[fp] = 1;
      out.push(it);
    });
    return out;
  }

  // ---------- local / private pack search ----------
  async function searchLocalPacks(parsed, opts) {
    if (!bridge().getLocalPacks) return [];
    var query = (parsed && parsed.raw) || "";
    if (!query && !opts.setFilter) return [];
    var packs = bridge().getLocalPacks();
    if (!packs || !packs.length) return [];

    // Search only private packs or truly local-only packs not already in QBReader/mirror (skip temporary "Drill these results" packs)
    var targets = packs.filter(function (p) {
      if (!p || String(p.id || "").indexOf("local_db_") === 0) return false;
      var inCatalog = isSetInQbrCatalog(p.name);
      if (opts.setFilter) {
        if (cleanSetName(p.name).indexOf(opts.setFilter.toLowerCase()) < 0) return false;
        return p.private || !inCatalog;
      }
      return p.private || (p.localOnly && !inCatalog);
    });
    if (!targets.length) return [];

    function catMatches(g, sub) {
      if (!opts.cat) return true;
      var want = opts.cat.toLowerCase();
      return String(g || "").toLowerCase() === want || String(sub || "").toLowerCase() === want;
    }

    if (!localPacksCache) localPacksCache = {};
    var out = [];
    for (var i = 0; i < targets.length; i++) {
      var pk = targets[i];
      if (!localPacksCache[pk.id]) {
        try { localPacksCache[pk.id] = await pk.load(); } catch (_) { localPacksCache[pk.id] = { items: [], bonuses: [] }; }
      }
      var data = localPacksCache[pk.id];
      var badge = pk.private ? "Private" : "Local pack";
      if (opts.kind !== "bonus") {
        (data.items || []).forEach(function (it) {
          if (!catMatches(it.g, it.sub)) return;
          var obj = {
            id: it.id, kind: "tossup", set: pk.name.replace(/ \(browser\)$/i, ""), year: 0, difficulty: 0,
            packet: it.pl || it.p || "", number: it.n || 0,
            category: it.g || "", subcategory: it.sub || "", alt: "",
            question: it.q || "", question_sanitized: it.q || "",
            answer: it.ah || it.a || "", answer_sanitized: it.a || "",
            main: it.main || SC().parseAnswer(it.a || "").main,
            akey: SC().parseAnswer(it.a || "").akey,
            localBadge: badge, source: "local-pack"
          };
          if (matchesParsedQuestion(obj, parsed, opts.scope, opts.powerOnly, opts.exactPhrase)) {
            out.push(obj);
          }
        });
      }
      if (opts.kind !== "tossup" && !opts.powerOnly) {
        (data.bonuses || []).forEach(function (b) {
          if (!catMatches(b.g, b.sub)) return;
          var parts = b.parts || [];
          var anss = b.answers || [];
          var obj = {
            id: b.id, kind: "bonus", set: pk.name.replace(/ \(browser\)$/i, ""), year: 0, difficulty: 0,
            packet: b.pl || b.p || "", number: b.n || 0,
            category: b.g || "", subcategory: b.sub || "", alt: "",
            leadin: b.leadin || "", leadin_sanitized: b.leadin || "",
            parts: parts, parts_sanitized: parts,
            answers: b.ah && b.ah.length ? b.ah : anss, answers_sanitized: anss,
            mains: anss.map(function (a) { return SC().parseAnswer(a || "").main; }),
            akeys: anss.map(function (a) { return SC().parseAnswer(a || "").akey; }),
            matchedParts: [], localBadge: badge, source: "local-pack"
          };
          if (matchesParsedQuestion(obj, parsed, opts.scope, false, opts.exactPhrase)) {
            out.push(obj);
          }
        });
      }
      if (out.length >= 60) break;
    }
    return out;
  }

  // ---------- search execution (local mirror & live QBReader CORS) ----------
  function normalizeQbrTossup(t) {
    var sanAns = t.answer_sanitized || SC().plainText(t.answer || "");
    var parsed = SC().parseAnswer(sanAns, t.answer || "");
    return {
      id: t._id || t.id || "",
      kind: "tossup",
      set: (t.set && t.set.name) || "",
      year: (t.set && t.set.year) || 0,
      difficulty: t.difficulty || 0,
      packet: (t.packet && t.packet.number) || 0,
      packetName: (t.packet && t.packet.name) || "",
      number: t.number || 0,
      category: t.category || "",
      subcategory: t.subcategory || "",
      alt: t.alternate_subcategory || "",
      question: t.question || t.question_sanitized || "",
      question_sanitized: t.question_sanitized || SC().plainText(t.question || ""),
      answer: t.answer || t.formatted_answer || sanAns,
      answer_sanitized: sanAns,
      main: parsed.main,
      akey: parsed.akey,
      source: "live"
    };
  }

  function normalizeQbrBonus(b) {
    var parts = b.parts || b.parts_sanitized || [];
    var partsSan = b.parts_sanitized || parts.map(function (p) { return SC().plainText(p); });
    var anss = b.answers || b.formatted_answers || b.answers_sanitized || [];
    var anssSan = b.answers_sanitized || anss.map(function (a) { return SC().plainText(a); });
    var parsed = anssSan.map(function (a, i) { return SC().parseAnswer(a, anss[i] || ""); });
    return {
      id: b._id || b.id || "",
      kind: "bonus",
      set: (b.set && b.set.name) || "",
      year: (b.set && b.set.year) || 0,
      difficulty: b.difficulty || 0,
      packet: (b.packet && b.packet.number) || 0,
      packetName: (b.packet && b.packet.name) || "",
      number: b.number || 0,
      category: b.category || "",
      subcategory: b.subcategory || "",
      alt: b.alternate_subcategory || "",
      leadin: b.leadin || b.leadin_sanitized || "",
      leadin_sanitized: b.leadin_sanitized || SC().plainText(b.leadin || ""),
      parts: parts,
      parts_sanitized: partsSan,
      answers: anss,
      answers_sanitized: anssSan,
      mains: parsed.map(function (p) { return p.main; }),
      akeys: parsed.map(function (p) { return p.akey; }),
      matchedParts: [],
      source: "live"
    };
  }

  function buildTallyFromResults(results) {
    var map = {};
    results.forEach(function (r) {
      if (r.kind === "tossup") {
        if (!r.akey) return;
        var e = map[r.akey] || (map[r.akey] = { answer: r.main, akey: r.akey, n: 0, tossups: 0, bonuses: 0 });
        e.n++; e.tossups++;
      } else {
        var seen = {};
        (r.akeys || []).forEach(function (ak, i) {
          if (!ak || seen[ak]) return;
          // If bonus has matchedParts, weight those parts first
          if (r.matchedParts && r.matchedParts.length && r.matchedParts.indexOf(i + 1) < 0) return;
          seen[ak] = 1;
          var e2 = map[ak] || (map[ak] = { answer: (r.mains && r.mains[i]) || ak, akey: ak, n: 0, tossups: 0, bonuses: 0 });
          e2.n++; e2.bonuses++;
        });
      }
    });
    return Object.keys(map).map(function (k) { return map[k]; }).sort(function (a, b) { return b.n - a.n; }).slice(0, 20);
  }

  function shouldUseMirror() {
    if (!isLocal()) return false;
    if (S.backend === "live") return false;
    // Live QBReader handles regex in ~350ms vs full-table SQLite scan; use it automatically unless offline
    if (S.backend === "auto" && S.regex) return false;
    // If user explicitly picked a set not yet in mirror, prefer live QBReader
    if (S.backend === "auto" && S.setFilter) {
      var hit = S.allSets.find(function (x) { return x.name.toLowerCase() === S.setFilter.toLowerCase(); });
      if (hit && !hit.tu && !hit.bo && !hit.localId) return false;
    }
    return true;
  }

  async function fetchLiveQbrBatch(queryStr, pageNum, maxLen, extraOpts, signal) {
    var qbrQs = new URLSearchParams();
    qbrQs.set("queryString", queryStr);
    qbrQs.set("questionType", S.kind);
    qbrQs.set("searchType", S.scope === "clue" ? "question" : S.scope);
    qbrQs.set("exactPhrase", extraOpts.exactPhrase ? "true" : "false");
    qbrQs.set("powermarkOnly", S.powerOnly ? "true" : "false");
    qbrQs.set("ignoreWordOrder", extraOpts.ignoreWordOrder ? "true" : "false");
    qbrQs.set("regex", S.regex ? "true" : "false");
    qbrQs.set("maxReturnLength", String(maxLen));
    qbrQs.set("tossupPagination", String(pageNum));
    qbrQs.set("bonusPagination", String(pageNum));
    if (S.cat) {
      if (TOP_CATS[S.cat]) qbrQs.set("categories", S.cat);
      else if (ALT_SUBS[S.cat]) qbrQs.set("alternateSubcategories", S.cat);
      else qbrQs.set("subcategories", S.cat);
    }
    var diffStr = S.diffs.length ? S.diffs.slice().sort(function (a, b) { return a - b; }).join(",") : "";
    if (diffStr) qbrQs.set("difficulties", diffStr);
    if (S.minYear) qbrQs.set("minYear", S.minYear);
    if (S.maxYear) qbrQs.set("maxYear", S.maxYear);
    if (S.setFilter) qbrQs.set("setName", S.setFilter);

    var rLive = await fetch(QBR_API + "query?" + qbrQs.toString(), { signal: signal });
    if (!rLive.ok) throw new Error("QBReader answered " + rLive.status);
    return await rLive.json();
  }

  async function runSearch(append) {
    var q = (S.q || "").trim();
    if (S.regex && q) {
      var rxErr = friendlyRegexError(q);
      if (rxErr) {
        S.searchError = rxErr;
        renderSearchState();
        return;
      }
    }
    if (!q && !S.cat && !S.diffs.length && !S.minYear && !S.maxYear && !S.setFilter) {
      S.searchError = "Type a search term or pick a filter (category, difficulty, year, or set).";
      renderSearchState();
      return;
    }

    var parsed = parseSearchQuery(q, { regex: S.regex, exactPhrase: S.exactPhrase });
    if (parsed.error) {
      S.searchError = parsed.error;
      renderSearchState();
      return;
    }

    if (S.abortCtrl) S.abortCtrl.abort();
    var ctrl = new AbortController();
    S.abortCtrl = ctrl;

    if (!append) {
      S.page = 1;
      S.results = [];
      S.localResults = [];
      S.topAnswers = [];
      S.activeClue = null;
      S.stockMode = "auto";
      S.stockExpanded = false;
      S.parsedQuery = parsed;
      S.filteredCount = false;
    } else {
      S.page++;
    }
    S.searching = true;
    S.searchError = "";
    renderSearchState();

    var useMirror = shouldUseMirror();
    var yearStr = (S.minYear || S.maxYear) ? ((S.minYear || "") + "-" + (S.maxYear || "")) : "";
    var diffStr = S.diffs.length ? S.diffs.slice().sort(function (a, b) { return a - b; }).join(",") : "";

    try {
      var localP = !append
        ? searchLocalPacks(parsed, {
            scope: S.scope, kind: S.kind, cat: S.cat, setFilter: S.setFilter,
            exactPhrase: S.exactPhrase, powerOnly: S.powerOnly, ignoreOrder: S.ignoreOrder, regex: S.regex
          }).catch(function () { return []; })
        : Promise.resolve(S.localResults);

      var remoteRes;
      if (useMirror) {
        var qs = new URLSearchParams();
        if (q) qs.set("q", q);
        qs.set("scope", S.scope);
        qs.set("mode", S.exactPhrase ? "phrase" : (S.ignoreOrder ? "all" : "auto"));
        if (S.kind !== "all") qs.set("kind", S.kind);
        if (S.cat) qs.set("cat", S.cat);
        if (diffStr) qs.set("diff", diffStr);
        if (yearStr) qs.set("year", yearStr);
        if (S.setFilter) qs.set("sets", S.setFilter);
        if (S.regex) qs.set("regex", "1");
        if (S.powerOnly) qs.set("power", "1");
        if (S.sort !== "auto") qs.set("sort", S.sort);
        qs.set("page", String(S.page));
        qs.set("n", "25");

        var r = await fetch("/api/qbr/search?" + qs.toString(), { signal: ctrl.signal });
        var j = await r.json();
        if (!r.ok || j.error) throw new Error(j.error || ("Mirror search failed (" + r.status + ")"));
        S.usedBackend = "mirror";
        remoteRes = {
          items: j.results || [],
          totalQuestions: j.totalQuestions || 0,
          totalTu: (j.results || []).filter(function (x) { return x.kind === "tossup"; }).length,
          totalBo: (j.results || []).filter(function (x) { return x.kind === "bonus"; }).length,
          hasMore: !!j.hasMore,
          answers: j.answers || [],
          clientFiltered: false
        };
      } else {
        S.usedBackend = "live";
        var merged = [];
        var tuCnt = 0, boCnt = 0;
        var clientFiltered = false;
        var batchSize = 25;

        if (!S.regex && parsed.isBoolean && parsed.groups.length) {
          // Boolean search on live QBReader: query each OR-branch's positive terms, then enforce exact AND/NOT/phrases client-side
          var branches = parsed.groups.filter(function (g) { return g.must.length > 0; }).slice(0, 5);
          var needClientFilter = parsed.hasNot || parsed.hasQuoted || branches.length > 1 || branches.some(function (g) { return g.must.length > 1; });
          batchSize = needClientFilter ? 80 : 25;
          clientFiltered = needClientFilter;

          var branchData = await Promise.all(branches.map(function (br) {
            var posStr = br.must.map(function (t) { return t.text; }).join(" ");
            return fetchLiveQbrBatch(posStr, S.page, batchSize, {
              exactPhrase: false,
              ignoreWordOrder: true
            }, ctrl.signal);
          }));

          var seenId = {};
          branchData.forEach(function (jLive) {
            var tuBlock = jLive.tossups || {};
            var boBlock = jLive.bonuses || {};
            tuCnt = Math.max(tuCnt, tuBlock.count || 0);
            boCnt = Math.max(boCnt, boBlock.count || 0);
            (tuBlock.questionArray || []).map(normalizeQbrTossup).concat((boBlock.questionArray || []).map(normalizeQbrBonus)).forEach(function (item) {
              var k = item.id || questionFingerprint(item);
              if (seenId[k]) return;
              if (matchesParsedQuestion(item, parsed, S.scope, S.powerOnly, S.exactPhrase)) {
                seenId[k] = 1;
                merged.push(item);
              }
            });
          });
        } else {
          // Single plain / quoted / regex query directly to live QBReader
          var sendQ = q;
          var sendExact = S.exactPhrase;
          if (!S.regex && !parsed.isBoolean && parsed.hasQuoted && parsed.groups[0] && parsed.groups[0].must[0]) {
            sendQ = parsed.groups[0].must[0].text;
            sendExact = true;
          }
          var jLive = await fetchLiveQbrBatch(sendQ, S.page, 25, {
            exactPhrase: sendExact,
            ignoreWordOrder: S.ignoreOrder
          }, ctrl.signal);
          var tuBlock = jLive.tossups || {};
          var boBlock = jLive.bonuses || {};
          var tus = (tuBlock.questionArray || []).map(normalizeQbrTossup);
          var bos = (boBlock.questionArray || []).map(normalizeQbrBonus);
          merged = tus.concat(bos);
          tuCnt = tuBlock.count || 0;
          boCnt = boBlock.count || 0;
        }

        merged.sort(function (a, b) {
          if (S.sort === "old") return (a.year - b.year) || (a.difficulty - b.difficulty);
          return (b.year - a.year) || (b.difficulty - a.difficulty);
        });
        remoteRes = {
          items: merged,
          totalQuestions: clientFiltered ? merged.length : (tuCnt + boCnt),
          totalTu: tuCnt,
          totalBo: boCnt,
          hasMore: (S.page * batchSize < tuCnt) || (S.page * batchSize < boCnt),
          answers: buildTallyFromResults(merged),
          clientFiltered: clientFiltered
        };
      }

      var localMatches = await localP;
      if (ctrl.signal.aborted) return;

      if (!append) {
        S.results = remoteRes.items;
        S.localResults = dedupeLocalResults(localMatches, S.results);
        S.totalQuestions = remoteRes.totalQuestions;
        S.filteredCount = !!remoteRes.clientFiltered;
        S.totalTu = remoteRes.totalTu;
        S.totalBo = remoteRes.totalBo;
        S.topAnswers = remoteRes.answers;
      } else {
        var existingIds = {};
        S.results.forEach(function (x) { if (x.id) existingIds[String(x.id)] = 1; });
        var fresh = remoteRes.items.filter(function (x) { return !x.id || !existingIds[String(x.id)]; });
        S.results = S.results.concat(fresh);
        S.localResults = dedupeLocalResults(S.localResults, S.results);
        if (S.filteredCount) S.totalQuestions = S.results.length;
        if (!useMirror) S.topAnswers = buildTallyFromResults(S.results);
      }
      S.hasMore = remoteRes.hasMore;
      S.searching = false;

      renderSearchState();

      // Resolve smart top panel (Stock Clues card vs Top Answers tally) on fresh search
      if (!append) {
        resolveSmartTopPanel(q, parsed, ctrl.signal);
      }
    } catch (err) {
      if (err && err.name === "AbortError") return;
      S.searching = false;
      S.searchError = (err && err.message) ? err.message : String(err);
      renderSearchState();
    }
  }

  async function resolveSmartTopPanel(q, parsed, signal) {
    S.stockEntry = null;
    if (!q || S.regex) {
      renderSmartPanel();
      return;
    }

    var preferredCat = TOP_CATS[S.cat] ? S.cat : "";
    var totalAnsHits = S.topAnswers.reduce(function (acc, x) { return acc + x.n; }, 0);
    var top1 = S.topAnswers[0];
    var dominant = top1 && totalAnsHits >= 2 && (top1.n / totalAnsHits) > 0.5;
    var isBool = !!(parsed && parsed.isBoolean);
    var lookupText = (!isBool && parsed && parsed.groups[0] && parsed.groups[0].must[0])
      ? parsed.groups[0].must[0].text
      : q;
    var qKey = SC().keyOf(lookupText);
    var exactTopHit = !isBool && S.topAnswers.slice(0, 5).find(function (a) { return SC().keyOf(a.answer) === qKey; });

    var candidate = null;
    if (S.scope === "answer" && !isBool) {
      candidate = (top1 && (SC().keyOf(top1.answer) === qKey || dominant)) ? top1.answer : lookupText;
    } else if (dominant) {
      candidate = top1.answer;
    } else if (exactTopHit) {
      candidate = exactTopHit.answer;
    } else if (!isBool) {
      // Check if the query itself is a known answer in the precomputed shards (fast ~15 ms)
      var direct = await SC().lookupAnswer(lookupText, preferredCat, { useLocalFallback: false });
      if (signal && signal.aborted) return;
      if (direct) {
        S.stockEntry = direct;
        S.stockMode = "auto";
        renderSmartPanel();
        renderResultsList();
        return;
      }
    }

    if (candidate) {
      var entry = await SC().lookupAnswer(candidate, preferredCat, { useLocalFallback: true });
      if (signal && signal.aborted) return;
      if (entry) {
        S.stockEntry = entry;
        S.stockMode = "auto";
        renderSmartPanel();
        renderResultsList();
        return;
      }
    }
    renderSmartPanel();
  }

  function questionMatchesClue(qObj, clue) {
    if (!clue) return true;
    var forms = [clue.k, SC().fold(clue.t)].concat((clue.v || []).map(SC().fold)).filter(Boolean);
    var text = qObj.kind === "tossup"
      ? SC().fold(qObj.question_sanitized || SC().plainText(qObj.question))
      : SC().fold((qObj.leadin_sanitized || "") + " " + (qObj.parts_sanitized || []).join(" "));
    var padded = " " + text + " ";
    return forms.some(function (f) { return padded.indexOf(" " + f + " ") >= 0; });
  }

  // ---------- Save & Drill bridges ----------
  function saveItemFromDb(qObj, partIdx) {
    if (!bridge().saveQuestion) return false;
    var saved = bridge().saveQuestion(qObj, partIdx);
    return saved;
  }

  function isSavedInDb(qObj, partIdx) {
    return !!(bridge().isQuestionSaved && bridge().isQuestionSaved(qObj, partIdx));
  }

  function drillCurrentResults() {
    if (!bridge().playCustomQuestions) return;
    var combined = S.localResults.concat(S.results);
    if (S.activeClue) {
      var filtered = combined.filter(function (x) { return questionMatchesClue(x, S.activeClue); });
      if (filtered.length) combined = filtered;
    }
    var tus = combined.filter(function (x) { return x.kind === "tossup"; });
    var bos = combined.filter(function (x) { return x.kind === "bonus"; });
    if (!tus.length && !bos.length) return;
    var title = S.q ? ("Search: " + S.q) : (S.setFilter || S.cat || "Database search");
    if (S.activeClue) title += " \u00b7 " + S.activeClue.t;
    bridge().playCustomQuestions(title, tus, bos);
  }

  // ---------- render Question Cards (shared by Search & Packet Reader) ----------
  function buildQuestionCard(qObj, opts) {
    opts = opts || {};
    var card = el("article", "panel db-qcard");
    card.dataset.qid = qObj.id || "";

    // Top metadata line
    var metaRow = el("div", "db-qmeta");
    var leftMeta = el("div", "db-qmeta-left");
    var setLbl = qObj.set || "Unknown set";
    var setBtn = el("button", "db-qmeta-set", setLbl);
    setBtn.type = "button";
    setBtn.title = "Open " + setLbl + " in Packet Reader";
    setBtn.onclick = function () {
      openPacketReader(setLbl, qObj.packet && Number(qObj.packet) ? Number(qObj.packet) : 1);
    };
    leftMeta.appendChild(setBtn);

    if (opts.showPacketLoc && (qObj.packet || qObj.number)) {
      var pktTxt = typeof qObj.packet === "number" && qObj.packet > 0
        ? ("Pkt " + qObj.packet)
        : (qObj.packet ? String(qObj.packet) : "");
      var numTxt = qObj.number ? ("#" + qObj.number) : "";
      var loc = [pktTxt, numTxt].filter(Boolean).join(" \u00b7 ");
      if (loc) leftMeta.appendChild(el("span", "db-qmeta-sep", "\u00b7")), leftMeta.appendChild(el("span", "db-mono-dim", loc));
    }

    var cLbl = catShort(qObj.category, qObj.alt || qObj.subcategory);
    if (cLbl) {
      leftMeta.appendChild(el("span", "db-qmeta-sep", "\u00b7"));
      leftMeta.appendChild(el("span", "db-qmeta-cat", cLbl));
    }

    var rightMeta = el("div", "db-qmeta-right");
    if (qObj.localBadge) {
      rightMeta.appendChild(el("span", "db-badge is-local", qObj.localBadge));
    }
    if (qObj.difficulty) {
      var dStr = dotShort(qObj.difficulty);
      if (dStr) rightMeta.appendChild(el("span", "db-dot", dStr));
    }
    if (qObj.kind === "tossup") {
      var svBtn = el("button", "btn ghost sm db-save-btn", isSavedInDb(qObj, null) ? "Saved" : "Save");
      svBtn.type = "button";
      svBtn.setAttribute("aria-pressed", isSavedInDb(qObj, null) ? "true" : "false");
      svBtn.onclick = function () {
        var nowOn = saveItemFromDb(qObj, null);
        svBtn.textContent = nowOn ? "Saved" : "Save";
        svBtn.setAttribute("aria-pressed", nowOn ? "true" : "false");
      };
      rightMeta.appendChild(svBtn);
    }
    metaRow.appendChild(leftMeta);
    metaRow.appendChild(rightMeta);
    card.appendChild(metaRow);

    if (qObj.kind === "tossup") {
      var qBody = el("div", "db-qtext");
      renderFormatted(qBody, qObj.question, qObj.question_sanitized);
      card.appendChild(qBody);

      var ansLine = el("div", "db-ansline");
      ansLine.appendChild(el("span", "db-ans-lbl", "ANSWER: "));
      var ansBtn = el("button", "db-ans-btn");
      ansBtn.type = "button";
      ansBtn.title = "Inspect stock clues for " + (qObj.main || "this answer");
      renderFormatted(ansBtn, qObj.answer, qObj.answer_sanitized);
      ansBtn.onclick = function () {
        if (opts.onAnswerClick) opts.onAnswerClick(qObj.main || qObj.answer_sanitized, qObj.category, card);
      };
      ansLine.appendChild(ansBtn);
      card.appendChild(ansLine);

      card._hlTargets = [{ el: qBody, ans: qObj.main || qObj.answer_sanitized, cat: qObj.category }];
      card._qTargets = [
        { el: qBody, role: "clue" },
        { el: ansBtn, role: "answer" }
      ];
    } else {
      // Bonus
      var hlTargets = [];
      var qTargets = [];
      if (qObj.leadin || qObj.leadin_sanitized) {
        var lead = el("div", "db-qtext db-bonus-lead");
        renderFormatted(lead, qObj.leadin, qObj.leadin_sanitized);
        card.appendChild(lead);
        hlTargets.push({ el: lead, ans: (qObj.mains && qObj.mains[0]) || "", cat: qObj.category });
        qTargets.push({ el: lead, role: "clue" });
      }
      var parts = qObj.parts || [];
      var partsSan = qObj.parts_sanitized || [];
      var anss = qObj.answers || [];
      var anssSan = qObj.answers_sanitized || [];
      var mains = qObj.mains || [];
      var matched = qObj.matchedParts || [];

      var pList = el("div", "db-bonus-parts");
      for (var i = 0; i < parts.length; i++) {
        var isHit = matched.indexOf(i + 1) >= 0;
        var pBox = el("div", "db-bpart" + (isHit ? " is-hit" : ""));
        var pHead = el("div", "db-bpart-row");
        pHead.appendChild(el("span", "db-bpart-val", "[10]"));
        var pText = el("div", "db-qtext db-bpart-text");
        renderFormatted(pText, parts[i], partsSan[i]);
        pHead.appendChild(pText);

        var pSave = el("button", "btn ghost sm db-save-btn", isSavedInDb(qObj, i) ? "Saved" : "Save");
        pSave.type = "button";
        pSave.setAttribute("aria-pressed", isSavedInDb(qObj, i) ? "true" : "false");
        pSave.onclick = (function (idx, btn) {
          return function () {
            var nowOn = saveItemFromDb(qObj, idx);
            btn.textContent = nowOn ? "Saved" : "Save";
            btn.setAttribute("aria-pressed", nowOn ? "true" : "false");
          };
        })(i, pSave);
        pHead.appendChild(pSave);
        pBox.appendChild(pHead);

        var pAns = el("div", "db-ansline db-bpart-ans");
        pAns.appendChild(el("span", "db-ans-lbl", "ANSWER: "));
        var pAnsBtn = el("button", "db-ans-btn");
        pAnsBtn.type = "button";
        var pMain = mains[i] || SC().parseAnswer(anssSan[i] || "").main;
        pAnsBtn.title = "Inspect stock clues for " + (pMain || "this answer");
        renderFormatted(pAnsBtn, anss[i], anssSan[i]);
        pAnsBtn.onclick = (function (ansName) {
          return function () {
            if (opts.onAnswerClick) opts.onAnswerClick(ansName, qObj.category, card);
          };
        })(pMain || anssSan[i]);
        pAns.appendChild(pAnsBtn);
        pBox.appendChild(pAns);
        pList.appendChild(pBox);

        hlTargets.push({ el: pText, ans: pMain, cat: qObj.category });
        qTargets.push({ el: pText, role: "clue" });
        qTargets.push({ el: pAnsBtn, role: "answer" });
      }
      card.appendChild(pList);
      card._hlTargets = hlTargets;
      card._qTargets = qTargets;
    }

    var inlineStock = el("div", "db-card-stock");
    inlineStock.hidden = true;
    card.appendChild(inlineStock);
    card._inlineStock = inlineStock;

    return card;
  }

  async function toggleCardStockDrawer(card, ansName, catHint, opts) {
    if (!card || !card._inlineStock || !ansName) return;
    opts = opts || {};
    var drawer = card._inlineStock;
    var wantKey = SC().keyOf(ansName);
    if (!drawer.hidden && drawer.dataset.akey === wantKey) {
      drawer.hidden = true;
      drawer.textContent = "";
      drawer.dataset.akey = "";
      return;
    }
    drawer.hidden = false;
    drawer.dataset.akey = wantKey;
    drawer.textContent = "";
    drawer.appendChild(el("div", "db-inline-loading", "Loading stock clues for " + ansName + "\u2026"));

    var entry = await SC().lookupAnswer(ansName, TOP_CATS[catHint] ? catHint : "", { useLocalFallback: true });
    if (drawer.dataset.akey !== wantKey || drawer.hidden) return;
    drawer.textContent = "";
    if (!entry) {
      var miss = el("div", "db-inline-loading");
      miss.appendChild(el("span", "note", "No precomputed stock profile for \"" + ansName + "\" (fewer than 3 questions in index)."));
      var closeMiss = el("button", "btn ghost sm db-icon-btn", "\u00d7");
      closeMiss.type = "button";
      closeMiss.onclick = function () { drawer.hidden = true; drawer.textContent = ""; drawer.dataset.akey = ""; };
      miss.appendChild(closeMiss);
      drawer.appendChild(miss);
      return;
    }
    SC().renderStockCard(drawer, entry, {
      expanded: false,
      onClose: function () {
        drawer.hidden = true;
        drawer.textContent = "";
        drawer.dataset.akey = "";
      },
      onSearchAnswer: function (name) {
        if (opts.fromReader) {
          S.reader = null;
          S.subtab = "search";
          syncSubtabUI();
          buildSearchShell(document.getElementById("view-db"));
        }
        pivotToAnswerSearch(name);
      },
      onFoilClick: function (foilName) {
        if (opts.fromReader) {
          S.reader = null;
          S.subtab = "search";
          syncSubtabUI();
          buildSearchShell(document.getElementById("view-db"));
        }
        pivotToAnswerSearch(foilName);
      },
      onClueClick: opts.onClueClick || null
    });
  }

  function applyQueryHighlights(cards) {
    if (!cards || !cards.length) return;
    var pq = S.parsedQuery;
    if (!pq || !pq.raw) return;
    var terms = pq.highlightTerms || [];
    var rxPat = pq.regex || "";
    if (!rxPat && !terms.length) return;
    for (var i = 0; i < cards.length; i++) {
      var targets = cards[i]._qTargets || [];
      for (var j = 0; j < targets.length; j++) {
        var t = targets[j];
        if (!t.el) continue;
        if (S.scope === "clue" && t.role !== "clue") continue;
        if (S.scope === "answer" && t.role !== "answer") continue;
        SC().highlightQueryInElement(t.el, terms, rxPat);
      }
    }
  }

  var _hlObserver = null;
  async function highlightSingleCard(card, singleEntry, activeClueKey, onClueClick) {
    if (!card || card._stockHlDone) return;
    card._stockHlDone = true;
    var targets = card._hlTargets || [];
    for (var j = 0; j < targets.length; j++) {
      var t = targets[j];
      if (!t.el || !t.ans) continue;
      var entry = null;
      if (singleEntry && SC().keyOf(t.ans) === singleEntry.akey) {
        entry = singleEntry;
      } else {
        entry = await SC().lookupAnswer(t.ans, TOP_CATS[t.cat] ? t.cat : "", { useLocalFallback: false });
      }
      if (entry && card.isConnected) {
        SC().highlightStockInElement(t.el, entry, activeClueKey, onClueClick);
      }
    }
  }

  async function applyHighlightsToCards(cards, singleEntry, activeClueKey, onClueClick) {
    if (!cards || !cards.length) return;
    if (_hlObserver) { _hlObserver.disconnect(); _hlObserver = null; }
    if (typeof IntersectionObserver !== "undefined" && cards.length > 6) {
      _hlObserver = new IntersectionObserver(function (entries) {
        entries.forEach(function (ent) {
          if (!ent.isIntersecting) return;
          var card = ent.target;
          _hlObserver.unobserve(card);
          highlightSingleCard(card, singleEntry, activeClueKey, onClueClick);
        });
      }, { rootMargin: "240px 0px" });
      cards.forEach(function (card) { _hlObserver.observe(card); });
      return;
    }
    await Promise.all(cards.map(function (card) {
      return highlightSingleCard(card, singleEntry, activeClueKey, onClueClick);
    }));
  }

  // ---------- UI: Search subtab ----------
  function buildSearchShell(root) {
    root.textContent = "";
    var wrap = el("div", "db-search-wrap");

    // Search + Filter Panel
    var formPanel = el("div", "panel db-search-panel");

    // Top input bar
    var bar = el("form", "db-searchbar");
    bar.onsubmit = function (ev) { ev.preventDefault(); runSearch(false); };

    var inputWrap = el("div", "db-input-wrap");
    var qInput = el("input", "input db-qinput");
    qInput.id = "db-q";
    qInput.type = "search";
    qInput.placeholder = S.regex
      ? "Enter regex pattern (e.g. (Black|Red) Square)..."
      : "Search clues or answers (supports AND, NOT, -exclude, \"exact phrase\")...";
    qInput.autocomplete = "off";
    qInput.spellcheck = false;
    qInput.value = S.q;
    qInput.setAttribute("aria-label", "Database search query");
    qInput.oninput = function () {
      S.q = qInput.value;
      updateRegexValidation();
    };
    inputWrap.appendChild(qInput);
    bar.appendChild(inputWrap);

    var goBtn = el("button", "btn db-go-btn", "Search");
    goBtn.id = "db-go";
    goBtn.type = "submit";
    bar.appendChild(goBtn);

    var mobFltBtn = el("button", "btn ghost sm db-mob-flt-btn", "Filters");
    mobFltBtn.id = "db-mob-flt";
    mobFltBtn.type = "button";
    mobFltBtn.onclick = function () {
      S.filtersOpenMobile = !S.filtersOpenMobile;
      var strip = document.getElementById("db-filter-strip");
      if (strip) strip.classList.toggle("is-open", S.filtersOpenMobile);
      mobFltBtn.setAttribute("aria-pressed", S.filtersOpenMobile ? "true" : "false");
    };
    bar.appendChild(mobFltBtn);
    formPanel.appendChild(bar);

    // Live regex error line
    var rxErrEl = el("div", "db-rx-err");
    rxErrEl.id = "db-rx-err";
    rxErrEl.hidden = true;
    formPanel.appendChild(rxErrEl);

    // Filter strip
    var strip = el("div", "db-filter-strip" + (S.filtersOpenMobile ? " is-open" : ""));
    strip.id = "db-filter-strip";

    // Row 1: Search in | Format | Category | Difficulty | Years | Set
    var row1 = el("div", "db-filter-row");

    // Search in
    var scopeGrp = el("div", "db-fgroup");
    scopeGrp.appendChild(el("span", "label", "In"));
    var scopeSeg = el("div", "seg");
    [
      { id: "all", lbl: "All" },
      { id: "clue", lbl: "Clues" },
      { id: "answer", lbl: "Answers" }
    ].forEach(function (opt) {
      var b = el("button", "", opt.lbl);
      b.type = "button";
      b.setAttribute("aria-pressed", S.scope === opt.id ? "true" : "false");
      b.onclick = function () {
        S.scope = opt.id;
        Array.prototype.forEach.call(scopeSeg.children, function (c, idx) {
          c.setAttribute("aria-pressed", ["all", "clue", "answer"][idx] === S.scope ? "true" : "false");
        });
      };
      scopeSeg.appendChild(b);
    });
    scopeGrp.appendChild(scopeSeg);
    row1.appendChild(scopeGrp);

    // Format
    var kindGrp = el("div", "db-fgroup");
    kindGrp.appendChild(el("span", "label", "Format"));
    var kindSeg = el("div", "seg");
    [
      { id: "all", lbl: "All" },
      { id: "tossup", lbl: "Tossups" },
      { id: "bonus", lbl: "Bonuses" }
    ].forEach(function (opt) {
      var b = el("button", "", opt.lbl);
      b.type = "button";
      b.setAttribute("aria-pressed", S.kind === opt.id ? "true" : "false");
      b.onclick = function () {
        S.kind = opt.id;
        Array.prototype.forEach.call(kindSeg.children, function (c, idx) {
          c.setAttribute("aria-pressed", ["all", "tossup", "bonus"][idx] === S.kind ? "true" : "false");
        });
      };
      kindSeg.appendChild(b);
    });
    kindGrp.appendChild(kindSeg);
    row1.appendChild(kindGrp);

    // Category dropdown
    var catSel = el("select", "select db-cat-sel");
    catSel.id = "db-cat";
    catSel.setAttribute("aria-label", "Category or subcategory");
    var optAll = el("option", "", "All categories");
    optAll.value = "";
    catSel.appendChild(optAll);
    CAT_GROUPS.forEach(function (g) {
      var og = document.createElement("optgroup");
      og.label = g.cat;
      var oMain = el("option", "", g.cat + " (all)");
      oMain.value = g.cat;
      og.appendChild(oMain);
      g.subs.forEach(function (sub) {
        var os = el("option", "", sub);
        os.value = sub;
        og.appendChild(os);
      });
      catSel.appendChild(og);
    });
    catSel.value = S.cat;
    catSel.onchange = function () { S.cat = catSel.value; };
    row1.appendChild(catSel);

    // Difficulty picker (details popover)
    row1.appendChild(buildDiffPicker(S.diffs, function (next) { S.diffs = next; }));

    // Year range
    var yrGrp = el("div", "db-yr-grp");
    var yrMin = el("input", "input db-yr-in");
    yrMin.type = "number"; yrMin.min = "1990"; yrMin.max = "2030"; yrMin.placeholder = "From yr";
    yrMin.setAttribute("aria-label", "Minimum year");
    yrMin.value = S.minYear || "";
    yrMin.oninput = function () { S.minYear = yrMin.value.trim(); };
    var yrMax = el("input", "input db-yr-in");
    yrMax.type = "number"; yrMax.min = "1990"; yrMax.max = "2030"; yrMax.placeholder = "To yr";
    yrMax.setAttribute("aria-label", "Maximum year");
    yrMax.value = S.maxYear || "";
    yrMax.oninput = function () { S.maxYear = yrMax.value.trim(); };
    yrGrp.appendChild(yrMin);
    yrGrp.appendChild(el("span", "db-yr-dash", "\u2013"));
    yrGrp.appendChild(yrMax);
    row1.appendChild(yrGrp);

    // Set filter
    var setIn = el("input", "input db-set-in");
    setIn.id = "db-set-filter";
    setIn.placeholder = "Filter by set...";
    setIn.setAttribute("list", "db-sets-datalist");
    setIn.setAttribute("aria-label", "Filter by set name");
    setIn.value = S.setFilter;
    setIn.oninput = function () { S.setFilter = setIn.value.trim(); };
    row1.appendChild(setIn);

    var dl = document.createElement("datalist");
    dl.id = "db-sets-datalist";
    row1.appendChild(dl);

    strip.appendChild(row1);

    // Row 2: Toggles (Exact phrase, Powermark only, Ignore word order, Regex, ? Regex guide, Backend toggle on local)
    var row2 = el("div", "db-toggle-row");

    function makeChk(id, label, prop, onChange) {
      var lbl = el("label", "chk db-chk");
      var inp = document.createElement("input");
      inp.type = "checkbox"; inp.id = id; inp.checked = !!S[prop];
      inp.onchange = function () {
        S[prop] = inp.checked;
        if (onChange) onChange(inp.checked);
      };
      lbl.appendChild(inp);
      lbl.appendChild(document.createTextNode(label));
      return lbl;
    }

    row2.appendChild(makeChk("db-chk-exact", "Exact phrase", "exactPhrase"));
    row2.appendChild(makeChk("db-chk-power", "Powermark only", "powerOnly"));
    row2.appendChild(makeChk("db-chk-order", "Ignore word order", "ignoreOrder"));
    row2.appendChild(makeChk("db-chk-regex", "Regex", "regex", function (on) {
      var qi = document.getElementById("db-q");
      if (qi) qi.placeholder = on
        ? "Enter regex pattern (e.g. (Black|Red) Square)..."
        : "Search clues or answers (supports AND, NOT, -exclude, \"exact phrase\")...";
      updateRegexValidation();
    }));

    var guideBtn = el("button", "btn ghost sm db-guide-btn", "? Regex guide");
    guideBtn.id = "db-guide-btn";
    guideBtn.type = "button";
    guideBtn.setAttribute("aria-pressed", S.regexGuideOpen ? "true" : "false");
    guideBtn.onclick = function () {
      S.regexGuideOpen = !S.regexGuideOpen;
      var box = document.getElementById("db-rx-guide");
      if (box) box.hidden = !S.regexGuideOpen;
      guideBtn.setAttribute("aria-pressed", S.regexGuideOpen ? "true" : "false");
    };
    row2.appendChild(guideBtn);

    if (isLocal()) {
      var srcBox = el("div", "db-src-toggle");
      var srcSeg = el("div", "seg");
      [
        { id: "auto", lbl: "Local mirror" },
        { id: "live", lbl: "Live QBReader" }
      ].forEach(function (o) {
        var b = el("button", "", o.lbl);
        b.type = "button";
        b.setAttribute("aria-pressed", (S.backend === o.id || (S.backend === "mirror" && o.id === "auto")) ? "true" : "false");
        b.onclick = function () {
          S.backend = o.id;
          Array.prototype.forEach.call(srcSeg.children, function (c, idx) {
            c.setAttribute("aria-pressed", ["auto", "live"][idx] === S.backend ? "true" : "false");
          });
        };
        srcSeg.appendChild(b);
      });
      srcBox.appendChild(srcSeg);
      row2.appendChild(srcBox);
    }

    strip.appendChild(row2);
    formPanel.appendChild(strip);

    // User-friendly Regex Cheat Sheet (collapsible)
    var guide = buildRegexGuide();
    guide.id = "db-rx-guide";
    guide.hidden = !S.regexGuideOpen;
    formPanel.appendChild(guide);

    wrap.appendChild(formPanel);

    // Smart top panel (Stock Clues card OR Top Answers tally)
    var smartHost = el("div", "db-smart-host");
    smartHost.id = "db-smart-host";
    wrap.appendChild(smartHost);

    // Results host
    var resHost = el("div", "db-results-host");
    resHost.id = "db-results-host";
    wrap.appendChild(resHost);

    root.appendChild(wrap);
    syncSetDatalist();
    updateRegexValidation();
    renderSearchState();
    renderSmartPanel();
  }

  function buildDiffPicker(selectedNums, onChange) {
    var det = el("details", "filepick db-diff-pick");
    var sum = el("summary", "btn ghost sm");
    var sumTxt = el("span", "", diffSummary(selectedNums));
    sum.appendChild(sumTxt);
    det.appendChild(sum);

    var menu = el("div", "filepick-menu db-diff-menu");
    var checks = [];

    var list = el("div", "db-diff-list");

    // "All" checkbox right above Middle School
    var allLbl = el("label", "chk db-diff-item db-diff-all");
    var allCb = document.createElement("input");
    allCb.type = "checkbox";
    allCb.checked = !selectedNums.length;
    allCb.onchange = function () {
      if (allCb.checked) {
        checks.forEach(function (ch) { ch.checked = false; });
        sumTxt.textContent = diffSummary([]);
        onChange([]);
      } else {
        // Keep All checked if nothing individual is selected
        allCb.checked = true;
      }
    };
    allLbl.appendChild(allCb);
    allLbl.appendChild(document.createTextNode("All difficulties"));
    list.appendChild(allLbl);

    DIFF_LEVELS.forEach(function (lv) {
      var l = el("label", "chk db-diff-item");
      var cb = document.createElement("input");
      cb.type = "checkbox"; cb.value = String(lv.n);
      cb.checked = selectedNums.indexOf(lv.n) >= 0;
      cb.onchange = function () {
        var next = checks.filter(function (c) { return c.checked; }).map(function (c) { return Number(c.value); });
        allCb.checked = next.length === 0;
        sumTxt.textContent = diffSummary(next);
        onChange(next);
      };
      checks.push(cb);
      l.appendChild(cb);
      l.appendChild(document.createTextNode(lv.label));
      list.appendChild(l);
    });
    menu.appendChild(list);
    det.appendChild(menu);

    // Close on outside click (self-cleans when removed from DOM)
    function onDocClick(ev) {
      if (!det.isConnected) { document.removeEventListener("click", onDocClick); return; }
      if (det.open && !det.contains(ev.target)) det.open = false;
    }
    document.addEventListener("click", onDocClick);
    return det;
  }

  function buildRegexGuide() {
    var box = el("div", "db-rx-guide");
    var head = el("div", "db-rx-guide-head");
    head.appendChild(el("span", "label", "Regex quick guide \u2014 quizbowl patterns"));
    head.appendChild(el("span", "db-mono-dim", "Case-insensitive \u00b7 escape literal . ( ) with \\"));
    box.appendChild(head);

    var tbl = el("div", "db-rx-grid");
    REGEX_GUIDE.forEach(function (row) {
      var item = el("div", "db-rx-row");
      item.appendChild(el("code", "db-rx-pat", row.pat));
      item.appendChild(el("span", "db-rx-desc", row.desc));
      var tryBtn = el("button", "btn ghost sm db-rx-try");
      tryBtn.type = "button";
      tryBtn.appendChild(el("code", "", row.ex));
      tryBtn.title = "Try this regex example";
      tryBtn.onclick = function () {
        S.regex = true;
        S.q = row.ex;
        S.scope = row.scope;
        var chk = document.getElementById("db-chk-regex");
        if (chk) chk.checked = true;
        var qi = document.getElementById("db-q");
        if (qi) { qi.value = row.ex; qi.focus(); }
        // Sync scope segmented buttons
        var strip = document.getElementById("db-filter-strip");
        if (strip) {
          var firstSeg = strip.querySelector(".seg");
          if (firstSeg) {
            Array.prototype.forEach.call(firstSeg.children, function (c, idx) {
              c.setAttribute("aria-pressed", ["all", "clue", "answer"][idx] === S.scope ? "true" : "false");
            });
          }
        }
        updateRegexValidation();
        runSearch(false);
      };
      item.appendChild(tryBtn);
      tbl.appendChild(item);
    });
    box.appendChild(tbl);
    return box;
  }

  function updateRegexValidation() {
    var errEl = document.getElementById("db-rx-err");
    var goBtn = document.getElementById("db-go");
    if (!errEl || !goBtn) return;
    if (S.regex && S.q.trim()) {
      var err = friendlyRegexError(S.q.trim());
      errEl.textContent = err;
      errEl.hidden = !err;
      goBtn.disabled = !!err;
    } else {
      errEl.textContent = "";
      errEl.hidden = true;
      goBtn.disabled = false;
    }
  }

  function getActiveFiltersForProfile() {
    var yearStr = (S.minYear || S.maxYear) ? ((S.minYear || "") + "-" + (S.maxYear || "")) : "";
    var diffStr = S.diffs.length ? S.diffs.slice().sort(function (a, b) { return a - b; }).join(",") : "";
    return {
      cat: S.cat || "",
      diff: diffStr,
      year: yearStr,
      sets: S.setFilter || "",
      kind: S.kind !== "all" ? S.kind : ""
    };
  }

  function renderSmartPanel() {
    var host = document.getElementById("db-smart-host");
    if (!host) return;
    host.textContent = "";

    // 1. If we have an active Stock Clues entry, render it
    if (S.stockEntry && S.stockMode !== "tally") {
      SC().renderStockCard(host, S.stockEntry, {
        expanded: S.stockExpanded,
        activeClueKey: S.activeClue ? S.activeClue.k : "",
        onToggleExpand: function (exp) { S.stockExpanded = exp; },
        onBack: (S.stockMode === "pinned" && S.topAnswers.length > 1) ? function () {
          S.stockMode = "tally";
          S.activeClue = null;
          renderSmartPanel();
          renderResultsList();
        } : null,
        backLabel: "\u2190 Top answers",
        onClose: function () {
          S.stockEntry = null;
          S.activeClue = null;
          S.stockMode = "tally";
          renderSmartPanel();
          renderResultsList();
        },
        onEntryChange: function (next) {
          S.stockEntry = next;
          if (S.highlightStock) renderResultsList();
        },
        onClueClick: function (clue) {
          S.activeClue = clue;
          renderResultsList();
        },
        onFoilClick: function (foilName) {
          pivotToAnswerSearch(foilName);
        },
        getActiveFilters: getActiveFiltersForProfile
      });
      return;
    }

    // 2. Otherwise show compact Top Answers tally bar when we have multiple answer hits
    if (S.topAnswers && S.topAnswers.length) {
      var total = S.topAnswers.reduce(function (a, b) { return a + b.n; }, 0) || 1;
      var bar = el("div", "panel db-tally-bar");
      var topRow = el("div", "db-tally-head");
      topRow.appendChild(el("span", "label", "Top answers in results"));
      topRow.appendChild(el("span", "db-mono-dim", "Click any answer for stock clues"));
      bar.appendChild(topRow);

      var pills = el("div", "db-tally-list");
      S.topAnswers.slice(0, 12).forEach(function (a) {
        var pct = Math.round((a.n / total) * 100);
        var btn = el("button", "db-tally-item");
        btn.type = "button";
        btn.appendChild(el("span", "db-tally-name", a.answer));
        btn.appendChild(el("span", "db-tally-stat", pct + "% (" + fmtNum(a.n) + ")"));
        btn.onclick = function () { openStockForAnswer(a.answer, ""); };
        pills.appendChild(btn);
      });
      bar.appendChild(pills);
      host.appendChild(bar);
    }
  }

  async function openStockForAnswer(ansName, catHint) {
    if (!ansName) return;
    var host = document.getElementById("db-smart-host");
    if (host) {
      host.textContent = "";
      var loading = el("div", "panel db-stock-loading");
      loading.appendChild(el("span", "note", "Loading stock clues for " + ansName + "\u2026"));
      host.appendChild(loading);
    }
    var entry = await SC().lookupAnswer(ansName, TOP_CATS[catHint] ? catHint : "", { useLocalFallback: true });
    if (entry) {
      S.stockEntry = entry;
      S.stockMode = "pinned";
      S.activeClue = null;
      renderSmartPanel();
      if (S.highlightStock) renderResultsList();
    } else {
      if (host) {
        host.textContent = "";
        var miss = el("div", "panel db-stock-loading");
        miss.appendChild(el("span", "note", "No precomputed stock profile for \"" + ansName + "\" (fewer than 3 questions in index)."));
        host.appendChild(miss);
      }
    }
  }

  function pivotToAnswerSearch(name) {
    S.q = name;
    S.scope = "answer";
    S.regex = false;
    S.activeClue = null;
    var qi = document.getElementById("db-q");
    if (qi) qi.value = name;
    var chk = document.getElementById("db-chk-regex");
    if (chk) chk.checked = false;
    var strip = document.getElementById("db-filter-strip");
    if (strip) {
      var firstSeg = strip.querySelector(".seg");
      if (firstSeg) {
        Array.prototype.forEach.call(firstSeg.children, function (c, idx) {
          c.setAttribute("aria-pressed", ["all", "clue", "answer"][idx] === "answer" ? "true" : "false");
        });
      }
    }
    updateRegexValidation();
    runSearch(false);
  }

  function renderSearchState() {
    var host = document.getElementById("db-results-host");
    if (!host) return;
    if (S.searching && !S.results.length) {
      host.textContent = "";
      var box = el("div", "panel db-empty");
      box.appendChild(el("p", "note", "Searching " + (shouldUseMirror() ? "local mirror" : "QBReader") + "\u2026"));
      host.appendChild(box);
      return;
    }
    if (S.searchError) {
      host.textContent = "";
      var ebox = el("div", "panel db-empty is-err");
      ebox.appendChild(el("p", "note", S.searchError));
      host.appendChild(ebox);
      return;
    }
    renderResultsList();
  }

  var renderedCards = [];

  function shouldShowDrillButton(shown) {
    if (!shown || !shown.length) return false;
    if (S.scope === "answer") return false;
    // If an answer's Stock Clues card auto-resolved for this query, don't offer drilling a single-answer search
    if (S.stockEntry && S.stockMode === "auto") return false;
    // Also check if the query itself matches a dominant answer among the results
    var qKey = S.q ? SC().keyOf(S.q) : "";
    var counts = {};
    var total = 0;
    shown.forEach(function (r) {
      if (r.kind === "tossup") {
        if (!r.akey) return;
        counts[r.akey] = (counts[r.akey] || 0) + 1;
        total++;
      } else {
        var seen = {};
        (r.akeys || []).forEach(function (ak, idx) {
          if (!ak || seen[ak]) return;
          if (r.matchedParts && r.matchedParts.length && r.matchedParts.indexOf(idx + 1) < 0) return;
          seen[ak] = 1;
          counts[ak] = (counts[ak] || 0) + 1;
          total++;
        });
      }
    });
    var keys = Object.keys(counts);
    if (keys.length < 3 || total < 3) return false;
    var maxCount = 0, topKey = "";
    keys.forEach(function (k) { if (counts[k] > maxCount) { maxCount = counts[k]; topKey = k; } });
    if (qKey && topKey && (topKey === qKey || topKey.indexOf(qKey) >= 0 || qKey.indexOf(topKey) >= 0)) return false;
    return (maxCount / total) < 0.35;
  }

  function renderResultsList() {
    var host = document.getElementById("db-results-host");
    if (!host) return;
    host.textContent = "";
    renderedCards = [];

    var combined = S.localResults.concat(S.results);
    if (!combined.length && !S.searching) {
      if (!S.q && !S.cat && !S.diffs.length && !S.minYear && !S.maxYear && !S.setFilter) {
        var intro = el("div", "panel db-intro");
        intro.appendChild(el("div", "label", "Database"));
        intro.appendChild(el("p", "note", "Search every QBReader tossup and bonus" + (isLocal() ? " (offline SQLite mirror + Anki coverage)" : "") + " using plain terms, AND / NOT / OR, -exclude, or \"exact phrases\", inspect Stock Clues, or browse sets in Sets."));
        host.appendChild(intro);
      } else {
        var none = el("div", "panel db-empty");
        if (S.hasMore) {
          none.appendChild(el("p", "note", "No matches in this batch (excluded by NOT / phrase filter). More results are available."));
          var lmBtn = el("button", "btn sm", "Load more results");
          lmBtn.type = "button";
          lmBtn.onclick = function () { runSearch(true); };
          none.appendChild(lmBtn);
        } else {
          none.appendChild(el("p", "note", "No matching questions found. Try broader filters or uncheck Exact phrase."));
        }
        host.appendChild(none);
      }
      return;
    }

    var shown = S.activeClue
      ? combined.filter(function (x) { return questionMatchesClue(x, S.activeClue); })
      : combined.slice();
    if (S.tossupsFirst && S.kind === "all") {
      var tusOnly = shown.filter(function (x) { return x.kind === "tossup"; });
      var bosOnly = shown.filter(function (x) { return x.kind !== "tossup"; });
      shown = tusOnly.concat(bosOnly);
    }

    // Results toolbar
    var bar = el("div", "db-res-toolbar");
    var left = el("div", "db-res-count");
    var totalAll = S.totalQuestions + S.localResults.length;
    var cntMain = (S.filteredCount && S.hasMore ? (fmtNum(totalAll) + "+") : fmtNum(totalAll)) + (totalAll === 1 ? " result" : " results");
    left.appendChild(el("span", "db-res-total", cntMain));
    var subBits = [];
    if (S.localResults.length) subBits.push(S.localResults.length + " local");
    if (S.usedBackend) subBits.push(S.usedBackend === "mirror" ? "local mirror" : "live QBReader");
    if (subBits.length) left.appendChild(el("span", "meta db-res-sub", subBits.join(" \u00b7 ")));

    if (S.activeClue) {
      var pill = el("button", "chip db-clue-filter-pill");
      pill.type = "button";
      pill.setAttribute("aria-pressed", "true");
      pill.textContent = "Clue: " + S.activeClue.t + " (" + shown.length + "/" + combined.length + ") \u00d7";
      pill.onclick = function () {
        S.activeClue = null;
        renderSmartPanel();
        renderResultsList();
      };
      left.appendChild(pill);
    }
    bar.appendChild(left);

    var right = el("div", "db-res-tools");

    // Sort selector
    if (S.sort !== "auto" && S.sort !== "old") S.sort = "auto";
    var sortSel = el("select", "select db-sort-sel");
    sortSel.setAttribute("aria-label", "Sort results");
    [
      { v: "auto", l: "Newest" },
      { v: "old", l: "Oldest" }
    ].forEach(function (o) {
      var op = el("option", "", o.l); op.value = o.v; sortSel.appendChild(op);
    });
    sortSel.value = S.sort;
    sortSel.onchange = function () { S.sort = sortSel.value; runSearch(false); };
    right.appendChild(sortSel);

    // Toggle: put all tossups before all bonuses
    if (S.kind === "all") {
      var tfBtn = el("button", "btn ghost sm db-tu-first-btn", "Tossups first");
      tfBtn.type = "button";
      tfBtn.setAttribute("aria-pressed", S.tossupsFirst ? "true" : "false");
      tfBtn.title = "Show all tossups before all bonuses";
      tfBtn.onclick = function () {
        S.tossupsFirst = !S.tossupsFirst;
        renderResultsList();
      };
      right.appendChild(tfBtn);
    }

    // Highlight stock clues toggle
    var hlLbl = el("label", "chk db-hl-toggle");
    var hlChk = document.createElement("input");
    hlChk.type = "checkbox"; hlChk.checked = S.highlightStock;
    hlChk.onchange = function () {
      S.highlightStock = hlChk.checked;
      renderResultsList();
    };
    hlLbl.appendChild(hlChk);
    hlLbl.appendChild(document.createTextNode("Highlight stock clues"));
    right.appendChild(hlLbl);

    // Drill these results (only shown when results span multiple answers, not single-answer searches)
    if (shouldShowDrillButton(shown)) {
      var drillBtn = el("button", "btn sm", "Drill these results");
      drillBtn.type = "button";
      drillBtn.title = "Load these questions straight into Pack Analysis \u2192 Play";
      drillBtn.onclick = drillCurrentResults;
      right.appendChild(drillBtn);
    }

    bar.appendChild(right);
    host.appendChild(bar);

    if (!shown.length && S.activeClue) {
      var nf = el("div", "panel db-empty");
      nf.appendChild(el("p", "note", "None of the loaded page's questions mention \"" + S.activeClue.t + "\". Load more results or clear the clue filter."));
      host.appendChild(nf);
    }

    var list = el("div", "db-qlist");
    shown.forEach(function (qObj) {
      var card = buildQuestionCard(qObj, {
        showPacketLoc: false,
        onAnswerClick: function (ans, cat, cEl) {
          toggleCardStockDrawer(cEl, ans, cat, {
            onClueClick: function (clue) {
              S.activeClue = clue;
              renderSmartPanel();
              renderResultsList();
            }
          });
        }
      });
      renderedCards.push(card);
      list.appendChild(card);
    });
    host.appendChild(list);

    if (S.hasMore) {
      var moreWrap = el("div", "db-more-wrap");
      var moreBtn = el("button", "btn ghost", S.searching ? "Loading\u2026" : "Load more results");
      moreBtn.type = "button";
      moreBtn.disabled = S.searching;
      moreBtn.onclick = function () { runSearch(true); };
      moreWrap.appendChild(moreBtn);
      host.appendChild(moreWrap);
    }

    if (S.highlightStock || S.activeClue) {
      applyResultHighlights().then(function () {
        applyQueryHighlights(renderedCards);
      });
    } else {
      applyQueryHighlights(renderedCards);
    }
  }

  function applyResultHighlights() {
    return applyHighlightsToCards(
      renderedCards,
      S.stockEntry,
      S.activeClue ? S.activeClue.k : "",
      function (clue) {
        S.activeClue = (S.activeClue && S.activeClue.k === clue.k) ? null : clue;
        renderSmartPanel();
        renderResultsList();
      }
    );
  }

  // ---------- UI: Sets Browser & Packet Reader ----------
  function buildSetsShell(root) {
    root.textContent = "";
    if (S.reader) {
      renderPacketReader(root);
      return;
    }

    var wrap = el("div", "db-sets-wrap");
    var bar = el("div", "panel db-sets-bar");

    var row1 = el("div", "db-filter-row");
    var sInput = el("input", "input db-sets-search");
    sInput.type = "search";
    sInput.placeholder = "Filter sets by name (e.g. ACF Nationals, PACE, NAQT)...";
    sInput.value = S.setsQuery;
    sInput.setAttribute("aria-label", "Filter sets by name");
    sInput.oninput = function () { S.setsQuery = sInput.value.trim(); renderSetsBody(); };
    row1.appendChild(sInput);

    var yrIn = el("input", "input db-yr-in");
    yrIn.type = "number"; yrIn.placeholder = "Year"; yrIn.min = "1990"; yrIn.max = "2030";
    yrIn.value = S.setsYear; yrIn.setAttribute("aria-label", "Filter sets by year");
    yrIn.oninput = function () { S.setsYear = yrIn.value.trim(); renderSetsBody(); };
    row1.appendChild(yrIn);

    row1.appendChild(buildDiffPicker(S.setsDiffs, function (next) {
      S.setsDiffs = next;
      renderSetsBody();
    }));

    var sortSel = el("select", "select db-sets-sort");
    sortSel.setAttribute("aria-label", "Sort sets");
    [
      { v: "year:desc", l: "Newest" },
      { v: "year:asc", l: "Oldest" },
      { v: "diff:desc", l: "Hardest" },
      { v: "diff:asc", l: "Easiest" },
      { v: "name:asc", l: "Name A\u2013Z" },
      { v: "q:desc", l: "Most questions" }
    ].forEach(function (o) {
      var op = el("option", "", o.l); op.value = o.v; sortSel.appendChild(op);
    });
    sortSel.value = (S.setsSort || "year") + ":" + (S.setsSortDir || "desc");
    sortSel.onchange = function () {
      var parts = sortSel.value.split(":");
      S.setsSort = parts[0]; S.setsSortDir = parts[1];
      renderSetsBody();
    };
    row1.appendChild(sortSel);

    var qRow = el("div", "db-sets-quick");
    [
      { id: "all", lbl: "All sets" },
      { id: "played", lbl: "My / Played" },
      { id: "bp", lbl: "Has buzzpoints" },
      { id: "local", lbl: "Local / Private" }
    ].forEach(function (opt) {
      var b = el("button", "chip", opt.lbl);
      b.type = "button";
      b.setAttribute("aria-pressed", S.setsQuick === opt.id ? "true" : "false");
      b.onclick = function () {
        S.setsQuick = opt.id;
        Array.prototype.forEach.call(qRow.children, function (c, idx) {
          c.setAttribute("aria-pressed", ["all", "played", "bp", "local"][idx] === S.setsQuick ? "true" : "false");
        });
        renderSetsBody();
      };
      qRow.appendChild(b);
    });

    bar.appendChild(row1);
    bar.appendChild(qRow);
    wrap.appendChild(bar);

    var body = el("div", "db-sets-body");
    body.id = "db-sets-body";
    wrap.appendChild(body);
    root.appendChild(wrap);

    if (!S.setsLoaded) {
      body.appendChild(el("div", "panel db-empty", "Loading sets catalog\u2026"));
      loadSetsCatalog(false);
    } else {
      renderSetsBody();
    }
  }

  function filteredSets() {
    var q = (S.setsQuery || "").toLowerCase();
    var yr = S.setsYear ? Number(S.setsYear) : 0;
    var diffs = S.setsDiffs || [];

    var list = S.allSets.filter(function (s) {
      if (q && s.name.toLowerCase().indexOf(q) < 0) return false;
      if (yr && s.year !== yr) return false;
      if (diffs.length && diffs.indexOf(s.diff) < 0) return false;
      if (S.setsQuick === "played" && !s.playedTu && !s.playedBo && !s.localId) return false;
      if (S.setsQuick === "bp" && !s.hasBp) return false;
      if (S.setsQuick === "local" && !s.localId && !s.private && !s.localOnly) return false;
      return true;
    });

    var dir = S.setsSortDir;
    list.sort(function (a, b) {
      // Pin private/local packs first when viewing "local" or "played"
      if (S.setsQuick === "local" && a.private !== b.private) return a.private ? -1 : 1;
      var v = 0;
      if (S.setsSort === "name") v = a.name.localeCompare(b.name);
      else if (S.setsSort === "diff") v = (a.diff - b.diff) || (a.year - b.year);
      else if (S.setsSort === "tu") v = (a.tu - b.tu);
      else if (S.setsSort === "bo") v = (a.bo - b.bo);
      else if (S.setsSort === "played") v = ((a.playedTu + a.playedBo) - (b.playedTu + b.playedBo));
      else v = (a.year - b.year) || a.name.localeCompare(b.name) * -1;
      return v * dir || a.name.localeCompare(b.name);
    });
    return list;
  }

  function renderSetsBody() {
    var body = document.getElementById("db-sets-body");
    if (!body) return;
    body.textContent = "";

    var rows = filteredSets();
    var panel = el("div", "panel db-sets-panel");
    var head = el("div", "db-sets-summary");
    head.appendChild(el("span", "meta", fmtNum(rows.length) + " of " + fmtNum(S.allSets.length) + " sets"));
    panel.appendChild(head);

    if (!rows.length) {
      panel.appendChild(el("p", "note", "No sets match your filter."));
      body.appendChild(panel);
      return;
    }

    var wrap = el("div", "tablewrap db-sets-tablewrap");
    var tbl = el("table", "db-sets-tbl");
    var thead = document.createElement("thead");
    var trH = document.createElement("tr");
    [
      { col: "name", lbl: "Set" },
      { col: "year", lbl: "Year", num: true },
      { col: "diff", lbl: "Diff" },
      { col: "tu", lbl: "TU", num: true },
      { col: "bo", lbl: "B", num: true },
      { col: "played", lbl: "Status" },
      { col: "", lbl: "Actions", right: true }
    ].forEach(function (c) {
      var th = el("th", (c.num ? "num " : "") + (c.right ? "right " : "") + (c.col ? "sortable" : ""));
      th.textContent = c.lbl;
      if (c.col && S.setsSort === c.col) {
        th.appendChild(el("span", "db-sort-arrow", S.setsSortDir > 0 ? " \u25b2" : " \u25bc"));
      }
      if (c.col) {
        th.onclick = function () {
          if (S.setsSort === c.col) S.setsSortDir *= -1;
          else { S.setsSort = c.col; S.setsSortDir = (c.col === "name") ? 1 : -1; }
          renderSetsBody();
        };
      }
      trH.appendChild(th);
    });
    thead.appendChild(trH);
    tbl.appendChild(thead);

    var tbody = document.createElement("tbody");
    var cap = 200;
    rows.slice(0, cap).forEach(function (s) {
      var tr = document.createElement("tr");

      var tdName = el("td", "db-set-name-cell");
      var nmInner = el("div", "db-set-name-inner");
      nmInner.appendChild(el("span", "db-set-name", s.name));
      var badges = el("span", "db-set-badges");
      if (s.private) badges.appendChild(el("span", "db-badge is-local", "Private"));
      else if (s.localOnly) badges.appendChild(el("span", "db-badge is-local", "Local"));
      if (s.hasBp) {
        var bp = el("span", "db-badge is-bp", "BP");
        bp.title = "Buzzpoints data available for this set";
        badges.appendChild(bp);
      }
      if (badges.childNodes.length) nmInner.appendChild(badges);
      tdName.appendChild(nmInner);
      tr.appendChild(tdName);

      tr.appendChild(el("td", "num db-mono-dim", s.year || "\u2014"));
      var tdDiff = el("td", "db-diff-cell");
      if (s.diff) tdDiff.appendChild(el("span", "db-dot", dotShort(s.diff)));
      else tdDiff.textContent = "\u2014";
      tr.appendChild(tdDiff);

      tr.appendChild(el("td", "num db-mono-dim", s.tu ? fmtNum(s.tu) : "\u2014"));
      tr.appendChild(el("td", "num db-mono-dim", s.bo ? fmtNum(s.bo) : "\u2014"));

      var tdStat = el("td", "db-stat-cell");
      if (s.playedTu || s.playedBo) {
        var prog = s.playedTu
          ? (s.playedTu + "/" + (s.tu || "?") + " heard")
          : (s.playedBo + "/" + (s.bo || "?") + " B");
        tdStat.appendChild(el("span", "db-prog-badge", prog));
      } else if (s.localId) {
        tdStat.appendChild(el("span", "db-mono-dim", "Loaded"));
      }
      tr.appendChild(tdStat);

      var tdAct = el("td", "right db-act-cell");
      var readBtn = el("button", "btn ghost sm", "Read");
      readBtn.type = "button";
      readBtn.onclick = function () { openPacketReader(s.name, 1, s); };
      var playBtn = el("button", "btn sm", "Play");
      playBtn.type = "button";
      playBtn.onclick = function () {
        if (bridge().playSetByName) {
          playBtn.disabled = true;
          playBtn.textContent = "Loading\u2026";
          Promise.resolve(bridge().playSetByName(s.name, s.localId)).finally(function () {
            playBtn.disabled = false;
            playBtn.textContent = "Play";
          });
        }
      };
      tdAct.appendChild(readBtn);
      tdAct.appendChild(playBtn);
      tr.appendChild(tdAct);
      tbody.appendChild(tr);
    });
    tbl.appendChild(tbody);
    wrap.appendChild(tbl);
    panel.appendChild(wrap);

    if (rows.length > cap) {
      panel.appendChild(el("div", "meta", "Showing first " + cap + " sets \u2014 refine the filter above to narrow down."));
    }
    body.appendChild(panel);
  }

  // ---------- Packet Reader ----------
  async function openPacketReader(setName, packetNum, setMeta) {
    S.subtab = "sets";
    syncSubtabUI();
    var meta = setMeta || S.allSets.find(function (x) { return x.name.toLowerCase() === setName.toLowerCase(); }) || {};
    S.reader = {
      setName: meta.name || setName,
      localId: meta.localId || "",
      year: meta.year || 0,
      diff: meta.diff || 0,
      packets: [],
      packetNum: packetNum || 1,
      kind: "all",
      tossups: [],
      bonuses: [],
      loading: true,
      error: "",
      highlightStock: false,
      hideAnswers: false,
      stockEntry: null,
      _reqId: 0
    };
    renderView();
    await loadReaderPacket(S.reader.packetNum);
  }

  async function loadReaderPacket(pktNum) {
    var R = S.reader;
    if (!R) return;
    var reqId = (R._reqId = (R._reqId || 0) + 1);
    R.packetNum = pktNum;
    R.loading = true;
    R.error = "";
    renderView();
    window.scrollTo({ top: 0, behavior: "instant" });

    try {
      // 1. Local/private uploaded pack?
      var localPacks = bridge().getLocalPacks ? bridge().getLocalPacks() : [];
      var lp = localPacks.find(function (p) {
        return (R.localId && p.id === R.localId) || p.name.toLowerCase() === R.setName.toLowerCase();
      });
      if (lp && (lp.private || lp.localOnly)) {
        var loaded = await lp.load();
        var pktMap = {};
        function addToPkt(obj, kind) {
          var key = obj.pl || obj.p || "Packet 1";
          if (!pktMap[key]) pktMap[key] = { key: key, tus: [], bos: [] };
          if (kind === "tu") pktMap[key].tus.push(obj); else pktMap[key].bos.push(obj);
        }
        (loaded.items || []).forEach(function (it) { addToPkt(it, "tu"); });
        (loaded.bonuses || []).forEach(function (b) { addToPkt(b, "bo"); });
        var keys = Object.keys(pktMap);
        R.packets = keys.map(function (k, idx) {
          return { number: idx + 1, name: k, tossups: pktMap[k].tus.length, bonuses: pktMap[k].bos.length };
        });
        var pickIdx = Math.max(0, Math.min(keys.length - 1, (pktNum || 1) - 1));
        var chosen = pktMap[keys[pickIdx]] || { tus: [], bos: [] };
        R.packetNum = pickIdx + 1;
        R.tossups = chosen.tus.map(function (it) {
          return {
            id: it.id, kind: "tossup", set: R.setName, year: R.year, difficulty: R.diff,
            packet: R.packetNum, number: it.n || 0, category: it.g || "", subcategory: it.sub || "",
            question: it.q || "", question_sanitized: it.q || "",
            answer: it.ah || it.a || "", answer_sanitized: it.a || "",
            main: it.main || SC().parseAnswer(it.a || "").main,
            akey: SC().parseAnswer(it.a || "").akey,
            localBadge: lp.private ? "Private" : "Local pack"
          };
        });
        R.bonuses = chosen.bos.map(function (b) {
          var anss = b.answers || [];
          return {
            id: b.id, kind: "bonus", set: R.setName, year: R.year, difficulty: R.diff,
            packet: R.packetNum, number: b.n || 0, category: b.g || "", subcategory: b.sub || "",
            leadin: b.leadin || "", leadin_sanitized: b.leadin || "",
            parts: b.parts || [], parts_sanitized: b.parts || [],
            answers: b.ah && b.ah.length ? b.ah : anss, answers_sanitized: anss,
            mains: anss.map(function (a) { return SC().parseAnswer(a || "").main; }),
            akeys: anss.map(function (a) { return SC().parseAnswer(a || "").akey; }),
            localBadge: lp.private ? "Private" : "Local pack"
          };
        });
        R.loading = false;
        renderView();
        return;
      }

      // 2. Local SQLite mirror (/api/qbr/packet)
      var loadedFromMirror = false;
      if (isLocal()) {
        var mr = await fetch("/api/qbr/packet?" + new URLSearchParams({ set: R.setName, packet: String(pktNum) }));
        if (mr.ok) {
          var mj = await mr.json();
          if (mj && !mj.error) {
            R.year = mj.year || R.year;
            R.diff = mj.difficulty || R.diff;
            R.packets = mj.packets || [];
            R.packetNum = mj.packet || pktNum;
            R.tossups = mj.tossups || [];
            R.bonuses = mj.bonuses || [];
            loadedFromMirror = true;
          }
        }
      }

      // 3. Live QBReader CORS fallback
      if (!loadedFromMirror) {
        if (!R.packets.length) {
          var nr = await fetch(QBR_API + "num-packets?" + new URLSearchParams({ setName: R.setName }));
          if (nr.ok) {
            var nj = await nr.json();
            var count = Number(nj && (nj.numPackets || nj)) || 1;
            R.packets = [];
            for (var p = 1; p <= count; p++) R.packets.push({ number: p, name: "Packet " + p });
          }
        }
        var pr = await fetch(QBR_API + "packet?" + new URLSearchParams({ setName: R.setName, packetNumber: String(pktNum) }));
        if (!pr.ok) throw new Error("QBReader packet request failed (" + pr.status + ")");
        var pj = await pr.json();
        R.tossups = (pj.tossups || []).map(normalizeQbrTossup);
        R.bonuses = (pj.bonuses || []).map(normalizeQbrBonus);
        if (!R.year && R.tossups[0]) R.year = R.tossups[0].year;
        if (!R.diff && R.tossups[0]) R.diff = R.tossups[0].difficulty;
      }
      R.loading = false;
      renderView();
    } catch (e) {
      R.loading = false;
      R.error = (e && e.message) ? e.message : String(e);
      renderView();
    }
  }

  function renderPacketReader(root) {
    var R = S.reader;
    var wrap = el("div", "db-reader-wrap");

    // Sticky-friendly header bar
    var top = el("div", "panel db-reader-bar");
    var rowA = el("div", "db-reader-head");
    var leftA = el("div", "db-reader-title-grp");
    var backBtn = el("button", "btn ghost sm", "\u2190 All sets");
    backBtn.type = "button";
    backBtn.onclick = function () { S.reader = null; renderView(); };
    leftA.appendChild(backBtn);

    var titleEl = el("h2", "db-reader-title", R.setName);
    leftA.appendChild(titleEl);
    if (R.diff) leftA.appendChild(el("span", "db-dot", dotShort(R.diff)));
    rowA.appendChild(leftA);

    var actionsA = el("div", "row");
    actionsA.style.gap = "6px";
    var drillPktBtn = el("button", "btn ghost sm", "Drill this packet");
    drillPktBtn.type = "button";
    drillPktBtn.disabled = R.loading || (!R.tossups.length && !R.bonuses.length);
    drillPktBtn.onclick = function () {
      if (bridge().playCustomQuestions) {
        bridge().playCustomQuestions(R.setName + " · Packet " + R.packetNum, R.tossups, R.bonuses);
      }
    };
    actionsA.appendChild(drillPktBtn);
    var playBtn = el("button", "btn sm", "Play this set");
    playBtn.type = "button";
    playBtn.onclick = function () {
      if (bridge().playSetByName) bridge().playSetByName(R.setName, R.localId);
    };
    actionsA.appendChild(playBtn);
    rowA.appendChild(actionsA);
    top.appendChild(rowA);

    // Packet selector + format tabs + highlight toggle
    var rowB = el("div", "db-reader-controls");
    var pktNav = el("div", "db-pkt-nav");
    var prevBtn = el("button", "btn ghost sm", "\u2190");
    prevBtn.type = "button"; prevBtn.title = "Previous packet";
    var pktSel = el("select", "select db-pkt-sel");
    pktSel.setAttribute("aria-label", "Select packet");
    var pkts = R.packets.length ? R.packets : [{ number: R.packetNum, name: "Packet " + R.packetNum }];
    pkts.forEach(function (p) {
      var op = el("option", "", "Packet " + p.number + (p.name && p.name !== "Packet " + p.number && p.name.length <= 22 && p.name.indexOf("_") < 0 ? (" \u00b7 " + p.name) : ""));
      op.value = String(p.number);
      pktSel.appendChild(op);
    });
    pktSel.value = String(R.packetNum);
    pktSel.onchange = function () { loadReaderPacket(Number(pktSel.value)); };
    var idxNow = pkts.findIndex(function (p) { return p.number === R.packetNum; });
    prevBtn.disabled = idxNow <= 0;
    prevBtn.onclick = function () { if (idxNow > 0) loadReaderPacket(pkts[idxNow - 1].number); };
    var nextBtn = el("button", "btn ghost sm", "\u2192");
    nextBtn.type = "button"; nextBtn.title = "Next packet";
    nextBtn.disabled = idxNow < 0 || idxNow >= pkts.length - 1;
    nextBtn.onclick = function () { if (idxNow >= 0 && idxNow < pkts.length - 1) loadReaderPacket(pkts[idxNow + 1].number); };
    pktNav.appendChild(prevBtn);
    pktNav.appendChild(pktSel);
    pktNav.appendChild(nextBtn);
    rowB.appendChild(pktNav);

    var kindSeg = el("div", "seg");
    [
      { id: "all", lbl: "All (" + (R.tossups.length + R.bonuses.length) + ")" },
      { id: "tossup", lbl: "Tossups (" + R.tossups.length + ")" },
      { id: "bonus", lbl: "Bonuses (" + R.bonuses.length + ")" }
    ].forEach(function (o) {
      var b = el("button", "", o.lbl);
      b.type = "button";
      b.setAttribute("aria-pressed", R.kind === o.id ? "true" : "false");
      b.onclick = function () { R.kind = o.id; renderView(); };
      kindSeg.appendChild(b);
    });
    rowB.appendChild(kindSeg);

    var hlLbl = el("label", "chk db-hl-toggle");
    var hlChk = document.createElement("input");
    hlChk.type = "checkbox"; hlChk.checked = R.highlightStock;
    hlChk.onchange = function () {
      R.highlightStock = hlChk.checked;
      renderView();
    };
    hlLbl.appendChild(hlChk);
    hlLbl.appendChild(document.createTextNode("Highlight stock clues"));
    rowB.appendChild(hlLbl);

    var hideLbl = el("label", "chk db-hl-toggle");
    var hideChk = document.createElement("input");
    hideChk.type = "checkbox"; hideChk.checked = !!R.hideAnswers;
    hideChk.onchange = function () {
      R.hideAnswers = hideChk.checked;
      wrap.classList.toggle("is-hide-ans", R.hideAnswers);
    };
    hideLbl.appendChild(hideChk);
    hideLbl.appendChild(document.createTextNode("Hide answers"));
    rowB.appendChild(hideLbl);

    top.appendChild(rowB);
    wrap.appendChild(top);
    if (R.hideAnswers) wrap.classList.add("is-hide-ans");

    // Optional Stock Clues drawer in Packet Reader
    var stockHost = el("div", "db-reader-stock");
    stockHost.id = "db-reader-stock";
    if (R.stockEntry) {
      SC().renderStockCard(stockHost, R.stockEntry, {
        expanded: false,
        onClose: function () { R.stockEntry = null; renderView(); },
        onFoilClick: function (foilName) {
          S.reader = null;
          S.subtab = "search";
          syncSubtabUI();
          buildSearchShell(document.getElementById("view-db"));
          pivotToAnswerSearch(foilName);
        }
      });
    }
    wrap.appendChild(stockHost);

    if (R.loading) {
      wrap.appendChild(el("div", "panel db-empty", "Loading Packet " + R.packetNum + "\u2026"));
      root.appendChild(wrap);
      return;
    }
    if (R.error) {
      var er = el("div", "panel db-empty is-err");
      er.appendChild(el("p", "note", R.error));
      wrap.appendChild(er);
      root.appendChild(wrap);
      return;
    }

    var cards = [];
    function onReaderAnswerClick(ans, cat, cEl) {
      toggleCardStockDrawer(cEl, ans, cat, { fromReader: true });
    }

    if (R.kind !== "bonus" && R.tossups.length) {
      var tuSec = el("div", "db-reader-sec");
      tuSec.appendChild(el("div", "label db-reader-seclbl", "Tossups"));
      R.tossups.forEach(function (t) {
        var c = buildQuestionCard(t, { showPacketLoc: true, onAnswerClick: onReaderAnswerClick });
        cards.push(c);
        tuSec.appendChild(c);
      });
      wrap.appendChild(tuSec);
    }
    if (R.kind !== "tossup" && R.bonuses.length) {
      var boSec = el("div", "db-reader-sec");
      boSec.appendChild(el("div", "label db-reader-seclbl", "Bonuses"));
      R.bonuses.forEach(function (b) {
        var c = buildQuestionCard(b, { showPacketLoc: true, onAnswerClick: onReaderAnswerClick });
        cards.push(c);
        boSec.appendChild(c);
      });
      wrap.appendChild(boSec);
    }
    if (!cards.length) {
      wrap.appendChild(el("div", "panel db-empty", "No questions in this packet."));
    } else if (pkts.length > 1) {
      var botNav = el("div", "panel db-reader-foot");
      var bPrev = el("button", "btn ghost sm", "\u2190 Previous packet");
      bPrev.type = "button"; bPrev.disabled = idxNow <= 0;
      bPrev.onclick = function () { if (idxNow > 0) loadReaderPacket(pkts[idxNow - 1].number); };
      var bLbl = el("span", "meta", "Packet " + R.packetNum + " of " + pkts.length);
      var bNext = el("button", "btn ghost sm", "Next packet \u2192");
      bNext.type = "button"; bNext.disabled = idxNow < 0 || idxNow >= pkts.length - 1;
      bNext.onclick = function () { if (idxNow >= 0 && idxNow < pkts.length - 1) loadReaderPacket(pkts[idxNow + 1].number); };
      botNav.appendChild(bPrev); botNav.appendChild(bLbl); botNav.appendChild(bNext);
      wrap.appendChild(botNav);
    }

    root.appendChild(wrap);

    if (R.highlightStock && cards.length) {
      applyHighlightsToCards(cards, R.stockEntry, "", null);
    }
  }

  // ---------- subtab switching & lifecycle ----------
  function syncSubtabUI() {
    var sBtn = document.getElementById("dbtab-search");
    var pBtn = document.getElementById("dbtab-sets");
    if (sBtn) sBtn.setAttribute("aria-selected", S.subtab === "search" ? "true" : "false");
    if (pBtn) pBtn.setAttribute("aria-selected", S.subtab === "sets" ? "true" : "false");
  }

  function renderView() {
    var root = document.getElementById("view-db");
    if (!root) return;
    syncSubtabUI();
    if (S.subtab === "sets") {
      buildSetsShell(root);
    } else {
      buildSearchShell(root);
    }
  }

  function setSubtab(tab) {
    S.subtab = tab === "sets" ? "sets" : "search";
    if (S.subtab === "sets") S.reader = null;
    renderView();
    if (S.subtab === "sets") loadSetsCatalog(false);
  }

  function onShow() {
    if (!S.mounted) {
      S.mounted = true;
      renderView();
      loadSetsCatalog(false);
    } else {
      syncSubtabUI();
    }
  }

  global.BuzzDrillDB = {
    onShow: onShow,
    setSubtab: setSubtab,
    openPacketReader: openPacketReader,
    openStockForAnswer: openStockForAnswer
  };
})(window);
