Decision (2026-12-22, owner): With live reads on, a guest in a non-private chat can inspect its approved project and recent run results through the chat and live gates. Only a direct question can lead to a handoff proposal. Starting work always needs a separate review.

A second opinion needs evidence. Include bounded summaries of visible runs, omit raw transcripts, and restrict tools to project reads, Git inspection and run status. Recheck scope during use. The guest gets no write session or connected tools. A saved invitation never approves starting a worker.

Code in `apps/core/src/lib/server/workflows/consult.ts` and `apps/core/src/lib/server/live/server.ts`.
