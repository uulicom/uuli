# Your AI saves to Uuli, with Open Brain's tool names

Decision (2026-12-01, @joshxpierce): the AI the user connected may save what they tell it to Uuli, and change, forget, list and count what they saved. This is Open Brain's core action (`capture_thought`); Uuli is meant to be Open Brain's successor, so the tools carry Open Brain's names and an Open Brain user's prompts keep working.

- **The tools.** `capture_thought` (with an optional due date, which also puts it on Your list), `update_thought`, `forget_thought`, `list_thoughts` (newest first, a window of days, or nearest in meaning) and `thought_stats` (counts only). `search_memory` is renamed `search_thoughts`; nobody depended on the old name before launch.
- **A saved thought is something the user told Uuli**: a belief by `you`, the same as a chat's Noted line, dated when it was saved. Only one with a due date also becomes a list item (`remember`).
- **Through the door.** Every save passes the same door as anything the user types: a never-store rule or a pasted key keeps it out, and the answer names the rule. The same words twice are kept once (the belief's id comes from its words).
- **Recorded first, then written.** Each write works out its change, the MCP server writes the ledger row, and only then is the change made, as `close_item` does.
- **Seen and undone.** Every change is kept for a week in the `ai-thoughts` setting. Settings, under Your AI, shows "Your AI saved, this week" with Undo for each: a save goes, a change puts the old words back, a forget brings the thought back as it was. A changed thought's old words end, so recall can still say what changed; ended thoughts are not sent as things the user told Uuli.
- **The switch.** "Let my AI save to Uuli" (`AccessChoice.aiSaves`), on unless turned off. Off, the write tools say how to turn it on.
- **A cap where there was none.** The reveal's and the Mirror's prompts carry every correction, and now at most 150 of the user's own words, newest first, never imported ones (`told.ts` `OWN_TOLD_MAX`), so a large Open Brain import cannot swamp them.
- Code: `apps/core/src/lib/server/mcp-thoughts.ts`, registered in `mcp.ts`; `/api/thoughts`, `/api/ai-access`; `lib/settings/AiAccess.svelte`. Tests: `apps/core/test/mcp-thoughts.test.ts`.
