# One core, shaped for plugins

Decision (2026-11-20, @nickd-ai): Uuli's memory is one core: one way in, one memory, one way out (`2026-11-21_one-way-in-one-way-out.md`). Its contracts are shaped so a public plugin SDK can build on them: ids, sources and kinds are open strings, an event body is JSON only, and a plugin changes memory only through `MemoryWriter`, never a database handle. Uuli's own sources build against the same shapes.

- Memory is measured by an eval with no AI (`npm run eval -w @uuli/core`): recall on the invented personas against `tools/persona-env/baseline.json`, which lists each known leak, so only a new leak fails; a lost phrase or a lost belief change fails too. `--judge` adds the AI's answer and reveal scores, worked out by code from a pinned model's verdicts.
- The never-say and never-store guard also covers plain text (`decideText`): calendar events, AI sessions, the panel's window title and latest message, and the Change box. Page titles, in the scan and in the day's notes, are read only with "Searches and pages" on.
- The eval matches evidence by phrase, never by node or event id, so the same golden cases score memory before and after any change to it.

Code: `packages/contract/src/core.ts`.
