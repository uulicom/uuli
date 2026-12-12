Decision (2026-12-08, @joshxpierce, after the reveal review): the fast reveal's evidence carries counts and spread, so a habit of months outweighs one busy night.

- The browser scanner gives each page and search with visit times its `weeks` (local weeks with a visit) and `first` (first day), and a search its times per month.
- Each page or search line in the packs says "seen in N weeks, first to last" when N is more than 1 (a search chain's step says "seen in N weeks" only, to keep it short).
- Month by month counts visits in each month, not the month of the last visit, and each sample says its times that month.
- A "steady" pack holds the 15 pages and searches seen across the most weeks, up to 10 words that last (in two or more pages and searches over at least two weeks), and up to 5 first seen this month, so the steady never crowd out what is new.
- Build the packs after this run has found its topics. Include up to 24 that clear the pattern bar, giving each kind of evidence a turn. Each topic’s share uses the weight of all topics. Each conversation gets up to three quotes and each project up to five commit subjects. Mail, calendar and document passages have room for four dated examples apiece when enabled. The writer identifies the subject of each observation so repeated subjects can be dropped across chapters.
- Sample commits, prompts, late-night examples and passages across active weeks before filling extra places. Use at most one message per conversation and local week across sections. Contact across weeks measures how often people speak. Each quoted event may support one observation. A conversation below the pattern bar goes with the moments. Rank projects and conversations by active weeks before counts of commits or messages. Each AI prompt carries a moment tag. The writer uses measured spread to judge how common something is.
- The prompt: a truth rests on moments from at least two different weeks; one sitting, one night or one search chain can only become a question.

Why: the packs kept only text and a last date, so a page read 34 times since June reached the AI as one November moment, while nine searches in one evening reached it as nine quoted steps. The packs grow by about 6,000 to 13,000 characters (2,000 to 3,000 tokens), most of it the topic lines and the steady pack.

Code: `packages/funnel/src/scanners/browser.ts` (`spreadFacts`), `apps/core/src/lib/server/reveal/packs.ts` (`momentOf`, `momentLines`, `steadyWords`), `reveal/write.ts`. Tests: `apps/core/test/reveal-evidence.test.ts`, `packages/funnel/test/browser-deep.test.ts`.
