// Windows and Linux use the local OCR worker below. Mac uses Vision
// through the helper `uuli-read-scan` (apps/desktop/helpers/read-scan.swift). Offline: nothing
// leaves the Mac. Used for a PDF page with no text in it (the documents reader) and for an image
// the user asks about (a chat's read_file). At most `SCAN_PAGES` pages and `SCAN_MS` per file.
// docs/decisions/2026-12-08_uuli-reads-scans-on-the-mac.md
//
// Where the helper comes from: Uuli.app carries it at <resources>/server/bin/uuli-read-scan. In
// development and in a test copy it is built once with swiftc from the source above into
// ~/Library/Caches/Uuli/helpers, named by the source's hash, so a changed source builds anew.
//
// Results are kept by the file's hash in Uuli's data folder (`scans/`), so a scan read once is not
// read again; the text is guarded where it is used, like any document text.
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { Worker } from 'node:worker_threads';
import { createRequire } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { os, available, dataDir } from '@uuli/platform';
import { run } from '../util/exec.ts';

/** The most pages of one file read from a scan. */
export const SCAN_PAGES = 20;
/** The most time one file's scan may take. */
export const SCAN_MS = 30_000;
/** Images whose words Uuli reads when the user asks about one. */
export const SCAN_IMAGE_EXT = new Set([
  'png',
  'jpg',
  'jpeg',
  ...(os === 'darwin' ? ['heic', 'heif'] : []),
  'tif',
  'tiff'
]);
/** A PDF page with fewer letters and digits than this has no text layer worth the name. */
export const BARE_PAGE_CHARS = 20;
/** How many files are read at once: Vision uses the whole Neural Engine for one. */
const AT_ONCE = 2;
/** Bumped when the helper's answer changes shape, so old kept results are not used. */
const RESULT_VERSION = 1;

/** One read: the words of each page read, and why it stopped early, if it did. */
export interface ScanRead {
  kind: 'pdf' | 'image';
  pageCount: number;
  pages: { page: number; text: string }[];
  stopped?: 'time' | 'pages';
}

/** How many letters and digits a text holds. */
export const letters = (text: string): number => text.match(/[\p{L}\p{N}]/gu)?.length ?? 0;

/** True when a PDF page's own text is too little to be its words: a scan, or a picture of one. */
export function barePage(text: string): boolean {
  return letters(text) < BARE_PAGE_CHARS;
}

// ---------------------------------------------------------------------------------------------
// The helper

const SOURCE = join('apps', 'desktop', 'helpers', 'read-scan.swift');
let built: Promise<string | null> | null = null;

/** The helper's source in this checkout, looked for above the working folder and this file. */
function sourceFile(): string | null {
  const starts = [process.cwd(), import.meta.dirname].filter((s): s is string => !!s);
  for (const start of starts) {
    let dir = resolve(start);
    for (;;) {
      const candidate = join(dir, SOURCE);
      if (existsSync(candidate)) return candidate;
      const up = dirname(dir);
      if (up === dir) break;
      dir = up;
    }
  }
  return null;
}

/** Builds the helper once into the cache folder; null without swiftc or a source. */
async function buildHelper(): Promise<string | null> {
  const src = sourceFile();
  if (!src) return null;
  const hash = createHash('sha256')
    .update(await readFile(src))
    .digest('hex')
    .slice(0, 12);
  const dir = join(homedir(), 'Library', 'Caches', 'Uuli', 'helpers');
  const bin = join(dir, `uuli-read-scan-${hash}`);
  if (existsSync(bin)) return bin;
  await mkdir(dir, { recursive: true });
  // Built under a name of its own and moved into place, so two copies building at once never
  // run a half-written file.
  const part = `${bin}.${process.pid}.part`;
  const r = await run('swiftc', ['-O', '-target', 'arm64-apple-macos13.0', '-o', part, src], {
    timeoutMs: 180_000
  });
  if (!r.ok) {
    await rm(part, { force: true });
    console.error('uuli: could not build the scan reader', r.stderr.slice(0, 300));
    return null;
  }
  await rename(part, bin);
  return bin;
}

/**
 * The helper to run: `UULI_SCAN_HELPER` when set (tests), the app's own copy, else one built from
 * this checkout's source. Null off the Mac, or with no copy and no swiftc.
 */
export async function scanHelper(env: NodeJS.ProcessEnv = process.env): Promise<string | null> {
  if (os !== 'darwin' || !available('scan-text')) return null;
  if (env.UULI_SCAN_HELPER) return existsSync(env.UULI_SCAN_HELPER) ? env.UULI_SCAN_HELPER : null;
  // Daily and Fresh Dev point UULI_RESOURCES at the checkout, which has no staged server.
  const dev = env.VITE_UULI_DESKTOP_DEV === 'daily' || env.VITE_UULI_DESKTOP_DEV === 'fresh';
  if (env.UULI_RESOURCES && !dev) {
    const bin = join(env.UULI_RESOURCES, 'server', 'bin', 'uuli-read-scan');
    return existsSync(bin) ? bin : null;
  }
  const pending = (built ??= buildHelper().catch(() => null));
  const helper = await pending;
  if (!helper && built === pending) built = null;
  return helper;
}

// ---------------------------------------------------------------------------------------------
// Kept results

/** Where kept results live: Uuli's data folder, as the app and every copy name it. */
function keptDir(env: NodeJS.ProcessEnv = process.env): string {
  const home = env.UULI_HOME || dataDir(env.UULI_APP === '1' ? 'Uuli' : 'Uuli (dev)');
  return join(home, 'scans');
}

function keptKey(bytes: Buffer, pages: number[] | undefined, languages: string[] | undefined) {
  return createHash('sha256')
    .update(bytes)
    .update(
      `\u0000${RESULT_VERSION}\u0000${pages?.join(',') ?? ''}\u0000${languages?.join(',') ?? ''}`
    )
    .digest('hex');
}

function parse(raw: string): ScanRead | null {
  try {
    const v = JSON.parse(raw) as Record<string, unknown>;
    if (v.ok !== true || !Array.isArray(v.pages)) return null;
    const pages = v.pages.flatMap((p: unknown) => {
      const o = p as { page?: unknown; text?: unknown };
      return typeof o?.page === 'number' && typeof o.text === 'string'
        ? [{ page: o.page, text: o.text }]
        : [];
    });
    return {
      kind: v.kind === 'image' ? 'image' : 'pdf',
      pageCount: typeof v.pageCount === 'number' ? v.pageCount : pages.length,
      pages,
      ...(v.stopped === 'time' || v.stopped === 'pages' ? { stopped: v.stopped } : {})
    };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------------------------
// Reading

// A worker sees only the checked byte snapshot, never the original path.
// Bound rasterization and recognition together and discard timed-out results.
async function portableScan(bytes: Buffer, pages?: number[]): Promise<ScanRead | null> {
  const file = join(
    dirname(createRequire(import.meta.url).resolve('@uuli/funnel')),
    'scanners',
    'scan-worker.mjs'
  );
  const dir = await mkdtemp(join(tmpdir(), 'uuli-ocr-'));
  try {
    const worker = new Worker(file, {
      workerData: { bytes, dir, pages, maxPages: SCAN_PAGES },
      resourceLimits: { maxOldGenerationSizeMb: 256 }
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await new Promise<ScanRead | null>((resolve) => {
        let result: ScanRead | null = null;
        timer = setTimeout(
          () => resolve(result?.pages.length ? { ...result, stopped: 'time' } : null),
          SCAN_MS
        );
        worker.on('message', (message) => {
          if (message.failed) resolve(null);
          else if (message.kind)
            result = { kind: message.kind, pageCount: message.pageCount, pages: [] };
          else if (result && message.page) result.pages.push(message);
          else if (result && message.done)
            resolve(message.limited ? { ...result, stopped: 'pages' } : result);
        });
        worker.once('error', () => resolve(null));
        worker.once('exit', () => resolve(null));
      });
    } finally {
      clearTimeout(timer);
      await worker.terminate();
    }
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}

let running = 0;
const waiting: (() => void)[] = [];
async function turn<T>(fn: () => Promise<T>): Promise<T> {
  if (running >= AT_ONCE) await new Promise<void>((go) => waiting.push(go));
  running++;
  try {
    return await fn();
  } finally {
    running--;
    waiting.shift()?.();
  }
}

/**
 * The words in a scanned PDF's pages (`pages`, 1 first; else its first pages) or in an image,
 * read on this device. Null when this device cannot read scans or the file cannot be read. A read that
 * hit the time cap is not kept, so the next asks again.
 */
export async function readScan(
  path: string,
  opts: { pages?: number[]; languages?: string[]; env?: NodeJS.ProcessEnv } = {}
): Promise<ScanRead | null> {
  const env = opts.env ?? process.env;
  const bin = os === 'darwin' ? await scanHelper(env) : null;
  if (!available('scan-text') || (os === 'darwin' && !bin)) return null;
  const pages = opts.pages?.slice(0, SCAN_PAGES);
  if (pages && !pages.length) return null;
  const limit = 50 * 1024 * 1024;
  if (!bin) {
    const file = await stat(path).catch(() => null);
    if (!file?.isFile() || file.size < 5 || file.size > limit) return null;
  }
  const bytes = await readFile(path).catch(() => null);
  if (!bytes || (!bin && (bytes.length < 5 || bytes.length > limit))) return null;
  const kept = join(
    keptDir(env),
    `${bin ? '' : 'eng-v1-'}${keptKey(bytes, pages, opts.languages)}.json`
  );
  const hit = await readFile(kept, 'utf8').catch(() => null);
  if (hit) {
    const read = parse(hit);
    if (read) return read;
  }
  const request = {
    path,
    maxPages: SCAN_PAGES,
    seconds: SCAN_MS / 1000,
    ...(pages ? { pages } : {}),
    ...(opts.languages?.length ? { languages: opts.languages } : {})
  };
  const read = await turn(async () => {
    if (!bin) return portableScan(bytes, pages).catch(() => null);
    const r = await run(bin, [], {
      input: JSON.stringify(request),
      // The helper stops itself at the cap; this is for one that hangs.
      timeoutMs: SCAN_MS + 5_000,
      maxBuffer: 16 * 1024 * 1024
    });
    return parse(r.stdout.trim());
  });
  if (!read) return null;
  if (read.stopped !== 'time') {
    await mkdir(dirname(kept), { recursive: true, mode: 0o700 }).catch(() => {});
    await writeFile(kept, JSON.stringify({ ok: true, ...read }), { mode: 0o600 }).catch(() => {});
  }
  return read;
}
