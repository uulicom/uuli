# Windows starts only tools it found

Decision (2026-11-19): macOS and Linux start a tool by name. Windows resolves a tool first and starts nothing it did not resolve. A `.cmd` or `.bat` file runs only when it is npm's launcher for a Node script, and then Uuli runs that script with Node directly; any other batch file counts as not installed. Do not reopen without a measured reason.

Why: Node starts a batch file only through a shell, and a shell would read the user's words in Uuli's arguments as commands. So nothing ever passes through cmd.exe.

Code: `packages/platform/src/tools.ts`.
