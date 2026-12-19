# Keep resource identifiers usable in connected CLI results

Decision (2026-12-19, Codex). A connected CLI checks identifier parameters separately from their values. An identifier made of short lowercase words and a numeric suffix can look random when long. Recognize that format only in named ID fields and parameters. Keep the original arguments for execution.

Filter structured results field by field so a private value does not hide an entire report. Still mask saved values and recognized secrets, check the whole document and apply the normal outbound gate. Keep the existing checks for unstructured text and the reviewed command, session and executable. Tell the agent whether a refusal concerns arguments or access.

See `apps/core/src/lib/server/live/cli-setup.ts`.
