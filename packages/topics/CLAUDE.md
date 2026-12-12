# @uuli/topics

Finds topics in what the Mac holds: page titles, searches, document text and prompts. Each body is embedded on the Mac with the embedding model in use (`@uuli/models`), clustered by meaning, and described by keywords, examples and counts. Nothing here touches the network, stores a body or sends one anywhere.

## Public API (`src/index.ts`)

- `findTopics(inputs, opts?)`: returns `Topic[]` (contract), largest first, then heaviest. `TopicInput` is `{ id, source, kind, label, body, at?, weight?, visits? }`. `visits` is a page's facts: its `m<YYYY-MM>` and `h<HH>` counts give the topic's months and hours every visit, so a page read in March and again in November counts in both; an input without them counts once, at `at`.
  - `opts.maxTopics` (60), `opts.minSize` (4): smaller topics are dropped.
  - `opts.embed`: replaces the model. Tests pass hand-made vectors, so they never load it.
  - `opts.onProgress(embedded, total)`: for a progress line while bodies are embedded.
  - `opts.now` (the call's time): the scan's clock. A topic's `last` and each example's date are the newest input on or before it; an input dated later (a calendar event ahead) still counts toward the topic's size, months and hours. The core's topic stage passes the run's clock.
  - `opts.names`: names of two or more words kept whole as keywords (see Method, step 6).
  - `opts.mergeSim`, `opts.noiseSim`, `opts.softSim`, `opts.overlap`: tuning, with the defaults below. The defaults are on bge-small's scale; with another model they are put on its scale with `offScale` (`@uuli/models/scale`).
- `Topic.exampleLast` maps each example label to the ISO time of the newest input with that label on or before `now`, absent when none had a time. The reveal dates each example by it, never by the topic's `last`.
- `Topic.members`: the ids of the items clustered into the topic, so the pipeline can tell which sites a topic is made of. Kept in memory during the scan only, never stored or sent.
- `tokenize`, `namePatterns`, `shownWord`, `STOP_WORDS`, `shorten`, `clusterVectors`, `seeded`: the pieces, exported for tests and other callers.

## Method

Nothing is random and nothing depends on the set's size or order: a body below `MERGE_SIM` from every member of a topic cannot change it, so changing unrelated bodies leaves every other topic as it was.

1. Bodies are trimmed to 512 characters; identical bodies are embedded once and carry their count. They are sorted first, so input order never changes the result. Each is embedded alone (`embed` in `@uuli/models`), so a body's vector never depends on the others.
2. Every pair of bodies at or above `MERGE_SIM` is found, exactly (`closePairs` in `src/cluster.ts`), on worker threads, every core but one. A bound from a small basis skips most pairs without their full dot product, and never skips a close one. `cluster.ts` is its own workers' entry, so the app's staging needs no second file. If the workers cannot start, the same search runs on this thread, with one `topics: pair search on one thread` line in the log.
   - Steps 2, 3 and 5 all run on one worker thread of their own (`clusterVectors`), never the caller's: the linkage alone held the server's thread for 9 seconds on 34,000 bodies (`docs/decisions/2026-12-08_the-server-never-holds-its-thread.md`). The vectors go over in shared memory and the clusters come back in typed arrays (similarities as Float64, so nothing rounds). If that worker cannot start, the same work runs on the calling thread and gives the same clusters, with one `topics: clustering on the server's thread` line in the log.
3. Average-linkage merging over those pairs: clusters join while the average similarity between their members is at least `MERGE_SIM` (0.66), best pair first. Two clusters with no close pair between them average below it, so comparing only clusters joined by a pair gives the same result as comparing them all.
4. A gentler merge for short everyday titles that split by phrasing: clusters join when their average similarity is at least `SOFT_SIM` (0.56) and their keywords overlap by at least `KEYWORD_OVERLAP` (0.2, Jaccard). Near but different themes share no keywords and stay apart.
5. Each body goes to its nearest centre; one below `NOISE_SIM` (0.72) joins no topic.
6. Keywords: TF-IDF of member words against the whole set; stop words, web boilerplate, numbers, URL pieces, file extensions and hash-like strings are dropped; a keyword needs at least two members. Examples: up to five member labels, cut to 80 characters. Labels that name one body in the whole set (a page title, a document name) come first, nearest the centre first; labels several bodies share (an AI session's name) fill only the slots left. A message never gives an example: its label only names its app ("Messages message"), and the topic's kinds already say messages, so a topic of messages alone has none. The id hashes the sorted top five keywords. A name of two or more words given in `names` (the person's companies, workspaces and projects) stays one keyword, however it is written ("New-Leaf", "newleaf.studio"), so "New Leaf" is never "leaf" (`namePatterns`, `test/names.test.ts`).

## Speed

Embedding (one title per model call) is most of the time; onnxruntime already uses every core, so parallel calls do not help. Measure with `node packages/topics/scripts/bench.ts`.

## Run

From the repo root:

1. Tests: `npm test -w @uuli/topics` (hand-made vectors, no model).
2. Types: `npx tsc -p packages/topics/tsconfig.json`
3. Bench with the real model: `node packages/topics/scripts/bench.ts [count ...] [everyday]`
4. Smoke on this Mac, counts and timings only: `node packages/topics/scripts/smoke-browser.ts` (the browser scanner, then topics; never prints a title, search, keyword or example).
