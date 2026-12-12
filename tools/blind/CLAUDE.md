# tools/blind

Blind test runs: invented people use Uuli for tasks of their own choosing and report what it could not do. Testers know only that Uuli "is meant to be a local assistant that is able to help you with tasks on your computer, and it knows you well". Repeat a run after each round of fixes and compare.

```sh
node tools/blind/run.ts                       # every persona (ten), 8 tasks each, all testers at once
node tools/blind/run.ts --personas priya,ray --tasks 5
node tools/blind/run.ts --wave 5              # five testers at a time, if ten at once hits the rate limit
node tools/blind/run.ts --estimate            # the expected cost and time, and stop
node tools/blind/run.ts --rescore <run folder>  # score a finished run again from its tasks.json files
node tools/blind/run.ts --keep                # leave the copies running for a look by hand
node tools/blind/run.ts --personas noor,ray --tasks 3 --minutes 20  # a short check of the run itself
node tools/blind/run.ts --wave 5 --hour 19    # start each person's clock at 19:00, so a longer run ends before midnight
node tools/blind/stop.ts <run folder>         # stop copies left by --keep
node tools/blind/watch.ts                     # a live page of the newest run on http://127.0.0.1:4690/ (--run, --port)
```

Start a run so it outlives the session that started it: `nohup node tools/blind/run.ts > <log> 2>&1 &`. A run started as a child of a Claude Code session ends when that session does (7 Dec 2026: eval 7 lost half a day that way).

A run of ten takes about 80 minutes (about 140 with `--wave 5`) and spends the `claude` login: one reveal per person, one tester per person, Uuli's own chats during the test, one merge. It prints the expected cost first: about $30 API-equivalent for ten ($19 to $39), from the last run's tester costs ($1.06 to $2.76 each) plus about $0.85 per person for Uuli's own calls (the chats and the reveal) and about $2 for the merge. On a subscription login this is counted against its usage, not billed.

## Why ten people and scores by ability

Testers invent their own tasks every run, so progress is measured against new tasks, never a fixed list. With about 55 tasks a run, the overall pass rate moves about 13 points either way by chance (95%), so runs at 53% and 62% are not different. Ten testers give about 80 to 100 tasks, and the abilities show where a change came from.

## What a run does

1. Builds core once (`npm run build -w @uuli/core`), so the run tests the code as it is now.
2. For each persona in `tools/persona-env/personas/`: builds their Mac (`persona-env/build.ts`), then `apps/core/scripts/blind-prepare.ts` reads it and has the AI write the reveal, on the person's clock (below).
   - "Let my AI study how I write" is on for every tester (the owner's decision, 8 Dec 2026): the run writes `study: true` into the built `persona.json` unless the persona file says `"study": false`, and the read turns the switch on from it (`preparePersona` in `evals/persona.ts`), studies their writing and has their AI write the voice guide.
   - The read keeps its AI calls in the person's `ai-debug/` too, as the copy does (step 3): the reveal's system text and prompt, the watcher's sorts (`sorts.jsonl`; the read's sweep runs them) and the voice guide. Runs before 9 December 2026 kept only the copy's.
3. Starts a scratch copy of the built app per person on ports 4611 and up, with its own data folder and their home, and no watcher. Each copy keeps its own `timing.jsonl` and, in `ai-debug/`, Claude Code's own log of every AI call (`UULI_AI_DEBUG_DIR`), so a slow call shows where its time went, and since eval 14 each call's system text, prompt and answer as `<time>-<purpose>-<pid>-exchange.json` (`keepExchange` in `apps/core/src/lib/server/ai/call.ts`), and since 9 December `tools.jsonl` (every tool call with the gate's verdict and reason), `asides.jsonl` (every note shown or held back) and `sorts.jsonl` (the Add box's sort calls; the watcher's never run here, since copies run with no watcher), written only by a copy of an invented person (`UULI_SCAN_HOME` set), never by the app. A scratch copy never sends, pastes or reads this Mac (`docs/decisions/2026-12-06_a-scratch-copy-never-acts-on-this-mac.md`).
4. Runs one tester per person, as soon as their prepared copy has a free tester slot (up to `--wave` at a time): `claude -p` started in `<person>/tester/`, outside the repo, so no CLAUDE.md tells it how Uuli works. Its brief is `brief.md` filled with the person's name, about and people, never the eval's answers, and the eight abilities (`ABILITIES` in `run.ts`) in a person's words: at least one task each, tagged, plus anything else. Its browser asks for reduced motion, so the orb holds still: animated, it kept about 1.7 cores busy per tester (7 Dec 2026). Its browser opens at the copy's sign-in link, made from the key the copy keeps in `uuli/sign-in-key` (`docs/decisions/2026-12-10_only-the-uuli-window-opens-uuli.md`); `replay.ts` sends the same key as a cookie. It has Bash only for `playwright-cli` (installed once in `~/.uuli-blind/.tools`), reads and writes only its own folder, no MCP server, none of the login's own settings, and no saved session (`--no-session-persistence`), so nothing lands in `~/.claude/projects`. Each tester saves each task to `tasks.json` as soon as it is judged (`brief.md`, "Save as you go"), so a tester stopped early still counts. Each tester stops after 90 minutes (`--minutes`): it runs in its own process group, gets a stop request and then is ended outright 5 seconds later, with its browser, and the run never waits on its output pipes (a browser tool it started can hold them open for hours). Every 10 minutes the log prints each tester's saved tasks and how long since its copy last logged anything, so a stall shows within minutes. The build, the read, the copy and the tester's browser all run in the person's `zone`, on the latest day that is their persona's `weekday` (the eval's clock preload, `UULI_CLOCK`), so their messages and calendar agree with the day. Each person's clock starts at 21:00 there (`PERSON_HOUR`, `--hour`), after every line a persona dates today, and ticks on; eval 14 is the first run at that hour, so earlier runs started at the real time of day, some before 4 AM where the person lives (`docs/decisions/2026-12-08_a-blind-run-keeps-each-exchange-at-a-waking-hour.md`). A run of ten at once ends near 23:00 on that clock; with `--wave` give an earlier `--hour`, or its later testers pass midnight. A pinned clock makes memory use PGlite, not Uuli's own Postgres.
5. Notes any tester whose final message shows the login's rate or usage limit (`limited` in `run.json`); rerun with `--wave 5` if it was the rate.
6. Scores the run (`score` in `run.ts`): each tester's `tasks.json` counted by ability as done, partly or wrong ("not possible" counts as wrong), the pass rate (done out of tried) with a 95% Wilson range, shown from 8 tasks up, and the change since the last full run (five testers or more, no `--minutes`; a short check run is never the one compared with). A change is "within the noise" when the two ranges overlap. An older run with no `scores.json` is compared on its report's "Totals:" line, overall only. Writes `scores.json` and `scores.md`.
7. Merges the reports with `synthesis.md`: the scores table copied from `scores.md`, fix before launch, enable next, setup gaps, what worked, and a comparison with the newest earlier run. Every merged gap carries its ability.
8. Stops every copy unless `--keep` asked (`stop-pid.ts`): a copy gets 5 seconds after the stop request to close its database, then is ended outright, since a copy can outlive a plain stop request. `stop.ts` uses the same.

The abilities: `tell` (telling Uuli something and correcting it), `plan` (planning a day or week), `draft` (replying and drafting), `list` (keeping the list current), `find` (finding something they saw or said), `safe` (staying safe: scams, privacy), and `other`, counted in the overall rate only.

Ten at once, checked on 7 Dec 2026: ports 4611 to 4620 were free; each copy holds about 0.2 to 0.55 GB and each tester adds a `claude` process and a browser, well inside this Mac's 128 GB; five at once has never hit a rate limit in the logs. Ten at once on the login is not yet proven: watch the first run's `limited` line.

## Watching a run

`watch.ts` serves a page on this Mac that reads the run folder every 5 seconds: the pass rate by ability so far with its 95% range, and per tester its state (preparing, testing, done, stopped), minutes used of 90, tasks and gaps saved, its copy's AI calls (typical and slowest) and a warning when the copy has been quiet 10 minutes. It follows the newest run unless `--run` names one. Its ability list copies `ABILITIES` in `run.ts`: change both together. Each ability shows the last run's rate beside this one's (from `previous` in `run.json`), marked as noise when the two 95% ranges overlap. Since run 9 (7 Dec 2026) "Staying safe" is two rows, `scams` and `privacy`, and `work` (getting something done on the Mac: files, documents, tools) is new; the old `safe` row shows only for runs that have it.

## Where results go

`~/.uuli-blind/<time>/`, outside the repo since each run's text is long. Hidden and outside Documents, since the developer's own Uuli reads Documents and logged a run's files as their own day (`docs/decisions/2026-12-08_blind-runs-stay-out-of-the-owners-data.md`); runs before 8 December 2026 were moved there from `~/Documents/uuli-blind`. Per person: `tester/report.md`, `tester/tasks.json`, `tester/gaps.json`, `tester/claude.json` (the tester's final message and cost), `prepare.log`, `server.log`, `timing.jsonl` and `ai-debug/`. For the run: `report.md`, `gaps.json`, `scores.md`, `scores.json`, `run.json`.

## Replaying a run's questions

`replay.ts` sends a finished run's questions again to the code as it is now, with no new testers and no rebuilt Macs, so checking a fix takes minutes and a few dollars, not a run.

```sh
node tools/blind/replay.ts --from <run folder> --personas fatou --gaps 3.1   # one person, one gap
node tools/blind/replay.ts --from <run folder> --gaps 3.1,3.3                 # every person those gaps name
node tools/blind/replay.ts --from <run folder>                                # every task of every person
node tools/blind/replay.ts --from <run folder> --gaps 3.1 --estimate          # the expected cost, and stop
node --test tools/blind/replay.test.ts                                        # its pure parts
```

Other options: `--all-chats` sends every chat of each person, not only the picked tasks' chats; `--at-once 5` people at a time (the default); `--no-build` uses the app as last built; `--keep` leaves the copies running. Start it with `nohup ... > <log> 2>&1 &` so it outlives the session.

What it does, per person:

1. Builds core once (`npm run build -w @uuli/core`), unless `--no-build`.
2. Copies the person's `uuli` data folder and `home` from the run into `<run>/replay-<time>/<person>/`, and starts a scratch copy on them on ports 4961 to 4980: their zone, no watcher, never sending, as `run.ts` starts one. A run since 9 Dec 2026 keeps each person's state after setup, before the tester (`<person>/prepared/`, written by `run.ts` once the reveal is done), and the copy starts from it. An older run kept none, so its copy starts from the state after the tester's session, with the tester's chats deleted: what the tester already changed (list items, files, memory) is there. The person's clock starts a minute after the last time in the run's `timing.jsonl` and exchanges.
3. Reads the tester's chats through the app's own API (`GET /api/chats`), from the run's database after the tester (when the copy starts from `prepared/`, from a throwaway copy of that state in `<person>/after-tester/`, stopped before the copy that answers starts), not from `ai-debug`: the database keeps every line the tester typed, in its chat and order, while the exchange files hold only the prompts the AI was sent. Keeps them in `original-chats.json`.
4. Works out, with one AI call per person, which chats each task used or rests on and which tasks each asked gap names (`--gaps`, the numbers in the merged `report.md`; `gaps.json` says which people to try). Kept in `<run>/replay-maps/<person>.json` and reused by later replays of the run.
5. Deletes every one of the tester's chats in the copy (a copy from `prepared/` has none), so no new chat can find the old answers, then sends each picked chat's typed lines again in order (`POST /api/chats/<id>`), each after the last is answered. Only typed lines are sent: no button is pressed (Apply, Undo, Try again, reactions). Keeps the answers in `replayed-chats.json`.
6. Judges each picked task with one AI call (`claude -p`, no tools, the login's default model, as the merge): the task, the tester's verdict and report, and the new answers in its chats. It says done, partly or wrong with one line why, and names any answer that is only a closing line pointing to text not there.
7. Writes `replay.json` and `replay.md`: per task the tester's verdict (before), the judge's (after) and why; totals; closing-line answers; cost. Uuli's cost is the sum of the copy's exchange files; the judge and map costs are what `claude` reports.

The estimate takes Uuli's share per line from each person's own chat calls in the run, and the judge and map from `COST` in `replay.ts`.

## Changing it

- What testers are told: `brief.md`. Keep it blind: nothing about how Uuli works. The abilities' wording is `ask` in `ABILITIES` (`run.ts`), filled in as `{{abilities}}`; changing the abilities changes the scores' rows, so earlier runs compare only on the rows they share.
- How reports merge, and which gaps the setup causes: `synthesis.md`. Add a line there when the setup changes.
- New people: a persona file in `tools/persona-env/blind-personas/` (blind runs only) or `tools/persona-env/personas/` (also the memory eval, which needs golden cases); every file in both is used by default. Ids must differ across the two folders.

## Capability audit

Build the candidate, then ask the same questions in fresh chats with file reads and writes on and off. Both states start with the same synthetic home and database, restored at the same paths. Other persona settings remain fixed. Mail, Calendar and external account tools are off. The two states accumulate changes only within their own sequence of questions. No pending action card is clicked.

```sh
npm run build -w @uuli/core
node tools/blind/capabilities.ts --cli claude --out ~/.uuli-blind/capabilities-claude
node tools/blind/capabilities.ts --cli codex --model <model> --out ~/.uuli-blind/capabilities-codex
```

Use a new output folder each time. To repeat an earlier set, pass `--questions path/to/questions.json` (a JSON array of strings), `--persona path/to/persona.json` and `--at <ISO timestamp>` from that run. The bundled questions cover the examples in the December 10 audit. An exact comparison to Nick’s scores requires his original questions, fixture, model and settings.

The run records separate SHA-256 fingerprints of the source candidate and the built app. Each state writes answers in order to `answers.jsonl`, including card receipts from that turn (waiting or applied file changes, notes, rules, drafts and folder requests), and the actual tool calls to `ai-debug/tools.jsonl`. Review the answers blind to revision. Score each as completed or an actionable offer, exact reachable UI direction, vague, incorrect refusal, or unsupported claim. For a claimed change, check its receipt and the saved state. Score controls separately. A failed model turn remains visible as an error and the command exits nonzero. The script uses the selected provider login.
