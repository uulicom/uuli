# Set up voice from Home

Decision (2026-12-14, @joshxpierce): The Home ask box starts a typed chat. Suggested questions, dates and reminders sit alongside priority items when there is room. On Mac a separate “Voice in other apps” section below the suggestions offers setup until both shortcuts are registered. It then shows the keys and still opens the walkthrough. The walkthrough uses the same microphone, shortcuts and window sharing controls as Settings. Drawing on its example stays local and uses no microphone or screenshot.

People can learn to dictate in another app and point things out to their agent without sharing their screen just to try the gesture.

See `apps/core/src/routes/(app)/home/` and `apps/core/src/lib/settings/HomeVoice.svelte`.
