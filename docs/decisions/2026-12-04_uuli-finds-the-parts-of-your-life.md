# Uuli finds the parts of your life

Decision (2026-12-04, @joshxpierce): Uuli finds the parts of a person's life, their buckets, on its own, from facts the Mac already records. It knows no bucket names in advance. The user's own AI names them during each run, choosing only from what Uuli found. Each bucket says what it holds and what it uses: its calendar, its account, its address and its money. The person keeps, renames or drops each one and can say what it uses; those choices outlive every new suggestion. A chat hears the buckets, so a request goes on the right calendar, from the right account, with the right address and the right money, without the person having to say which. Location may be mentioned.

Why: "Put a meeting about the launch on my calendar" should land on the work calendar, because the launch is work. A person who travels should see prices in the local money while they are away. Uuli kind of knew the person before; this is what makes it a partner. @joshxpierce: "you cannot name any of the specific buckets that I should have"; it has to work for everyday users without them thinking about it.

## Where the buckets come from

Each signal is a fact the Mac records. Nothing is guessed at this stage (`apps/core/src/lib/server/life/candidates.ts`):

- **Code.** The owner of each repo where it is hosted, read from the repo's own `.git/config` (the git scanner's `owner` and `host` facts). An owner counts only when the person committed to one of its repos lately or keeps two or more of them, so a stranger's repo cloned once says nothing. A folder holding two or more repos also counts. A single repo in its own folder counts as a project.
- **Slack workspaces.** These were already scanned.
- **Browser profiles.** The name the person gave a profile, and the account it is signed in to, from the browser's own Local State (the browser scanner's `browser-profile` items). A free-mail account belongs to Home.
- **Calendars.** The account each calendar is in, from Calendar's own database (`account` on each event and calendar item). Home or Family calendars and iCloud belong to Home. Calendars every Mac has, such as Birthdays and Holidays, are left out.
- **Their own addresses.** These come from their own card in Contacts: the card whose first and last name match the Mac account's full name. It is read only with Messages on, since that is when Uuli reads Contacts at all (the system scanner's `place` items). Home goes with Home. Work waits for the AI to place it. Any other label ("PO Box", "Studio") names its own part of life.
- **Family.** The people they described on the People page as partner, child, parent, sibling or family belong to Home.
- **Sites, chats and topics with the same name.** These count only for a name already found by one of the signals above.

## Borrowed from NVIDIA's auto-ontology (Apache-2.0, ideas only, no code)

- **Facts before guesses** (`conversations/semantic/derive.py`). Ownership, membership and accounts are read, never inferred.
- **Duplicate names merge** (`consolidate.py`). "New-Harbor", "New Harbor", newharbor.example and someone@newharbor.example come to one key (`life/keys.ts`). A key of four letters or more that starts a longer one joins it. The person's own name ("robinvale" for Robin Vale) is their own brand.
- **Two independent signals confirm a link** (`semantic/semantic_fk.py`). A candidate with two kinds of signal is confirmed. A candidate with one is offered only as part of another, or when it clearly holds a big part of their life.
- **A closed vocabulary** (`conversations/semantic/subjects.py`). The AI picks among the candidates and places given and never invents one. `checkSaid` drops anything else, keeps each candidate in one bucket, and keeps a money code only when it is three letters.
- **People's edits survive a rebuild.** Choices live apart in `life-bucket-choices`, keyed by the bucket's id, which is its strongest candidate's key. A new suggestion never touches them.

## Naming them

Each run starts a suggestion once memory holds the run's items, while the reveal is written. Nothing waits on it (`pipeline.ts`, `startSuggesting`). Its call has purpose `buckets` and no tools; it is recorded in the ledger first. What it sends:

- the candidates, their signals and up to 12 things each holds;
- their addresses as label and city only, never the street;
- where they are now.

Every line passes the call's gate. People are named the way the People page allows. With no AI, or when the AI fails, Uuli suggests the confirmed candidates itself (`localSuggestion`).

## Reorganising, and where each bucket came from (2026-12-05, @joshxpierce)

@joshxpierce, with the names here invented: "Bramble really should be its own bucket, Fernway should move into the Juniper bucket so anything related to Fernway gets tied back to Juniper", and "retain where it came from so it can be attributed properly".

A bucket is made of sources: the candidates Uuli found, each with the facts it rests on (`LifeBucket.sources`). Each thing a bucket holds says which source it came from (`Member.from`). The person can:

- **Move** one source, or a whole bucket's sources, into another bucket (`merge`, `move`). Fernway's repo, topics and things then belong to Juniper.
- **Split** a source out as a bucket of its own (`alone`).
- **Nest** a bucket inside another (`nest`; `Choice.under`). Juniper inside New Harbor uses New Harbor's calendar, account, address and money wherever it has none of its own (`inherited`).
- **Undo** any move (`unplace`, or `nest` back).

How these choices hold:

- Moves are kept by source in `life-placements` and laid over every new suggestion in the order they were made (`arrange` in `life/store.ts`). The AI is also told them, so it agrees.
- A rename changes only the name. The id is a source's key, so the sources and all they hold stay with the bucket.
- The names it had (the AI's suggestion, and every name before a rename) stay as `aka`. A chat that names an old name still finds it (`bucketNamed`), and its line says "Also called ...".

## Your buckets are yours to edit (2026-12-05, @joshxpierce: "I feel like I'm kind of locked into whatever Uuli decides")

The person can:

- **Make a bucket of their own** ("Friends"), with a name, a kind and a line about it. It is kept in `life-made-buckets`, with an id that starts with `mine:`, so it is never confused with a source.
- **Edit any bucket's** name, kind and line about it, on a suggested bucket too (`Choice.kind`, `Choice.about`).
- **Put things in a bucket by hand,** or take them out: people, chats, projects, topics, things and calendars, picked from what Uuli knows (`GET /api/buckets/options?q=`, `life/options.ts`). These edits are kept per bucket in `life-member-edits`.
  - Something put in a bucket by hand leaves the buckets Uuli had put it in.
  - Something taken out stays out.
  - What they add comes first, marked `by: 'you'`, so a chat sees it first. People they put in by hand are named as they picked them.
- **Delete a bucket they made.** A suggested one is marked "Not a bucket" instead.

@joshxpierce's example works end to end. A Friends bucket holding three friends, with the Friends calendar, reaches a chat as "Friends (community, they confirmed it): ... Holds: Sam, Lea, Ivo. Uses calendar: Friends". So "dinner with Sam on Friday" goes on that calendar.

## Topics get names again, and names stay whole (2026-12-05)

Home asked questions like "Is harbor, github, figma a big focus right now?" and "Is news, weather, recipes something you want more time for?". There were three causes, each now fixed:

1. **Topics had no names.** Since the fast reveal (2026-12-02), no call named them, so a topic's label stayed its top keywords. The buckets call now names them as well (`topics` in its schema, `nameTopics` in `topic-names.ts`). Its label is "Naming your topics and the parts of your life".
2. **Mixed topics were asked about.** When a topic's keywords and examples share no thread, the AI gives it no name. What matters never asks about a topic still called by its keywords (`isNamed` in `cares/infer.ts`), so those questions go at the next read.
3. **Names were split.** "New Harbor" became "harbor", since "new" is a stop word. The topic stage now gets every known name of two or more words (`life/names.ts` `knownNames`: workspaces, calendars, browser profiles, repo owners, things, buckets and their earlier names), and `@uuli/topics` keeps each one whole as a keyword (`namePatterns`, the `names` option), however it is written.

## Memory shows only names (2026-12-05, @joshxpierce: "it can't land like this for customers")

Memory showed keyword lists as topics ("news, weather, recipes"), everyday words as things ("lol", "back", "time"), and chores as names ("Merging the feature branches into main").

- **Topics get shelf-label names.** A topic's name is two to four words, the way a person would label part of their life. Housekeeping, chatter, and topics with no one thread get no name. Such a topic is marked `unnamed` and goes back to its keywords, even if an earlier run named it. Memory and the questions never show it. Recall still reads it.
- **A thing is a name.** An everyday word is never a thing. That means one the Mac's dictionary lists in lower case, with its endings, or one on a short modern list (`processors/plain-words.ts` `plainWord`). Neither is a file name run together (`fileWord`). A domain glued to a known name ("googlecom") joins that name (`gluedName`).
- **A thing shows its best spelling.** It is written as people write it, from the spellings it was seen with: "New Harbor", "Silver Lake", "zoom.us" (`thingName`).
- **The map's feed filters too.** `GET /api/graph` passes only what `presentable` allows (`lib/server/presentable.ts`), so data from before these rules is clean at once.
- **The screen** is organised by the parts of your life. See `apps/core/CLAUDE.md`.

## Where you are

`life/place.ts` works this out on the Mac:

- **Now.** The Mac's own time zone, its country from the system's zone table, and that country's money.
- **Home.** Each run and each sweep note the day's zone. Home is the zone seen on most days.
- **Away.** Away means another country, not the next zone over. Away from home, a chat is told to use the local money and time for a price, a payment or a meeting there.

## Where it shows

- **Your buckets** (`/buckets`, in the sidebar):
  - each bucket with what it holds and what it uses;
  - Keep, Rename and Not a bucket;
  - each use editable in place;
  - Suggest again.
  - API: `/api/buckets`.
- **The reveal's summary.** A "Your buckets" card shows "naming…" until this run's suggestion is ready, then one row per bucket.
- **A chat:**
  - Recall adds a "Their buckets" section for every exit but the MCP server: where they are, then one line per bucket. A bucket's address is a line of its own, so a rule that keeps addresses out holds back only the address.
  - `TOOLS_RULE` tells the AI to use the bucket the request belongs to. When the bucket's calendar or account is not known, the AI picks the one whose name or address matches and says which; when two fit, it asks once.
  - When the person settles one, the AI writes a `Bucket:` line (`life/picks.ts`, `BUCKET_RULE`). Uuli keeps it as their choice and takes the line off the answer.
- **Location in chats.** `askSystem` no longer forbids mentioning location. Where they are now and their own addresses may be said when they help.

## Hard rules this touches

- **Rule 2** (contents read only with a yes). The person's own addresses come from their own card in Contacts. That is content, not metadata. It is read only with Messages on, the switch under which Uuli already reads Contacts, but it has no switch of its own. Browser profile names and accounts, calendar accounts and repo owners are metadata.
- **Rule 1** (what may leave). The buckets call sends candidate names, things they hold, address labels with cities and the time zone to the person's AI during a run, beside the reveal's own summary. A chat sends each bucket's line, with its full address, as part of the context its question needs. Both are guarded and recorded in the ledger. Neither is in rule 1's list by name.
- **The built-in "where you live" rule is still the person's to keep on.** With it on, every address stays out, as before.

Code: `apps/core/src/lib/server/life/`, `routes/api/buckets`, `routes/(app)/buckets`, `lib/reveal/buckets.ts`, `recall/index.ts`, `ask.ts`, `agent-tools.ts`, `pipeline.ts`, `watch/sweep.ts`; in `@uuli/funnel`, `scanners/git.ts` (`remoteOwner`), `scanners/browser.ts` (`profileNames`), `calendar/read.ts`, `scanners/system.ts` and `messages/read.ts` (`readOwnAddresses`). Tests: `apps/core/test/life-buckets.test.ts`, `packages/funnel/test/life-signals.test.ts`.
