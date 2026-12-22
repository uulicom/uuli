Decision (2026-12-22, owner): A workflow launch includes one completion summary in its parent chat. A batch shares one summary when the last run settles.

The parent’s selected AI can summarize the run titles, states and final receipts through the chat gate with tools off. Record usage against the parent and run. Keep child conversation text out. Skip hidden or archived work and respect the AI reading switches. If a summary request fails or was interrupted, show a local status instead of retrying the provider on restart.

This gives the person one place to see outcomes and review each run without opening every worker chat.

Code in `apps/core/src/lib/server/workflows/posted.ts` and `summary.ts`.
