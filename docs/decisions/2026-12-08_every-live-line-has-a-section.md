# Every live line has a section

Decision (2026-12-08, @joshxpierce, reveal review item 7): every line a chat's tools give during a turn goes under "Read just now, on this Mac", whatever it is: a file, a folder, a repo, a page or a search from the browsers' history, a change, a commit, a check or a command, an install or a rule. The chat check reads it like any other line, and a re-ask sends it again.

Why: a `history:` line had no section. The chat check threw on it and was skipped, and a re-ask threw again and failed the answer. `change:`, `commit:`, `check:`, `checks:`, `command:`, `offer:`, `install:` and `rule:` had the same gap, because the tools wrote their cites as plain strings.

- Each tool types its cite as `Cite` (`LiveLine.cite`), so a new prefix fails the type check until recall gives it a section.
- A cite with no section is read as opened just now and logged once by its prefix. It never throws.
- Beside an answer, a line is named by what it is: "browser history", "a file opened just now", "a command run just now", "your rules". Never "Uuli's notes".

Code: `apps/core/src/lib/server/recall/prompt.ts` (`SECTION_OF`, `Cite`), `live/lines.ts`, `answer-review.ts` `sourceOf`. Tests: `apps/core/test/live-history.test.ts`.
