// Files: names, types, sizes, dates and download sites of the files in the
// folders the user picked, plus media metadata (durations, pixel sizes, camera
// model, how many authors) from Spotlight on the Mac and the Windows Search index
// on Windows. With the documents switch on, it also reads the text of documents
// outside code repositories, for topics on this Mac.
import { basename, dirname, join, sep } from 'node:path';
import { dayOf, monthOf, type MissedWhy, type RawItem } from '@uuli/contract';
import {
  available,
  cloudOnly,
  downloadMarks,
  indexedDetails,
  os,
  type MediaDetails
} from '@uuli/platform';
import { mapLimit } from '../util/exec.ts';
import {
  DAY_MS,
  cloudNotRead,
  exists,
  fmt,
  list,
  missedWhy,
  noFolderRead,
  statOrNull,
  tildePath,
  type ListFailure
} from '../util/fs.ts';
import { registrableDomain, registrableName, splitExt, tokensFromName, hostOf } from '../tokens.ts';
import { isCredentialFile } from '../guard.ts';
import { aiWritten, inTitlesOnly } from '../util/never-read.ts';
import { ScanSkipped, type ScanContext, type Scanner } from '../types.ts';
import { mdlsMulti } from './apps.ts';
import {
  DOC_KIND,
  MAX_DOC_BYTES,
  PREFERRED_DOC,
  extractText,
  readableKind,
  wordCount
} from './documents.ts';

const NEWEST_FILES = 300;
const MAX_FILES = 20_000;
const WHERE_FROMS_LIMIT = 3_000;
const MONTHS = 24;
export const MAX_DOCS = 1_500;
/** Stop starting new documents after this long, so the whole scan stays quick. */
export const DOC_BUDGET_MS = 45_000;
const EVERYDAY_FOLDERS = new Set(['documents', 'desktop', 'downloads']);

/** Bundles that are folders on disk but files to a person. */
const BUNDLE_EXT = new Set([
  'app',
  'pages',
  'numbers',
  'key',
  'rtfd',
  'band',
  'logicx',
  'fcpbundle',
  'imovielibrary',
  'photoslibrary',
  'sketch',
  'scriv',
  'playground',
  'xcodeproj',
  'bundle',
  'pkg',
  'mpkg'
]);

const TYPES: [string, string][] = [
  ['audio', 'wav mp3 m4a aac flac aiff aif ogg opus mid midi band logicx alac caf'],
  ['video', 'mp4 mov m4v avi mkv webm fcpbundle imovielibrary'],
  ['image', 'png jpg jpeg gif heic webp tiff tif bmp raw cr2 nef dng svg ico'],
  ['design', 'psd ai fig sketch xd afdesign afphoto indd eps procreate'],
  ['document', 'pdf doc docx pages rtf rtfd txt md odt tex epub mobi scriv'],
  ['spreadsheet', 'xls xlsx numbers csv tsv ods'],
  ['slides', 'ppt pptx key odp'],
  ['archive', 'zip tar gz tgz bz2 xz 7z rar'],
  ['installer', 'dmg pkg mpkg app iso exe msi'],
  ['code', 'js ts py rb go rs swift java kt c h cpp sh json yaml yml toml html css ipynb sql'],
  ['3d', 'stl 3mf obj step stp f3d f3z gcode blend fbx usdz scad'],
  ['font', 'ttf otf woff woff2'],
  ['key', 'p8 pem p12 pfx cer crt der kdbx']
];
const TYPE_OF = new Map<string, string>();
for (const [type, exts] of TYPES) for (const e of exts.split(' ')) TYPE_OF.set(e, type);

export function fileType(ext: string): string {
  return TYPE_OF.get(ext.toLowerCase()) ?? 'other';
}

/** How deep to list: 1 means only what sits directly in the folder. */
export function folderDepth(folder: string): number {
  const name = basename(folder).toLowerCase();
  if (name === 'documents') return 2;
  return 1;
}

/** The site a download came from, from Spotlight's kMDItemWhereFroms list (`siteFromUrls`). */
export function siteFromWhereFroms(raw: string): string | null {
  const urls = [...raw.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1]);
  if (urls.length === 0 && /^https?:\/\//.test(raw.trim())) urls.push(raw.trim());
  return siteFromUrls(urls);
}

/**
 * The site a download came from, given the file's own URL and then the page it was saved from
 * (the Mac's kMDItemWhereFroms order; Windows' HostUrl and ReferrerUrl). The page wins over the
 * file's own URL, so a file served from a CDN still credits the site. Domains only.
 */
export function siteFromUrls(urls: (string | null)[]): string | null {
  const hosts = urls.map((u) => (u ? hostOf(u) : null)).filter((h): h is string => h !== null);
  const host = hosts[1] ?? hosts[0];
  return host ? registrableDomain(host) : null;
}

export interface FoundFile {
  path: string;
  folder: string;
  name: string;
  ext: string;
  bytes: number;
  at: number;
  /** Last modified, for documents: newest first means newest edit. */
  mtime: number;
  site: string | null;
  /** Inside a code repository (a folder holding .git): never read as a document. */
  inRepo: boolean;
  bundle: boolean;
  media?: Record<string, string | number>;
}

/** True when `folder` or a folder above it (up to home) holds a .git folder. */
async function insideRepo(folder: string, home: string): Promise<boolean> {
  let dir = folder;
  for (let i = 0; i < 12; i++) {
    if (await exists(join(dir, '.git'))) return true;
    const up = dirname(dir);
    if (up === dir || dir === home) return false;
    dir = up;
  }
  return false;
}

const NEVER_READ_SEGMENTS = new Set(['node_modules', '.git']);

/** Paths we never read text from, even when listed: dependency folders and app bundles. */
export function unreadablePath(path: string): boolean {
  return path
    .split(sep)
    .some((seg) => NEVER_READ_SEGMENTS.has(seg) || seg.endsWith('.app') || seg.endsWith('.bundle'));
}

/** Spotlight's array output, "(\n  \"a\",\n  \"b\"\n)", counted. */
export function countList(raw: string): number {
  const t = raw.trim();
  if (!t) return 0;
  if (!t.startsWith('(')) return 1;
  return t
    .slice(1, -1)
    .split(/,\s*\n/)
    .map((x) => x.trim())
    .filter(Boolean).length;
}

const MEDIA_ATTRS = [
  'kMDItemWhereFroms',
  'kMDItemDurationSeconds',
  'kMDItemPixelWidth',
  'kMDItemPixelHeight',
  'kMDItemAcquisitionModel',
  'kMDItemAuthors'
];

/** Media facts from one Spotlight row (`keepMedia`). */
export function mediaFacts(row: string[], type: string): Record<string, string | number> {
  const num = (v: string | undefined) => {
    const n = Number.parseFloat((v ?? '').trim());
    return Number.isFinite(n) && n > 0 ? n : undefined;
  };
  return keepMedia(
    {
      durationSec: num(row[1]),
      width: num(row[2]),
      height: num(row[3]),
      device: (row[4] ?? '').trim().replace(/^"|"$/g, ''),
      authors: countList(row[5] ?? '')
    },
    type
  );
}

/**
 * The media facts a file item keeps, from Spotlight on the Mac or the Windows Search index: a
 * length for audio and video, a pixel size and a camera for pictures and video, an author count
 * for any file. Never GPS, never author names.
 */
export function keepMedia(details: MediaDetails, type: string): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  const { durationSec, width, height, device, authors } = details;
  if (durationSec && (type === 'audio' || type === 'video'))
    out.durationSec = Math.round(durationSec);
  if (width && height && (type === 'image' || type === 'video')) {
    out.width = Math.round(width);
    out.height = Math.round(height);
  }
  if (device && (type === 'image' || type === 'video')) out.device = device;
  if (authors && authors > 0) out.authors = authors;
  return out;
}

/**
 * Download sites and media details on Windows: the site from each file's Mark of the Web, the
 * details from the Windows Search index, asked at the same time.
 */
async function windowsDetails(files: FoundFile[], log: (msg: string) => void): Promise<void> {
  const paths = files.map((f) => f.path);
  const [marks, details] = await Promise.all([downloadMarks(paths), indexedDetails(paths)]);
  // An unknown mark (kept only in the cloud, or not readable) means no site for that file, as a
  // Mac file Spotlight has nothing for; the log counts them.
  if (marks.unknown.size > 0)
    log(`Could not read where ${fmt(marks.unknown.size)} files were downloaded from`);
  if (!details) log('Windows Search did not answer, so no photo, video or document details');
  for (const f of files) {
    const mark = marks.marks.get(f.path);
    f.site = mark ? siteFromUrls([mark.hostUrl, mark.referrerUrl]) : null;
    const media = keepMedia(details?.get(f.path) ?? {}, fileType(f.ext));
    if (Object.keys(media).length > 0) f.media = media;
  }
}

/**
 * Lists `folder` into `out`. A subfolder that cannot be listed, and the folder whose files
 * `MAX_FILES` leaves out, go to `missed`; the folder's own failure is the result.
 */
async function listFiles(
  folder: string,
  out: FoundFile[],
  opts: {
    maxDepth: number;
    inRepo: boolean;
    bornBy: Date;
    missed: (path: string, why: MissedWhy) => void;
  }
): Promise<'ok' | ListFailure> {
  const { maxDepth, bornBy } = opts;
  let capped = false;
  const walk = async (
    dir: string,
    depth: number,
    parentInRepo: boolean
  ): Promise<'ok' | ListFailure> => {
    const r = await list(dir);
    if (!r.ok) return r.reason;
    const inRepo = parentInRepo || r.entries.some((e) => e.name === '.git');
    const files: { path: string; name: string; bundle: boolean }[] = [];
    const subdirs: string[] = [];
    for (const e of r.entries) {
      if (e.name.startsWith('.') || e.name === 'Icon\r') continue;
      const path = join(dir, e.name);
      const ext = splitExt(e.name).ext;
      if (e.isFile()) files.push({ path, name: e.name, bundle: false });
      else if (e.isDirectory() && BUNDLE_EXT.has(ext))
        files.push({ path, name: e.name, bundle: true });
      else if (e.isDirectory() && depth + 1 < maxDepth) subdirs.push(path);
    }
    await mapLimit(files, 32, async (f) => {
      if (out.length >= MAX_FILES) {
        if (!capped) opts.missed(folder, 'cap');
        capped = true;
        return;
      }
      const s = await statOrNull(f.path);
      if (!s) return;
      const born = s.birthtimeMs > 0 ? s.birthtimeMs : s.mtimeMs;
      // A file born after the scan's now is not listed, so a scan at a past day never sees it,
      // and neither do the counts or the documents picked from this list.
      if (born > bornBy.getTime()) return;
      out.push({
        path: f.path,
        folder,
        name: f.name,
        ext: splitExt(f.name).ext,
        bytes: f.bundle ? 0 : s.size,
        at: born,
        mtime: s.mtimeMs,
        site: null,
        inRepo,
        bundle: f.bundle
      });
    });
    for (const d of subdirs) {
      const r = await walk(d, depth + 1, inRepo);
      const why = r === 'ok' ? null : missedWhy(r);
      if (why) opts.missed(d, why);
    }
    return 'ok';
  };
  return walk(folder, 0, opts.inRepo);
}

function verbFor(folder: string): string {
  const name = basename(folder).toLowerCase();
  if (name === 'downloads') return 'Downloaded';
  if (name === 'desktop') return 'Put on the Desktop';
  return 'Saved';
}

export const filesScanner: Scanner = {
  kind: 'files',
  label: 'Your files',
  reads:
    os === 'linux'
      ? 'Names, types, sizes and dates in the folders you choose. With Inside documents on, text from supported documents, including PDFs with selectable text.'
      : 'Names, types, sizes and dates of files in the folders you pick, the site each download came from, and media details such as length and camera. With documents on, the text of your documents (not code), read on this computer only.',
  async run(ctx: ScanContext): Promise<RawItem[]> {
    const found: FoundFile[] = [];
    let readable = 0;
    const failures: ListFailure[] = [];
    const missed = (path: string, why: MissedWhy) => ctx.missed(tildePath(path, ctx.home), why);
    for (const folder of ctx.folders) {
      const status = await listFiles(folder, found, {
        maxDepth: folderDepth(folder),
        inRepo: await insideRepo(folder, ctx.home),
        bornBy: ctx.now,
        missed
      });
      if (status === 'ok') readable++;
      else failures.push(status);
      const why = status === 'ok' ? null : missedWhy(status);
      if (why) missed(folder, why);
    }
    if (readable === 0) throw new ScanSkipped(noFolderRead(failures));

    found.sort((a, b) => b.at - a.at);

    // Download sites and media details for the newest files: batched through Spotlight on the
    // Mac; on Windows from the Mark of the Web and the Windows Search index. Where neither exists
    // nothing is asked, and no file has a site or media details.
    if (available('file-details') && os === 'win32') {
      await windowsDetails(found.slice(0, WHERE_FROMS_LIMIT), ctx.log);
    } else if (available('file-details')) {
      const withSites = found.slice(0, WHERE_FROMS_LIMIT);
      const rows = await mdlsMulti(
        MEDIA_ATTRS,
        withSites.map((f) => f.path)
      );
      withSites.forEach((f, i) => {
        const row = rows[i] ?? [];
        f.site = siteFromWhereFroms(row[0] ?? '');
        const media = mediaFacts(row, fileType(f.ext));
        if (Object.keys(media).length > 0) f.media = media;
      });
    }

    const items: RawItem[] = [];
    for (const f of found.slice(0, NEWEST_FILES)) {
      const type = fileType(f.ext);
      const when = dayOf(f.at);
      const from = f.site ? ` from ${f.site}` : '';
      const key = tildePath(f.path, ctx.home);
      items.push({
        source: 'files',
        kind: 'file',
        key,
        label: f.name,
        // The folder it is in, so an answer can say where it was saved.
        text: `${verbFor(f.folder)} ${when}: ${f.name} (${type})${from}, in ${dirname(key)}.`,
        weight: 1,
        at: new Date(f.at).toISOString(),
        facts: {
          ext: f.ext || null,
          type,
          bytes: f.bytes,
          folder: basename(f.folder),
          site: f.site,
          ...f.media
        },
        tokens: tokensFromName(f.name)
      });
    }
    items.push(...mediaItems(found));

    const recentCutoff = ctx.now.getTime() - 60 * DAY_MS;
    const byExt = new Map<string, { count: number; recent: number; last: number }>();
    const bySite = new Map<string, { count: number; recent: number; last: number }>();
    const byMonth = new Map<string, number>();
    const byFolder = new Map<string, { count: number; bytes: number }>();
    const bump = (
      m: Map<string, { count: number; recent: number; last: number }>,
      k: string,
      at: number
    ) => {
      const v = m.get(k) ?? { count: 0, recent: 0, last: 0 };
      v.count++;
      if (at >= recentCutoff) v.recent++;
      v.last = Math.max(v.last, at);
      m.set(k, v);
    };
    for (const f of found) {
      bump(byExt, f.ext || '(none)', f.at);
      if (f.site) bump(bySite, f.site, f.at);
      const month = monthOf(f.at);
      byMonth.set(month, (byMonth.get(month) ?? 0) + 1);
      const fo = byFolder.get(f.folder) ?? { count: 0, bytes: 0 };
      fo.count++;
      fo.bytes += f.bytes;
      byFolder.set(f.folder, fo);
    }

    for (const [folder, v] of byFolder) {
      items.push({
        source: 'files',
        kind: 'folder',
        key: tildePath(folder, ctx.home),
        label: basename(folder),
        text: `${basename(folder)} holds ${fmt(v.count)} files.`,
        weight: v.count,
        facts: { files: v.count, bytes: v.bytes }
      });
    }
    for (const [ext, v] of [...byExt].sort((a, b) => b[1].count - a[1].count)) {
      const label = ext === '(none)' ? 'no extension' : `.${ext}`;
      items.push({
        source: 'files',
        kind: 'file-type',
        key: ext,
        label,
        text: `${fmt(v.count)} ${label} files (${fileType(ext)}), ${fmt(v.recent)} in the last 60 days.`,
        weight: v.count,
        at: new Date(v.last).toISOString(),
        facts: { count: v.count, last60d: v.recent, type: fileType(ext) }
      });
    }
    for (const [site, v] of [...bySite].sort((a, b) => b[1].count - a[1].count)) {
      const name = registrableName(site);
      items.push({
        source: 'files',
        kind: 'download-site',
        key: site,
        label: site,
        text: `Downloaded ${fmt(v.count)} files from ${site}, ${fmt(v.recent)} in the last 60 days.`,
        weight: v.count,
        at: new Date(v.last).toISOString(),
        facts: { count: v.count, last60d: v.recent },
        tokens: /[a-z]/.test(name) ? [name] : []
      });
    }
    const months = [...byMonth].sort((a, b) => (a[0] < b[0] ? 1 : -1)).slice(0, MONTHS);
    for (const [month, count] of months) {
      items.push({
        source: 'files',
        kind: 'file-month',
        key: month,
        label: month,
        text: `${fmt(count)} files added in ${month}.`,
        weight: count,
        facts: { count }
      });
    }

    // A folder set to titles and dates only is listed above and never opened here.
    if (ctx.deep.documents)
      items.push(
        ...(await readDocuments(
          found.filter((f) => !inTitlesOnly(f.path, ctx.titlesOnly)),
          ctx
        ))
      );
    return items;
  },
  summarize(items) {
    const files = items
      .filter((i) => i.kind === 'folder')
      .reduce((n, i) => n + Number(i.facts?.files ?? 0), 0);
    const docs = items.filter((i) => i.kind === 'doc').length;
    return docs > 0
      ? `Read ${fmt(files)} file names and the text of ${fmt(docs)} documents`
      : `Read ${fmt(files)} file names`;
  }
};

/** Hours of audio and video, and which cameras and phones took the pictures. */
export function mediaItems(found: FoundFile[]): RawItem[] {
  const items: RawItem[] = [];
  const byType = new Map<string, { files: number; secs: number }>();
  const byDevice = new Map<string, { photos: number; videos: number }>();
  for (const f of found) {
    if (!f.media) continue;
    const type = fileType(f.ext);
    if (typeof f.media.durationSec === 'number') {
      const v = byType.get(type) ?? { files: 0, secs: 0 };
      v.files++;
      v.secs += f.media.durationSec;
      byType.set(type, v);
    }
    if (typeof f.media.device === 'string') {
      const v = byDevice.get(f.media.device) ?? { photos: 0, videos: 0 };
      if (type === 'video') v.videos++;
      else v.photos++;
      byDevice.set(f.media.device, v);
    }
  }
  for (const [type, v] of byType) {
    const hours = Math.round((v.secs / 3600) * 10) / 10;
    items.push({
      source: 'files',
      kind: 'media',
      key: type,
      label: `${type} length`,
      text: `${fmt(v.files)} ${type} files in the picked folders, ${hours} hours in all.`,
      weight: v.files,
      facts: { files: v.files, hours }
    });
  }
  for (const [device, v] of [...byDevice].sort(
    (a, b) => b[1].photos + b[1].videos - (a[1].photos + a[1].videos)
  )) {
    items.push({
      source: 'files',
      kind: 'camera',
      key: device,
      label: device,
      text: `${fmt(v.photos)} pictures and ${fmt(v.videos)} videos here were taken with a ${device}.`,
      weight: v.photos + v.videos,
      facts: { photos: v.photos, videos: v.videos },
      tokens: tokensFromName(device, 3)
    });
  }
  return items;
}

/**
 * Which documents to read: never in a repo, a dependency folder or an app,
 * never a secrets file, never over 50 MB, never a kind whose text this system
 * cannot read (`readableKind`). Documents, Desktop and Downloads
 * first, then PDF, Word, RTF and text before Markdown, then newest first.
 */
export function pickDocuments(found: FoundFile[], cap = MAX_DOCS): FoundFile[] {
  const candidates = found.filter((f) => {
    const kind = readableKind(f.ext);
    if (!kind || f.bundle || f.inRepo || f.bytes > MAX_DOC_BYTES || f.bytes === 0) return false;
    if (unreadablePath(f.path) || aiWritten(f.path)) return false;
    const probe: RawItem = {
      source: 'files',
      kind: 'file',
      key: f.path,
      label: f.name,
      text: '',
      weight: 0,
      facts: { bytes: f.bytes }
    };
    return !isCredentialFile(probe);
  });
  const tier = (f: FoundFile) =>
    (EVERYDAY_FOLDERS.has(basename(f.folder).toLowerCase()) ? 0 : 2) +
    (PREFERRED_DOC.has(DOC_KIND[f.ext]) ? 0 : 1);
  candidates.sort((a, b) => tier(a) - tier(b) || b.mtime - a.mtime);
  return candidates.slice(0, cap);
}

/**
 * The text of the documents `pickDocuments` chooses. A file kept online only (OneDrive on
 * Windows) is never opened, since opening it downloads it; it does not use up the cap. Tests
 * pass their own `findCloudOnly`.
 */
export async function readDocuments(
  found: FoundFile[],
  ctx: ScanContext,
  findCloudOnly: typeof cloudOnly = cloudOnly
): Promise<RawItem[]> {
  const candidates = pickDocuments(found, Infinity);
  const online = await findCloudOnly(candidates.map((f) => f.path));
  const offline = candidates.filter((f) => !online.has(f.path));
  if (offline.length > MAX_DOCS) ctx.missed('Documents', 'cap');
  const picked = offline.slice(0, MAX_DOCS);
  const started = Date.now();
  let skippedForTime = 0;
  let unreadable = 0;
  const read = await mapLimit(picked, 4, async (f): Promise<RawItem | null> => {
    if (Date.now() - started > DOC_BUDGET_MS) {
      skippedForTime++;
      return null;
    }
    const doc = await extractText(f.path, f.ext);
    if (!doc) {
      unreadable++;
      return null;
    }
    const kind = DOC_KIND[f.ext];
    const words = wordCount(doc.text);
    const facts: Record<string, string | number> = {
      type: kind,
      words,
      folder: basename(f.folder)
    };
    if (doc.pages) facts.pages = doc.pages;
    // Pages read from a scan by macOS's text recognition, so an answer can say so.
    if (doc.scanned) facts.scanned = doc.scanned;
    const how = doc.scanned ? ' from a scan' : '';
    return {
      source: 'files',
      kind: 'doc',
      key: tildePath(f.path, ctx.home),
      label: f.name,
      text: `A ${kind === 'sheet' ? 'spreadsheet' : `${kind} document`} in ${basename(f.folder)}, about ${fmt(words)} words read${how}.`,
      weight: 1,
      at: new Date(f.mtime).toISOString(),
      facts,
      tokens: tokensFromName(f.name),
      body: doc.text
    };
  });
  if (skippedForTime > 0) {
    ctx.log(`${fmt(skippedForTime)} documents left unread to keep the scan quick`);
    ctx.missed('Documents', 'timeout');
  }
  if (unreadable > 0) ctx.log(`${fmt(unreadable)} documents had no readable text`);
  if (online.size > 0)
    ctx.log(cloudNotRead('documents', online.size, { checkFailed: online.failed }));
  const repoDocs = found.filter((f) => f.inRepo && DOC_KIND[f.ext]).length;
  if (repoDocs > 0) ctx.log(`${fmt(repoDocs)} documents inside code repositories were not read`);
  return read.filter((d): d is RawItem => d !== null);
}
