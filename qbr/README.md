# qbr

Keeps a local SQLite copy of the QBReader database and searches it. Arabella's Database tab uses this, and it also works from the command line.

Run `python -m qbr sync` from the repository root first. It downloads about 900 MB to `qbr/data/qbreader.sqlite`.

## Commands

```
python -m qbr profile "Kazimir Malevich"          # most common clues for an answer
python -m qbr profile "John Adams" -c afa --anki  # one category, checked against Anki
python -m qbr search "zero of form" -c vfa -d 7-9
python -m qbr who "zero of form"                  # answers a clue points to
python -m qbr top -c architecture -n 100          # most common answers
python -m qbr fact "Bury St. Edmunds|eel"         # sentences with both terms
python -m qbr like "a white fish obscures the image of a tuxedoed man"
python -m qbr sets "ACF Nationals"
python -m qbr set "2026 ACF Nationals" -c vfa
python -m qbr show <id>
python -m qbr sql "SELECT ..."                    # read-only
python -m qbr status
```

Filters: `-c` category, `-d` difficulty (`7`, `7-9`, `hs`, `college`), `-y` year (`2018-`, `2015-2020`), `-s` set name, `-t` `tossup` or `bonus`. `--json` prints raw output.

## Search syntax

- `"black square" tatlin`: both terms
- `suprematism OR suprematist`, `supremat*`
- `malevich -tatlin`: first term without the second
- `NEAR(malevich vitebsk, 15)`: within 15 words
- `ans:malevich "zero of form"`: match the answer line and the clue text
- `--in answer`: answer lines only
- `--re "arkhitekton(a|s)?"`: regex, slower

## Profile columns

- `n`: questions on this answer that use the clue
- `+m`: questions on other answers that mention the clue together with this answer
- `tied`: of all questions containing the clue, the share that involve this answer
- `levels`: lowest and highest difficulty it appears at
- `where`: median position in the tossup. `*` means it is before the power mark at least half the time

Clues are sorted by `n`. With `--spec` (the app's default) they are sorted by

```
(n + 0.35 m) * log(1 + lift) * (0.1 + 0.9 * tied^0.7)
```

where `lift` is how much more often the clue appears with this answer than in the whole database. I made this formula up, since quizbowl has no standard one. `--pyramid` sorts by position.

## From Python

```python
import qbr

for clue in qbr.profile("Hagia Sophia")["things"]:
    print(clue["n"], clue["thing"], clue["where"])

qbr.search("pendentives", cat="architecture", n=20)["hits"]
qbr.who("built by Anthemius of Tralles")
```

`python -m qbr.selftest` compares the local copy with the live API.
