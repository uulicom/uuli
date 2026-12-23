Decision (2026-12-23, owner): For the parent chat’s automatic summary, include each compact worker result as fenced data even when it quotes code or instructions. Keep tools off, mask links and long numbers, and apply the chat’s visibility and sharing rules.

One worker quoting a command could silence the whole batch. A result held for another reason stays out of the AI request. The parent still gets links to the visible batch, with a local status if no results can be summarized.

Code in `apps/core/src/lib/server/workflows/summary.ts` and `apps/core/src/lib/server/gate/index.ts`.
