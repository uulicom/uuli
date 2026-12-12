# Uuli answers in the language of your message

Decision (2026-12-09, @joshxpierce, round 2b Shape N): a chat answers in the language and the form of address of the user's own message, never of anything quoted or read. The chat's system text says so in the line that matches their message; no code detects a language.

Why: in eval 16 a tester asked in English about a message in French. The prompt around the question was French, and the answer came back in French with "vous". Nothing told the AI whose language to use.

Code: `askSystem` in `apps/core/src/lib/server/ask.ts`. Measured by the harness intent `answer.language`.
