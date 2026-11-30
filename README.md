# Arabella

An app for practicing quizbowl. It reads tournament packs, keeps track of where you buzz, and compares your buzzes with what players at other tournaments. It keeps track of your stats, and searches the QBReader question database to identify common clues for a given answer; from there, you can quiz yourself based on the clues you missed.

![Arabella reading a tossup](docs/images/arabella-play.png)

![Arabella stats for a set](docs/images/arabella-stats.png)

![Arabella compared against the tournament field](docs/images/arabella-compare.png)

![Arabella database search with stock clues](docs/images/arabella-database.png)

## Install

- **Browser:** [buzzdrill.qbdrill.workers.dev](https://buzzdrill.qbdrill.workers.dev/)
- **iPhone:** open the site in Safari, tap Share, then Add to Home Screen.
- **Android:** [download the APK](https://github.com/tygerthelyon/arabella/releases/latest/download/BuzzDrill.apk).
- **Windows:** download [Arabella-Windows.zip](https://github.com/tygerthelyon/arabella/releases/download/windows-app/Arabella-Windows.zip), extract it, and double-click **Start Arabella**. It updates itself when it starts.

The phone install page is [tygerthelyon.github.io/arabella](https://tygerthelyon.github.io/arabella/), or scan this:

<img src="docs/qr.svg" alt="QR code for the install page" width="160">

## Running from source

Python 3.9+, no other packages.

```bash
python drill_server.py --open        # http://127.0.0.1:8788/
python -m qbr sync                   # optional offline copy of QBReader, about 900 MB
```

Running it locally adds offline search and, with Anki and the [AnkiConnect](https://ankiweb.net/shared/info/2055492159) add-on open, marks which answers and clues are already in your cards. Your buzzes are saved in `data/`.

## Files

- `drill/` and `drill_server.py`: the app
- `qbr/`: search and stock-clue engine ([qbr/README.md](qbr/README.md), [docs/stock-clues.md](docs/stock-clues.md))
- `docs/`: the install page (GitHub Pages)
- `android/`: the Android app, which opens the site full screen
- `scripts/`: builds the Windows download
- `tests/`: `python -m unittest discover -s tests`

Questions come from [QBReader](https://www.qbreader.org/). Code is under the [MIT License](LICENSE).
