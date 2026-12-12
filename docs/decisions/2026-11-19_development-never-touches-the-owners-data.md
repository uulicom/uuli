# Development never touches the owner's data or apps

Decision (2026-11-19, @joshxpierce):

- The owner's messages, calendar and faces never enter a development session. Readers are tested with counts and shapes only; screens are checked on invented fixtures.
- Never type into, click in or focus the owner's real apps while testing. Paste paths are tested on a local test page; the owner tries the real app himself.

Why: the developer is an AI session, and the owner's data is not its to see. Hard rule 7 keeps it out of the repo; this keeps it out of the work.
