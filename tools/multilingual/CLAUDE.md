# tools/multilingual

How Uuli reads every language: the calibration between the two embedding models, and the one shared model with every head. Decision: `docs/decisions/2026-12-04_uuli-reads-every-language.md`. Every text here is invented; nothing from anyone's Mac is in a prompt or a file.

- `calibrate.mjs`: both embedding models (bge-small-en and multilingual-e5-small) read the same invented texts, from `tools/reactions`, `tools/sessions` and `tools/persona-env`. Every pair is scored by both, and each English score is matched to the multilingual score at the same share of pairs. It writes `packages/models/src/calibration.ts`, which `@uuli/models` `onScale` and `offScale` read, so every threshold Uuli has keeps its meaning with either model. Run it as `node tools/multilingual/calibrate.mjs [--n 2500]` (about 40 seconds).
- `library.ts`: the question heads' labels and the rules both passes use:
  - `shape`: talk, answer, agenda, list, steps, decision, summary, story, do or draft;
  - `act`: the user's own words ask the AI to act with their tools;
  - `when`: none, past, today, tonight, tomorrow, the weekends, the weeks, a weekday, the coming days or a date;
  - the languages.
- `write.ts`: 100 calls to Claude, 80 messages each, one language per call. Batches 0 to 29 are English, then 10 each for Spanish, French, German, Portuguese, Italian, Japanese and Chinese. Run `node write.ts 0 100 8`; it writes `work/written/`.
- `check.ts`: Claude labels every message again, 100 a call, without seeing the first labels. Run `node check.ts 8`; it writes `work/checked/`.
- `merge.ts`: keeps a message when both passes agree on shape and act. The time is kept only when they agree on it too (otherwise it is null and the time head skips that message). It drops any repeat of a test message and writes `data/questions.json`.
- `data/tests.json`: messages in eight languages, written by hand in a Claude Code session. They were never generated, trained on or tuned on.
- `train.py`: fine-tunes multilingual-e5-small, all of it, on three tasks at once:
  - the reaction data (`tools/reactions/data`), with the same split, the same safety rule and the same threshold search;
  - the moment data (`tools/sessions/data`), with each kind's threshold set by F0.5;
  - the question data, with shape and time by the top class and act by an F0.5 threshold, since a wrong yes gives the AI tools it was not asked for.

  A named weekday trains as one class, "weekday" (Uuli reads which day from the words, `apps/core/src/lib/server/recall/ahead.ts` `weekdayIn`). Each epoch sees every reaction example once and the moment and question examples four times (`REPEAT`). The reaction head's run passes only with no harmful reaction on any test; `heads.json` records it (`reactions.passed`), and Uuli uses that head only when it passed. The shipped model is run 2 (5 harmful, so not passed: Uuli keeps its reaction model); `work/backup-run2` keeps it, `work/run3` the run with seriousness weighted three times, which did worse.

  Each task's input starts with its tag ("reaction: ", "moment: ", "question: "). It reports each task on its own tests. `SMOKE=1` runs a few hundred of each first. Run: `uv run --with torch --with transformers --with scikit-learn --with numpy --with sentencepiece --with protobuf python train.py`.

- `export.py`: ONNX, int8 with one scale per weight row, with the six heads left whole (matched by their exact names: until 2026-12-04 a loose match left 24 of the encoder's 72 weight tables at full size). The weights go in `model_quantized.onnx_data` beside the graph, so Uuli maps them from disk. It also writes the tokenizer and `heads.json` (every head's classes and thresholds, and the tags), into `packages/models/assets/uuli/heads`, or `HEADS_OUT` first. The model is about 118 MB, most of it the vocabulary of about 250,000 words.
- `evaluate.ts`: one exported heads model, or today's English models, through Uuli's own rules and loading (`pick`, `readLine`'s calm re-read, the moment thresholds), on the hand-written tests and each translation.
- `bench.mjs` and `ram.mjs`: memory and speed. `bench.mjs` measures one model in a process of its own; `ram.mjs` loads a whole set as Uuli does, with or without each memory saving, and reports RSS and macOS's footprint. Results: `ram.md`.

`work/` is not kept in git, and neither are the weights. Without them, Uuli uses the reaction and moment models it had, and reads no question with a model.
