# Dashboard events

`stream.svelte.ts` owns the dashboard connection and sends subscription changes. The app layout owns its lifetime. Components release their subscriptions on teardown. Onboarding runs on its own page outside the dashboard.
