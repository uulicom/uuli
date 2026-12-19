Decision (2026-12-17, product owner): Each chat folder can set a starting AI profile, model, reasoning level, mode, project folder and whether work sessions start in an isolated worktree. A folder without a checkout choice follows the global work session setting. Subfolders make their own choices. New chats copy these choices. Without an override, Uuli uses the person's usual settings.

Changing a folder leaves existing conversations alone. When moving one or more chats, the person chooses which settings to apply. A reasoning level belongs to its model and a model belongs to its profile. A mode belongs to its Claude or Codex profile. Moving alone keeps current choices. Applying a mode grants no new permissions to an open checkout.

A project folder sets the starting point for local file tools. Access checks, approvals and the boundaries of an active work session still apply. Folder paths stay out of the system prompt and diagnostics.

See `apps/core/src/lib/server/folder-defaults.ts` and `apps/core/src/lib/chats/FolderSettings.svelte`.
