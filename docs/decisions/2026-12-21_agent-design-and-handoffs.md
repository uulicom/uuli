Decision (2026-12-21, owner): The person chooses when to ask their AI for a name, portrait or workflow suggestion. Work starts only on their explicit action.

Send only the role for a name, the current agent name, role, description, style and optional reference image for a portrait, or the request and available team names and roles for a workflow. Use the chat gate and selected profile. Keep direct portrait uploads local. Only Generate shares the reference preview. Discard the temporary image after the call. A suggestion grants no permissions and starts no tasks.

A chat with an agent uses its instructions and the current folder’s notes. Show the plan and assignments before sharing work with the next agent. Recheck the project, roster, permissions and chat visibility at launch. A saved plan can be reused without the conversation.

Code in `apps/core/src/routes/api/agents` and `apps/core/src/lib/server/workflows`.
