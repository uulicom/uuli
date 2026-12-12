// Where Windows says a file came from: its Mark of the Web. Browsers, mail and chat
// apps that save a file from the network attach a small text stream to it, named
// Zone.Identifier, with the zone it came from and, from most browsers, the file's own
// address (HostUrl) and the page it was saved from (ReferrerUrl). The Mac keeps the
// same in kMDItemWhereFroms and com.apple.quarantine; the funnel reads those itself,
// through Spotlight and xattr, so this reader is for Windows only.
import { open } from 'node:fs/promises';
import { cloudOnly, type CloudAnswer } from './cloud.ts';
import { os as current, type Os } from './os.ts';

export interface DownloadMark {
  /**
   * The zone Windows recorded: 0 this computer, 1 the local intranet, 2 a trusted site, 3 the
   * internet, 4 a restricted site. Null when the stream names none a number can be read from.
   */
  zone: number | null;
  /** The file's own address (`HostUrl`), as written, or null. */
  hostUrl: string | null;
  /** The page it was saved from (`ReferrerUrl`), as written, or null. */
  referrerUrl: string | null;
}

/**
 * The mark in a Zone.Identifier stream's text (an INI file with one `[ZoneTransfer]` part). A
 * leading byte-order mark goes with the key's white space: `trim` drops U+FEFF.
 */
export function parseZoneIdentifier(text: string): DownloadMark {
  const values = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const eq = line.indexOf('=');
    if (eq > 0) values.set(line.slice(0, eq).trim().toLowerCase(), line.slice(eq + 1).trim());
  }
  const zone = values.get('zoneid');
  const url = (key: string) => values.get(key) || null;
  return {
    zone: zone !== undefined && /^\d+$/.test(zone) ? Number(zone) : null,
    hostUrl: url('hosturl'),
    referrerUrl: url('referrerurl')
  };
}

/**
 * True when the mark says the file came from somewhere else: any zone but this computer, or any
 * address. Intranet (1) and trusted sites (2) count as well as the internet (3) and restricted
 * sites (4): the Mac leaves out every file with a download address, whatever the site, and
 * Windows writes the mark only when a program fetched the file (a browser, a mail or chat app
 * through the attachment service, an archive tool passing on a download's mark). A mark whose
 * zone cannot be read counts too: something that saves downloads wrote it.
 */
export function isDownload(mark: DownloadMark): boolean {
  return mark.zone !== 0 || mark.hostUrl !== null || mark.referrerUrl !== null;
}

/**
 * What `downloadMarks` found. A path in neither set has no mark: nothing recorded it as a
 * download, as with a Mac file that has no download attributes.
 */
export interface MarkAnswer {
  /** The mark of each path that has one. */
  marks: Map<string, DownloadMark>;
  /**
   * Paths whose mark could not be read, so whether they were downloaded is unknown: kept only in
   * the cloud (never opened, not even the mark), or the read failed for a reason other than "no
   * such stream" (denied, say). Every path, off Windows.
   */
  unknown: Set<string>;
}

export interface MarkCheck {
  /** The system to answer for; this one when left out. */
  os?: Os;
  /** Reads one path's Zone.Identifier text; the stream on disk when left out. */
  read?: (path: string) => Promise<string>;
  /** Which paths are kept only in the cloud; `cloudOnly` when left out. */
  cloud?: (paths: string[]) => Promise<CloudAnswer>;
}

/** A real stream is under 1 KB; a crafted one is not read past this. */
const MAX_MARK_BYTES = 16 * 1024;
/** Reads at once, so a cold disk is not asked for one stream at a time. */
const AT_ONCE = 32;

/** The Zone.Identifier stream's text. Throws as `open` does: ENOENT when there is none. */
async function readStream(path: string): Promise<string> {
  const fh = await open(`${path}:Zone.Identifier`, 'r');
  try {
    const buf = Buffer.alloc(MAX_MARK_BYTES);
    const { bytesRead } = await fh.read(buf, 0, MAX_MARK_BYTES, 0);
    const bytes = buf.subarray(0, bytesRead);
    // Windows' own writers use the ANSI code page; a UTF-16 one starts with its byte-order mark,
    // which the parser drops.
    return bytes.toString(bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf16le' : 'utf8');
  } finally {
    await fh.close();
  }
}

/**
 * Each path's Mark of the Web, on Windows. A file kept only in the cloud is never opened: whether
 * reading even its mark downloads it is not measured, so it is left `unknown`. Off Windows there
 * is no such mark, so every path is `unknown`. Never throws.
 */
export async function downloadMarks(paths: string[], check: MarkCheck = {}): Promise<MarkAnswer> {
  const { os = current, read = readStream, cloud = cloudOnly } = check;
  const marks = new Map<string, DownloadMark>();
  if (os !== 'win32') return { marks, unknown: new Set(paths) };
  const unknown = new Set<string>(await cloud(paths));
  const local = paths.filter((p) => !unknown.has(p));
  for (let i = 0; i < local.length; i += AT_ONCE) {
    await Promise.all(
      local.slice(i, i + AT_ONCE).map(async (path) => {
        try {
          marks.set(path, parseZoneIdentifier(await read(path)));
        } catch (e) {
          // No stream means no mark. Any other failure leaves this one path unknown, never a
          // whole batch either way; the caller decides what unknown means for its feature.
          if ((e as NodeJS.ErrnoException).code !== 'ENOENT') unknown.add(path);
        }
      })
    );
  }
  return { marks, unknown };
}
