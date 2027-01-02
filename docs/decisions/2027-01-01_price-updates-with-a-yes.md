Decision (2027-01-01, Usage team brief): Uuli may download new public API prices for the Cost tab, only while "Keep API prices up to date" is on. It is off until the user turns it on. The shipped app has no feed yet, so nothing can be turned on or asked for.

Prices change between app updates, and a stale price makes a wrong estimate. A download is still a request from the user's computer, so it waits for a yes and says as little as it can. It is one GET of one fixed address, the same from every copy: no cookie, no identifier, no model or usage, no date or tag from an earlier answer, and no redirect followed. The host can still see the IP address, and the switch says so.

Turning it on asks straight away when a check is due. After that Uuli asks at most once in 24 hours, failed tries included. The ledger row written before each request is the clock, so a restart, a switch off and on, or a reset cannot start the day again. Turning it off, or entering Private mode, ends a request in flight and keeps nothing from it.

A file counts only when a key the app trusts signed its exact bytes, the whole catalog is valid and its version is higher than the one in use. Anything else changes nothing. The last good file stays on this computer, is checked again each time it is used, and keeps working offline and with the switch off. Without one, Uuli uses the prices it shipped with. Results stay in local diagnostics and never go into shared reports.

The feed stays empty in code until a person has checked the host (`docs/price-catalog.md`) and a signing key exists.

Code: `apps/core/src/lib/server/ai/price-updates.ts` and `apps/core/src/lib/usage/PriceUpdates.svelte`.
