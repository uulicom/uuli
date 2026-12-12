Decision (2026-12-08, @joshxpierce, after eval 10): Uuli reads Excel workbooks (.xlsx) as text, on the Mac, like any document. Each sheet is named, each row is a line with its cells joined by " | ", and a formula reads as the value Excel saved with it. The same reader serves a chat's `read_file` and the documents scan, whose text is guarded and kept as passages like any document's. The old binary `.xls` and Apple Numbers files are not read; `read_file` says so by name and says an `.xlsx` or `.csv` copy would work.

Why: in eval 10, `read_file` called a budget workbook "not text", so a chat could not answer what was in it. Neither `.xls` nor `.numbers` has a small pure-JavaScript reader, so they wait.

Code: `packages/funnel/src/scanners/sheets.ts` (through `office.ts`'s zip reader, no new dependency), `documents.ts` `extractText`, `apps/core/src/lib/server/live/files.ts`. Tests: `packages/funnel/test/sheets.test.ts`, `apps/core/test/read-sheet.test.ts`.
