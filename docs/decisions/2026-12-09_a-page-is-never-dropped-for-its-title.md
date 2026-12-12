# A page is never dropped for its title

Decision (2026-12-09, @joshxpierce, round 2 part two, Shape Q; amended the same day in round 2 part three, 5D): a page the user visited is kept, with its address and its whole title, whatever the title says. No code reads a title for what it means: not for the site's own name, not for "says nothing", not for a sign-in or error page. A history row Uuli never gives (a profile, a message, mail or meeting site, a title holding a key or a sign-in code) is counted when a search matches it, never silently left out.

Why: a short title made of the site's name and a few words was read as the site's own name, so the page was skipped. A chat's history search then said nothing matched, though the page was there. Each fix to that reader was another guess; the host is already a field of its own, so the title is kept as it is (`2026-12-09_a-scanner-keeps-what-it-reads-as-it-is.md`).

## What holds

1. **A page is kept with its whole title,** at the site's root or on a path of its own, its address by the page-address rules (`2026-12-07_uuli-keeps-page-addresses-and-reads-pages-on-ask.md`). The never-kept kinds there (search addresses, profiles, sign-in parts) are unchanged. A social post keeps only its words, by the platform's own title format. A title with a key or a sign-in code in it is held, by the same detectors every exit runs, before anything is stored.
2. **A held row is counted.** `search_history` says how many matched rows were held, by kind, and never says nothing matched when something did. It names none of them.

3. **A link shows where it goes** (owner's decision 9): a page link in an answer shows its words with its short address beside them (site and path, no query), and the link keeps the whole address. Amended in place: the "Markdown link" line of the page-address decision.

Code: `packages/funnel/src/scanners/browser.ts` (`readPage`, `historyRow`), `apps/core/src/lib/server/live/history.ts`, `apps/core/src/lib/ui/markdown.ts` (`pageLink`). Tests: `packages/funnel/test/browser-titles.property.test.ts`, `apps/core/test/live-history.test.ts`, `apps/core/test/markdown.test.ts`.
