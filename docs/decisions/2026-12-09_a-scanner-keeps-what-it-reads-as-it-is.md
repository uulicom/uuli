# A scanner keeps what it reads as it is

Decision (2026-12-09, @joshxpierce, round 2 part three, Phase 5D): a scanner never reads a person's words for what they mean. It keeps a page, an event, a passage, a typed turn, a device or a profile as it is, and a later step decides what it means: the topics on the Mac, or the user's AI on what the guardrails let leave. What a scanner holds back is held by an exact test: a key or a sign-in code (the detectors every exit runs), a never-store rule, a file's or folder's whole name, git's own trailer, or a field the program that wrote the data set.

Why: each guess dropped real things and grew a new pattern every time a tester found one. A page titled with the site's name was lost; a short typed turn ("yes go") was not kept; a paragraph under eight words was not the user's writing; an event's kind came from 75 English words; a device's type from its brand; a profile named "Default" was taken for the browser's own name. The AI reading the whole thing decides better than any of them. There is no new way out: what is kept reaches an AI only through the exits hard rule 1 names, guarded as before.

## What holds

1. **Pages** keep their whole title (`2026-12-09_a-page-is-never-dropped-for-its-title.md`). A title with a key or a sign-in code in it is held before anything is stored.
2. **Calendar events** keep their title. No kind of time is read from it.
3. **Your writing** keeps every paragraph and every spoken line, however short. A caption keeps a speaker's label as said. A secrets file or folder is one whose whole name, less its extension, is `.env`, `secret(s)` or `password(s)`; every passage is still guarded before it is kept.
4. **Typed turns** in AI sessions are kept however short. A paste (over 2,000 characters) and a secret are still left out.
5. **Commits an AI wrote** are those whose `Co-authored-by` trailer names an AI. A "Generated with" line in the message is not read.
6. **Devices** carry the type the system reports, else "device". **Browser profiles** keep the name unless the browser marks it as one it gave itself.

Code: `packages/funnel/src/scanners/browser.ts`, `calendar/read.ts`, `scanners/calendar.ts`, `writing/read.ts`, `scanners/prompts.ts`, `util/git-commits.ts`, `scanners/machine.ts`. Tests: `test/browser-titles.property.test.ts`, `test/writing.test.ts`, `test/messages.test.ts`, `test/turns.test.ts`, `test/system-tools-deep.test.ts`, `test/life-signals.test.ts`.
