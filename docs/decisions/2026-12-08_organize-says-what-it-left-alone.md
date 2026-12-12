Decision (2026-12-08, @joshxpierce, after eval 13 gap 3.18): Organize says how many files it left alone because they are newer than 30 days, also when it has nothing else to suggest ("Nothing to tidy. ... 2 files newer than 30 days left alone."). The 30 days stay.

Why: Callum, Arjun and Priya were told "Nothing to tidy" with loose files in Downloads. Checked on the persona files: Callum's coursework brief was 20 days old and Arjun's rental agreement and flower quote 9 and 12, so the plan rightly left them alone, but the line that said so showed only beside a list of groups, never on the empty page.

Code: `apps/core/src/lib/organize/words.ts` (`skippedNote`), `routes/(app)/organize/+page.svelte`; tests in `test/platform.test.ts`.
