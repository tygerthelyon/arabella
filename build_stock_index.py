# -*- coding: utf-8 -*-
"""build_stock_index.py -- Precompute the sharded StockFisher clue index for Buzz Drill Database.

Builds 256 static JSON shards (00.json..ff.json) plus manifest.json, sets.json, and aliases.json
under drill/stock-index/ (gitignored; staged to Cloudflare by buzzdrill-cloud/deploy.ps1).

Every answer profile comes directly from qbr.clues.profile(..., sort="spec", top=30, anki=False)
so all audited StockFisher stat semantics (n, m, all, tied, lift, score, pos, power, where,
same_thing, foils) remain untouched with 0.00 numeric drift.

Usage:
    py -3.9 build_stock_index.py --dry
    py -3.9 build_stock_index.py --verify-drift
    py -3.9 build_stock_index.py --sample 100 --out scratch/test-stock-index
    py -3.9 build_stock_index.py
    py -3.9 build_stock_index.py --incremental
    py -3.9 build_stock_index.py --verify
"""
import argparse
from array import array
from collections import Counter, defaultdict
from concurrent.futures import ProcessPoolExecutor, as_completed
import datetime
from functools import lru_cache
import gzip
import json
import os
import shutil
import statistics
import sys
import time

from qbr import clues, find, store
from qbr.text import SEP, _STOP, _SUFFIX, _key, near

HERE = os.path.dirname(os.path.abspath(__file__))
DEFAULT_OUT = os.path.join(HERE, "drill", "stock-index")
STATE_PATH = os.path.join(HERE, "data", "stock_index_state.json")

KIND_MAP = {"title": "T", "name": "N", "phrase": "P"}

# 20 diverse benchmark answers spanning Fine Arts, Music, Architecture, History, Science,
# Philosophy, Literature, Geography, Mythology, and homonyms (includes all 8 required by handoff).
BENCHMARK_ANSWERS = [
    "Kazimir Malevich",
    "The Rite of Spring",
    "Hagia Sophia",
    "John Adams",
    "Albert Einstein",
    "Immanuel Kant",
    "Mitochondria",
    "Damien Hirst",
    "Napoleon Bonaparte",
    "Pride and Prejudice",
    "DNA",
    "Photosynthesis",
    "Claude Monet",
    "Wolfgang Amadeus Mozart",
    "Pluto",
    "Mars",
    "Orpheus",
    "Machu Picchu",
    "French Revolution",
    "Antoni Gaudi",
]


def shard_of(akey: str) -> str:
    """FNV-1a 32-bit hash mod 256 -> two lowercase hex digits ('00'..'ff')."""
    h = 0x811C9DC5
    for b in akey.encode("utf-8"):
        h ^= b
        h = (h * 0x01000193) & 0xFFFFFFFF
    return f"{h & 255:02x}"


# ---------------------------------------------------------------------------
# Read-only SQLite proxy with per-worker LRU caching (0.00 numeric drift)
# ---------------------------------------------------------------------------
_OVERFLOW = array("I", range(clues.CAP_COMMON + 1))


class _OneRow:
    __slots__ = ("_val",)

    def __init__(self, val):
        self._val = val

    def fetchone(self):
        return self._val


class _Rows:
    __slots__ = ("_rows",)

    def __init__(self, rows):
        self._rows = rows

    def fetchall(self):
        return list(self._rows)

    def __iter__(self):
        return iter(self._rows)


class _CachedCursor:
    """Thin cursor wrapper that caches qbr.clues.profile()'s read-only measure() FTS query."""

    __slots__ = ("_cur", "_fts_fn")

    def __init__(self, real_con, fts_fn):
        self._cur = real_con.cursor()
        self._fts_fn = fts_fn

    @property
    def row_factory(self):
        return self._cur.row_factory

    @row_factory.setter
    def row_factory(self, val):
        self._cur.row_factory = val

    def execute(self, sql, params=()):
        if sql == "SELECT rowid FROM f WHERE f MATCH ? LIMIT ?" and self._cur.row_factory is None:
            return zip(self._fts_fn(params[0], params[1]))
        return self._cur.execute(sql, params)

    def __getattr__(self, name):
        return getattr(self._cur, name)


class _CachedCon:
    """Read-only SQLite connection proxy caching pure immutable mirror lookups per worker."""

    def __init__(self, real_con, fts_maxsize=65536):
        self._con = real_con
        self._total_units = real_con.execute("SELECT count(*) FROM u").fetchone()[0]
        self._raw = real_con.cursor()
        self._raw.row_factory = None

        @lru_cache(maxsize=fts_maxsize)
        def _fts(match_expr, limit):
            vals = [r[0] for r in self._raw.execute(
                "SELECT rowid FROM f WHERE f MATCH ? LIMIT ?", (match_expr, limit))]
            if len(vals) >= limit:
                return _OVERFLOW[:limit]
            return array("I", vals)

        @lru_cache(maxsize=16384)
        def _same_rkey(akey, rkey):
            return self._raw.execute(
                "SELECT 1 FROM u WHERE akey=? AND rkey=? LIMIT 1", (akey, rkey)
            ).fetchone() is not None

        @lru_cache(maxsize=8192)
        def _rkey_share(rkey):
            return tuple(
                {"akey": r[0], "c": r[1]}
                for r in self._raw.execute(
                    "SELECT akey, count(*) c FROM u WHERE rkey=? GROUP BY akey", (rkey,)
                )
            )

        @lru_cache(maxsize=16384)
        def _body(qid):
            r = self._raw.execute("SELECT body FROM q WHERE qid=?", (qid,)).fetchone()
            return (r[0],) if r else None

        @lru_cache(maxsize=32)
        def _meta(k):
            r = self._raw.execute("SELECT v FROM meta WHERE k=?", (k,)).fetchone()
            return (r[0],) if r else None

        self._fts = _fts
        self._same_rkey = _same_rkey
        self._rkey_share = _rkey_share
        self._body = _body
        self._meta = _meta

    def cursor(self):
        return _CachedCursor(self._con, self._fts)

    def execute(self, sql, params=()):
        if sql == "SELECT count(*) FROM u" and not params:
            return _OneRow((self._total_units,))
        if sql == "SELECT 1 FROM u WHERE akey=? AND rkey=? LIMIT 1":
            return _OneRow((1,) if self._same_rkey(params[0], params[1]) else None)
        if sql == "SELECT akey, count(*) c FROM u WHERE rkey=? GROUP BY akey":
            return _Rows(self._rkey_share(params[0]))
        if sql == "SELECT body FROM q WHERE qid=?":
            return _OneRow(self._body(params[0]))
        if sql == "SELECT v FROM meta WHERE k=?":
            return _OneRow(self._meta(params[0]))
        return self._con.execute(sql, params)

    def close(self):
        self._con.close()

    def __getattr__(self, name):
        return getattr(self._con, name)


# ---------------------------------------------------------------------------
# Serialization & homonym split detection
# ---------------------------------------------------------------------------
def serialize_profile(p: dict, splits=None) -> dict:
    """Convert a qbr.clues.profile() dict into the compact shard JSON schema."""
    clues_out = []
    for t in p.get("things") or []:
        dmin = t.get("dmin")
        dmed = t.get("dmed")
        dmax = t.get("dmax")
        if dmed is None:
            dmed = round(t["davg"]) if t.get("davg") is not None else 0
        c = {
            "t": t["thing"],
            "k": t["key"],
            "kind": KIND_MAP.get(t.get("kind"), "P"),
            "n": int(t.get("n") or 0),
            "m": int(t.get("m") or 0),
            "all": int(t.get("all") or 0),
            "tied": round(float(t.get("tied") or 0.0), 3),
            "lift": round(float(t.get("lift") or 0.0), 1),
            "sc": round(float(t.get("score") or 0.0), 1),
            "pos": round(float(t.get("pos") or 0.0), 2),
            "pw": round(float(t.get("power") or 0.0), 2),
            "w": t.get("where") or "",
            "d": [int(dmin or 0), int(round(dmed or 0)), int(dmax or 0)],
        }
        if t.get("variants"):
            c["v"] = list(t["variants"])
        clues_out.append(c)

    foils_out = [
        [f["answer"], int(f.get("n") or 0), list((f.get("shared") or [])[:4])]
        for f in (p.get("foils") or [])[:6]
    ]
    top_cat = next(iter((p.get("categories") or {}).keys()), "")
    entry = {
        "name": p["name"],
        "q": int(p.get("questions") or 0),
        "t": int(p.get("tossups") or 0),
        "b": int(p.get("bonuses") or 0),
        "sets": int(p.get("sets") or 0),
        "y": [int(p.get("first") or 0), int(p.get("last") or 0)],
        "cat": top_cat,
        "d": {str(k): v for k, v in (p.get("difficulty") or {}).items() if k},
        "lines": [ln[0] for ln in (p.get("lines") or [])[:6]],
        "c": clues_out,
        "f": foils_out,
    }
    if splits:
        entry["splits"] = list(splits)
    return entry


def detect_splits(query_name: str, base_profile: dict) -> list:
    """Return qualifying top-level categories when >= 2 each have >= 5 questions and >= 20% share."""
    if base_profile.get("questions", 0) < 10:
        return []
    if len(base_profile.get("categories") or {}) < 2:
        return []
    rows = find.answered(query_name)
    seen_q, top_cats = set(), Counter()
    for r in rows:
        if r["qid"] not in seen_q:
            seen_q.add(r["qid"])
            if r["category"]:
                top_cats[r["category"]] += 1
    tot_q = len(seen_q) or 1
    qual = [c for c, cnt in top_cats.most_common() if cnt >= 5 and cnt >= 0.20 * tot_q]
    return qual if len(qual) >= 2 else []


def profile_answer_with_splits(akey: str, query_name: str) -> dict:
    """Profile one canonical answer plus any homonym category splits.

    Returns a dict of {entry_key: serialized_entry} destined for shard_of(akey).
    """
    p = clues.profile(query_name, sort="spec", top=30, anki=False)
    if not p.get("found") or not p.get("questions"):
        return {}
    cand_splits = detect_splits(query_name, p)
    out = {}
    valid_splits = []
    for cat in cand_splits:
        sp = clues.profile(query_name, cat=cat, sort="spec", top=30, anki=False)
        if sp.get("found") and sp.get("questions"):
            out[f"{akey}::{cat}"] = serialize_profile(sp)
            valid_splits.append(cat)
    if len(valid_splits) < 2:
        out.clear()
        valid_splits = []
    out[akey] = serialize_profile(p, splits=valid_splits if valid_splits else None)
    return out


# ---------------------------------------------------------------------------
# Multiprocessing worker lifecycle
# ---------------------------------------------------------------------------
def _worker_init(fts_maxsize: int):
    real_con = store.connect(write=False)
    store._CON = _CachedCon(real_con, fts_maxsize=fts_maxsize)


def _worker_run_batch(batch):
    """Process a list of (akey, query_name) tuples inside one worker process."""
    results = []
    for akey, query_name in batch:
        entries = profile_answer_with_splits(akey, query_name)
        if entries:
            results.append((akey, entries))
    return results


# ---------------------------------------------------------------------------
# Metadata builders: target list, sets.json, aliases.json
# ---------------------------------------------------------------------------
def load_targets(con, min_q: int):
    """Return list of (akey, query_name, raw_q, primary_subcat, rkey) for answers with >= min_q questions."""
    # Exact distinct question count per akey
    q_rows = con.execute(
        "SELECT akey, count(DISTINCT qid) AS q "
        "FROM u WHERE akey <> '' GROUP BY akey HAVING q >= ? ORDER BY q DESC, akey ASC",
        (min_q,),
    ).fetchall()
    raw_q = {r[0]: r[1] for r in q_rows}
    if not raw_q:
        return []

    # Best display main (preserving leading article so _key(query_name) == akey),
    # primary subcategory (for worker cache locality), and dominant rkey.
    mains = defaultdict(Counter)
    subcats = defaultdict(Counter)
    rkeys = defaultdict(Counter)
    for r in con.execute(
        "SELECT akey, main, rkey, subcategory, category, count(*) AS c "
        "FROM u WHERE akey <> '' GROUP BY akey, main, rkey, subcategory, category"
    ):
        ak = r[0]
        if ak not in raw_q:
            continue
        cnt = r[5]
        mains[ak][r[1]] += cnt
        if r[2]:
            rkeys[ak][r[2]] += cnt
        sc = r[3] or r[4] or ""
        if sc:
            subcats[ak][sc] += cnt

    targets = []
    for ak, q in q_rows:
        qname = ak
        for cand_main, _ in mains[ak].most_common():
            if cand_main and _key(cand_main) == ak:
                qname = cand_main
                break
        subcat = subcats[ak].most_common(1)[0][0] if subcats[ak] else ""
        rk = rkeys[ak].most_common(1)[0][0] if rkeys[ak] else ""
        targets.append((ak, qname, q, subcat, rk))
    return targets


def build_sets_list(con) -> list:
    """Return [[name, year, difficulty, standard, tossups, bonuses], ...] newest first."""
    rows = con.execute(
        "SELECT name, year, difficulty, standard, tossups, bonuses "
        "FROM sets ORDER BY year DESC, name ASC"
    ).fetchall()
    return [
        [r[0], int(r[1] or 0), int(r[2] or 0), int(r[3] or 0), int(r[4] or 0), int(r[5] or 0)]
        for r in rows
    ]


def build_aliases(con, canon_set: set) -> dict:
    """Build {alias_key: canonical_akey} from unambiguous rkeys + frequent accepts."""
    # 1. Unambiguous required cores (rkey): >= 80% of units belong to one answer (including near() siblings).
    rk_counts = defaultdict(Counter)
    for r in con.execute(
        "SELECT rkey, akey, count(*) AS c FROM u WHERE rkey <> '' AND akey <> '' GROUP BY rkey, akey"
    ):
        rk_counts[r[0]][r[1]] += r[2]

    aliases = {}
    for rk, cnts in rk_counts.items():
        if rk in canon_set or len(rk) < 2 or rk in _STOP or rk in _SUFFIX:
            continue
        best_ak, _ = cnts.most_common(1)[0]
        if best_ak not in canon_set:
            continue
        tot = sum(cnts.values())
        same = sum(c for ak, c in cnts.items() if ak == best_ak or near(ak, best_ak))
        if same >= 2 and same >= 0.8 * tot:
            aliases[rk] = best_ak

    # 2. Frequent accepted alternates (>= 2 questions and >= 25% of that answer's units,
    #    plus high-frequency unambiguous alternates >= 10 questions and >= 10% share).
    ak_units = Counter()
    ak_alt_qids = defaultdict(lambda: defaultdict(set))
    ak_alt_units = defaultdict(Counter)
    for r in con.execute("SELECT akey, qid, accepts FROM u WHERE akey <> ''"):
        ak = r[0]
        if ak not in canon_set:
            continue
        ak_units[ak] += 1
        parts = r[2].split(SEP)
        for alt in parts[1:]:
            if alt and alt != ak and len(alt) >= 2 and alt not in _STOP and alt not in _SUFFIX:
                ak_alt_qids[ak][alt].add(r[1])
                ak_alt_units[ak][alt] += 1

    alt_claims = defaultdict(list)
    for ak, alt_map in ak_alt_qids.items():
        u_tot = ak_units[ak]
        for alt, qids in alt_map.items():
            if alt in canon_set or alt in aliases:
                continue
            nq = len(qids)
            nu = ak_alt_units[ak][alt]
            if (nq >= 2 and nu >= 0.25 * u_tot) or (nq >= 10 and nu >= 0.10 * u_tot):
                alt_claims[alt].append((ak, nq, nu))

    for alt, claims in alt_claims.items():
        claims.sort(key=lambda x: (-x[1], -x[2], x[0]))
        tot_u = sum(c[2] for c in claims)
        if len(claims) == 1 or claims[0][2] >= 0.8 * tot_u:
            aliases[alt] = claims[0][0]

    return dict(sorted(aliases.items()))


def load_rkey_unit_totals(con) -> dict:
    """Return {rkey: total_unit_count} for accurate incremental change detection."""
    return dict(con.execute("SELECT rkey, count(*) FROM u WHERE rkey <> '' GROUP BY rkey").fetchall())


# ---------------------------------------------------------------------------
# Work batching (category-grouped for LRU cache locality, load-balanced)
# ---------------------------------------------------------------------------
def make_batches(todo, batch_size=32):
    """Group answers by subcategory (sorted by weight) into compact batches for high FTS cache locality."""
    by_sub = defaultdict(list)
    for ak, qname, raw_q, subcat, _rk in todo:
        by_sub[subcat].append((raw_q, ak, qname))

    # Order subcategories largest-first, and within each subcategory place heavy answers first so stragglers start early.
    batches = []
    for subcat, items in sorted(by_sub.items(), key=lambda kv: -sum(x[0] for x in kv[1])):
        items.sort(key=lambda x: (-x[0], x[1]))
        cur = []
        cur_weight = 0
        for raw_q, ak, qname in items:
            cur.append((ak, qname))
            cur_weight += max(raw_q, 4)
            # Smaller batches for heavy answers, larger batches for 3-9q answers
            if len(cur) >= batch_size or cur_weight >= 450:
                batches.append((cur_weight, cur))
                cur, cur_weight = [], 0
        if cur:
            batches.append((cur_weight, cur))

    # Schedule heavier batches first so workers finish together without tail latency.
    batches.sort(key=lambda x: -x[0])
    return [b for _, b in batches]


# ---------------------------------------------------------------------------
# Atomic output write
# ---------------------------------------------------------------------------
def write_index_atomic(out_dir: str, shards: dict, manifest: dict, sets_data: list, aliases: dict):
    """Write all 256 shards + metadata to a sibling temp directory and swap atomically."""
    out_abs = os.path.abspath(out_dir)
    parent = os.path.dirname(out_abs)
    os.makedirs(parent, exist_ok=True)
    pid = os.getpid()
    tmp_dir = f"{out_abs}.tmp.{pid}"
    old_dir = f"{out_abs}.old.{pid}"
    if os.path.exists(tmp_dir):
        shutil.rmtree(tmp_dir)
    if os.path.exists(old_dir):
        shutil.rmtree(old_dir)
    os.makedirs(tmp_dir, exist_ok=True)

    try:
        for i in range(256):
            hh = f"{i:02x}"
            shard_data = shards.get(hh, {})
            # Sort keys deterministically for clean diffs & consistent compression
            ordered = dict(sorted(shard_data.items()))
            with open(os.path.join(tmp_dir, f"{hh}.json"), "w", encoding="utf-8") as f:
                json.dump(ordered, f, ensure_ascii=False, separators=(",", ":"))

        with open(os.path.join(tmp_dir, "sets.json"), "w", encoding="utf-8") as f:
            json.dump(sets_data, f, ensure_ascii=False, separators=(",", ":"))
        with open(os.path.join(tmp_dir, "aliases.json"), "w", encoding="utf-8") as f:
            json.dump(aliases, f, ensure_ascii=False, separators=(",", ":"))
        with open(os.path.join(tmp_dir, "manifest.json"), "w", encoding="utf-8") as f:
            json.dump(manifest, f, ensure_ascii=False, separators=(",", ":"))

        # Atomic swap (Windows-safe: rename existing -> old, rename tmp -> out, delete old)
        moved_old = False
        if os.path.exists(out_abs):
            os.rename(out_abs, old_dir)
            moved_old = True
        try:
            os.rename(tmp_dir, out_abs)
        except Exception:
            if moved_old and os.path.exists(old_dir) and not os.path.exists(out_abs):
                os.rename(old_dir, out_abs)
            raise
        if moved_old and os.path.exists(old_dir):
            shutil.rmtree(old_dir)
    except Exception:
        if os.path.exists(tmp_dir):
            shutil.rmtree(tmp_dir, ignore_errors=True)
        raise


def load_existing_shards(out_dir: str) -> dict:
    """Load existing shard JSONs from out_dir for --incremental reuse."""
    existing = {}
    if not os.path.isdir(out_dir):
        return existing
    for i in range(256):
        p = os.path.join(out_dir, f"{i:02x}.json")
        if os.path.isfile(p):
            try:
                with open(p, encoding="utf-8") as f:
                    existing[f"{i:02x}"] = json.load(f)
            except Exception:
                pass
    return existing


# ---------------------------------------------------------------------------
# Verification: 0.00 numeric drift + built index integrity
# ---------------------------------------------------------------------------
def verify_drift(answers=None) -> bool:
    """Compare cached worker profiling against uncached qbr.clues.profile() on 20 diverse answers.

    Proves 0.000000 numeric drift across every raw stat AND every serialized shard field.
    """
    answers = answers or BENCHMARK_ANSWERS
    print(f"Verifying 0.00 numeric drift on {len(answers)} diverse answers ...")

    # 1. Uncached live qbr.clues.profile()
    real_con = store.connect(write=False)
    store._CON = real_con
    t0 = time.time()
    uncached_raw = {}
    uncached_ser = {}
    for name in answers:
        ak = _key(name)
        p = clues.profile(name, sort="spec", top=30, anki=False)
        uncached_raw[ak] = p
        splits = detect_splits(name, p)
        sp_map = {}
        valid_splits = []
        for cat in splits:
            sp = clues.profile(name, cat=cat, sort="spec", top=30, anki=False)
            if sp.get("found") and sp.get("questions"):
                sp_map[cat] = sp
                valid_splits.append(cat)
        if len(valid_splits) < 2:
            sp_map.clear()
            valid_splits = []
        uncached_ser[ak] = (serialize_profile(p, splits=valid_splits or None), sp_map)
    t_uncached = time.time() - t0

    # 2. Cached proxy connection (exact worker path)
    cached_con = _CachedCon(store.connect(write=False))
    store._CON = cached_con
    t1 = time.time()
    failures = 0
    max_num_drift = 0.0
    try:
        for name in answers:
            ak = _key(name)
            p_cached = clues.profile(name, sort="spec", top=30, anki=False)
            p_raw = uncached_raw[ak]
            if p_cached != p_raw:
                failures += 1
                print(f"  FAIL raw mismatch on {name!r}")
                # Report exact field-level numeric drift if any
                for k in ("questions", "tossups", "bonuses", "sets", "first", "last"):
                    if p_cached.get(k) != p_raw.get(k):
                        print(f"    header {k}: cached={p_cached.get(k)} raw={p_raw.get(k)}")
                for i, (tc, tr) in enumerate(zip(p_cached.get("things") or [], p_raw.get("things") or [])):
                    if tc != tr:
                        for f in ("n", "m", "all", "tied", "lift", "score", "pos", "power"):
                            if tc.get(f) != tr.get(f):
                                d = abs(float(tc.get(f) or 0) - float(tr.get(f) or 0))
                                max_num_drift = max(max_num_drift, d)
                        print(f"    clue[{i}] diff: cached={tc.get('thing')} raw={tr.get('thing')}")
                        break
                continue

            entries = profile_answer_with_splits(ak, name)
            expected_base, sp_map = uncached_ser[ak]
            if entries.get(ak) != expected_base:
                failures += 1
                print(f"  FAIL serialized base mismatch on {name!r}")
                continue
            for cat, sp_raw in sp_map.items():
                if entries.get(f"{ak}::{cat}") != serialize_profile(sp_raw):
                    failures += 1
                    print(f"  FAIL serialized split mismatch on {name!r}::{cat}")
                    break
            else:
                base = entries[ak]
                sp_str = f" splits={base['splits']}" if base.get("splits") else ""
                print(
                    f"  OK  {name:24s}  q={base['q']:3d}  clues={len(base['c']):2d}"
                    f"  top={base['c'][0]['t'] if base['c'] else '-'!r}{sp_str}"
                )
        t_cached = time.time() - t1
        info = cached_con._fts.cache_info()
    finally:
        cached_con.close()
        store._CON = real_con

    print(
        f"Drift check: {len(answers) - failures}/{len(answers)} exact matches, "
        f"max numeric drift={max_num_drift:.6f} "
        f"(uncached={t_uncached:.2f}s, cached={t_cached:.2f}s, FTS hits={info.hits}/{info.hits + info.misses})"
    )
    return failures == 0


def _state_path_for(out_dir: str) -> str:
    if os.path.abspath(out_dir) == os.path.abspath(DEFAULT_OUT):
        return STATE_PATH
    return os.path.abspath(out_dir) + ".state.json"


def _live_profile_batch(answers):
    """Run uncached qbr.clues.profile() for benchmark spot-checking (inside a deterministic child)."""
    real_con = store.connect(write=False)
    store._CON = real_con
    out = {}
    try:
        for name in answers:
            p = clues.profile(name, sort="spec", top=30, anki=False)
            splits = detect_splits(name, p)
            valid_splits = []
            split_expected = {}
            for cat in splits:
                sp = clues.profile(name, cat=cat, sort="spec", top=30, anki=False)
                if sp.get("found") and sp.get("questions"):
                    split_expected[cat] = serialize_profile(sp)
                    valid_splits.append(cat)
            if len(valid_splits) < 2:
                split_expected.clear()
                valid_splits = []
            out[name] = (serialize_profile(p, splits=valid_splits or None), split_expected)
    finally:
        real_con.close()
        store._CON = None
    return out


def verify_index(out_dir: str, answers=None) -> bool:
    """Verify a built drill/stock-index/ directory: sizes, shard distribution, aliases, and 20 live spot-checks."""
    answers = answers or BENCHMARK_ANSWERS
    out_abs = os.path.abspath(out_dir)
    ok = True

    manifest_path = os.path.join(out_abs, "manifest.json")
    sets_path = os.path.join(out_abs, "sets.json")
    aliases_path = os.path.join(out_abs, "aliases.json")
    for p in (manifest_path, sets_path, aliases_path):
        if not os.path.isfile(p):
            print(f"FAIL: missing {p}")
            return False

    manifest = json.load(open(manifest_path, encoding="utf-8"))
    sets_data = json.load(open(sets_path, encoding="utf-8"))
    aliases = json.load(open(aliases_path, encoding="utf-8"))
    print(f"Manifest: {manifest}")

    shard_raw_sizes = []
    shard_gz_sizes = []
    shard_counts = []
    total_base = 0
    total_splits = 0
    shards = {}
    for i in range(256):
        hh = f"{i:02x}"
        p = os.path.join(out_abs, f"{hh}.json")
        if not os.path.isfile(p):
            print(f"FAIL: missing shard {hh}.json")
            return False
        raw = open(p, "rb").read()
        gz = gzip.compress(raw, 6)
        shard_raw_sizes.append((len(raw), hh))
        shard_gz_sizes.append((len(gz), hh))
        data = json.loads(raw.decode("utf-8"))
        shards[hh] = data
        shard_counts.append(len(data))
        for k in data:
            if "::" in k:
                total_splits += 1
            else:
                total_base += 1

    meta_raw = sum(os.path.getsize(p) for p in (manifest_path, sets_path, aliases_path))
    meta_gz = sum(len(gzip.compress(open(p, "rb").read(), 6)) for p in (manifest_path, sets_path, aliases_path))
    meta_gz9 = sum(len(gzip.compress(open(p, "rb").read(), 9)) for p in (manifest_path, sets_path, aliases_path))
    tot_raw = sum(s for s, _ in shard_raw_sizes) + meta_raw
    tot_gz = sum(s for s, _ in shard_gz_sizes) + meta_gz
    tot_gz9 = sum(
        len(gzip.compress(open(os.path.join(out_abs, f"{i:02x}.json"), "rb").read(), 9))
        for i in range(256)
    ) + meta_gz9
    max_raw, max_raw_hh = max(shard_raw_sizes)
    max_gz, max_gz_hh = max(shard_gz_sizes)
    med_raw = statistics.median(s for s, _ in shard_raw_sizes)
    med_gz = statistics.median(s for s, _ in shard_gz_sizes)

    print(
        f"Entries: {total_base} canonical answers + {total_splits} homonym splits = {total_base + total_splits} total "
        f"(entries/shard: min={min(shard_counts)}, med={statistics.median(shard_counts):.0f}, max={max(shard_counts)})"
    )
    print(
        f"Shard size: med={med_raw / 1024:.1f} KB raw / {med_gz / 1024:.1f} KB gz | "
        f"max={max_raw / 1024:.1f} KB raw ({max_raw_hh}.json) / {max_gz / 1024:.1f} KB gz ({max_gz_hh}.json)"
    )
    print(
        f"Metadata: sets={len(sets_data)} ({os.path.getsize(sets_path) / 1024:.1f} KB raw), "
        f"aliases={len(aliases)} ({os.path.getsize(aliases_path) / 1024:.1f} KB raw)"
    )
    print(
        f"Total index size: {tot_raw / (1024 * 1024):.2f} MB raw, "
        f"{tot_gz / (1024 * 1024):.2f} MB gz-6, {tot_gz9 / (1024 * 1024):.2f} MB gz-9"
    )

    # Size checks (Cloudflare Workers Assets allows 25 MB/file; handoff targets lean shards)
    if total_base >= 10000:
        if max_gz > 150 * 1024:
            print(f"WARN: max shard gzipped {max_gz / 1024:.1f} KB > 150 KB")
        if tot_gz9 > 35 * 1024 * 1024:
            print(f"FAIL: total gzipped {tot_gz9 / (1024 * 1024):.2f} MB > 35 MB")
            ok = False

    # Alias integrity check: every alias target must exist in its shard, and spot-check famous aliases
    bad_targets = [
        (al, tgt) for al, tgt in aliases.items() if tgt not in shards[shard_of(tgt)]
    ]
    if bad_targets:
        print(f"FAIL: {len(bad_targets)} alias(es) point to missing canonical entries: {bad_targets[:5]}")
        ok = False
    else:
        print(f"Alias integrity: PASS ({len(aliases)} aliases all resolve cleanly to valid shard entries)")

    if total_base >= 10000:
        alias_checks = {
            "malevich": "kazimir malevich",
            "hirst": "damien hirst",
            "einstein": "albert einstein",
            "kant": "immanuel kant",
            "ayasofya": "hagia sophia",
            "samuel clemens": "mark twain",
        }
        for al, expect in alias_checks.items():
            got = aliases.get(al)
            if got != expect:
                print(f"FAIL: alias {al!r} -> {got!r}, expected {expect!r}")
                ok = False
            else:
                print(f"  Alias OK: {al!r} -> {got!r}")

    # Live spot-check on 20 diverse answers against uncached qbr.profile().
    # Workers build with PYTHONHASHSEED=0 so set-order tie-breaking in qbr/clues.py is 100% reproducible;
    # run live uncached qbr.profile() with PYTHONHASHSEED=0 to assert exact equality on every field.
    prev_seed = os.environ.get("PYTHONHASHSEED")
    os.environ["PYTHONHASHSEED"] = "0"
    try:
        if prev_seed == "0":
            live_map = _live_profile_batch(answers)
        else:
            with ProcessPoolExecutor(max_workers=1) as pool:
                live_map = pool.submit(_live_profile_batch, answers).result()
    finally:
        if prev_seed is None:
            os.environ.pop("PYTHONHASHSEED", None)
        else:
            os.environ["PYTHONHASHSEED"] = prev_seed

    mismatches = 0
    checked = 0
    for name in answers:
        ak = _key(name)
        hh = shard_of(ak)
        entry = shards[hh].get(ak)
        if entry is None:
            if ak in aliases:
                ak = aliases[ak]
                hh = shard_of(ak)
                entry = shards[hh].get(ak)
        if entry is None:
            print(f"FAIL: benchmark answer {name!r} (akey={ak!r}) missing from shard {hh}.json")
            mismatches += 1
            ok = False
            continue
        checked += 1
        expected, split_expected = live_map[name]
        if entry != expected:
            print(f"FAIL: live profile mismatch on {name!r} (akey={ak!r})")
            for fld in expected:
                if entry.get(fld) != expected.get(fld):
                    print(f"  field {fld!r} differs")
            mismatches += 1
            ok = False
            continue
        for cat, exp_sp in split_expected.items():
            got_sp = shards[hh].get(f"{ak}::{cat}")
            if got_sp != exp_sp:
                print(f"FAIL: live split mismatch on {name!r}::{cat}")
                mismatches += 1
                ok = False
                break
        else:
            sp_note = f" splits={entry['splits']}" if entry.get("splits") else ""
            print(
                f"  Spot-check OK: {name:24s}  shard={hh}  q={entry['q']:3d}  "
                f"clues={len(entry['c']):2d}  top={entry['c'][0]['t'] if entry['c'] else '-'!r}{sp_note}"
            )

    print(f"Spot-check summary: {checked - mismatches}/{len(answers)} exact live matches (0.00 drift)")
    return ok and mismatches == 0


# ---------------------------------------------------------------------------
# Main build pipeline
# ---------------------------------------------------------------------------
def build(args) -> int:
    t0 = time.time()
    con = store.connect(write=False)
    try:
        total_units = con.execute("SELECT count(*) FROM u").fetchone()[0]
        all_targets = load_targets(con, args.min_q)
        sets_data = build_sets_list(con)
        rkey_totals = load_rkey_unit_totals(con)

        if args.sample:
            # Always include benchmark answers first (so --sample can be spot-checked), then stratified slice
            by_ak = {t[0]: t for t in all_targets}
            chosen = []
            seen = set()
            for name in BENCHMARK_ANSWERS:
                ak = _key(name)
                if ak in by_ak and ak not in seen:
                    chosen.append(by_ak[ak])
                    seen.add(ak)
            rem = [t for t in all_targets if t[0] not in seen]
            need = max(0, args.sample - len(chosen))
            if need and rem:
                step = max(1, len(rem) // need)
                chosen.extend(rem[::step][:need])
            targets = chosen[: args.sample]
        else:
            targets = all_targets

        canon_set = {t[0] for t in targets}

        if args.dry:
            cat_rows = con.execute(
                "SELECT akey, category, count(DISTINCT qid) FROM u "
                "WHERE akey <> '' AND category IS NOT NULL GROUP BY akey, category"
            ).fetchall()
            by_ak_cat = defaultdict(dict)
            for ak, cat, c in cat_rows:
                if ak in canon_set:
                    by_ak_cat[ak][cat] = c
            hom_answers = 0
            hom_splits = 0
            for ak, cats in by_ak_cat.items():
                tot = sum(cats.values())
                qual = [c for c, cnt in cats.items() if cnt >= 5 and cnt >= 0.20 * tot]
                if len(qual) >= 2:
                    hom_answers += 1
                    hom_splits += len(qual)
            aliases = build_aliases(con, canon_set)
            print(f"DRY RUN (mirror={store.PATH}, units={total_units:,})")
            print(f"  minQuestions : {args.min_q}")
            print(f"  answers      : {len(targets):,}")
            print(f"  est homonyms : ~{hom_answers:,} answers (~{hom_splits:,} split profiles)")
            print(f"  sets         : {len(sets_data):,}")
            print(f"  aliases      : {len(aliases):,}")
            print(f"  workers      : {args.workers}")
            print(f"  out          : {os.path.abspath(args.out)}")
            return 0

        print(f"Building stock-index: {len(targets):,} answers (min-q={args.min_q}, workers={args.workers}) ...")
        aliases = build_aliases(con, canon_set)
        print(f"  Prepared {len(sets_data)} sets and {len(aliases):,} aliases in {time.time() - t0:.1f}s")
    finally:
        con.close()

    # Handle --incremental reuse
    state_path = _state_path_for(args.out)
    shards = defaultdict(dict)
    reused = 0
    todo = []
    if args.incremental:
        existing_shards = load_existing_shards(args.out)
        prev_state = {}
        if os.path.isfile(state_path):
            try:
                prev_state = json.load(open(state_path, encoding="utf-8"))
            except Exception:
                prev_state = {}
        prev_answers = prev_state.get("answers") or {}
        for t in targets:
            ak, qname, raw_q, subcat, rk = t
            hh = shard_of(ak)
            prev_entry = existing_shards.get(hh, {}).get(ak)
            sig = [raw_q, rkey_totals.get(rk, 0)]
            can_reuse = False
            if prev_entry is not None:
                if ak in prev_answers and prev_answers[ak] == sig:
                    can_reuse = True
                elif not prev_answers and prev_entry.get("q") == raw_q:
                    can_reuse = True
            if can_reuse:
                shards[hh][ak] = prev_entry
                for cat in prev_entry.get("splits") or []:
                    sk = f"{ak}::{cat}"
                    if sk in existing_shards.get(hh, {}):
                        shards[hh][sk] = existing_shards[hh][sk]
                reused += 1
            else:
                todo.append(t)
        print(f"  Incremental: reusing {reused:,} unchanged answers, building {len(todo):,} answers")
    else:
        todo = targets

    # Run profiling across workers (fixed PYTHONHASHSEED=0 for deterministic set iteration in qbr.clues)
    t_prof = time.time()
    done = 0
    total_todo = len(todo)
    if total_todo:
        batches = make_batches(todo)
        if args.workers <= 1:
            _worker_init(fts_maxsize=65536)
            for batch in batches:
                for ak, entries in _worker_run_batch(batch):
                    shards[shard_of(ak)].update(entries)
                done += len(batch)
                if done == total_todo or done % 500 < len(batch):
                    el = max(0.01, time.time() - t_prof)
                    rate = done / el
                    eta = (total_todo - done) / rate if rate > 0 else 0
                    print(f"  [{done:,}/{total_todo:,}] {rate:.1f} ans/s, elapsed {el:.0f}s, ETA {eta:.0f}s", flush=True)
        else:
            prev_seed = os.environ.get("PYTHONHASHSEED")
            os.environ["PYTHONHASHSEED"] = "0"
            last_log = t_prof
            try:
                with ProcessPoolExecutor(
                    max_workers=args.workers,
                    initializer=_worker_init,
                    initargs=(49152,),
                ) as pool:
                    futs = {pool.submit(_worker_run_batch, b): len(b) for b in batches}
                    for fut in as_completed(futs):
                        batch_len = futs[fut]
                        for ak, entries in fut.result():
                            shards[shard_of(ak)].update(entries)
                        done += batch_len
                        now = time.time()
                        if done == total_todo or now - last_log >= 15.0:
                            el = max(0.01, now - t_prof)
                            rate = done / el
                            eta = (total_todo - done) / rate if rate > 0 else 0
                            print(
                                f"  [{done:,}/{total_todo:,}] {100 * done / total_todo:5.1f}%  "
                                f"{rate:.1f} ans/s  elapsed {el:.0f}s  ETA {eta:.0f}s",
                                flush=True,
                            )
                            last_log = now
            finally:
                if prev_seed is None:
                    os.environ.pop("PYTHONHASHSEED", None)
                else:
                    os.environ["PYTHONHASHSEED"] = prev_seed

    # Prune any alias whose canonical target produced no profile (edge case)
    built_base = {k for sh in shards.values() for k in sh if "::" not in k}
    built_splits = sum(1 for sh in shards.values() for k in sh if "::" in k)
    aliases = {al: tgt for al, tgt in aliases.items() if tgt in built_base}

    manifest = {
        "version": 1,
        "built": datetime.date.today().isoformat(),
        "minQuestions": args.min_q,
        "answers": len(built_base),
        "splits": built_splits,
        "aliases": len(aliases),
        "sets": len(sets_data),
        "shards": 256,
        "hash": "fnv1a32-mod256",
    }

    print(f"Writing {len(built_base):,} answers + {built_splits:,} splits atomically to {args.out} ...")
    write_index_atomic(args.out, shards, manifest, sets_data, aliases)

    # Save incremental signature state (outside the output dir so drill/stock-index/ stays pure)
    os.makedirs(os.path.dirname(state_path), exist_ok=True)
    state = {
        "built": manifest["built"],
        "minQuestions": args.min_q,
        "totalUnits": total_units,
        "answers": {ak: [raw_q, rkey_totals.get(rk, 0)] for ak, _qn, raw_q, _sc, rk in targets if ak in built_base},
    }
    tmp_state = state_path + ".tmp"
    with open(tmp_state, "w", encoding="utf-8") as f:
        json.dump(state, f, ensure_ascii=False, separators=(",", ":"))
    os.replace(tmp_state, state_path)

    print(f"Done in {time.time() - t0:.1f}s.")
    return 0


def main(argv=None) -> int:
    default_workers = max(1, min(10, (os.cpu_count() or 4) - 2))
    parser = argparse.ArgumentParser(description="Build Buzz Drill's sharded StockFisher clue index.")
    parser.add_argument("--dry", action="store_true", help="Print counts/estimates without writing files.")
    parser.add_argument("--sample", type=int, default=0, help="Build a fast sample of N answers.")
    parser.add_argument("--min-q", type=int, default=3, help="Minimum distinct questions per answer (default: 3).")
    parser.add_argument("--workers", type=int, default=default_workers, help=f"Worker processes (default: {default_workers}).")
    parser.add_argument("--incremental", action="store_true", help="Reuse unchanged answers from existing shards.")
    parser.add_argument("--out", default=DEFAULT_OUT, help=f"Output directory (default: {DEFAULT_OUT}).")
    parser.add_argument("--verify-drift", action="store_true", help="Verify 0.00 numeric drift vs uncached qbr.profile() on 20 answers.")
    parser.add_argument("--verify", action="store_true", help="Verify built shards, sizes, aliases, and 20 live spot-checks.")
    args = parser.parse_args(argv)

    if args.verify_drift:
        return 0 if verify_drift() else 1
    if args.verify:
        return 0 if verify_index(args.out) else 1
    return build(args)


if __name__ == "__main__":
    sys.exit(main())
