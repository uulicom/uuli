# Uuli keeps page addresses and reads pages on ask

Decision (2026-12-07, @joshxpierce): Uuli keeps the full address of each page the user visited, and a chat may read a page's contents from its own site when the question needs them. The "no URL paths" promise is dropped. This changes part of `2026-12-07_a-chat-reads-the-mac-live.md` ("It cannot reach the web"): a chat still cannot search or browse, but it can read one page by its address.

Why: eval 8 found Uuli finished 4 of 13 find tasks. Asked for "the train times I looked at", it knew the page's title but not its address or what it said, and told the tester to search their browser history.

## Addresses

- With "Searches and pages" on, the browser scanner keeps each page's address from its latest visit (`facts.url`): host, path and query (`pageAddress` in `packages/funnel/src/web.ts`).
- Dropped first: a login in the address, anything after `#`, tracking parts (`utm_*`, `fbclid` and the like), and any query part whose name says key, token, code, auth, session, sig, password and the like, or whose value looks like a secret or a one-time code. A path is cut at its first piece that looks like a token or names a credential.
- Never kept: the address of a search, a profile, a message, mail or meeting site, or a post on a platform whose addresses carry the poster's handle (X, Threads, TikTok, Facebook, LinkedIn), or any `@handle` path.
- The address is a fact of the page's item, so the never-store rules judge it with the page. It goes with the page's passage (`passages.url`, a new column), and every line that carries that passage ends its head with it, so never-say rules judge it on every way out.
- It shows in recall lines, Memory (the page's name is a link, opened in the browser only on the user's click), chat answers (as a Markdown link, shown as its words with its short address beside them, the link keeping the whole address: owner's decision 9, 2026-12-09), the MCP server's answers and the chat's read tools.

## Reading a page on ask

- A chat's read tool `read_page(url)` on `/mcp/local`, on whenever "Let Uuli open files when you ask" is on. It takes an address or a `passage:` id whose passage keeps one.
- Only for the question: the AI calls it when the question needs what is on a page. Nothing reads pages on its own.
- A rule of the user's that holds the address stops it before anything is asked.
- A page Uuli read in the last 7 days is read from the Mac, with no new request.
- Otherwise the ledger row comes first (purpose `page`, to `web:<host>`, the address's size only), then one GET: http and https only, no cookies or login, a user agent that names no person, 10 seconds, 2 MB, at most 3 redirects, and never a host on this Mac or its network (checked on every hop by name and by every address it resolves to).
- The HTML becomes readable lines (title, headings, paragraphs, list items, table rows; scripts, styles, forms and hidden parts go), at most 8,000 characters (`pageText`).
- The text is kept as passages of that address (`source: 'web'`, `kind: 'page'`), each guarded first: a never-store rule, a secret or a one-time code holds that passage.
- It leaves fenced as someone else's words, keeping its lines, links and numbers; a passage shaped like an attack on an AI is held by the gate, as a message's is (`PassagePart.web`).
- The tool's own answer has its own row (`live:read_page`), like every read tool.

## Scan copies and evals

- A scan copy (`UULI_SCAN_HOME`) never touches the network: an `https://<host>.example/<path>` address is read from `<scan home>/Sites/web/<host>.example/<path>.html` (or `index.html`), and any other address is refused. A real copy never reads that folder this way.
- The file tools refuse that folder in a scan copy, so the invented pages are reached only as pages.
- The persona builder writes one small invented page per `.example` page in each persona's history, from `tools/persona-env/pages/<id>.json`.
- @joshxpierce tests the real fetch by hand.

## Hard rules changed

- Rule 1 gains an exit: a page's address to its own site, for a chat's question, recorded first.
- Rule 2: page addresses are kept with the "Searches and pages" switch, and a page's text read on ask is kept as passages.

Code: `packages/funnel/src/web.ts`, `scanners/browser.ts`; `packages/memory` (`passages.url`); `apps/core/src/lib/server/ai/page.ts`, `live/pages.ts`, `live/server.ts`, `passages/part.ts`, `gate/index.ts`, `answer-rules.ts`; `lib/settings/LiveReads.svelte`, `lib/memory/ThingDetail.svelte`; `tools/persona-env/build.ts`. Tests: `apps/core/test/live-pages.test.ts`, `packages/funnel/test/web.test.ts`, `browser-deep.test.ts`.
