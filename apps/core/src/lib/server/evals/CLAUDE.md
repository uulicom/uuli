# evals

The memory eval's parts, used by `scripts/eval.ts`, `scripts/eval-paired.ts` and their tests, and the "say it any way" eval in `say/` (`scripts/eval-say.ts`). Development only; nothing in the app imports them. How to run the eval and build personas: `tools/persona-env/CLAUDE.md`. Paths are from `apps/core/`.

- `clock.ts`, `clock-preload.ts`: the one pinned clock and zones, loaded with `node --import`, so two runs give the same table.
- `persona.ts`: Uuli's first run on an invented persona at two moments months apart. `build-folder.ts` and `child-args.ts` load nothing of the app, so they may be imported before `UULI_HOME` is set.
- `golden.ts`: golden cases, from each persona file and `tools/persona-env/guards.json`, matched by phrase, never by id.
- `score.ts`: the no-AI score against the tracked baseline; a new leak, a lost phrase or interest change, or an unlisted failing check fails.
- `judge.ts`, `samples.ts`, `paired.ts`, `kept.ts`: the opt-in AI judge (`--judge`, `--samples <n>`), the paired before-and-after rule, and what `--keep-answers` keeps outside the repo.
- `cases.ts`, `template.ts`: the steps a test calls, and the facts-from-the-Mac test.
- `say/`: the "say it any way" eval (`npm run eval:say -w @uuli/core`), scored on state, never text. Its held-out sets stay in `~/.uuli-blind/say/`, which an agent fixing Uuli never reads. `say/CLAUDE.md`.
- `sort/cases.ts`: the sorter eval's invented lines (`npm run eval:sort -w @uuli/core`, `scripts/eval-sort.ts`): each line through the app's own sorter, once per model, scored on what Your list should do with it (yours on the list, yours lost, not yours listed, under Not sure, the quote found). Spends the `claude` login; results go to `~/.uuli-blind/sort/`.
