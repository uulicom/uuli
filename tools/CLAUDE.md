# tools

Developer tooling, never part of Uuli.app.

- `reactions/CLAUDE.md`. How Uuli's reaction model is made: invented messages Claude writes and checks, the fine-tune, the export, and the safety check on hand-written messages.
- `sessions/CLAUDE.md`. How Uuli's moment model is made: invented lines people type to their AI, labelled twice by Claude, the fine-tune, the export, and the test on hand-written lines.
- `asks/CLAUDE.md`. How Uuli's ask reader is made: invented chat lines in eight languages, labelled twice, a light head on the embedding model's vectors, tested on hand-written lines against the patterns.
- `multilingual/CLAUDE.md`. How Uuli reads every language: the score calibration between the English and multilingual embedding models, and the one shared model with the reaction, moment and question heads (invented questions in eight languages, labelled twice, tested on hand-written ones).
- `persona-env/CLAUDE.md`. The environment creator: invented people as synthetic home folders, with golden questions that `npm run eval -w @uuli/core` scores.
- `blind/CLAUDE.md`. Blind test runs: invented people use a scratch copy of Uuli for their own tasks through a browser, and the gaps they hit are merged into one report to compare run by run.
- `recall-scale/CLAUDE.md`. Offline passage retrieval experiments with invented text.
