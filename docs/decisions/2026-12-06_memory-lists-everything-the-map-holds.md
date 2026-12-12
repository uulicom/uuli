# Memory lists everything the map holds

Decision (2026-12-06, blind run 2): Memory's page lists everything the map draws, not only names. Beside the parts of your life, the areas and the topics, it shows what Uuli worked out about you and what it has seen on the Mac (people, events, sites and files), by where it saw them.

- **Why.** With no topics or buckets yet, the page said "Uuli has not learned anything yet" beside a map of 80 things, and Find a name found no person or message. Testers then tried the map's hidden screen reader list, which the map covers, so nothing could be clicked.
- **One entry for a repeat.** A thing seen again and again under one name from one source (a weekly standup) is one entry with its count, in the area most of its copies are in. Its detail says how many times and from when to when.
- **Search.** Find a name filters every section. When nothing matches, it shows what is closest in meaning, from the same memory on the Mac.
- **The hidden list goes on this page.** The page lists every name itself, so the map's own list for a screen reader is off here, and the names are not there twice.

Code: `routes/(app)/memory/+page.svelte`, `lib/memory/known.ts` (`seenOn`, `concluded`), `lib/memory-map/repeats.ts` (`oneEach`).
