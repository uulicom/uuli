// Shared test helpers: a temp home folder and a scan context pointing at it.
// No test reads the real home folder.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { cloudOnly, type CloudAnswer } from '@uuli/platform';
import type { ScanContext } from '../src/types.ts';

/**
 * The platform's own cloud check on Windows, with an attribute reader that throws, as when koffi
 * cannot load: what a reader does when it cannot tell which files are online only.
 */
export const cloudCheckFails = (paths: string[]): Promise<CloudAnswer> =>
  cloudOnly(paths, {
    os: 'win32',
    attributes: async () => {
      throw new Error('koffi did not load');
    }
  });

/**
 * Runs `body` with the process in `zone`, then puts the zone back. Node reads the zone again when
 * `TZ` is set, so one process covers every zone; it throws if the zone did not take, so a row never
 * passes in the machine's own zone instead.
 */
export async function inZone(zone: string, body: () => void | Promise<void>): Promise<void> {
  const was = process.env.TZ;
  process.env.TZ = zone;
  try {
    const now = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (now !== zone) throw new Error(`the process is in ${now}, not ${zone}`);
    await body();
  } finally {
    if (was === undefined) delete process.env.TZ;
    else process.env.TZ = was;
  }
}

export function tempHome(): { home: string; cleanup: () => void } {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'uuli-funnel-test-')));
  return { home, cleanup: () => rmSync(home, { recursive: true, force: true }) };
}

export function ctxFor(
  home: string,
  folders: string[],
  now = new Date(),
  deep: Partial<ScanContext['deep']> = {}
): ScanContext {
  return {
    home,
    folders,
    now,
    deep: { documents: false, searches: false, aiPrompts: false, fullDisk: false, ...deep },
    log: () => {},
    missed: () => {}
  };
}

/** A small valid PDF with one line of Helvetica text per page. */
export function makePdf(pages: string[]): Buffer {
  const objs: string[] = [];
  objs.push('<< /Type /Catalog /Pages 2 0 R >>');
  const kids = pages.map((_, i) => `${4 + i * 2} 0 R`).join(' ');
  objs.push(`<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`);
  objs.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  pages.forEach((text, i) => {
    const content = `BT /F1 12 Tf 72 720 Td (${text.replace(/[()\\]/g, '\\$&')}) Tj ET`;
    objs.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`
    );
    objs.push(`<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`);
  });
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(Buffer.byteLength(out));
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out);
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  out += offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('');
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out);
}

/** Runs SQL against a new or existing SQLite file. */
export function sqlite(db: string, sql: string): void {
  const conn = new DatabaseSync(db);
  try {
    conn.exec(sql);
  } finally {
    conn.close();
  }
}

/** True off the Mac: the reason a test that needs a Mac program or store is skipped. */
export const notMac = (needs: string): string | false =>
  process.platform !== 'darwin' && `needs ${needs}, which only the Mac has`;

/**
 * Set on Windows: the reason a test that makes a read fail with chmod 0o000 is skipped. Windows
 * keeps a file readable whatever chmod says, so the denied path cannot be reached that way.
 */
export const NO_CHMOD_DENY: string | false =
  process.platform === 'win32' && 'needs chmod to refuse a read, which Windows ignores';

/** Writes a plist from XML body text, converted to binary like the apps write them. */
export function writeBinaryPlist(path: string, xmlBody: string): void {
  writeFileSync(
    path,
    `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0">${xmlBody}</plist>\n`
  );
  execFileSync('/usr/bin/plutil', ['-convert', 'binary1', path]);
}

/** A real macOS bookmark for `path`, made by the system's own Foundation. */
export function makeBookmark(path: string): Buffer {
  const script = `ObjC.import('Foundation'); const u = $.NSURL.fileURLWithPath(${JSON.stringify(path)}); const d = u.bookmarkDataWithOptionsIncludingResourceValuesForKeysRelativeToURLError(0, $(), $(), $()); d.base64EncodedStringWithOptions(0).js`;
  const b64 = execFileSync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', script])
    .toString()
    .trim();
  return Buffer.from(b64, 'base64');
}
