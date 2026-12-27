# A complete ACP message can answer an ordinary chat

Decision (2026-12-27, Uuli): Ask registered ACP agents for the usual answer and sources. A single complete plain text message can also answer a regular chat when there were no tools, permission requests or stream errors. Treat the entire message as the answer with no sources or permission suggestions.

ACP does not enforce a JSON response schema. A simple greeting should survive a plain reply. Never recover a fragment of a broken object or a canceled turn. Keep the declared formats for speech, workers, structured tasks and the other providers.

See apps/core/src/lib/server/ai/acp/acp-driver.ts.
