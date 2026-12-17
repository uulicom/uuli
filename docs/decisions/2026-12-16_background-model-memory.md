Decision (2026-12-16, Uuli): run embeddings and classification in one local process. Release it when idle under memory pressure or after the same idle interval as speech. Never tie model lifetime to minimizing or restoring the window.

The two threads retained native memory after stopping. One process shares the runtime and gives the memory back to macOS when it exits. Finish pending requests first. Key remembered vectors by a digest of their exact input so a short excerpt cannot retain a longer document. Keep the current screen and drafts in place. Use the same models, tokenizer and scores on return. If the process cannot run, use the local fallback.

On macOS, start Core and the speech and text workers with the large allocation cache disabled. This lets the system reclaim temporary buffers without changing recognition, the selected model or database durability. Core removes the setting before starting other tools.

Code: `packages/models/src/background.ts`, `model-worker.ts` and `inference.ts`.
