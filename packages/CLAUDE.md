# packages

The workspaces the app builds on. Each is `@uuli/<folder>`.

- `contract/CLAUDE.md`. The types every part builds against: what each type is for and how to change it.
- `funnel/CLAUDE.md`. Scanners and what each reads, the guardrail keyword lists, fingerprints, tests and the smoke script.
- `memory/CLAUDE.md`. Uuli's own Postgres or PGlite, with pgvector: the schema, what a node and an edge are, search and graph walks.
- `postgres/CLAUDE.md`. Uuli's own Postgres: the build, the server and its watchdog, the client that answers as PGlite.
- `topics/CLAUDE.md`. The topic engine: its API and the clustering method (average linkage over every close pair, then merges).
- `models/CLAUDE.md`. The local models, where the weights live in development and in the app, and fetching them.
- `platform/CLAUDE.md`. What differs by operating system: folders, PATH, tools, SQLite, and the capability map of what works where.

- `remote-protocol/CLAUDE.md`. Shared encrypted phone protocol and transport client.
