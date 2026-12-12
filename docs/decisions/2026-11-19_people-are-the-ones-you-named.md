# People are the ones you named

Decision (2026-11-19, @joshxpierce; merging by name, 2026-11-23, @nickd-ai):

- People come from Apple Photos as the user named them: named people only, with photo counts, years and who appears together. Uuli never reads the age, gender, ethnicity or other guesses Photos keeps per face.
- Two people with one name are never merged by name. The user says whether they are the same person.
- The user says who each person is. What their AI hears about a person follows `2026-11-24_your-ai-sees-your-list-day-and-app-time.md` (names only with "Let my AI know their names" on).
- Ask and the reveal never talk about children or relationships, except what the user wrote on the People page or told Uuli about someone, as the person's one relation slot holds it (`2026-12-09_who-someone-is-lives-in-one-place.md`).
- Development shows invented people only. Never screenshot real faces.

Why: a face's guessed traits and a family's private life are not Uuli's to infer, and a wrong merge puts one person's words in another's mouth.

Code: `apps/core/src/lib/server/people.ts`, `processors/people.ts`.
