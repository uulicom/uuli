# scripts

- `relay-tail.command` watches staging traffic in Mac daily Dev through a private named pipe. Control-C stops it.

- `build-map.mjs` (`npm run map`): rewrites the live build map's status files in `~/Downloads` (`Uuli-Build-Map.status.js` and `.Uuli-Build-Map.status.json`), which `Uuli-Build-Map.html` reads every two seconds. `--map sessions` writes the map of learning from AI sessions (`Uuli-Sessions-Map.html`) instead. `reset` starts it fresh. Developer tooling only; nothing in the app runs it.

A workspace's own scripts live in its `scripts/` folder (`apps/core/scripts/`, `packages/models/scripts/`).

- `privacy.mjs` generates the sharing inventory. Use `--check` to compare it with the active policy.

- `setup-clips.mjs` renders the fixed setup script with the approved voice and FFmpeg during the Mac release build.
