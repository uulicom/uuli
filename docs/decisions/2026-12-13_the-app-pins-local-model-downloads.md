# The app pins local model downloads

Decision (2026-12-13, @joshxpierce): Ship one Mac installer with the executable code, approved voice, setup clips and a reviewed manifest. Download the selected search model during setup. On Mac, follow it with the voice controls pack in the background without delaying setup. Download other optional data as needed. Record only the request size and destination in the ledger before each transfer. Send no user content.

Each versioned archive has a permanent URL. Check its size and SHA-256 and every extracted file before use. Reuse verified data by digest across upgrades. A changed pack gets a new URL and the previous pack remains available to older apps. A failed download must leave other versions intact.

The signed app determines which data runs locally. A new file on the server alone cannot change the models on a Mac.

See `packages/models/runtime.json`, `packages/models/src/runtime.ts` and `docs/mac-releases.md`.
