// "Show me" for the reveal's helpful offer: files by name, size and date in the picked folders,
// and Show in Finder. Never deletes, moves or reads a file. Paths stay here: the page gets ids.
import { createHash } from 'node:crypto';
import { readdirSync, statSync } from 'node:fs';
import { basename, join, sep } from 'node:path';
import type { AccessChoice, HelpKind } from '@uuli/contract';
import { showInFolder, type Unavailable, type Where } from '@uuli/platform';
import { everydayRoots, levelsBelow } from './organize/scan.ts';

export interface HelpRow {
  id: string;
  name: string;
  folder: string;
  bytes: number;
  modified: string;
}

/** A guess for offers written before the kind existed, from the offer's own words. */
export function helpKindFrom(text: string): HelpKind {
  if (/\b(gigabytes?|GB|space|disk|storage|big(gest)?|large(st)?|recordings?)\b/i.test(text))
    return 'large-files';
  if (/\b(key|secret|password|credential|token|\.p8|\.pem)\b/i.test(text)) return 'credential-file';
  return 'other';
}

const CREDENTIAL =
  /(\.p8|\.pem|\.p12|\.key|id_rsa|id_ed25519|\.env)$|password|passwd|secret|credential|backup.?codes|recovery.?codes/i;
const SKIP = new Set(['node_modules', '.git', 'Library', '.Trash']);

/** The ids handed out last, so Show in Finder only ever opens a file Uuli just listed. */
const g = globalThis as unknown as { uuliHelpPaths?: Map<string, string> };
g.uuliHelpPaths ??= new Map();

function walk(
  dir: string,
  depth: number,
  out: { path: string; bytes: number; mtime: Date }[]
): void {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return;
  }
  for (const name of entries) {
    if (name.startsWith('.') && name !== '.env') continue;
    if (SKIP.has(name)) continue;
    const path = join(dir, name);
    let st;
    try {
      st = statSync(path);
    } catch {
      continue;
    }
    if (st.isDirectory() && !name.endsWith('.app')) {
      if (depth > 0) walk(path, depth - 1, out);
    } else {
      out.push({ path, bytes: st.size, mtime: st.mtime });
    }
  }
}

/** The files behind an offer: the biggest, or those named like keys. `where` is a test stand-in. */
export async function listHelpFiles(
  kind: HelpKind,
  access: AccessChoice | null,
  where: Where = {}
): Promise<HelpRow[]> {
  // Only the everyday folders the user picked, as deep as Organize reads; never code folders.
  const roots = await everydayRoots(access?.folders ?? [], where);
  const folders = [...roots.keys()];
  const found: { path: string; bytes: number; mtime: Date }[] = [];
  for (const [f, k] of roots) walk(f, levelsBelow(k), found);
  const picked =
    kind === 'credential-file'
      ? found.filter((x) => CREDENTIAL.test(basename(x.path)) && x.bytes < 64 * 1024)
      : found.sort((a, b) => b.bytes - a.bytes).slice(0, 30);
  g.uuliHelpPaths!.clear();
  return picked.map((x) => {
    const id = createHash('sha1').update(x.path).digest('hex').slice(0, 16);
    g.uuliHelpPaths!.set(id, x.path);
    // The system's separator: Windows writes `\` between folders.
    const under = folders.find((f) => x.path.startsWith(f + sep));
    return {
      id,
      name: basename(x.path),
      folder: under ? basename(under) : '',
      bytes: x.bytes,
      modified: x.mtime.toISOString()
    };
  });
}

/** Open Finder with the file selected. Only a file from the last list. */
export async function showInFinder(id: string): Promise<boolean | Unavailable> {
  const path = g.uuliHelpPaths!.get(id);
  if (!path) return false;
  return showInFolder(path);
}
