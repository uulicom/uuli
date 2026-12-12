// Files whose contents are not on this computer. On Windows, OneDrive and other
// cloud folders keep a file "online only": its name, size and dates are here,
// its contents are not, and opening it makes Windows download it. Uuli reads
// only what is already on the computer (hard rule 1), so a reader asks here
// before it opens a file's contents. Names, sizes and dates from `stat` and
// `readdir` never download anything and need no check.
import { win32 } from 'node:path';
import { os as current, type Os } from './os.ts';
import { bindings } from './actions/win32.ts';

// The attribute bits Windows sets on a file whose contents live elsewhere.
// RECALL_ON_DATA_ACCESS is OneDrive's online-only file; RECALL_ON_OPEN and OFFLINE are older
// or other cloud and archive providers that fetch the file when it is opened.
const FILE_ATTRIBUTE_OFFLINE = 0x1000;
const FILE_ATTRIBUTE_RECALL_ON_OPEN = 0x40000;
const FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS = 0x400000;
const NOT_HERE =
  FILE_ATTRIBUTE_OFFLINE | FILE_ATTRIBUTE_RECALL_ON_OPEN | FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS;
/** What GetFileAttributesW answers for a path it cannot read: a missing file, say. */
const INVALID_FILE_ATTRIBUTES = 0xffffffff;

/** Each path's attribute bits, in order. */
export type AttributeReader = (paths: string[]) => Promise<number[]>;

const kernel32 = bindings((k) => ({
  GetFileAttributesW: k
    .load('kernel32.dll')
    .func('uint32_t __stdcall GetFileAttributesW(str16 name)') as (name: string) => number
}));

/**
 * The attributes Windows keeps in its file table, read without opening the file, so asking
 * never downloads it. The `\\?\` form reaches paths longer than 260 characters too.
 */
async function windowsAttributes(paths: string[]): Promise<number[]> {
  const { GetFileAttributesW } = await kernel32();
  return paths.map((p) => GetFileAttributesW(win32.toNamespacedPath(win32.resolve(p))));
}

/**
 * The online-only paths. `failed` is true when the check itself could not run, and then every
 * path is in the set: callers say that, not "kept only in the cloud".
 */
export type CloudAnswer = Set<string> & { failed?: boolean };

export interface CloudCheck {
  /** The system to answer for; this one when left out. */
  os?: Os;
  /** Reads the attribute bits; Windows' own call when left out. */
  attributes?: AttributeReader;
}

/**
 * The paths whose contents are online only, so opening them would download them. Always empty
 * off Windows: the Mac's iCloud check stays with Organize, the one place that acts on it. A path
 * whose attributes cannot be read is not counted; opening it fails on its own. When the check
 * itself fails (koffi or kernel32 will not load), every path counts as online only and the answer
 * has `failed` set: the caller then opens nothing and keeps the names and counts it already has,
 * rather than failing.
 */
export async function cloudOnly(paths: string[], check: CloudCheck = {}): Promise<CloudAnswer> {
  const { os = current, attributes = windowsAttributes } = check;
  if (os !== 'win32' || paths.length === 0) return new Set();
  let bits: number[];
  try {
    bits = await attributes(paths);
  } catch (e) {
    console.warn(
      `Could not read which files are kept only in the cloud, so ${paths.length} were not opened: ${e instanceof Error ? e.message : String(e)}`
    );
    return Object.assign(new Set(paths), { failed: true });
  }
  return new Set(
    paths.filter((_, i) => bits[i] !== INVALID_FILE_ATTRIBUTES && (bits[i] & NOT_HERE) !== 0)
  );
}
