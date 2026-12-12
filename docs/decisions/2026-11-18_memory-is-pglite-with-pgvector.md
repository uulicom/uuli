# Memory is PGlite with pgvector, inside the core

Decision (2026-11-18, @joshxpierce): Uuli's memory is real Postgres compiled to WebAssembly (PGlite) with pgvector, running inside the core's Node process. Postgres SQL and vector search with nothing to install; the MCP server lives in the same process, so it answers whenever Uuli runs, including from the menu bar with the window closed.

On an Apple silicon Mac, memory runs in Uuli's own Postgres beside the core instead; PGlite stays everywhere else, under tests and in the eval (`2026-12-04_uuli-runs-its-own-postgres.md`).
