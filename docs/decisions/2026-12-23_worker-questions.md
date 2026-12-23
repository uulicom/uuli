Decision (2026-12-23, owner): A paused worker asks one persistent question. The chat, overlay and HUD share its choices and custom reply.

Derive the card from the waiting task so it survives a restart. Use the current task and run version to accept one answer, record it in the worker conversation and dismiss the card everywhere. A reply provides guidance. Any new action requiring approval still needs its own permission.

Code in `apps/core/src/lib/server/workflows/input.ts`.
