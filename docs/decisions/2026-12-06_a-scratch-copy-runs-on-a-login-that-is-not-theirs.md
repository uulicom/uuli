# A scratch copy runs on a login that is not theirs

Decision (2026-12-06, @joshxpierce: the owner's name must never reach an invented person's copy): a scratch copy outside a sandbox (`isLiveScratchCopy`) runs its AI calls on the developer's own login, and treats that login as someone else's.

- Its Claude calls load none of the login's user settings (`--setting-sources project,local`), on top of the instructions and memory every call leaves out. The login still works.
- Claude Code names the login's email to every call and no switch leaves it out, so every system prompt says the account is not the user's. Since 8 Dec it also gives the user's own name, and the login's tools and connectors are never offered (`2026-12-08_a-scratch-copy-offers-none-of-the-login-and-names-its-person.md`).
- The person's name comes only from what they told Uuli ("my name is") or their own git identity, never from the AI's reveal. Home and the reveal show that name.
- It never asks for Full Disk Access: its messages and calendar are plain files in its invented home.
- A saved AI with no login folder is the default login, so Settings never calls it gone.

Why: in blind run 5 an invented person was greeted and signed as the developer, because the AI read the login's email. Real users are unchanged: their login is their own.

Code: `apps/core/src/lib/server/homes.ts` (`isLiveScratchCopy`), `ai/call.ts`, `agent-env.ts`, `writing/name.ts`, `pipeline.ts`, `full-disk.ts`, `routes/api/reveal` and `routes/api/sources`.
