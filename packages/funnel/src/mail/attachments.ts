// The text of a mail's attachment, with "Read attachments" on
// (docs/decisions/2026-12-07_uuli-reads-mail-with-a-yes.md). Only a PDF or an Office file that
// `mailFiles` decoded from the mail's own part: never Mail's attachment folder, never a picture.
// Text only: a PDF page with no text of its own (a scan) is not read, and nothing is run but this
// process's own readers. The caller guards the text before anything keeps it.
import { collapse, collapseLines, MAX_DOC_CHARS } from '../scanners/documents.ts';
import { officeText } from '../scanners/office.ts';
import { xlsxText } from '../scanners/sheets.ts';
import type { MailFile } from './mime.ts';

/** The text of one attachment, cut to a document's cap, or null when it has none Uuli can read. */
export async function attachmentText(file: MailFile): Promise<string | null> {
  try {
    if (file.format === 'xlsx')
      return collapseLines(await xlsxText(file.bytes, MAX_DOC_CHARS)) || null;
    const raw =
      file.format === 'pdf' ? await pdfText(file.bytes) : await officeText(file.bytes, file.format);
    return collapse(raw) || null;
  } catch {
    return null;
  }
}

/** A PDF's own text, page by page, until the cap is reached. A scanned page reads as nothing. */
async function pdfText(bytes: Buffer): Promise<string> {
  const { getDocumentProxy } = await import('unpdf');
  const pdf = await getDocumentProxy(new Uint8Array(bytes), {
    disableFontFace: true,
    useSystemFonts: false,
    stopAtErrors: false,
    verbosity: 0
  });
  const pages: string[] = [];
  try {
    let chars = 0;
    for (let p = 1; p <= pdf.numPages && chars < MAX_DOC_CHARS; p++) {
      const page = await pdf.getPage(p);
      const content = await page.getTextContent();
      let text = '';
      for (const item of content.items)
        if ('str' in item) text += item.str + (item.hasEOL ? '\n' : ' ');
      pages.push(text);
      chars += text.length;
      page.cleanup();
    }
  } finally {
    await pdf.loadingTask.destroy().catch(() => {});
  }
  return pages.join('\n');
}
