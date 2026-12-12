# Uuli reads every language

Decision (2026-12-04, @joshxpierce): Uuli moves to a multilingual embedding model, multilingual-e5-small (MIT, about 100 languages), for memory and for one shared model with every head: reactions, moments, and the new question heads. The English model, bge-small-en, and the reaction and moment models made on it stay on the Mac, so one switch goes back.

Why: everything Uuli read meaning with was English only. That covered memory search, topics, the reaction and moment models, and the rules that read a question ("this weekend", "add it to my calendar"). A Spanish speaker's messages would cluster and match poorly. Their questions would miss their time and their tools. Hard-coded words cannot keep up with that in one language, let alone eight.

## One switch, both models kept

- `@uuli/models` `scale.ts` holds which model is in use. The core keeps it in the `embedder` setting and applies it as the server starts. `POST /api/embedder` switches it and reads every stored vector again in the background, in this order: beliefs and rules, nodes, writing, passages. On @joshxpierce's Mac that was 58,594 vectors in 6 minutes 45 seconds. Going back is the same call with `bge-small-en`.
- Both models give 384 numbers, so the columns do not change. Each model has its own prefixes: bge prefixes the question side only, and e5 uses `query: ` and `passage: `. e5 also uses mean pooling.

## The thresholds keep their meaning

Every threshold Uuli has was measured on bge-small-en's scores: `RELEVANT`, the topic merges, the meaning guards, the organizer's match, the same-thought check. multilingual-e5-small scores the same pairs higher and closer together, mostly between 0.7 and 0.9.

Instead of re-measuring each threshold, the multilingual model's scores are put on the English scale:

- `onScale` converts a score;
- `offScale` converts a threshold that goes into a query.

The map comes from both models reading the same 1,951 invented texts, matching each English score to the multilingual score at the same share of pairs (`tools/multilingual/calibrate.mjs`, `calibration.ts`). For the English model both are the identity, so nothing about it changed.

The recall eval on the invented people, before and after:

|                    | Priya    | Theo     | Leaks   |
| ------------------ | -------- | -------- | ------- |
| English model      | 24 of 30 | 16 of 20 | 1 known |
| Multilingual model | 23 of 30 | 17 of 20 | none    |

With the multilingual model, Priya's sourdough topic folds into a wider market topic, and Theo's film belief change is not seen.

Across languages, a question scores a little lower against text in another language. With the multilingual model, when fewer than 3 passages clear `RELEVANT`, up to 3 within 0.06 under it come too. "¿cuándo es la cita del veterinario?" then finds the English message about the vet visit.

## One shared model, every head

One multilingual-e5-small is fine-tuned on three tasks at once (`tools/multilingual/`). Each task's input starts with its own tag.

- **Reactions:** the reaction data, with the same split and the same safety rule.
- **Moments:** the moment data.
- **Questions:** 7,805 invented questions in English, Spanish, French, German, Portuguese, Italian, Japanese and Chinese. Claude wrote and labelled them, and a second pass labelled them again (98% agreed). Three heads:
  - shape: talk, answer, agenda, list, steps, decision, summary, story, do or draft;
  - act: the user's own words ask the AI to act with their tools;
  - when: none, past, today, tonight, tomorrow, this or next weekend, this or next week, a weekday, the coming days, or a date. Which weekday is read from the words, from a table of weekday names in the eight languages, because seven weekday classes came back as Tuesday.

Rules for the labels:

- "Remind me to …" asks to act: it sets something in their tasks.
- "Remember that …" does not.

Results on hand-written tests that were never trained or tuned on (154 questions in eight languages; the moment and reaction tests as before):

- **Questions:** shape right on 100% in every language, time on 94%, act with no wrong yes and no miss.
- **Moments:** F1 from 0.76 to 0.91 across the six kinds, precision 0.91 to 1.00. Every kind is right on 72% of the 282 test lines after the int8 export, against 78% for the English moment model: a 6-point cost on English for moments in other languages.
- **Reactions:** the bar is no harmful reaction on any test. The shipped run (the second) made 5, all plain bad news read as light ("Our biggest client churned" got 🎉). A third run with seriousness weighted three times over five epochs made 6, so the second stands. The shared reaction head is used only when its training run passed that bar, recorded in `heads.json`. Until then, Uuli keeps its English reaction model, with either embedder.

Each run trains every reaction example once an epoch and the moment and question examples four times, since the first run, with each seen once, left three of the six moment kinds learning nothing. The shared model is about 145 MB at int8, most of it the vocabulary, and reads a question in about 5 ms. With the multilingual model in use:

- `reactionScores` and `readMoment` answer from it;
- The bundled `readQuestion` heads predict shape, act and time in tests. In the shipped chat the AI decides how to answer.

With the English model they answer as before, and `readQuestion` gives null.

## What the question heads change

- **How a chat's answer is laid out** (`apps/core/src/lib/server/shapes.ts`): each shape has its own rule in the system prompt, replacing one length for every answer. An agenda is a bold line per day and a bullet per thing, time first. A list is numbered, steps are one action each, and a decision gives the recommendation first. Without the heads, the English rules stand in: a time ahead gives an agenda, and anything else an answer.
- **The tools:** the heads' act decided them, in place of `asksToAct`, until later the same day: since then every chat question gets the tools when the switch is on (`docs/decisions/2026-12-04_a-chat-reads-their-words-fenced.md`). The act head is still trained and read, and decides nothing for now.
- **The time ahead:** (Replaced 2026-12-09 by `2026-12-09_the-ai-asks-for-a-day-by-its-date.md`.) No word of the question sets a window: the chat's AI asks for days by their dates.

## Next

Languages one at a time, each with its own hand-written tests. Reactions stay on the English model until the shared head passes the safety bar, and in any new language only once that language has a safety test of its own.

Code:

- `packages/models/src/scale.ts`, `calibration.ts`, `index.ts` (`readQuestion`, the shared heads)
- `apps/core/src/lib/server/embedder.ts`, `shapes.ts`, `recall/ahead.ts`, `recall/passages.ts`
- `tools/multilingual/`

Tests:

- `packages/models/test/scale.test.ts`
- `apps/core/test/coming-up.test.ts`
