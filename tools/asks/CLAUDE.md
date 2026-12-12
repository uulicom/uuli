# tools/asks

How Uuli's ask reader is made: a light head on the embedding model's vectors that reads whether a chat line asks its reader to do something, promises something, moves a plan or calls one off. Decision: `docs/decisions/2026-12-09_uuli-reads-asks-on-the-mac-in-any-language.md`. Every line here is invented; no one's real message is in a prompt or a file.

- `library.ts`: the four kinds, the hard lines that are none, the eight languages and the labelling rules both passes use. A line is labelled for what it does from its writer to its reader; who wrote it ("me" or "them") decides what Uuli keeps.
- `write.ts`: Claude writes 80 lines a call, one language a call (`node write.ts 0 40 8`: 12 English, then 4 each), and round 2 (`node write.ts 40 48 8`: one a language, 70 lines, asks with no question mark beside the none lines most like them). Writes `work/written/`; a rerun skips what is done.
- `check.ts`: Claude labels every line again, 125 a call, without seeing the first labels. `node check.ts 8`; after a new round `ROUND=2 node check.ts 5` checks only the new lines. Writes `work/checked/`.
- `merge.ts`: keeps a line only when both passes give exactly the same kinds, drops any repeat of a test line, writes `data/lines.json` (3,721 lines, 25 dropped).
- `data/tests.json`: 270 lines written by hand in a Claude Code session, 60 English and 30 in each other language, with the hard none lines. Never generated, trained or tuned on.
- `patterns.ts`: what Uuli flags in a line from the reader's read, as the app reads it; and the patterns' recorded counts on the hand tests (`PATTERNS_ON_TESTS`, `PATTERNS_BY_KIND`). The patterns are gone from the app (`docs/decisions/2026-12-09_the-list-reads-no-words-without-your-ai.md`); their counts stand as recorded on 2026-12-08.
- `data/patterns-lines.json`: what the patterns flagged in every generated line, recorded on 2026-12-08: the budget `train.py` keeps to.
- `embed.ts`: every line through Uuli's own `embed`, with the passage prefix Uuli uses for a message. `node embed.ts multilingual-e5-small` (or `bge-small-en`), about 30 seconds.
- `train.py`: logistic regression per kind (or a small MLP), picked on out-of-fold scores. Thresholds are lowered kind by kind, the best finds per wrong flag first, while the wrong flags on lines with nothing for the user stay under 0.75 of the patterns' own share. Writes `work/asks-<embedder>.json`. `uv run --with scikit-learn --with numpy python train.py multilingual-e5-small`.
- `evaluate.ts`: the bar, on the hand tests, by language: found and wrong, the reader against the patterns' recorded counts. `node evaluate.ts work/asks-multilingual-e5-small.json --lines`.

The head ships as `packages/models/assets/uuli/asks/asks-<embedder>.json` (about 16 KB), loaded by `@uuli/models` `readAsks`. Only a head that passes the bar is placed there; the English model's did not. `work/` is not kept in git.
