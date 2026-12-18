# Defender checks the Mac and offers one firewall action

Decision (18 Dec 2026, @joshxpierce): Defender checks the Mac read-only. On the user's explicit click it can ask macOS to enable the firewall, only after a fresh check confirms it is off. It checks again before reporting success. All other fixes give instructions and a link to System Settings.

One fixed action removes manual steps while leaving administrator approval with macOS. Secrets are counted and their files named. No secret value is stored or sent.

See `apps/core/src/lib/server/firewall-action.ts`.
