# Dashboard events

`stream.svelte.ts` owns the dashboard connection and sends subscription changes. The app layout and approval listeners share ownership. The HUD and Pill also subscribe without a layout. Only replay approvals from the current connection. Components release their subscriptions on teardown. Onboarding runs on its own page outside the dashboard.
