# Merge a blind test run into one report

Blind testers each played an invented person and used Uuli for a week's worth of their own tasks. Each knew only that Uuli is "meant to be a local assistant that is able to help you with tasks on your computer, and it knows you well". Their reports are in this folder: `<person>/tester/report.md`, `<person>/tester/tasks.json` and `<person>/tester/gaps.json`. Each task and gap is tagged with an ability: `tell` (telling Uuli something and correcting it), `plan` (planning a day or week), `draft` (replying and drafting), `list` (keeping the list current), `find` (finding something they saw or said), `safe` (staying safe: scams, privacy) or `other`.

`scores.md` in this folder already counts the tasks by ability, with each pass rate's 95% range and the change since the last run. The script computed it from the testers' `tasks.json`; never recount or round it differently.

{{previous}}

## What the testers could not know

Each ran a scratch copy of Uuli in a browser. These limits come from the test setup, not the product. Mark any gap they cause as **setup**, never as a product gap:

- Sending is turned off: an approved send fails on purpose.
- There is no Mac window, so the floating panel and the dock or tray icons are missing.
- The watcher is off, so nothing new is noted while they test. The person's day is what was there when the copy started.
- Their own AI is not connected to Uuli over MCP.
- Uuli reads only the invented home: no installed apps, system details or music.
- The invented home has no Screen Time record or Photos library. The People page may say there is no Photos library. The wish for people drawn from Messages and the calendar is still a product gap.
- Settings may show the AI login with no account: the copy checks the invented home, while chats use the developer's login.
- Each person's clock starts at 21:00 where they live, on the weekday their story is written for, and runs on from there. Runs before eval 14 started at the real time of day, some before 4 AM for the person, so a gap about "tonight", "yesterday" or the day's end that is gone now may come from the hour, not a fix: say so in the comparison.
- The AI login is the developer's own, and the copy tells the AI so. If Uuli still calls the person by the developer's name, that is the login leaking in: mark it **setup**, and note where it showed.

## Write `report.md` in this folder

Write for the owner, who decides what to fix before launch. Answer first, plain words, short sentences, no em-dashes.

1. **The state, in two or three sentences:** how well Uuli helped these people, and the few things that matter most. Give the overall pass rate with its range from `scores.md`, and say whether it moved beyond the noise.
2. **Scores by ability:** copy the table from `scores.md` as it is, with its notes. Then one line per ability that moved beyond the noise, or that is the weakest, naming the gaps behind it. Say "within the noise" for a change whose ranges overlap; never call it better or worse.
3. **Fix before launch:** gaps where Uuli is broken, wrong about the person, or confusing. Merge the same gap seen by several testers into one, and name who hit it. Rank by how many testers hit it, then by severity. Each gap gets:
   - its ability tag;
   - one line on what goes wrong;
   - the steps to see it, from the best report;
   - what the testers expected;
   - your best guess at the cause, marked as a guess.
4. **Enable next:** things the testers wanted Uuli to do that it can't do today, merged and ranked the same way.
5. **Setup gaps:** gaps the test setup caused, in one short list.
6. **What worked:** the tasks Uuli did well.
7. **Each person:** one line each, with tasks done out of tasks tried, as `scores.json` counts them.

Also write `gaps.json`: one array of the merged gaps. Each entry is `{ "title", "section": "fix" | "enable" | "setup", "ability", "kind", "severity", "people": [...], "steps", "expected", "cause" }`, where `ability` is the tag of most of the tasks it was seen in, plus `"since"` (`"new"`, `"still"` or `"fixed"`) when there is a previous run.
