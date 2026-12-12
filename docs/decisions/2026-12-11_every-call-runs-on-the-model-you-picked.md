# Every call runs on the model you picked

Decision (2026-12-11, @joshxpierce): no call Uuli makes to the user's AI names a model of its own. The sorter, the read of what an item is about and Change on a list item each run on the model the user picked for their AI.

Why: no screen said that these calls used a smaller model, so the user's pick was not the whole truth. And the user may be on Codex or another AI, where a Claude model name means nothing. One rule for every AI is plainer than a shortcut for one.

- These three calls asked for a smaller model when the AI was Claude. They no longer do.
- The sorter eval (`npm run eval:sort -w @uuli/core`) says how a model does on invented lines, so a prompt is written to work on the smaller models too.
- A caller may still pass a model the user chose somewhere on a screen.

Code: `watch/sort.ts`, `reads/ai.ts`, `watch/edit.ts`.
