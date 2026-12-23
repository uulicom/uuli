# Connections

Catalog and drafts live in catalog.ts and assist.ts. Store.ts owns account records. The hub and OAuth client handle transports. Gateway calls go through the live turn and service ledger.

The installed Windows preview can use remote HTTPS accounts. Reject local process transports on setup and again before opening a saved account. `windows-vault.ts` keeps larger OAuth data in versioned parts in Credential Manager. The main credential selects a complete version. Failure to read a part fails the login. Delete both sets when disconnecting. See `docs/windows-data.md` and `apps/core/test/windows-vault.test.ts`.
