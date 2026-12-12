Decision (2026-12-08, @joshxpierce, after the reveal review): the 2,000 commit subjects Uuli keeps from 90 days are spread, not cut newest first. Each repo keeps a share of every week, the user's own commits a share apart from an agent's; a week or repo with fewer gives what it leaves to the rest. The writing reader's commit cap is spread the same way. Counts and commit hours still see every commit.

Why: at about 143 commits a day, the newest 2,000 were two weeks, so the reveal's work and night packs, topics and chat recall lost everything older. The cost is fewer of the newest subjects for a heavy committer.

Code: `spreadByWeek` in `packages/funnel/src/util/git-commits.ts`, used by `scanners/git.ts` and `writing/read.ts` `ownCommits`. Tests: `packages/funnel/test/git-agents.test.ts`, `writing.test.ts`.
