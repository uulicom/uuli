# Set up voice from Home

Decision (2026-12-14, @joshxpierce): The Home ask box starts a typed chat. Suggested questions, dates and reminders sit alongside priority items when there is room. On Mac a separate “Voice in other apps” section below the suggestions offers setup until both shortcuts are registered. It then shows the keys and still opens the walkthrough. The walkthrough uses the same microphone, shortcuts and window sharing controls as Settings. Drawing on its example stays local and uses no microphone or screenshot.

Record a shortcut by pressing its keys in Settings or setup. Save a valid combination immediately. Keep the previous shortcut on cancellation or conflict. A modifier by itself saves on release. Hold it alone for a moment to start. Other keys interrupt the hold without submitting. Plain typing keys stay available for typing.

An Ask or Dictation shortcut can be held for ten minutes. Show the time left. If time runs out, stop recording and show the local transcript for copying. Only a normal release can send the request or type the words.

People can learn to dictate in another app and point things out to their agent without sharing their screen just to try the gesture.

See `apps/core/src/routes/(app)/home/` and `apps/core/src/lib/settings/HomeVoice.svelte`.
