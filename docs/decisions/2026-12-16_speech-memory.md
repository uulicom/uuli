Decision (2026-12-16, Uuli): start recording immediately. Load the selected local recognizer during speech. Keep it warm between requests and let macOS reclaim it during memory pressure.

One local Node process receives audio over private IPC. It runs one recognizer at a time. Parakeet skips prepacking to avoid keeping another copy of the weights. When idle the process exits after 5 minutes on Macs up to 8 GB, 10 minutes up to 16 GB and 15 minutes otherwise. The next press loads the same selected model.

Warning and critical pressure clear cached vectors and release idle background models. Passage indexing uses smaller batches on warning and defers unfinished rows to the next sweep on critical pressure. A press protects the recognizer for the shortcut hold. Pending recognition always finishes first. No audio, words or model paths go to diagnostics.
