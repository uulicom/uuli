Decision (2026-12-08, @joshxpierce, after eval 13 gap 3.19): when the user says they gave a scam their bank login, account details, or a code or password on a line about their bank, the first step Uuli offers for the list is to call the bank, then the password steps, then checking recent payments. A card number still starts with freezing the card.

Why: Arjun entered his customer ID and OTP on a fake KYC page and was offered only "Change that password" and "Sign out other devices". Marcus put in his bank login and his account and routing number and got no "call Chase". The answer said to call the bank first; the offered steps did not.

Since `2026-12-09_the-scam-card-is-the-ais-own-steps.md` the chat AI writes the steps, their words and their order in its `scam_steps` call; no template or word match does. The tool's description asks for the most urgent first.

Code: `apps/core/src/lib/server/live/scam-steps-tool.ts`; tests in `test/scam-steps.test.ts`.
