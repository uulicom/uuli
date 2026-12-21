Decision (2026-12-21, @joshxpierce): Ollama and LM Studio share a small coding toolset in managed local work sessions. The same checks Uuli applies to each tool still decide what it can do.

Small local models spent much of their context reading unrelated tools. Give them a short instruction and only the project tools that are available this turn. Keep ordinary chats unchanged. Stop on a repeated failed call, exhausted context, an incomplete response or user cancellation. A final limit of 1,024 calls protects against a broken server that keeps issuing new calls without reporting context use.

See apps/core/src/lib/server/ai/ollama.ts, lmstudio.ts and local-catalog.ts.
