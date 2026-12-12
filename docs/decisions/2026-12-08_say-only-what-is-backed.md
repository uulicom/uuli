# Uuli says only what is backed, gets the day right, and raises what it knows

Decision (2026-12-08, eval 11 gaps 3.4 and 3.8): every date the AI is given carries its weekday, worked out on the Mac; the chat check no longer turns a correct "tonight" into a wrong day, puts right a lone weekday against what the sentence cites, and marks a habit no line gives; the clock wins over a day the user names; and what Uuli holds that bears on a request is said first, a safety warning first of all, in a chat and in a draft.

Why: in eval 11 Uuli wrote things nothing backed and got days wrong.

- **Ray:** a draft to his son said "Done a letter to the council about the bins". It was a file in his Documents, 9 days old. A plan said "your coffee is usually at 11". No line said so.
- **Priya, Arjun:** the chat check made the wrong days itself. It read "tonight" under a Friday heading as Friday night: "if it didn't get done tonight", "you told him you'd add it tonight", "per Farhan's message today".
- **Callum:** "the only things due Sunday night" for two things due that night, a Wednesday.
- **Jodie:** at 3 AM on a Wednesday she said "it's Wednesday night". The plan said "today's done" and dropped her 9 AM shift.
- **Bron:** a draft put the brake pads off to January without a word. Marty had said the pads were "about done", and his quote says 2 mm.
- **Ray, Marcus, Jodie, Fatou:** a draft or a file went against an amount, a count or a state that a line held.

What changes:

- **Weekdays, on the Mac.** Uuli's own lines give each day with its weekday. A passage's head reads "Fri Dec 4, 2026". A list item's date already did, unless its title names that weekday. A day written 2026-12-10 in a recall line reads "2026-12-10 Thu" (`recall/weekdays.ts`): the weekday goes after, so the words before it read as they did. Other people's words are fenced apart and never change.
- **The chat check** (`answer-check.ts`): since `2026-12-09_uuli-speaks-only-from-state-or-stays-silent.md` it fixes nothing in place and adds no line. A wrong day or time on one cited thing is a finding the AI is asked once to repair; the habit line and "Your calendar has" are gone.
- **The clock** (`TODAY_RULE`): when the user names a day or a time of day the clock does not fit, the answer goes by the clock and says so first. What is still ahead today stays in the plan.
- **What Uuli knows, first** (`KNOWN_RULE` in every chat answer):
  - Before an answer, a decision, a list change or a file, the AI checks the lines for anything that bears on the request. That is a safety warning, a deadline someone gave, two things at one time, a promise, something already done or sent, or an amount or count that differs from the user's.
  - It says that once, plainly, before the rest: what the line says, whose it is and its date, a safety warning first of all.
  - It asks before doing what goes against a safety warning.
- **Drafts:**
  - `WRITE_LIMITS_RULE` asks for the same in the one line after a draft. That line starts "Before you send:", a safety warning first. An amount, count or date in a draft is the exact one a line gives.
  - Make returns the numbers of the lines that line would name (`check_lines`); Uuli says what each holds now, by its id, beside the draft, never in it (since 2026-12-09, `beforeYouSend`).
  - `FACTS_RULE`: a file in their folders says only that it is there and when it was saved. "What I've been up to" takes only lines dated in that time that show them doing it.
- **Sources** (`SOURCE_RULE`): a habit or a usual time is a detail no line gives unless one does.

The memory eval's commit check (`COMMIT_SPAN` in `evals/cases.ts`) reads a span whose first day carries its weekday. No schema column and no setting. Nothing new leaves the Mac. The new rules travel with requests that already go to the user's AI. Make's answer has one more field.

Left for later:

- A draft is still not checked in code. Only the rules hold it.
- A photo of paper, such as Bron's quote, is read only when a chat asks about it. Across chats it reaches a later chat only as the chat memory carries it (`docs/decisions/2026-12-08_what-is-settled-in-one-chat-counts-in-every-chat.md`).

Code: `apps/core/src/lib/server/answer-check.ts`, `answer-review.ts`, `answer-rules.ts`, `today.ts`, `ask.ts`, `drafts.ts`, `writing/rules.ts`, `passages/part.ts`, `recall/weekdays.ts`, `recall/prompt.ts`. Tests: `apps/core/test/answer-check.test.ts`, `test/answer-review.test.ts`, `test/drafts.test.ts`, `test/recall.test.ts`, `test/say-only-what-is-backed.test.ts`.
