# -*- coding: utf-8 -*-
"""Local server for Arabella.

Serves the drill/ folder next to this file on http://127.0.0.1:8788. Everything it plays and records, one file per set:

    drill/tossups.json                 the studied collection (qb_drill_build.py)
    data/drill/sets/<id>.json          packs, tossups + bonuses (built by scripts, or uploaded in the page)
    data/drill/buzzes/<id>.jsonl       one line per tossup heard
    data/drill/bonuses/<id>.jsonl      one line per bonus heard
    data/drill/sessions/<id>.json      whole sessions as the page saved them at the end
    data/drill/buzzpoints/<id>.json    real tournaments' buzzpoints for "Against the field" (buzzpoints_build.py, or
                                       uploaded in the page); raw/ holds what they were built from

A set or buzzpoints file marked "private" (not on QBReader or public anywhere) never leaves this machine: the page
doesn't sync its records to the cloud.

Writes that replace a file go through a temp file, and appends skip a record already logged (same session, question,
and time), so the page can resend after a dropped connection without double counting.
"""
import argparse
import concurrent.futures
import hashlib
import json
import mimetypes
import os
import re
import subprocess
import sys
import threading
import time
import urllib.request
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

HERE = os.path.dirname(os.path.abspath(__file__))
DRILL_DIR = os.path.join(HERE, "drill")
STORE_DIR = os.path.join(HERE, "data", "drill")
SETS_DIR = os.path.join(STORE_DIR, "sets")
BP_DIR = os.path.join(STORE_DIR, "buzzpoints")
PROFILE_JSON = os.path.join(STORE_DIR, "profile.json")   # who the player is in real games: {"realNames": [...]}
# Tossups marked "Add to Anki" in the page: the clues to work into the decks (a missed clue onto a card's back, or a
# new card) by the deck rules, report first. {"items": [{key, set, id, q, answer, buzz, words, result, ...}]}
ANKI_QUEUE_JSON = os.path.join(STORE_DIR, "anki_queue.json")
STUDIED_JSON = os.path.join(DRILL_DIR, "tossups.json")
EXPORT_DIR = (
    os.path.join(os.path.dirname(HERE), "exports")
    if os.path.basename(os.path.dirname(HERE)).lower() == "qb"
    else os.path.join(STORE_DIR, "exports")
)

PORT = 8788
LOCK = threading.Lock()
_ANKI_CACHE = None
_PACK_CACHE = {}   # set file -> (mtime, the set as served, Anki-annotated; when, time.time())
_BP_INDEX = {}   # file -> (mtime, summary)


def _slug(s):
    s = re.sub(r"[^a-zA-Z0-9_-]+", "_", (s or "").strip()).strip("_").lower()
    return s[:64] or "custom_pack"


def _set_paths(set_id):
    """(pack, tossup log, session file) for a set."""
    sid = _slug(set_id)
    return (
        STUDIED_JSON if sid == "studied" else os.path.join(SETS_DIR, sid + ".json"),
        os.path.join(STORE_DIR, "buzzes", sid + ".jsonl"),
        os.path.join(STORE_DIR, "sessions", sid + ".json"),
    )


def _bonus_log_path(set_id):
    return os.path.join(STORE_DIR, "bonuses", _slug(set_id) + ".jsonl")


def _write_atomic(path, text):
    """Write through a temp file so a crash mid-write cannot truncate what was there."""
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        f.write(text)
    os.replace(tmp, path)


def _row_key(row):
    return (row.get("sessionId") or "", row.get("id"), row.get("ts"))


def _read_jsonl(path):
    if not os.path.exists(path):
        return []
    out = []
    with open(path, encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if line:
                try:
                    out.append(json.loads(line))
                except json.JSONDecodeError:
                    pass
    return out


def _read_json_list(path):
    if not os.path.exists(path):
        return []
    try:
        with open(path, encoding="utf-8") as f:
            data = json.load(f)
            return data if isinstance(data, list) else []
    except Exception:
        return []


def _append_jsonl(path, row):
    """Append one record; returns False if the log already has it (a resend)."""
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with LOCK:
        if any(_row_key(old) == _row_key(row) for old in _read_jsonl(path)):
            return False
        row["recordedAt"] = time.strftime("%Y-%m-%dT%H:%M:%S")
        with open(path, "a", encoding="utf-8") as f:
            f.write(json.dumps(row, ensure_ascii=False) + "\n")
        return True


def _remove_jsonl(path, target):
    """Remove the most recent matching JSONL line when the user clicks Undo."""
    if not os.path.exists(path):
        return False
    want_sid = target.get("sessionId")
    want_id = target.get("id")
    want_ts = target.get("ts")
    with LOCK:
        with open(path, encoding="utf-8") as f:
            lines = [ln.rstrip("\r\n") for ln in f if ln.strip()]
        drop_idx = None
        for i in range(len(lines) - 1, -1, -1):
            try:
                obj = json.loads(lines[i])
            except Exception:
                continue
            if obj.get("sessionId") == want_sid and obj.get("id") == want_id:
                if want_ts is None or obj.get("ts") == want_ts:
                    drop_idx = i
                    break
        if drop_idx is None:
            return False
        lines.pop(drop_idx)
        _write_atomic(path, "\n".join(lines) + ("\n" if lines else ""))
        return True


def _append_buzz(set_id, row):
    _, buzz_path, _ = _set_paths(set_id)
    return _append_jsonl(buzz_path, row)


def _remove_buzz(set_id, target):
    _, buzz_path, _ = _set_paths(set_id)
    return _remove_jsonl(buzz_path, target)


def _upsert_session(set_id, sess):
    _, _, sess_path = _set_paths(set_id)
    os.makedirs(os.path.dirname(sess_path), exist_ok=True)
    with LOCK:
        sessions = _read_json_list(sess_path)
        sid = sess.get("id")
        for i, old in enumerate(sessions):
            if old.get("id") == sid:
                sessions[i] = sess
                break
        else:
            sessions.append(sess)
        _write_atomic(sess_path, json.dumps(sessions, ensure_ascii=False, indent=2))


def _anki_index():
    global _ANKI_CACHE
    if _ANKI_CACHE is not None:
        return _ANKI_CACHE
    try:
        from qbr import anki
        _ANKI_CACHE = anki.index()
    except Exception:
        _ANKI_CACHE = {}
    return _ANKI_CACHE


def _answer_anki_meta(ans_text, names, text_blob, _key, parse_answer):
    pa = parse_answer(ans_text or "")
    main = pa.get("main") or ""
    accepts = pa.get("accepts") or []
    status = ""
    for cand in [main] + list(accepts):
        k = _key(cand)
        if k and k in names:
            got = names[k][0]
            if got == "studied":                          # qbr.anki splits active cards by review; here both are "card"
                got = "card"
            if got == "card":
                status = "card"
                break
            if not status:
                status = got
    if not status and main:
        k = _key(main)
        if len(k) >= 3 and (" %s " % k) in text_blob:
            status = "text"
    return main, accepts, status


# Match within the decks that study the question's subject: any deck with a part of its path ("QB::Fine Arts::Music")
# named after the category or one of its usual subjects. A category no deck is named for uses the whole collection, so
# any deck layout works.
_CATEGORY_DECK_NAMES = {
    "fine arts": {"art", "arts", "visual fine arts", "auditory fine arts", "other fine arts", "music", "classical music",
                  "opera", "architecture", "film", "photography", "dance", "jazz", "painting", "sculpture", "art history",
                  "vfa", "afa", "ovfa", "oafa"},
    "literature": {"lit", "poetry", "poems", "novels", "drama", "fiction"},
    "science": {"biology", "chemistry", "physics", "math", "mathematics", "astronomy", "earth science",
                "computer science"},
    "history": {"world history", "american history", "us history", "european history", "ancient history"},
    "mythology": {"myth", "myths"},
    "social science": {"economics", "psychology", "linguistics", "sociology", "anthropology"},
    "pop culture": {"trash"},
}
_ANSWER_CATEGORY_INDEXES = {}        # Anki search -> (time, index), shared by every category that ends up searching it
_ANSWER_CATEGORY_LOCK = threading.Lock()


_DECK_NAMES = [0.0, []]   # (when, AnkiConnect's deck list): asked once per 5 minutes, not once per tossup


def _deck_names(anki):
    if time.monotonic() - _DECK_NAMES[0] >= 300 or not _DECK_NAMES[1]:
        _DECK_NAMES[1] = anki._call("deckNames")
        _DECK_NAMES[0] = time.monotonic()
    return _DECK_NAMES[1]


def _category_query(anki, category):
    # Places come up in every category (a History tossup on Denmark, a Literature one on Naples), so a Geography deck
    # is always searched too: without it 29 of ACF Winter's 73 carded answers read as not in Anki.
    want = _CATEGORY_DECK_NAMES.get(category, set()) | {category, "geography", "geo"}
    decks = [d for d in _deck_names(anki) if any(part.strip().casefold() in want for part in d.split("::"))]
    escape = lambda d: d.replace("\\", "\\\\").replace('"', '\\"').replace("*", "\\*").replace("_", "\\_")
    return " OR ".join('deck:"%s"' % escape(d) for d in decks) or "deck:*"


# Building a category's index reads every note in its decks through AnkiConnect: most of a minute for a big
# collection. Each one is also kept on disk (data/drill/.cache/anki-*.json), so a new set, or a restart, reuses it at
# once; one older than 5 minutes is still used, and rebuilt in the background as cards change.
_ANSWER_CATEGORY_REFRESHING = set()


def _category_cache_path(query):
    return os.path.join(STORE_DIR, ".cache", "anki-%s.json" % hashlib.sha1(query.encode("utf-8")).hexdigest()[:16])


def _build_category_index(anki, query):
    index = anki.build(query, persist=False)
    _ANSWER_CATEGORY_INDEXES[query] = (time.monotonic(), index)
    try:
        os.makedirs(os.path.dirname(_category_cache_path(query)), exist_ok=True)
        _write_atomic(_category_cache_path(query), json.dumps(index, ensure_ascii=False))
    except OSError:
        pass
    return index


def _refresh_category_index(query):
    try:
        from qbr import anki
        _build_category_index(anki, query)
    except Exception:
        pass
    finally:
        _ANSWER_CATEGORY_REFRESHING.discard(query)


def _answer_category_index(category):
    category = (category or "").strip().casefold()
    with _ANSWER_CATEGORY_LOCK:
        try:
            from qbr import anki
            query = _category_query(anki, category)
            cached = _ANSWER_CATEGORY_INDEXES.get(query)
            if not cached and os.path.isfile(_category_cache_path(query)):
                with open(_category_cache_path(query), encoding="utf-8") as f:
                    index = json.load(f)
                age = max(0.0, time.time() - float(index.get("built") or 0))
                cached = (time.monotonic() - age, index)
                _ANSWER_CATEGORY_INDEXES[query] = cached
            if cached:
                if time.monotonic() - cached[0] >= 300 and query not in _ANSWER_CATEGORY_REFRESHING:
                    _ANSWER_CATEGORY_REFRESHING.add(query)
                    threading.Thread(target=_refresh_category_index, args=(query,), daemon=True).start()
                return cached[1]
            return _build_category_index(anki, query)
        except Exception:
            return {}


def _annotate_anki(items, bonuses=()):
    from qbr.text import _key, parse_answer

    indexes = {}
    def match(answer, category):
        if category not in indexes:
            idx = _answer_category_index(category)
            indexes[category] = idx.get("names") or {}, " " + (idx.get("text") or "") + " "
        names, text_blob = indexes[category]
        return _answer_anki_meta(answer, names, text_blob, _key, parse_answer)

    for it in items:
        main, _, status = match(it.get("a") or "", it.get("g"))
        if main and not it.get("main"):
            it["main"] = main
        it["anki"] = status
    for bo in bonuses:
        bo["part_meta"] = [
            {"main": main, "accepts": accepts, "anki": status}
            for main, accepts, status in (
                match(answer, bo.get("g")) for answer in bo.get("answers") or []
            )
        ]
    return items, bonuses


_DECK_ENT_CACHE = {}
_MUSIC_KEY_RE = re.compile(r"^[a-g](?:\s+(?:flat|sharp|major|minor|natural))+$")
_GENERIC_CLUE_TOKENS = frozenset(
    """
    instrument instruments piece pieces work works movement movements composer composers
    painting paintings painter novel novels author writer poet poem poems opera operas
    symphony symphonies concerto concertos sonata sonatas prelude preludes ballade ballades
    chaconne etude etudes waltz nocturne mass requiem aria overture fantasia serenade
    quartet quintet trio duo caprice caprices variation variations suite obsession
    country countries city cities river rivers mountain mountains element elements
    compound compounds molecule molecules protein proteins disease planet star monarch
    emperor king queen president battle treaty century centuries character characters
    protagonist protagonists narrator title book story short play plays film movie
    sculptor sculpture building architect scientist physicist chemist biologist mathematician philosopher
    """.split()
)


def _find_notes_for_phrase(fe, by_name, deck_blob, exclude_k="", scope=None):
    """Locate up to 2 Anki note names containing folded phrase `fe` anywhere in the collection."""
    if not fe or (" " + fe + " ") not in deck_blob:
        return []
    key = (scope, fe)
    cached = _DECK_ENT_CACHE.get(key)
    if cached is None:
        hits = []
        needle = " " + fe + " "
        for nk, nv in by_name.items():
            if needle in (" " + nv + " "):
                hits.append(nk)
                if len(hits) >= 4:
                    break
        _DECK_ENT_CACHE[key] = hits
        cached = hits
    return [k for k in cached if k != exclude_k][:2]


def _clue_match(payload):
    """Compare each tossup sentence against Anki notes in the question?s category."""
    category = (payload.get("category") or "").strip().casefold()
    idx = _answer_category_index(category)
    names = idx.get("names") or {}
    by_name = idx.get("by_name") or {}
    if not names:
        return {"status": "", "sentences": []}
    try:
        from qbr.text import _STOP, _key, fold, parse_answer, sentences, things, where
    except Exception:
        return {"status": "", "sentences": []}

    q_text = payload.get("q") or ""
    a_text = payload.get("a") or ""
    pa = parse_answer(a_text)
    main = payload.get("main") or pa.get("main") or ""
    accepts = pa.get("accepts") or []
    cands = []
    for raw in [main] + list(accepts):
        k = _key(raw)
        if k and k not in cands:
            cands.append(k)

    best_k, status, model = "", "", ""
    for k in cands:
        if k in names:
            got, got_model = names[k][0], names[k][1]
            if got == "studied":                          # qbr.anki splits active cards by review; here both are "card"
                got = "card"
            if got == "card":
                best_k, status, model = k, got, got_model
                break
            if not status:
                best_k, status, model = k, got, got_model

    deck_blob = " " + (idx.get("text") or "") + " "
    if not best_k and main and len(_key(main)) >= 3 and (" %s " % _key(main)) in deck_blob:
        status = "text"

    note_text = by_name.get(best_k) or ""
    note_blob = " " + note_text + " "
    ans_words = set()
    for c in cands:
        ans_words.update(c.split())

    sent_out = []
    w_cursor = 0
    for st in sentences(q_text):
        s_str = st["s"]
        w_len = len(s_str.split())
        w_start, w_end = w_cursor, w_cursor + w_len
        w_cursor = w_end

        phrase_hits = []
        sentence_words = fold(s_str).split()
        # Require a contiguous passage carrying at least three content words.
        # Prefer longer excerpts and skip fragments already shown.
        if best_k:
            for width in range(min(10, len(sentence_words)), 3, -1):
                for start in range(len(sentence_words) - width + 1):
                    words = sentence_words[start:start + width]
                    content = set(words) - _STOP - _GENERIC_CLUE_TOKENS - ans_words
                    if sum(len(word) >= 3 for word in content) < 3:
                        continue
                    phrase = " ".join(words)
                    if " " + phrase + " " in note_blob and not any(phrase in hit for hit in phrase_hits):
                        phrase_hits.append(phrase)
                        if len(phrase_hits) == 4:
                            break
                if len(phrase_hits) == 4:
                    break
            # A card puts a clue in its own words, so a named thing from the sentence (a title, a person, a place) on
            # the answer's note counts too; a run of words rarely survives the rewording (1.2% of ACF Winter's clues).
            for _, entity in things(s_str):
                fe = fold(entity)
                words = fe.split()
                content = [w for w in words if w not in _STOP and w not in _GENERIC_CLUE_TOKENS and w not in ans_words]
                if not content or len(fe) < 5 or len(phrase_hits) == 4:
                    continue
                if (" " + fe + " ") in note_blob and not any(fe in hit for hit in phrase_hits):
                    phrase_hits.append(fe)

        deck_hits = []
        if not phrase_hits:
            for _, entity in things(s_str):
                phrase = fold(entity)
                words = set(phrase.split()) - _STOP - _GENERIC_CLUE_TOKENS - ans_words
                if len(phrase.split()) < 4 or sum(len(word) >= 3 for word in words) < 3:
                    continue
                other_notes = _find_notes_for_phrase(phrase, by_name, deck_blob, exclude_k=best_k, scope=(category, idx.get("built")))
                if other_notes:
                    deck_hits.append({"clue": entity, "notes": other_notes})
                    if len(deck_hits) == 4:
                        break

        sent_out.append({
            "i": st["i"],
            "stage": where(st["pos"], st["give"]),
            "power": st["power"],
            "give": st["give"],
            "w0": w_start,
            "w1": w_end,
            "s": s_str,
            "covered": bool(phrase_hits),
            "matches": phrase_hits,
            "deckHits": deck_hits,
        })

    return {
        "status": status,
        "noteType": model,
        "matchedName": best_k,
        "sentences": sent_out,
    }


def _set_clue_audit(payload):
    """Batch clue-level comparison across played tossups for Set Analysis."""
    records = payload.get("records") or []
    out = []
    for r in records[:600]:
        q_text = r.get("q") or ""
        if not q_text:
            continue
        cm = _clue_match({"q": q_text, "a": r.get("a") or "", "main": r.get("main") or "",
                          "category": r.get("category") or ""})
        sents = cm.get("sentences") or []
        buzz = r.get("buzz")
        heard_sents = [s for s in sents if buzz is None or s["w0"] <= buzz]
        if not heard_sents and sents:
            heard_sents = [sents[0]]

        heard_card = any(s["covered"] for s in heard_sents)
        heard_deck = any(bool(s.get("deckHits")) for s in heard_sents)
        heard_kind = "card" if heard_card else ("deck" if heard_deck else "none")

        buzz_kind = "none"
        buzz_clues = []
        if buzz is not None:
            bs = None
            for s in sents:
                if s["w0"] <= buzz <= s["w1"]:
                    bs = s
                    break
            if bs is None and heard_sents:
                bs = heard_sents[-1]
            if bs:
                if bs["covered"]:
                    buzz_kind = "card"
                    buzz_clues = list(bs["matches"])
                elif bs.get("deckHits"):
                    buzz_kind = "deck"
                    buzz_clues = [d["clue"] + " (" + ", ".join(d["notes"]) + ")" for d in bs["deckHits"]]

        heard_clues = []
        for s in heard_sents:
            for m in s.get("matches") or []:
                if m not in heard_clues:
                    heard_clues.append(m)
            for d in s.get("deckHits") or []:
                lbl = d["clue"] + " -> " + d["notes"][0]
                if lbl not in heard_clues:
                    heard_clues.append(lbl)

        out.append({
            "id": r.get("id"),
            "totalClues": len(sents),
            "coveredClues": sum(1 for s in sents if s["covered"] or s.get("deckHits")),
            "heardKind": heard_kind,
            "buzzKind": buzz_kind,
            "noteName": cm.get("matchedName") or "",
            "noteType": cm.get("noteType") or "",
            "onCardSents": sum(1 for s in heard_sents if s["covered"]),
            "heardSents": len(heard_sents),
            "clues": (buzz_clues or heard_clues)[:5],
        })
    return {"items": out}


# qbr keeps one SQLite connection per process, usable only from the thread that opened it, so every mirror lookup
# runs on this one worker thread rather than on the request threads.
_MIRROR = concurrent.futures.ThreadPoolExecutor(max_workers=1, thread_name_prefix="qbr-mirror")


_QBR_ANKI_CACHE = [0.0, None]   # [loaded_ts, idx]


def _qbr_anki_idx():
    """Cached qbr.anki.index() for fast (<30 ms) local Anki badge enrichment."""
    from qbr import anki as qbr_anki
    now = time.time()
    if _QBR_ANKI_CACHE[1] is not None and now - _QBR_ANKI_CACHE[0] < 300:
        return _QBR_ANKI_CACHE[1]
    idx = qbr_anki.index()
    _QBR_ANKI_CACHE[0], _QBR_ANKI_CACHE[1] = now, idx
    return idx


def _qbr_sets():
    """All sets in the local qbr mirror as compact rows [name, year, difficulty, standard, tossups, bonuses]."""
    from qbr import store
    con = store.db()
    rows = con.execute(
        "SELECT name, year, difficulty, standard, tossups, bonuses FROM sets ORDER BY year DESC, name"
    ).fetchall()
    return {"sets": [[r[0], r[1] or 0, r[2] or 0, r[3] or 0, r[4] or 0, r[5] or 0] for r in rows]}


def _qbr_packet(params):
    """One set's packet list + formatted tossups and bonuses for offline Packet Reader."""
    from qbr import store
    con = store.db()
    set_name = (params.get("set") or [""])[0].strip()
    if not set_name:
        return {"error": "Missing set parameter"}
    srow = con.execute("SELECT name, year, difficulty, tossups, bonuses FROM sets WHERE name=?", (set_name,)).fetchone()
    if not srow:
        return {"error": "Set not found in local mirror", "notFound": True}
    pkts = con.execute(
        "SELECT packet, max(packet_name) AS pname, "
        "sum(CASE WHEN kind='T' THEN 1 ELSE 0 END) AS tu, "
        "sum(CASE WHEN kind='B' THEN 1 ELSE 0 END) AS bo "
        "FROM q WHERE set_name=? GROUP BY packet ORDER BY packet",
        (set_name,),
    ).fetchall()
    pkt_list = [{"number": r["packet"] or 0, "name": r["pname"] or "", "tossups": r["tu"] or 0, "bonuses": r["bo"] or 0}
                for r in pkts]
    pkt_raw = (params.get("packet") or [""])[0].strip()
    pkt_num = int(pkt_raw) if pkt_raw.isdigit() else (pkt_list[0]["number"] if pkt_list else 1)
    kind_f = (params.get("kind") or [""])[0].strip().lower()
    sql = ("SELECT qid, id, kind, set_name, year, difficulty, packet, packet_name, number, "
           "category, subcategory, alt FROM q WHERE set_name=? AND packet=?")
    args = [set_name, pkt_num]
    if kind_f.startswith("t"):
        sql += " AND kind='T'"
    elif kind_f.startswith("b"):
        sql += " AND kind='B'"
    sql += " ORDER BY kind DESC, number, qid"
    qrows = con.execute(sql, args).fetchall()
    tossups, bonuses = [], []
    for r in qrows:
        b = store.body(con, r["qid"])
        base = {
            "id": r["id"], "set": r["set_name"], "year": r["year"] or 0, "difficulty": r["difficulty"] or 0,
            "packet": r["packet"] or 0, "packetName": r["packet_name"] or "", "number": r["number"] or 0,
            "category": r["category"] or "", "subcategory": r["subcategory"] or "", "alt": r["alt"] or "",
        }
        if r["kind"] == "T":
            u = con.execute("SELECT text, answer, main, akey FROM u WHERE qid=? AND part=0", (r["qid"],)).fetchone()
            base.update({
                "kind": "tossup", "question": b.get("q") or (u["text"] if u else ""),
                "question_sanitized": u["text"] if u else "",
                "answer": b.get("a") or (u["answer"] if u else ""),
                "answer_sanitized": u["answer"] if u else "",
                "main": u["main"] if u else "", "akey": u["akey"] if u else "",
            })
            tossups.append(base)
        else:
            us = con.execute("SELECT part, text, lead, answer, main, akey FROM u WHERE qid=? ORDER BY part",
                             (r["qid"],)).fetchall()
            base.update({
                "kind": "bonus",
                "leadin": b.get("l") or (us[0]["lead"] if us else ""),
                "leadin_sanitized": us[0]["lead"] if us else "",
                "parts": b.get("p") or [u["text"] for u in us],
                "parts_sanitized": [u["text"] for u in us],
                "answers": b.get("a") or [u["answer"] for u in us],
                "answers_sanitized": [u["answer"] for u in us],
                "mains": [u["main"] for u in us],
                "akeys": [u["akey"] for u in us],
            })
            bonuses.append(base)
    return {
        "set": srow["name"], "year": srow["year"] or 0, "difficulty": srow["difficulty"] or 0,
        "packets": pkt_list, "packet": pkt_num, "tossups": tossups, "bonuses": bonuses,
    }


def _qbr_search(params):
    """Offline FTS5 + regex search against qbr/data/qbreader.sqlite."""
    from qbr import find, store
    from qbr.text import fold

    con = store.db()
    q = (params.get("q") or [""])[0].strip()
    scope = (params.get("scope") or ["all"])[0].strip().lower()
    if scope not in ("clue", "answer", "all"):
        scope = "all"
    mode = (params.get("mode") or ["auto"])[0].strip().lower()
    if mode not in ("auto", "phrase", "all", "any"):
        mode = "auto"
    kind = (params.get("kind") or [""])[0].strip().lower() or None
    cat = (params.get("cat") or [""])[0].strip() or None
    diff = (params.get("diff") or [""])[0].strip() or None
    year = (params.get("year") or [""])[0].strip() or None
    sets = (params.get("sets") or [""])[0].strip() or None
    regex = (params.get("regex") or ["0"])[0].lower() in ("1", "true", "yes")
    power = (params.get("power") or ["0"])[0].lower() in ("1", "true", "yes")
    sort = (params.get("sort") or ["auto"])[0].strip().lower()
    if sort not in ("auto", "new", "old", "hard", "easy", "rank"):
        sort = "auto"
    page = max(1, int((params.get("page") or ["1"])[0] or 1))
    page_size = min(100, max(1, int((params.get("n") or ["25"])[0] or 25)))

    if regex and q:
        try:
            rx_test = re.compile(q, re.I)
        except re.error as e:
            return {"error": "Invalid regex: %s" % e}
    else:
        rx_test = None

    if not q and not any((cat, diff, year, sets, kind)):
        return {"error": "Enter a search query or choose at least one filter."}

    wsql, wargs = find.where(cat, diff, year, sets, kind)
    if power:
        wsql += " AND u.kind='T'"
    used = ""
    if not q:
        light = con.execute(
            "SELECT u.uid, u.qid, u.part, u.akey, u.rkey, u.main, u.kind, u.year, u.difficulty, 0 AS rank "
            "FROM u WHERE 1" + wsql + " ORDER BY u.year DESC, u.difficulty DESC, u.uid LIMIT 25000",
            wargs,
        ).fetchall()
    elif regex:
        used = "regex"
        col = {"clue": "(u.text REGEXP ?1 OR (u.lead <> '' AND u.lead REGEXP ?1))", "answer": "u.answer REGEXP ?1",
               "all": "(u.text REGEXP ?1 OR (u.lead <> '' AND u.lead REGEXP ?1) OR u.answer REGEXP ?1)"}[scope]
        light = con.execute(
            "SELECT u.uid, u.qid, u.part, u.akey, u.rkey, u.main, u.kind, u.year, u.difficulty, 0 AS rank "
            "FROM u WHERE " + col + wsql.replace("?", "?%d") % tuple(range(2, 2 + len(wargs))),
            [q] + wargs,
        ).fetchall()
    else:
        light = []
        for m in (["phrase", "all"] if mode == "auto" else [mode]):
            used = find.match(q, scope, m)
            light = con.execute(
                "SELECT u.uid, u.qid, u.part, u.akey, u.rkey, u.main, u.kind, u.year, u.difficulty, bm25(f) AS rank "
                "FROM f JOIN u ON u.uid=f.rowid WHERE f MATCH ?" + wsql,
                [used] + wargs,
            ).fetchall()
            if light:
                break
        # Enforce question-level NOT across all parts of a bonus (so a NOT term in Part 2 excludes the whole bonus)
        if light and " NOT " in used:
            neg_terms = re.findall(r'\bNOT\s+("[^"]+"\*?)', used)
            if neg_terms:
                pre = {"clue": "{text lead}: ", "answer": "accepts: ", "all": ""}[scope]
                neg_expr = " OR ".join(neg_terms)
                if pre:
                    neg_expr = "%s(%s)" % (pre, neg_expr)
                bad_qids = {
                    r[0] for r in con.execute(
                        "SELECT DISTINCT u.qid FROM f JOIN u ON u.uid=f.rowid WHERE f MATCH ?",
                        [neg_expr],
                    )
                }
                if bad_qids:
                    light = [r for r in light if r["qid"] not in bad_qids]

    # Optional powermark filter: only tossups where the match occurs before (*).
    if power and light and q:
        uids = [r["uid"] for r in light]
        keep = set()
        words = [w.strip('"').rstrip("*") for w in re.findall(r'"[^"]+"\*?', used)] if not regex else []
        for i in range(0, len(uids), 900):
            chunk = uids[i:i + 900]
            for tr in con.execute("SELECT uid, text FROM u WHERE uid IN (%s)" % ",".join("?" * len(chunk)), chunk):
                txt = tr["text"] or ""
                star = txt.find("(*)")
                if star <= 0:
                    continue
                pre = txt[:star]
                if rx_test is not None:
                    if rx_test.search(pre):
                        keep.add(tr["uid"])
                else:
                    pf = " " + fold(pre) + " "
                    if all((" " + w + " ") in pf or (" " + w) in pf for w in words if w):
                        keep.add(tr["uid"])
        light = [r for r in light if r["uid"] in keep]

    eff_sort = "new" if sort == "auto" else sort
    order_fn = {
        "new": lambda r: (-(r["year"] or 0), -(r["difficulty"] or 0), r["uid"]),
        "old": lambda r: (r["year"] or 0, r["uid"]),
        "hard": lambda r: (-(r["difficulty"] or 0), -(r["year"] or 0), r["uid"]),
        "easy": lambda r: (r["difficulty"] or 0, -(r["year"] or 0), r["uid"]),
        "rank": lambda r: (r["rank"], -(r["year"] or 0), r["uid"]),
    }[eff_sort]
    light = sorted(light, key=order_fn)

    # Tally top answers across all matching units (capped for speed on huge blank queries).
    answers_tally = find._tally(light[:20000])[:25]
    top_answers = [{"answer": a["answer"], "akey": a["akey"], "n": a["n"],
                    "tossups": a["tossups"], "bonuses": a["bonuses"]} for a in answers_tally]

    # Deduplicate by qid while preserving order and tracking which bonus parts matched.
    qids_ordered = []
    matched_parts = {}
    for r in light:
        qid = r["qid"]
        if qid not in matched_parts:
            matched_parts[qid] = []
            qids_ordered.append(qid)
        if r["part"]:
            matched_parts[qid].append(r["part"])

    total_q = len(qids_ordered)
    start = (page - 1) * page_size
    page_qids = qids_ordered[start:start + page_size]

    results = []
    if page_qids:
        qmap = {r["qid"]: dict(r) for r in con.execute(
            "SELECT qid, id, kind, set_name, year, difficulty, packet, packet_name, number, "
            "category, subcategory, alt FROM q WHERE qid IN (%s)" % ",".join("?" * len(page_qids)),
            page_qids,
        )}
        umap = {}
        for u in con.execute(
            "SELECT qid, part, text, lead, answer, main, akey FROM u WHERE qid IN (%s) ORDER BY part"
            % ",".join("?" * len(page_qids)),
            page_qids,
        ):
            umap.setdefault(u["qid"], []).append(dict(u))
        for qid in page_qids:
            qr = qmap.get(qid)
            if not qr:
                continue
            b = store.body(con, qid)
            us = umap.get(qid, [])
            item = {
                "id": qr["id"], "set": qr["set_name"], "year": qr["year"] or 0, "difficulty": qr["difficulty"] or 0,
                "packet": qr["packet"] or 0, "packetName": qr["packet_name"] or "", "number": qr["number"] or 0,
                "category": qr["category"] or "", "subcategory": qr["subcategory"] or "", "alt": qr["alt"] or "",
                "source": "mirror",
            }
            if qr["kind"] == "T":
                u0 = us[0] if us else {}
                item.update({
                    "kind": "tossup",
                    "question": b.get("q") or u0.get("text") or "",
                    "question_sanitized": u0.get("text") or "",
                    "answer": b.get("a") or u0.get("answer") or "",
                    "answer_sanitized": u0.get("answer") or "",
                    "main": u0.get("main") or "", "akey": u0.get("akey") or "",
                })
            else:
                item.update({
                    "kind": "bonus",
                    "leadin": b.get("l") or (us[0]["lead"] if us else ""),
                    "leadin_sanitized": us[0]["lead"] if us else "",
                    "parts": b.get("p") or [u["text"] for u in us],
                    "parts_sanitized": [u["text"] for u in us],
                    "answers": b.get("a") or [u["answer"] for u in us],
                    "answers_sanitized": [u["answer"] for u in us],
                    "mains": [u["main"] for u in us],
                    "akeys": [u["akey"] for u in us],
                    "matchedParts": sorted(set(matched_parts.get(qid, []))),
                })
            results.append(item)

    return {
        "query": q, "match": used, "source": "mirror",
        "totalUnits": len(light), "totalQuestions": total_q,
        "page": page, "pageSize": page_size, "hasMore": start + page_size < total_q,
        "answers": top_answers, "results": results,
    }


def _qbr_profile(params):
    """Live qbr.clues.profile() formatted in the unified shard schema + rich local fields."""
    from collections import Counter
    from qbr import clues, find
    from qbr.text import _key

    name = (params.get("q") or [""])[0].strip()
    if not name:
        return {"error": "Missing q parameter"}
    cat = (params.get("cat") or [""])[0].strip() or None
    diff = (params.get("diff") or [""])[0].strip() or None
    year = (params.get("year") or [""])[0].strip() or None
    sets = (params.get("sets") or [""])[0].strip() or None
    kind = (params.get("kind") or [""])[0].strip() or None
    sort = (params.get("sort") or ["spec"])[0].strip().lower()
    if sort not in ("spec", "n", "pyramid"):
        sort = "spec"
    top = min(60, max(5, int((params.get("top") or ["30"])[0] or 30)))
    anki = (params.get("anki") or ["1"])[0].lower() in ("1", "true", "yes")
    exact = (params.get("exact") or ["0"])[0].lower() in ("1", "true", "yes")

    p = clues.profile(name, cat=cat, diff=diff, year=year, sets=sets, kind=kind,
                      exact=exact, top=top, anki=anki, sort=sort)
    if not p.get("found"):
        return {"found": False, "name": name, "suggest": p.get("suggest") or []}

    # Detect top-level category homonym splits (same rule as precomputed shards: >=2 cats with >=5q and >=20% share).
    splits = []
    if not any((diff, year, sets, kind)):
        all_a = find.answered(p["name"], exact=exact)
        seen_q, top_cats = set(), Counter()
        for r in all_a:
            if r["qid"] not in seen_q:
                seen_q.add(r["qid"])
                if r["category"]:
                    top_cats[r["category"]] += 1
        tot_q = len(seen_q) or 1
        qual = [c for c, cnt in top_cats.most_common() if cnt >= 5 and cnt >= 0.20 * tot_q]
        if len(qual) >= 2:
            splits = qual

    kind_map = {"title": "T", "name": "N", "phrase": "P"}
    clue_rows = []
    for t in p.get("things") or []:
        row = {
            "t": t["thing"], "k": t["key"], "kind": kind_map.get(t.get("kind"), "P"),
            "n": t.get("n", 0), "m": t.get("m", 0), "all": t.get("all", 0),
            "tied": round(float(t.get("tied") or 0), 3),
            "lift": round(float(t.get("lift") or 0), 1),
            "sc": round(float(t.get("score") or 0), 1),
            "pos": round(float(t.get("pos") or 0), 2),
            "pw": round(float(t.get("power") or 0), 2),
            "w": t.get("where") or "",
            "d": [t.get("dmin") or 0, round(t.get("dmed") or t.get("davg") or 0), t.get("dmax") or 0],
        }
        if t.get("variants"):
            row["v"] = t["variants"]
        if t.get("example"):
            row["ex"] = t["example"]
        if t.get("set_name"):
            row["src"] = t["set_name"]
        if "anki" in t:
            row["anki"] = t["anki"]
        clue_rows.append(row)

    foils = [[f["answer"], f.get("n", 0), (f.get("shared") or [])[:4]] for f in (p.get("foils") or [])[:6]]
    top_cat = next(iter((p.get("categories") or {}).keys()), "")
    entry = {
        "found": True, "source": "local",
        "akey": _key(p["name"]),
        "name": p["name"], "q": p.get("questions", 0), "t": p.get("tossups", 0), "b": p.get("bonuses", 0),
        "sets": p.get("sets", 0), "y": [p.get("first") or 0, p.get("last") or 0],
        "cat": top_cat, "d": {str(k): v for k, v in (p.get("difficulty") or {}).items() if k},
        "lines": [ln[0] for ln in (p.get("lines") or [])[:6]],
        "splits": splits, "activeSplit": cat or "",
        "c": clue_rows, "f": foils,
    }
    if "anki" in p:
        entry["anki"] = p["anki"]
    if p.get("anki_stale"):
        entry["ankiStale"] = p["anki_stale"]
    return entry


def _qbr_anki_status(payload):
    """Fast batch Anki badge lookup for a shard entry's target answer + clues (<50 ms)."""
    from qbr import anki as qbr_anki
    try:
        idx = _qbr_anki_idx()
    except Exception as e:
        return {"ok": False, "error": str(e)}
    answer = str(payload.get("answer") or "").strip()
    lines = [str(x) for x in (payload.get("lines") or []) if x]
    tnames = [answer] + lines if answer else lines
    answer_status = qbr_anki.have(idx, answer, lines) if answer else ""
    clue_map = {}
    for c in (payload.get("clues") or []):
        if isinstance(c, dict):
            k = str(c.get("k") or "").strip()
            v = [str(x) for x in (c.get("v") or []) if x]
        else:
            k, v = str(c).strip(), []
        if k:
            clue_map[k] = qbr_anki.have(idx, k, v, target_names=tnames)
    return {"ok": True, "answer": answer_status, "clues": clue_map, "stale": idx.get("stale") or ""}


def _load_set_bonuses(sid):
    set_path, _, _ = _set_paths(sid)
    if not os.path.isfile(set_path):
        return []
    try:
        d = json.load(open(set_path, encoding="utf-8"))
        return d.get("bonuses") or []
    except Exception:
        return []


def _list_sets():
    out = []
    if os.path.isdir(SETS_DIR):
        for fn in sorted(os.listdir(SETS_DIR)):
            if not fn.endswith(".json"):
                continue
            sid = fn[:-5]
            try:
                d = json.load(open(os.path.join(SETS_DIR, fn), encoding="utf-8"))
                items = d.get("items") or []
                bonuses = d.get("bonuses") or []
                out.append({
                    "id": sid,
                    "name": d.get("set") or sid,
                    "count": len(items),
                    "bonusCount": len(bonuses),
                    "url": "/api/set?id=" + sid,
                    "hasPackets": any(it.get("p") for it in items + bonuses),
                    "custom": True,
                    "private": bool(d.get("private")),
                })
            except Exception:
                pass
    return out


def _built_by_script(sid):
    path = os.path.join(SETS_DIR, sid + ".json")
    if not os.path.isfile(path):
        return False
    try:
        return not json.load(open(path, encoding="utf-8")).get("uploaded")
    except Exception:
        return True


# A set as served: Anki-annotated, which takes seconds (one AnkiConnect check per answer). Each set's copy is kept in
# memory and on disk (data/drill/.cache), so switching sets and restarting the server don't redo it; a copy over 10
# minutes old is served as it is and rechecked in the background, as cards change. A changed set file starts over.
PACK_CACHE_DIR = os.path.join(STORE_DIR, ".cache")
_PACK_REFRESHING = set()


def _build_pack(set_path, mtime):
    with open(set_path, encoding="utf-8") as f:
        pack = json.load(f)
    _annotate_anki(pack.get("items") or [], pack.get("bonuses") or [])
    body = json.dumps(pack, ensure_ascii=False).encode("utf-8")
    _PACK_CACHE[set_path] = (mtime, body, time.time())
    try:
        os.makedirs(PACK_CACHE_DIR, exist_ok=True)
        stem = os.path.splitext(os.path.basename(set_path))[0]
        for old in os.listdir(PACK_CACHE_DIR):   # the set's earlier versions
            if old.startswith(stem + "@"):
                os.remove(os.path.join(PACK_CACHE_DIR, old))
        with open(os.path.join(PACK_CACHE_DIR, "%s@%d.json" % (stem, int(mtime))), "wb") as f:
            f.write(body)
    except OSError:
        pass
    return body


def _refresh_pack(set_path, mtime):
    try:
        _build_pack(set_path, mtime)
    finally:
        _PACK_REFRESHING.discard(set_path)


def _pack_body(set_path):
    mtime = os.path.getmtime(set_path)
    hit = _PACK_CACHE.get(set_path)
    if not (hit and hit[0] == mtime):
        disk = os.path.join(PACK_CACHE_DIR, "%s@%d.json" % (os.path.splitext(os.path.basename(set_path))[0], int(mtime)))
        if os.path.isfile(disk):
            with open(disk, "rb") as f:
                hit = (mtime, f.read(), os.path.getmtime(disk))
            _PACK_CACHE[set_path] = hit
        else:
            return _build_pack(set_path, mtime)
    if time.time() - hit[2] > 600 and set_path not in _PACK_REFRESHING:
        _PACK_REFRESHING.add(set_path)
        threading.Thread(target=_refresh_pack, args=(set_path, mtime), daemon=True).start()
    return hit[1]


def _list_buzzpoints():
    out = []
    if not os.path.isdir(BP_DIR):
        return out
    for fn in sorted(os.listdir(BP_DIR)):
        if not fn.endswith(".json") or fn.startswith("_"):
            continue
        path = os.path.join(BP_DIR, fn)
        mtime = os.path.getmtime(path)
        hit = _BP_INDEX.get(fn)
        if not hit or hit[0] != mtime:
            try:
                d = json.load(open(path, encoding="utf-8"))
            except Exception:
                continue
            if d.get("format") != "buzzdrill-buzzpoints":
                continue
            hit = (mtime, {"id": fn[:-5], "set": d.get("set") or fn[:-5], "private": bool(d.get("private")),
                           "sites": [s.get("name") for s in d.get("sites") or []], "built": d.get("built") or "",
                           "tossups": len(d.get("tossups") or []), "bonuses": len(d.get("bonuses") or []),
                           "url": "/api/buzzpoints?id=" + fn[:-5]})
            _BP_INDEX[fn] = hit
        out.append(hit[1])
    return out


class DrillHandler(BaseHTTPRequestHandler):
    server_version = "BuzzDrillServer"

    def log_message(self, _fmt, *_args):
        pass

    def _send(self, code, body, ctype="application/json; charset=utf-8"):
        raw = body.encode("utf-8") if isinstance(body, str) else body
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(raw)

    # Only this machine's own page may use the server. Host must name it, so a site that points its domain at
    # 127.0.0.1 can't read the private sets; a write must come from the page itself (browsers send Origin with every
    # POST), so another site open in the browser can't add to the logs or the Anki list. Tools that send no Origin
    # (curl, scripts) still work.
    def _local(self, write=False):
        port = self.server.server_address[1]
        ours = {"127.0.0.1:%d" % port, "localhost:%d" % port}
        if (self.headers.get("Host") or "") not in ours:
            return False
        origin = self.headers.get("Origin")
        return not write or origin is None or origin in {"http://" + h for h in ours}

    def do_GET(self):
        if not self._local():
            return self._send(403, json.dumps({"error": "Buzz Drill only answers its own page"}))
        parsed = urlsplit(self.path)
        path = parsed.path
        qs = parse_qs(parsed.query)
        if path == "/api/health":
            return self._send(200, json.dumps({"app": "BuzzDrill", "ok": True, "version": 3}))
        if path == "/api/sets":
            return self._send(200, json.dumps({"sets": _list_sets()}, ensure_ascii=False))
        if path == "/api/set":
            sid = _slug((qs.get("id") or [""])[0])
            set_path, _, _ = _set_paths(sid)
            if not os.path.isfile(set_path):
                return self._send(404, json.dumps({"error": "Set not found"}))
            # checking every answer against Anki takes about a second, so keep the result until the file changes
            return self._send(200, _pack_body(set_path))
        if path == "/api/anki-queue":
            try:
                queue = json.load(open(ANKI_QUEUE_JSON, encoding="utf-8"))
            except Exception:
                queue = {"items": []}
            return self._send(200, json.dumps(queue, ensure_ascii=False))
        if path == "/api/profile":
            try:
                prof = json.load(open(PROFILE_JSON, encoding="utf-8"))
            except Exception:
                prof = {}
            return self._send(200, json.dumps(prof, ensure_ascii=False))
        if path == "/api/buzzpoints":
            bid = (qs.get("id") or [""])[0]
            if not bid:
                return self._send(200, json.dumps({"files": _list_buzzpoints()}, ensure_ascii=False))
            bp_path = os.path.join(BP_DIR, _slug(bid) + ".json")
            if not os.path.isfile(bp_path):
                return self._send(404, json.dumps({"error": "Buzzpoints file not found"}))
            with open(bp_path, "rb") as f:
                return self._send(200, f.read())
        if path == "/api/bonuses":
            sid = _slug((qs.get("set") or qs.get("id") or [""])[0])
            bonuses = _load_set_bonuses(sid)
            _annotate_anki([], bonuses)
            return self._send(200, json.dumps({"set": sid, "bonuses": bonuses}, ensure_ascii=False))
        if path == "/api/state":
            sid = (qs.get("set") or [""])[0]
            if not sid:
                return self._send(400, json.dumps({"error": "Missing set"}))
            _, buzz_path, sess_path = _set_paths(sid)
            bonus_path = _bonus_log_path(sid)
            with LOCK:
                payload = {
                    "set": _slug(sid),
                    "buzzes": _read_jsonl(buzz_path),
                    "bonuses": _read_jsonl(bonus_path),
                    "sessions": _read_json_list(sess_path),
                }
            return self._send(200, json.dumps(payload, ensure_ascii=False))
        if path == "/api/qbr/sets":
            try:
                return self._send(200, json.dumps(_MIRROR.submit(_qbr_sets).result(timeout=30), ensure_ascii=False))
            except Exception as e:
                return self._send(500, json.dumps({"error": "%s: %s" % (type(e).__name__, e)}))
        if path == "/api/qbr/packet":
            try:
                res = _MIRROR.submit(_qbr_packet, qs).result(timeout=30)
                return self._send(404 if res.get("notFound") else 200, json.dumps(res, ensure_ascii=False))
            except Exception as e:
                return self._send(500, json.dumps({"error": "%s: %s" % (type(e).__name__, e)}))
        if path == "/api/qbr/search":
            try:
                res = _MIRROR.submit(_qbr_search, qs).result(timeout=60)
                return self._send(400 if res.get("error") else 200, json.dumps(res, ensure_ascii=False))
            except ValueError as e:
                return self._send(400, json.dumps({"error": str(e)}))
            except Exception as e:
                return self._send(500, json.dumps({"error": "%s: %s" % (type(e).__name__, e)}))
        if path == "/api/qbr/profile":
            try:
                res = _MIRROR.submit(_qbr_profile, qs).result(timeout=90)
                return self._send(400 if res.get("error") else 200, json.dumps(res, ensure_ascii=False))
            except ValueError as e:
                return self._send(400, json.dumps({"error": str(e)}))
            except Exception as e:
                return self._send(500, json.dumps({"error": "%s: %s" % (type(e).__name__, e)}))

        rel = "buzz-drill.html" if path in ("", "/") else path.lstrip("/")
        safe = os.path.normpath(os.path.join(DRILL_DIR, rel))
        if not safe.startswith(os.path.abspath(DRILL_DIR) + os.sep) or not os.path.isfile(safe):
            return self._send(404, json.dumps({"error": "Not found"}))
        ctype, _ = mimetypes.guess_type(safe)
        if safe.endswith(".json"):
            ctype = "application/json; charset=utf-8"
        elif safe.endswith(".css"):
            ctype = "text/css; charset=utf-8"
        elif safe.endswith(".js"):
            ctype = "application/javascript; charset=utf-8"
        elif safe.endswith(".html"):
            ctype = "text/html; charset=utf-8"
            if sys.platform == "win32":
                threading.Thread(target=_apply_win32_icon, args=(1.2,), daemon=True).start()
        with open(safe, "rb") as f:
            return self._send(200, f.read(), ctype or "application/octet-stream")

    def do_POST(self):
        if not self._local(write=True):
            return self._send(403, json.dumps({"error": "Buzz Drill only takes writes from its own page"}))
        path = urlsplit(self.path).path
        length = int(self.headers.get("Content-Length") or "0")
        if length <= 0 or length > 25_000_000:
            return self._send(400, json.dumps({"error": "Invalid body size"}))
        try:
            data = json.loads(self.rfile.read(length).decode("utf-8"))
        except Exception:
            return self._send(400, json.dumps({"error": "Invalid JSON"}))

        if not isinstance(data, dict):
            return self._send(400, json.dumps({"error": "Expected a JSON object"}))
        if path in ("/api/buzz", "/api/unbuzz", "/api/bonus", "/api/unbonus", "/api/session"):
            # a record with no set used to land in the first pack's log; now it is refused
            sid = data.get("setId")
            if not sid:
                return self._send(400, json.dumps({"error": "Missing setId"}))
            if path == "/api/buzz":
                return self._send(200, json.dumps({"ok": True, "added": _append_buzz(sid, data)}))
            if path == "/api/unbuzz":
                return self._send(200, json.dumps({"ok": True, "removed": _remove_buzz(sid, data)}))
            if path == "/api/bonus":
                return self._send(200, json.dumps({"ok": True, "added": _append_jsonl(_bonus_log_path(sid), data)}))
            if path == "/api/unbonus":
                return self._send(200, json.dumps({"ok": True, "removed": _remove_jsonl(_bonus_log_path(sid), data)}))
            _upsert_session(sid, data)
            return self._send(200, json.dumps({"ok": True}))
        if path == "/api/clue-match":
            return self._send(200, json.dumps(_clue_match(data), ensure_ascii=False))
        if path == "/api/qbr/anki-status":
            try:
                return self._send(200, json.dumps(_qbr_anki_status(data), ensure_ascii=False))
            except Exception as e:
                return self._send(200, json.dumps({"ok": False, "error": "%s: %s" % (type(e).__name__, e)}))
        if path == "/api/set-clue-audit":
            return self._send(200, json.dumps(_set_clue_audit(data), ensure_ascii=False))
        if path == "/api/anki-queue":
            with LOCK:
                try:
                    queue = json.load(open(ANKI_QUEUE_JSON, encoding="utf-8"))
                except Exception:
                    queue = {"items": []}
                items = [x for x in queue.get("items") or [] if x.get("key") != (data.get("key") or (data.get("item") or {}).get("key"))]
                if data.get("op") == "add" and isinstance(data.get("item"), dict) and data["item"].get("key"):
                    items.append(data["item"])
                _write_atomic(ANKI_QUEUE_JSON, json.dumps({"items": items}, ensure_ascii=False, indent=1))
            return self._send(200, json.dumps({"ok": True, "count": len(items)}))
        if path == "/api/profile":
            names = [str(n).strip()[:80] for n in data.get("realNames") or [] if str(n).strip()][:20]
            with LOCK:
                _write_atomic(PROFILE_JSON, json.dumps({"realNames": names}, ensure_ascii=False, indent=2))
            return self._send(200, json.dumps({"ok": True, "realNames": names}, ensure_ascii=False))
        if path == "/api/save-export":
            raw_name = os.path.basename(str(data.get("filename") or "export.txt").replace("\\", "/"))
            base, ext = os.path.splitext(raw_name)
            base = re.sub(r"[^A-Za-z0-9._-]+", "-", base).strip(".-")[:100] or "export"
            ext = ".txt" if ext.lower() != ".txt" else ext.lower()
            content = str(data.get("content") or "")
            if not content:
                return self._send(400, json.dumps({"error": "Empty export content"}))
            os.makedirs(EXPORT_DIR, exist_ok=True)
            with LOCK:
                fname = base + ext
                out_path = os.path.join(EXPORT_DIR, fname)
                n = 2
                while os.path.exists(out_path):
                    fname = "%s-%d%s" % (base, n, ext)
                    out_path = os.path.join(EXPORT_DIR, fname)
                    n += 1
                _write_atomic(out_path, content)
            return self._send(200, json.dumps({"ok": True, "filename": fname, "path": out_path}, ensure_ascii=False))
        if path == "/api/buzzpoints":
            if data.get("format") != "buzzdrill-buzzpoints" or not isinstance(data.get("tossups"), list):
                return self._send(400, json.dumps({"error": "Not an Arabella buzzpoints file"}))
            bid = _slug(data.get("id") or data.get("set") or "uploaded")
            os.makedirs(BP_DIR, exist_ok=True)
            with LOCK:
                _write_atomic(os.path.join(BP_DIR, bid + ".json"), json.dumps(data, ensure_ascii=False, separators=(",", ":")))
            return self._send(200, json.dumps({"ok": True, "id": bid, "url": "/api/buzzpoints?id=" + bid}))
        if path == "/api/sets":
            name = (data.get("name") or "Uploaded Pack").strip()[:120]
            items = data.get("items") or []
            bonuses = data.get("bonuses") or []
            if (not isinstance(items, list) or not items) and (not isinstance(bonuses, list) or not bonuses):
                return self._send(400, json.dumps({"error": "No tossups or bonuses in uploaded pack"}))
            sid = _slug(data.get("id") or name)
            if sid == "studied" or _built_by_script(sid):   # an upload never replaces a set a build script made
                sid = sid + "_custom"
            items, bonuses = _annotate_anki(items, bonuses)
            payload = {"built": time.strftime("%Y-%m-%d %H:%M"), "set": name, "items": items, "bonuses": bonuses,
                       "private": bool(data.get("private")), "uploaded": True}
            with LOCK:
                _write_atomic(os.path.join(SETS_DIR, sid + ".json"),
                              json.dumps(payload, ensure_ascii=False, separators=(",", ":")))
            return self._send(200, json.dumps({"ok": True, "id": sid, "name": name, "count": len(items),
                                              "bonusCount": len(bonuses), "url": "/api/set?id=" + sid,
                                              "items": items, "bonuses": bonuses}, ensure_ascii=False))
        return self._send(404, json.dumps({"error": "Unknown endpoint"}))


def _already_running(port):
    try:
        with urllib.request.urlopen("http://127.0.0.1:%d/api/health" % port, timeout=1.5) as r:
            if r.status != 200:
                return False
            data = json.loads(r.read().decode("utf-8"))
            return data.get("app") == "BuzzDrill"
    except Exception:
        return False


def _apply_win32_icon(delay=0.5):
    """Apply crisp multi-DPI buzz_drill.ico to the standalone Chrome/Edge Buzz Drill window on Windows."""
    if sys.platform != "win32":
        return
    try:
        import ctypes
        from ctypes import wintypes
        ico = os.path.join(DRILL_DIR, "buzz_drill.ico")
        if not os.path.isfile(ico):
            return
        u32 = ctypes.windll.user32
        WNDENUMPROC = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
        u32.GetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
        u32.GetClassNameW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
        u32.IsWindowVisible.argtypes = [wintypes.HWND]
        u32.SendMessageTimeoutW.argtypes = [
            wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM,
            wintypes.UINT, wintypes.UINT, ctypes.POINTER(wintypes.WPARAM),
        ]
        u32.LoadImageW.argtypes = [wintypes.HINSTANCE, wintypes.LPCWSTR, wintypes.UINT, ctypes.c_int, ctypes.c_int, wintypes.UINT]
        u32.LoadImageW.restype = wintypes.HANDLE
        h_small = u32.LoadImageW(None, ico, 1, 32, 32, 0x0010)
        h_big = u32.LoadImageW(None, ico, 1, 256, 256, 0x0010)
        for _ in range(8):
            time.sleep(delay)
            found = []
            def cb(hwnd, _lparam):
                if u32.IsWindowVisible(hwnd):
                    window_class = ctypes.create_unicode_buffer(64)
                    u32.GetClassNameW(hwnd, window_class, len(window_class))
                    if window_class.value != "Chrome_WidgetWin_1":
                        return True
                    buf = ctypes.create_unicode_buffer(256)
                    u32.GetWindowTextW(hwnd, buf, len(buf))
                    if buf.value.strip().casefold() in {"arabella", "buzz drill"}:
                        result = wintypes.WPARAM()
                        if h_small:
                            u32.SendMessageTimeoutW(hwnd, 0x0080, 0, h_small, 0x0002, 250, ctypes.byref(result))
                        if h_big:
                            u32.SendMessageTimeoutW(hwnd, 0x0080, 1, h_big, 0x0002, 250, ctypes.byref(result))
                        try:
                            from windows_taskbar import set_arabella_identity
                            set_arabella_identity(hwnd, ico)
                        except OSError as error:
                            print(f"Could not set Arabella's taskbar identity: {error}", file=sys.stderr, flush=True)
                        found.append(hwnd)
                return True
            u32.EnumWindows(WNDENUMPROC(cb), 0)
            if found:
                break
    except Exception:
        pass


def open_window(url):
    """Open Buzz Drill in a standalone app-style Chrome/Edge window when available."""
    if sys.platform == "win32":
        for base, relative in (("PROGRAMFILES", "Google/Chrome/Application/chrome.exe"),
                               ("PROGRAMFILES(X86)", "Microsoft/Edge/Application/msedge.exe")):
            executable = Path(os.environ.get(base, "")) / relative
            if executable.is_file():
                subprocess.Popen([str(executable), "--app=" + url, "--new-window", "--window-size=920,860"])
                threading.Thread(target=_apply_win32_icon, args=(0.8,), daemon=True).start()
                return
    webbrowser.open(url)


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=PORT)
    ap.add_argument("--open", action="store_true")
    args = ap.parse_args(argv)

    url = "http://127.0.0.1:%d/" % args.port
    if _already_running(args.port):
        print("Arabella server already running at", url, flush=True)
        if args.open:
            open_window(url)
        return 0

    srv = ThreadingHTTPServer(("127.0.0.1", args.port), DrillHandler)
    print("Serving Arabella at", url, flush=True)
    if args.open:
        threading.Timer(0.3, lambda: open_window(url)).start()
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        srv.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
