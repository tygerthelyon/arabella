# Arabella

Quizbowl practice and clue research: tossups read word by word, bonuses, buzzpoints, team comparisons, and a searchable QBReader database with recurring stock clues.

## Get it

**→ [tygerthelyon.github.io/arabella](https://tygerthelyon.github.io/arabella/)**: open this on your phone, or scan
the code with your phone's camera. It shows the right install for your phone.

<img src="docs/qr.svg" alt="QR code for the download page" width="160">

- **Android:** [Download Arabella (APK)](https://github.com/tygerthelyon/arabella/releases/latest/download/BuzzDrill.apk),
  open it, and allow your browser to install apps if asked.
- **iPhone / iPad:** open [buzzdrill.qbdrill.workers.dev](https://buzzdrill.qbdrill.workers.dev/?install) in Safari,
  tap Share, then **Add to Home Screen**. (Apple allows direct installs only from the App Store.)
- **Computer:** just use [buzzdrill.qbdrill.workers.dev](https://buzzdrill.qbdrill.workers.dev/), or grab the
  Windows desktop build (with local offline search and Anki integration) from [tygerthelyon/qbcards](https://github.com/tygerthelyon/qbcards).

Free, and no account is needed to play. Pick a name and password only if you want to share stats with friends or back up your history.

## What's here

- `docs/`: the download page (GitHub Pages).
- `android/`: the Android app. It's a Trusted Web Activity: a small shell that opens the hosted Arabella site full screen,
  so it updates whenever the site does. `build-apk.ps1` builds it; the signing key is kept elsewhere, never in this
  repo.

The desktop edition and app source live in [tygerthelyon/qbcards](https://github.com/tygerthelyon/qbcards); the hosted copy is served by a Cloudflare Worker.
