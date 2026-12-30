Decision (2026-12-30, owner): On Mac, Windows and Linux, download the default Parakeet V2 model into the active profile after local search is ready. This replaces the bundling part of [the dictation decision](2026-12-14_dictation-models-stay-with-the-profile.md).

Removing 661 MB of weights keeps the installer small. Setup can continue while speech downloads. An upgrade keeps the profile's existing model and language. Only a profile using the default needs this automatic download. Reuse verified files in `dictation-models/parakeet-v2` across updates. Show progress on a voice request and allow a retry in Settings.

Request pinned files from Hugging Face and its download hosts. If unavailable, request unfinished files from `https://models.uuli.com/sha256/<digest>`. Record each destination first as `fetch` in What left this Mac. Send no user content. Verify sizes and SHA-256 before installation.

Linux now uses the same verified runtime packs as Mac and Windows. Restore the saved search model before processing new sources. The Linux CPU runtime needs no CUDA or TensorRT providers, so omit them from both package formats.
