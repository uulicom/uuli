# tools/sessions

How Uuli's moment model is made: the small model that reads what a line a person typed to their AI does. It reads one or more kinds (correction, choice, constraint, approval, learn, format) or none. The recipe is the reaction model's. Claude writes and labels invented lines, a second Claude pass labels them again without seeing the first labels, and bge-small-en-v1.5 is fine-tuned on the lines both passes agree on. The result is exported to `packages/models/assets/uuli/moments`, where `@uuli/models` loads it (`readMoment`). Decision: `docs/decisions/2026-11-27_uuli-learns-how-you-work-from-your-ai-sessions.md`. Every line here is invented; no one's real session is in a prompt or a file.

- `library.ts`: the six kinds, each with one line saying when it fits, and the labelling rules both passes use. Adding or changing a kind starts here.
- `write.ts`: 80 calls to Claude, 60 lines each, one kind of work (`AREAS`, 25) and one way of writing (`STYLES`, 6) per call. In each call, half the lines come with the end of the AI's reply before them and half come alone, the way a prompt history keeps a line. `node write.ts 0 80 8` (8 at a time, about 12 minutes). Writes `work/written/`; a rerun skips what is done.
- `check.ts`: Claude labels every line again, 100 a call, without seeing the first labels. `node check.ts 8`. Writes `work/checked/`.
- `merge.ts`: keeps a line when both passes give the same kinds. A line one kind apart keeps the kinds both gave. It drops any repeat of a test line and writes `data/examples.json`.
- `train.py`: fine-tunes the whole model with one yes-or-no output per kind. It tunes each kind's threshold for the best F1 on a 12% slice held back from training, then reports on the tests. It writes `work/model.pt`, `work/moments.json` and `work/misses.json` (the test lines it got wrong). `uv run --with torch --with transformers --with scikit-learn --with numpy python train.py`.
- `export.py`: ONNX, int8 with one scale per weight row, the head left whole, plus `moments.json` (the kinds and thresholds). `MOMENTS_OUT=…` exports to another folder first.
- `data/tests.json`: 222 lines written by hand in a Claude Code session, never by the generator, and never trained or tuned on. 108 come with the AI's words before them (`with-before`) and 114 come alone (`alone`), including 49 with no kind.

`work/` is not kept in git. Neither are the weights (`packages/models/assets` is ignored). A computer without them reads no moments, and nothing else changes.
