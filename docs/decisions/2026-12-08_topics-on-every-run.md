# Topics on every run

Decision (2026-12-08, @joshxpierce, reveal review item 1): Uuli finds topics on every run that read any text, even when a source was read only in part. Only a whole read replaces the old topics; after a part read the new ones are added and updated beside them, and none is taken away. A first install read in part gets its topics.

Why: one partial source, such as one repo's git log past its time limit or a Safari history without Full Disk Access, turned off every topic for the run. A first install then had none at all, so chat recall, the MCP server's `working_on` and What matters had no topics.

- "Whole" is judged only over the sources whose text becomes topics: git, agents, browser, files, messages, calendar and mail. Apps, the system, tools, music and screenshots never count.
- Ending a topic stays where it was: a topic not formed again ends only when every source it rests on was read in full (`formTopics(readInFull)`). A part read ends none.
- A topic keeps its id run after run (its keywords' hash), so a part read updates the same node. When the keywords drift, a part read may leave an old node beside the new one until the next whole read.

Code: `apps/core/src/lib/server/pipeline.ts` (5b), `sources/scan.ts` (`TOPIC_SOURCES`, `wholeBodies`). Tests: `apps/core/test/topic-rules.test.ts`, `test/read-complete.test.ts`.
