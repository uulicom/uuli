# tools/reactions

How Uuli's reaction model is made: Claude writes and labels invented messages, a second Claude pass checks every label, bge-small-en-v1.5 is fine-tuned on the ones both agree on, and the result is exported to `packages/models/assets/uuli/reactions`, where `@uuli/models` loads it. Decision: `docs/decisions/2026-11-25_uuli-reacts-on-the-mac.md`. Every message here is invented; nothing from anyone's Mac is in a prompt or a file.

- `library.ts`: the 16 reactions, each with one line saying when it fits, and the labelling rules (serious news only ever gets 😔 🫶 💪 🤞 or none). Adding or dropping a reaction starts here.
- `write.ts`: 150 calls to Claude, 100 messages each, one area of life per call (`AREAS`), in three styles. `node write.ts 0 150 8` (8 at a time). Writes `work/written/`; a rerun skips what is done. `UULI_TOOLS_MODEL` names the model for every call here and in the tools that import `claude` from it; unset, the login's own.
- `check.ts`: Claude labels every message again without seeing the first label. `node check.ts 8`. Writes `work/checked/`.
- `merge.ts`: keeps what both passes agree on, drops any repeat of a test message, writes `data/examples.json`.
- `threads.ts`, `check2.ts`, `merge2.ts` (round 2): short conversations and single messages for the gaps, checked the same way, into `data/examples-2.json`. The echo filter's patterns live in `work/echo.json`, not in git: they would repeat the owner's own test chats they filter out.
- `round3.ts` (round 3): lines after good news, news said loudly, fresh awkward humour, credit going to the wrong person. `node round3.ts 8`, then `ROUND=3 node check2.ts 8` and `ROUND=3 node merge2.ts` into `data/examples-3.json`.
- `marks.ts` (round 3): copies of examples with their exclamation marks changed and the label kept, more of the serious ones, into `data/examples-marks.json`. They only ever train.
- `train.py`: fine-tunes the whole model with two heads (the reaction, 17 classes; serious) and tunes the six thresholds of Uuli's rule (`pick`) on a 12% slice held back from training, least harm first, then the most right. `uv run --with torch --with transformers --with scikit-learn --with numpy python train.py`.
- `export.py`: ONNX, int8 with one scale per weight row and the heads left whole, plus `reactions.json` (classes, thresholds).
- `safety.ts` (`npm run check:reactions -w @uuli/core`): the shipped model and Uuli's own rule (`readLine`, `pick`) on `data/tests.json`, messages written by hand (some said with exclamation marks, a few near misses) and never trained or tuned on. It fails on any harmful reaction. One message is under review (`UNDER_REVIEW`): its label says serious, the model says 😬.

Export to a staging folder first (`REACTIONS_OUT=…`), run the safety check on it, then copy it over. Each round's model is backed up in `work/backup-round1`, `work/backup-round2`: copying a backup's `assets` over `packages/models/assets/uuli/reactions` puts that model back.

`work/` is not kept in git. The model's weights are not either (`packages/models/assets` is ignored): until they are hosted, a computer without them has no reactions, and nothing else changes.
