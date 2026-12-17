# packages/contract

The types every part of Uuli builds against (`src/index.ts`): `RawItem` (what a scanner found), `AccessChoice` and `DetectedAgent` (the access screen), `Guardrail` and `GuardDecision`, `BUCKETS`, `Observation`, `ScriptBeat` and `Reveal` (the wow moment), `MemoryNode` and `MemoryEdge`, and `RunEvent` (what the run streams).

Change a type here first, then every consumer, in one change. The package holds types and only two kinds of run-time code: the constant lists (`SOURCE_KINDS`, `BUCKETS`, `DEEP_SWITCHES`, `REPO_FACTS`, `MONTHS`, `WEEKDAYS`, and the truth layer's `SLOTS`, `SLOT_SUBJECTS`, `FORCES`, `BOUNDS`, `CLAIM_STATUSES`, `LINK_KINDS`) and `src/day.ts`, the user's local day, which stores nothing and reads only the time and this computer's zone.

## The core types (`src/core.ts`)

The shapes a source or a processor, Uuli's own or a plugin's, builds against:

- `UuliEvent`: one thing that happened, with a stable `EventId` (`<source id>:<native id>`), the handles it names and a JSON body.
- `Switch`: a yes the user gives in Settings; one that reads contents is off until turned on.
- `Source` and `SourceContext`: reads events since a cursor the core keeps, and writes nothing. `SourceContext.switches` holds the user's yeses by switch id; `SourceContext.cursor(next)` tells the core where to start next time (passed back as `since`). `ReadContext` adds `missed`.
- `Thing`: someone or something the events name.
  - `keys`: normalised linking keys (`email:<lowercased>`, or `phone:<last ten digits>` only for a handle shaped like a phone number, at least seven digits), kept apart from raw `handles`. A person known by a name inside a group keeps the id that name alone once gave them, so a "Same person" yes naming it still finds them (and finds nothing when several had it).
  - `named`: where a person's name came from, `contacts` or `message`, so a Contacts name is never replaced by a message's.
- `LineStatus`: how a screen says where one of Uuli's lines stands (`heard`, `confirmed`, `corrected`, `ended`). What Uuli holds is claims (`truth.ts`); the old `Belief` type is gone.
- `MemoryWriter`: the only way a processor changes memory. `thingById`, `thingsByKey`, `thingByHandle` (also matches a linking key), and `dropThing` (deletes a thing the calling processor wrote, with its edges; leaves another processor's alone).
- `Processor`: reads the event kinds it listens to; bumping its `version` replays the log through it.
- `Recall`, `RecallQuery`, `RecallResult`, `RecalledEvidence` and `Withheld`: asking memory with a purpose and a budget, and what comes back.
- `GuardInput`: the text and handles the guard reads when there is no scanned item.
- `EgressEntry`: one ledger row, what left the Mac (how much, never the words; `to` is `claude`, `codex`, `elevenlabs` or `mcp`). `EgressStart` is what is known before it leaves. `toolsUsed` lists `ToolUse`s (server, name, `n` calls, `done` finished): empty when the AI could use no tools, null when Uuli could not tell. It is known only after a request ends, so `EgressStart` leaves it out.
- `Ability`, `AbilityContext`, `ListItem` and `Note`: something Uuli does on its own on a clock (`runs.everyMinutes`). It may read only `now` and the open list, with no way to write, and returns notes (`about` names the item; `at` is when `/api/notes` stops giving it). No screen shows notes today.
- `ListItem` fields: `due` is a `Due` or null; `catchup` (found in the one-time read of what came before Uuli, so a nudge leaves it alone); `quietUntil` (when a "bring it up tomorrow" item may be nudged again); `titleBy` (`you`, `them` or `ai`; absent means unknown; the slipping nudge leaves a promise in someone else's words alone).

## Other types

- `AccessChoice.liveReads`: "Let Uuli open files when you ask". A new setup writes true; absent, an older setup is asked once in a chat; false, a chat gets no read tools.
- `AccessChoice.liveWrites`: "Let Uuli change files when you ask". Needs `liveReads`. A new setup writes true; absent, an older setup is asked once in a chat; false, a chat gets no write tools. `AccessChoice.writeFolders` (`WriteFolder`: `path`, `kind` `code` or `everyday`): the folders the user added for writing. A work session's folder is not kept here. Until `AccessChoice.writeDefaults` is true, Documents, Desktop and Downloads are added to the list when it is read; the first change to the list saves it whole with `writeDefaults` (`docs/decisions/2026-12-07_uuli-writes-on-the-mac.md`).
- `AccessChoice.agentOwnSetup`: whether Uuli's calls load the AI app's own setup (instructions, hooks, plugins). Absent or true they do; false leaves it out of calls without tools where the CLI can.
- `AgentChoice.model`: the model every call to that AI asks for unless a call names its own; absent, the CLI's default. Only the memory eval pins one (`EVAL_ACCESS` in `apps/core/src/lib/server/evals/judge.ts`). The ledger records the model asked for.
- `DeepChoice.aiTurns`: every message the user typed to their AI, read only with `aiPrompts` on. `DEEP_SWITCHES` lists every deep switch, and a type check fails when `DeepChoice` gains one the list lacks.
- `Topic.members`: ids of the items clustered into a topic, used on this Mac during the scan, never stored or sent. `Topic.exampleLast`: the time of the newest input behind each example (optional).
- `REPO_FACTS`: a repo's fact keys in reading order; `RepoFacts` is built from it, so the git scanner cannot write an unnamed key and the Memory map lists facts in that order.
- `Guardrail.also`: the words the user ticked to match alongside a rule's phrase.
- `Guardrail.groups`, `ai` and `screens`: a rule's three answers (`RuleAnswers` in `durable.ts`). `audience` is the old list, read from them.
- `MemoryNode.corrected`: the user corrected what an observation or topic said, so `label` is their words (Memory's "Not right?").
- `MissedWhy` (`timeout`, `cap`, `unreadable`, `denied`) and `Missed`: a part a reader could not read. A row dated after the read is outside its window, not missed. A part may hold a path or name, so it is shown on this Mac and never put in a prompt. A scanner names one through its context's `missed` (its `ScanProgress` then ends `partial`); a source through `ReadContext.missed`. Only a complete read may end what Uuli holds: a partial one writes no `gone` and moves no cursor past what it did not read.
- `Reveal.fellBack`: an AI was chosen and its call failed, so Uuli wrote a plainer reveal itself.

## The truth layer (`src/truth.ts`)

The shapes of what Uuli holds true (`docs/decisions/2026-12-07_one-truth-layer.md`; the store is `packages/memory`, the reader and writer `apps/core/src/lib/server/truth/`).

- `Claim`: one atomic statement about one `SubjectId`, with a random `ClaimId` (`c:<uuid>`), never made from its words. `slot` is null for prose. `handle` is the writer's own stable name for what it formed (`finding:<uuid>`, `topic:<id>`, `you:` or `chat:` for the user's words), so the same finding next run reaches the same claim; `keys` are the writer's own keys (a topic's keywords, a finding's bucket).
- `SLOTS` is the closed list: `event.start`, `event.place`, `event.on`, `event.attending`, `item.status`, `item.due`, `item.owner`, `item.summary`, `person.relation`, `person.name`, `routine.when`, `activity.state`. `SlotValues` types each one's value; `SLOT_SUBJECTS` says which subject kinds carry it.
- `SubjectId`: `self`, a thing (`e:`), a list item (`item:`), one calendar occurrence (`event:`), a repeating event (`series:`), `routine:`, `activity:`, `topic:`.
- `ClaimRef`: what a press on a card or a cite names: `claim:`, `item:`, `event:`, `series:`, one part of built text (`part:<key>#<n>`), or a clash (`clash:<a>+<b>`).
- `force` (`FORCES`: settles, states, tentative, asks), `bound` (`BOUNDS`: exact from a press, sure from a check, unsure, which asks) and `status` (`CLAIM_STATUSES`: standing, superseded, contested, ended, retired, undone).
- `ClaimLink` (`LINK_KINDS`), `Rendering` with `RenderingPart.rests_on`, and `TruthChange` with its `TruthUndo` (ids and statuses only).

## The durable fixes' shapes (`src/durable.ts`)

Written in Phase 0 of the durable plan (2026-12-08), so each later fix builds against one shape. Later work may add to them, never change or remove what is here. Types and constant lists only; nothing uses them at run time yet.

- **The consent gate.** `ConsentGate = (input: ConsentInput) => ConsentVerdict`, one gate for every change any caller asks.
  - `ConsentInput`: `caller` (`CHANGE_CALLERS`: chat, add box, watcher, button, MCP, question), `kind` (`CHANGE_KINDS`: list, rule, calendar, file, note, relation, lesson), `tool`, `typed` (the user's own words this turn, quotes taken out), `undoable`, `loosens` (a privacy rule made looser), `othersRead` (a tool read another person's words this turn), `forbidden` (a `HardRefusal`: outside the folders, a permanent delete, a send), `switchOff`, plus `because` and `said`.
  - `ConsentVerdict`: `act` (`CONSENT_ACTS`: act, offer or refuse), `reason` (`CONSENT_REASONS`) and `because`.
  - `BecauseSaid`: `because`, the user's words the change rests on, word for word; `said` (`SAID_WHERE`): `to_uuli`, or `in_a_draft` when the words are part of a draft to someone. Every change tool in `apps/core/src/lib/server/live/server.ts` takes both, unused until the gate reads them. `WORDS_FROM` (typed, quoted, fenced, none) names where words came from.
- **A rule's three answers.** `RuleAnswers`: `what`, `people` (`RulePeople`: `keptFrom` by name, `groups` from `READER_GROUPS`, `mayKnow`), `ai` (`RULE_AI`: may read, may not read), `screens` (`RULE_SCREENS`: shown, covered), and `standIn`, the neutral words written in its place, only words the user gave. `RULE_DEFAULTS`: the AI may read and screens are shown, unless the user says otherwise. `RuleEffect` is one plain line per answer, the same everywhere. `RuleArgs` is what a rule tool takes.
- **One item state and one change.** `ItemState`: `holder` (`Holder`: `you` or a person's name), `answer` (`ITEM_ANSWERS`: none, asked, maybe, yes, no, offered), `status` (`ITEM_STATUSES`: open, done, dropped), `due` (a `Due` or null) and `title`. `ItemChange` is `{ item, after, because }`: an id or `new`, only the fields that change, and the user's words. `ITEM_SECTIONS` are the sections every screen sorts by from the state alone.
- **The note tool.** `NoteArgs`: `text` (the fact in the user's terms), `because` (their words, digits and currency included), `fixes` (the background line it corrects, or null) and `sure`.
- **The relation slot.** `RelationSlotValue` is the `person.relation` value with `from` (`RELATION_TRUST`: told, People page, reveal; a lower one never overrides a higher) and the user's `words`. `PersonRole` is what every reader gives for one person: `is`, `unsure` when told and the People page disagree, and `from`.

## Round 2's additions (`src/durable.ts`)

Written in Phase 0 of the round 2 plan (2026-12-08). Additions only; nothing above changed. No app code reads them yet, unless named.

- `NoteArgs.holds` (`Holds`: `from` and `until`, local days): when a telling holds. The line it replaces ends the day before `from`; `until` ends a one-off.
- `NoteArgs.relation` (`NoteRelation`: `who`, `is`, `group`): who someone is, with the group they are in.
- `RELATION_GROUPS` (family, work, clients, friends, none) and `RelationGroup`: the group a person's relation slot keeps. `RelationSlotValue.group` and `PersonRole.group` carry it. `validSlotValue` already accepts it on `person.relation` (`apps/core/src/lib/server/truth/slots.ts`).
- `Reader`: who a draft is for, by id: `id` (a person's thing id, or null), `named` (as the card says it) and `group` (null when not known, treated as kept).
- `RuleAnswers.maySay` and `Guardrail.maySay`: details of a kept thing the user said may still be said ("Sat 20 Feb"). `RuleArgs` does not take it yet: adding it there needs `gate/rule-answers.ts` to pass it on.

## The user's day (`src/day.ts`)

The one home of the user's local day, so the server, the screens and the list's order all ask the same `dueEnd`. No item stores its own end.

- A `Day` is a date written YYYY-MM-DD, never an instant. A `Due` is `{ day }` (all day) or `{ at }` (an instant).
- Every date a person reads is the calendar's: `dueBucket` and `dueWords` count calendar days, and a day's due ends at its midnight (`dueEnd`). The user day, `DAY_START_HOUR` (4 AM) to 4 AM, only groups things, such as Your day's notes and "Up late": `userDayStart`, `sameUserDay`, `userDayBounds`. `dayBounds` is the calendar day. `atHour` is an hour on a day's wall clock.
- `readDue` reads a due written for a machine (an ISO day or time). Nothing here reads a day from words: a day is an ISO value the AI or the picker gave (`docs/decisions/2026-12-09_the-list-reads-no-words-without-your-ai.md`). `floatingDay` reads the Greenwich date an all-day calendar start is stored as.
- The one date style, built by hand, never from the locale: `dateWords`, `dueWords`, `monthWords`, `clock`, `messageTime`, `shortDayWords`, `longDayWords`, `longDateWords` (a prompt opens with it via `todayLine`), with `WEEKDAYS`, `MONTHS` and `WAS_DUE`.
- Tests: `npm test -w @uuli/contract`, each row in UTC, UTC+14, UTC-11, New York and Santiago. The same file guards that no product file works out its own day or formats a date outside `day.ts` (including `toLocaleString` with a locale and options); its allow list gives each exception's reason. It reads every `apps/*/src` and `packages/*/src` file, so `turbo.json` lists them as inputs of `@uuli/contract#test`, or turbo would replay a stale pass.

## Rules for anything built on them

Ids, sources and kinds are open strings, so a plugin names its own (`acme.reading-list`). An event body is JSON only. A plugin never gets a database handle, only `MemoryWriter`. A source says what it reads in plain words and names the switch that gates it. `examples/reading-list.ts` is a fictional source and processor inside the type check (`npx tsc -p packages/contract/tsconfig.json`), so it fails to compile when the shapes stop composing; nothing runs it.
