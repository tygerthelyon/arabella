# Arabella

A quizbowl practice app. It reads tossups and bonuses from tournament packets, records where you buzz, and compares your buzzes with buzzpoints from real tournaments. It can also search the QBReader database and list the clues that come up most for an answer.

You can use it in the browser at https://buzzdrill.qbdrill.workers.dev. There are also [phone](https://tygerthelyon.github.io/arabella/) and [Windows](https://github.com/tygerthelyon/arabella/releases/tag/windows-app) versions.

## Running it

Needs Python 3.9 or newer and no other packages.

```
python drill_server.py --open
```

This opens http://127.0.0.1:8788. Results are saved in `data/`.

For offline search, download a copy of the question database first (about 900 MB):

```
python -m qbr sync
```

If Anki is open with the AnkiConnect add-on, search results also show which clues you already have cards for.

## Code

- `drill_server.py`, `drill/`: local server and the web page
- `qbr/`: question search and clue counting, also usable from the command line ([notes](qbr/README.md))
- `build_stock_index.py`: builds the clue index used by the hosted site
- `android/`: Android wrapper for the site
- `scripts/`: builds the Windows zip
- `docs/`: phone install page

Run the tests with `python -m unittest discover -s tests`.

Questions are from [QBReader](https://www.qbreader.org/). Buzzpoint data is from [quizbowlstats.com](https://quizbowlstats.com/buzzpoints) and [quizbowlbuzzpoints.com](https://www.quizbowlbuzzpoints.com/).

MIT license.
