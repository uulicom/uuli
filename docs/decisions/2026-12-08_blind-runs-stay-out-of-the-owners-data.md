Decision (2026-12-08, @joshxpierce): a blind run writes to `~/.uuli-blind/<time>/`, a hidden folder in the home, never `~/Documents`, and its testers and its synthesis run Claude Code with `--no-session-persistence`, so none of their sessions is saved in `~/.claude/projects`.

Why: the developer's own Uuli read the runs as theirs. `~/Documents` is one of its picked folders, so it logged about 1,440 of a run's files (copies' databases, tester reports, AI logs, 40 from the invented people's homes) as the developer's day, and could have read the invented people's documents. Each tester's Claude Code session was saved in `~/.claude/projects` on the developer's login, so their Uuli counted 106 testers as their own AI projects (138 tester folders by then). Spotlight also indexed every run, about 15,000 files a round.

What holds: Uuli skips hidden folders when it walks the home and reads only the picked folders, so a run in `~/.uuli-blind` is never the developer's data. Runs before this day were moved there, with their `run.json` paths, and the tester sessions already saved were moved to `~/.uuli-blind/claude-projects`. Uuli's own AI calls already ran with `--no-session-persistence` (`apps/core/src/lib/server/ai/call.ts`).

Code: `tools/blind/run.ts` (`RUNS`, `claude`), `tools/blind/watch.ts` (`RUNS`).
