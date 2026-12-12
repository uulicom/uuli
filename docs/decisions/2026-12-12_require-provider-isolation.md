Decision (2026-12-12, owner): Do not send prompts when required provider isolation flags cannot be verified. Give Claude and Codex only the environment needed to run and sign in. On Mac, restrict Codex access to personal files even if a shell runs.

A compatibility failure must not silently expose a prompt to plugins or hooks. Grok already uses a disposable profile.
