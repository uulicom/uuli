# Uuli reads scans and photos of paper on the Mac

Decision (2026-12-08, from the blind testers of 7 and 8 Dec: Arjun's rental agreement and Ray's October match results were scans, and Uuli found the PDF but read nothing in it): Uuli reads the words in a scanned PDF page and in a photo of paper with macOS's own text recognition (Vision, accurate mode), on the Mac. Nothing leaves, so nothing is added to the ledger. Settings says so under "What Uuli has read": "Reads text in scans and photos of documents, on this Mac".

Why: people keep paper as scans and phone photos. A lease, a results sheet, a school letter is exactly what they ask about, and saying "it's a scan" is no answer when the Mac can read it.

## What is read, and when

- A PDF page with fewer than 20 letters and digits of its own may be a scan. With the documents switch on, the scan reads its picture; a chat's `read_file` does too. When the picture holds at least 20 more letters and digits than the page's own text, its words take the page's place and the page counts as scanned.
- An image (png, jpg, heic, tiff) only when the user asks about it in a chat (`read_file`). The scan never reads photos.
- The voice study never reads a scan: it is someone else's paper far more often than the user's own words.
- At most 20 pages and 30 seconds a file. Two files at once.
- Vision picks the language itself, unless a caller names languages.

## How

- `apps/desktop/helpers/read-scan.swift` (`uuli-read-scan`): one JSON request on stdin, the words of each page on stdout. Pieces of text on one line are joined with " | ", so a table row stays together. Short pieces the whole-page read left out (a table's numbers) are read again on their own, and a page that leans is turned straight and read again.
- In Uuli.app it is `<resources>/server/bin/uuli-read-scan`, built by `stage.ts` with swiftc like the calendar helper. In development and in test copies, the first read builds it with swiftc into `~/Library/Caches/Uuli/helpers/uuli-read-scan-<source hash>`. Without swiftc there, scans read as no text, as before.
- A read is kept by the file's hash in Uuli's data folder (`scans/`), so a scan is read once. It holds only what the file itself holds, and goes when Uuli's data goes. A read cut short by the time cap is not kept.
- The text becomes passages like any document text, guarded first. Their title ends "(read from a scan)", `read_file` says "read from a scan" in its heading and a note, and the answer rules ask the AI to say an answer came from a scan and that a scan can misread a number.

Code: `packages/funnel/src/scanners/scan-text.ts`, `documents.ts`, `apps/core/src/lib/server/live/files.ts`, capability `scan-text` (Mac only).
