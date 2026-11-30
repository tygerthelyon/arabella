# Stock clues

How the Stock Clues panel in Arabella's Database tab works. The engine is the [`qbr`](../qbr/README.md) package, which also has a command line.

## Using Stock Clues in Arabella

Open **Arabella** (online at [buzzdrill.qbdrill.workers.dev](https://buzzdrill.qbdrill.workers.dev) or locally with `python drill_server.py --open`) and switch to the **Database** tab:

- **Search**: search clues or answers with boolean operators (`AND`, `OR`, `NOT`, `-exclude`, `"phrase"`), category/difficulty/set filters, or regular expressions (`? Regex guide`). When a query matches a known answerline (or most results share one answer), the **Stock Clues** panel appears directly above the results.
- **Highlight stock clues**: toggle inline emerald highlights in search results and the **Sets** packet reader to spot recurring clues in context.
- **Full profile**: expand the Stock Clues card to switch between **Importance** and **Frequency**, inspect alternate wordings (*Also worded*) and clickable **Foils**, or export to CSV.
- **Local desktop extras**: when running locally via `drill_server.py` with a synced SQLite mirror (`python -m qbr sync`) and Anki open with AnkiConnect, Arabella searches offline via FTS5 and overlays live Anki coverage badges on each clue.

On the web and phone, Stock Clues are served from a precomputed, sharded JSON index built by [`build_stock_index.py`](../build_stock_index.py) covering 42,355 answers (≥3 questions each), 6,129 homonym splits, and 25,152 aliases.

## What the numbers mean

Each clue entry shows:

- **Questions (`n`)**: how many questions on this answer use the clue, in any of its forms. A surname counts with the full name (Stravinsky with Igor Stravinsky), plurals and spellings count together, and a fragment counts with its whole title only when it is nearly always that title.
- **`% unique` (`tied`)**: of every question in the mirror holding these words, the share that is about this answer (answers it or names it), whatever filters you set. 100% means the clue points only here.
- **Position (`where`)**: where the clue itself falls in this answer's tossups (`In power` if it comes before the `(*)` in at least half of them; otherwise `Lead-in`, `Early`, `Middle`, `Late`, `Giveaway`, or `Bonus only`).
- **Also worded**: other wordings of the same clue folded into one row rather than listed again.

None of these is a standard quizbowl statistic; quizbowl has no agreed measure of clue importance.

## How clues are ordered

- **`Importance` (default)**: questions × uniqueness, `(n + 0.35 m) × log(1 + lift) × (0.1 + 0.9 × tied^0.7)`, where `m` counts other answers' questions that say it of this answer and `lift` is how much more often it turns up here than across the mirror. A classic clue asked twenty times outranks a one-off, and a clue unique to the answer outranks a common word.
- **`Frequency`**: most questions first.
- **`Clue position` (CLI `--pyramid`)**: orders clues as a tossup reads them — `Power`, `After power`, `Giveaway`, `Bonuses only`.

When an answer spans distinct categories (e.g. *John Adams* in History vs. Fine Arts), homonym split pills appear so you can pivot to a specific domain.

## Anki coverage badges

When running locally with Anki open (AnkiConnect on `localhost:8765`), `qbr` reads your collection and caches a snapshot for twelve hours:

| Badge | Meaning |
| --- | --- |
| `● Studied` | A note is named this clue and has an unsuspended card you have reviewed. |
| `◐ Card, not studied` | A note is named this clue and has an unsuspended card you have not reviewed yet. |
| `● Suspended` | A note is named this clue, but all its cards are suspended. |
| `◑ On its note` | Written on the answer's own note (back information), not a card of its own. `(suspended)` if that note's cards are all suspended. |
| `○ Only in another note` | The words appear in some other note's text. This is not coverage. |
| `○ Missing` | Nowhere in your collection. |

## Scripting

The `qbr` Python package exposes the same engine directly:

```python
import qbr

profile = qbr.profile("Damien Hirst", cat="fa", sort="spec", top=15)
for clue in profile["things"]:
    print(clue["thing"], clue["n"], clue["where"], clue["example"])
```

For CLI commands and full-text search across answers (`python -m qbr search`), see [`qbr/README.md`](../qbr/README.md).
