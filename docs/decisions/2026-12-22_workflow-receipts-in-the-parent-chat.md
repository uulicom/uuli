Decision (2026-12-28, owner): Show a single completion summary with the team’s results in the parent chat. Use the parent’s closing summary or a local account of the outcome. Link the verified integration copy or the single finished worker’s copy for preview. Keep hidden and archived work out of the summary.

When the parent finishes a team during its reply, attach the result to that exact reply after checking the chat, run, version and visibility. Keep the reply text and its activity. A run without a successful closing reply keeps its own summary.

This gives the person one place to find the finished work without an extra AI request. Pending notices for older workflows keep the existing fenced summary path.

Code in `apps/core/src/lib/server/workflows/{posted,summary,results}.ts`.
