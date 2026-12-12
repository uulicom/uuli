// Organize's plan: groups of files in the picked everyday folders, each with a title, a reason
// and an action. Names, sizes and dates only; nothing moves until a yes to a group (`apply.ts`).
// Paths stay on the server: the page gets ids.
import { createHash, randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { type AccessChoice, DAY_MS, type Guardrail, monthOf } from '@uuli/contract';
import { credentialName, decideText, rulesFor, tokensFromName } from '@uuli/funnel';
import { memory } from '@uuli/memory';
import { onScale } from '@uuli/models';
import type { ActionView, FileView, GroupKind, GroupView, PlanView } from '#lib/organize/types.ts';
import { isScratchCopy, NO_HOME, readHome } from '../homes.ts';
import { accountFullName, isUnavailable } from '@uuli/platform';
import {
  everydayRoots,
  homeRelative,
  installedApps,
  scanFolders,
  type Everyday,
  type FileEntry
} from './scan.ts';
import { here } from '../words.ts';

/** Never propose touching a file younger than this, unless it is a second copy. */
export const MIN_AGE_DAYS = 30;
/** Big media nobody has opened or changed for this long. */
export const STALE_MEDIA_DAYS = 180;
export const BIG_MEDIA_BYTES = 100 * 1024 * 1024;
/** A file name and a topic or project agree from this similarity up (bge-small). */
export const TOPIC_MATCH = 0.72;
/** ...and only when the best match beats the next one by this much. */
export const TOPIC_MARGIN = 0.06;
/** A topic folder needs this many files that agree. */
export const TOPIC_MIN_FILES = 3;
/** Names embedded for topics, newest first. */
const TOPIC_CANDIDATES = 1500;

const VIDEO = new Set(['mov', 'mp4', 'm4v', 'mkv', 'avi', 'webm']);
const AUDIO = new Set(['mp3', 'wav', 'aif', 'aiff', 'm4a', 'flac', 'caf']);
const IMAGE = new Set(['png', 'jpg', 'jpeg', 'heic', 'tif', 'tiff', 'gif']);
const INSTALLER = new Set(['dmg', 'pkg', 'mpkg', 'zip']);
const BUILD = new Set([
  'dmg',
  'pkg',
  'mpkg',
  'zip',
  'apk',
  'ipa',
  'exe',
  'msi',
  'deb',
  'rpm',
  'appimage',
  'jar',
  'vsix',
  'xip'
]);
const DOCUMENT = new Set([
  'pdf',
  'doc',
  'docx',
  'pages',
  'txt',
  'md',
  'rtf',
  'key',
  'ppt',
  'pptx',
  'xls',
  'xlsx',
  'numbers',
  'csv'
]);
const SCREENSHOT =
  /^(screenshot|screen shot|cleanshot|capture d.\s?écran|bildschirmfoto|schermafbeelding|captura de pantalla)\b/i;
/** Words too common to name a folder after. */
const GENERIC = new Set([
  'screenshot',
  'screen',
  'recording',
  'image',
  'photo',
  'document',
  'file',
  'files',
  'copy',
  'untitled',
  'download',
  'downloads',
  'final',
  'draft',
  'notes',
  'apple',
  'google',
  'microsoft',
  'chrome',
  'github',
  'claude',
  'openai',
  'invoice',
  'receipt',
  'report',
  'update',
  'version',
  'export',
  'backup',
  'archive',
  'desktop',
  'documents',
  'design',
  'images',
  'video',
  'audio',
  'music',
  'work',
  'project',
  'projects',
  'personal',
  'misc',
  'stuff',
  'test',
  'data'
]);

export interface PlanFile extends FileEntry {
  id: string;
  /** A guardrail hides this name: it never appears in a title, an example or the list. */
  private: boolean;
}

export interface PlanAction {
  kind: 'move' | 'trash';
  label: string;
  /** For a move: the shown destination ("Documents/Tidewick") and each file's folder. */
  dest?: string;
  dirs?: Map<string, string>;
}

export interface PlanGroup {
  id: string;
  kind: GroupKind;
  title: string;
  reason: string;
  files: PlanFile[];
  actions: PlanAction[];
}

export interface Plan {
  /** New for every build, so an approval of an older plan is refused. */
  id: string;
  at: string;
  home: string;
  /** The picked everyday folders: the only places a file may come from or go to. */
  roots: string[];
  groups: PlanGroup[];
  skipped: { cloud: number; unchecked: number; recent: number };
}

/** A topic or project Uuli already knows, as memory holds it. */
export interface KnownName {
  id: string;
  label: string;
  type: 'topic' | 'entity';
}

export interface PlanOptions {
  /** Absolute picked folders. Only the everyday ones count (`everydayRoots`). */
  folders: string[];
  now?: number;
  home?: string;
  /** App names in Applications; read from this Mac when left out. */
  apps?: string[];
  /** Guardrails to hide names by; the built-in ones when left out. */
  rules?: Guardrail[];
  /** Topics and projects to file things under. Needs `embed`. */
  known?: KnownName[];
  embed?: (texts: string[]) => Promise<number[][]>;
  /** What counts as big media; 100 MB unless a test says otherwise. */
  bigMediaBytes?: number;
  /** The user's own name words and home folder name: never a folder to file things under. */
  ownNames?: string[];
}

const shortId = (s: string, n = 16) => createHash('sha1').update(s).digest('hex').slice(0, n);
// On the English model's scale (`@uuli/models` `onScale`), so TOPIC_MATCH holds with either model.
const dot = (a: number[], b: number[]) => onScale(a.reduce((s, x, i) => s + x * b[i], 0));
const stemOf = (name: string, ext: string) => (ext ? name.slice(0, -(ext.length + 1)) : name);

/** A file name as words, for embedding: "tidewick_pitch-v3.pdf" gives "tidewick pitch v3". */
export function nameWords(name: string): string {
  return name
    .replace(/\.[a-z0-9]{1,8}$/i, '')
    .replace(/[_\-.+]+/g, ' ')
    .replace(/\b\d{5,}\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** "Slack-4.41.105-macOS-arm64.dmg" gives "slack". */
export function installerKey(name: string): string {
  return name
    .toLowerCase()
    .replace(/\.(dmg|pkg|mpkg|zip)$/, '')
    .replace(/[_\-.+()]+/g, ' ')
    .replace(/\bv?\d+(\s\d+)*\b/g, ' ')
    .replace(
      /\b(mac|macos|osx|darwin|arm64|aarch64|x64|x86|64|intel|universal|apple|silicon|installer|install|setup|latest|release|stable|beta|build|signed|app|dmg|pkg|for)\b/g,
      ' '
    )
    .replace(/[^a-z0-9]/g, '');
}

/** The installed app an installer is for, or null. */
export function appFor(name: string, apps: string[]): string | null {
  const key = installerKey(name);
  if (key.length < 3) return null;
  for (const app of apps) {
    const a = app.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (a.length < 3) continue;
    if (key === a || (a.length >= 4 && key.startsWith(a)) || (key.length >= 4 && a.startsWith(key)))
      return app;
  }
  return null;
}

const VERSION = /(^|[^a-z0-9])v?(\d+(?:\.\d+)+)(?![0-9])/i;

/** "Ringer-1.4.2.dmg" gives "ringer-*.dmg" and [1, 4, 2]; null without a dotted version. */
export function versionOf(name: string): { key: string; version: number[] } | null {
  const m = VERSION.exec(name);
  if (!m) return null;
  const key = (name.slice(0, m.index) + m[1] + '*' + name.slice(m.index + m[0].length))
    .toLowerCase()
    .replace(/ \(\d+\)(?=\.[a-z0-9]+$)/, '');
  if (key.replace(/[^a-z]/g, '').length < 3) return null;
  return { key, version: m[2].split('.').map(Number) };
}

function compareVersions(a: number[], b: number[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

/** "Report (1).pdf", "Report copy.pdf", "Report 2.pdf" give "Report.pdf". */
export function copyOf(name: string, ext: string): string | null {
  const stem = stemOf(name, ext);
  const m = /^(.+?)(?: \(\d+\)| copy(?: \d+)?| \d)$/.exec(stem);
  return m ? m[1] + (ext ? '.' + name.slice(-ext.length) : '') : null;
}

/** "Screen Recording at 10.00.00-lowres.mp4" gives "Screen Recording at 10.00.00". */
function lowresOf(name: string, ext: string): string | null {
  const stem = stemOf(name, ext);
  return /-lowres$/i.test(stem) ? stem.slice(0, -7) : null;
}

/** Which copy to keep: one filed in Documents beats one loose in Downloads. */
function keepRank(f: FileEntry): number {
  const order: Everyday[] = ['documents', 'pictures', 'videos', 'desktop', 'downloads'];
  return order.indexOf(f.rootKind) * 10 + (f.loose ? 1 : 0);
}

function titleCase(word: string): string {
  return word.charAt(0).toUpperCase() + word.slice(1);
}

/** A safe folder name for a topic or project, or null. */
function folderName(label: string, type: KnownName['type']): string | null {
  const clean = label
    .replace(/[/:\\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (clean.length < 3 || clean.length > 40 || clean.includes(',')) return null;
  if (clean.split(' ').length > 4) return null;
  return type === 'entity' ? titleCase(clean) : clean;
}

/** Build the plan. Reads names, sizes and dates; changes nothing. */
export async function buildPlan(opts: PlanOptions): Promise<Plan> {
  const now = opts.now ?? Date.now();
  const home = opts.home ?? readHome() ?? NO_HOME;
  // Only the everyday folders count, whatever else was picked.
  const roots = await everydayRoots(opts.folders, { home });
  const rootFor = (kind: Everyday) => [...roots].find(([, k]) => k === kind)?.[0];
  const rules = opts.rules ?? rulesFor('organize', []);
  const { files: entries, cloud, unchecked } = await scanFolders(roots);
  const files: PlanFile[] = entries.map((f) => {
    // Words joined to digits count on their own too: "Q3invoice.pdf" is as private as "Q3 invoice".
    const handles = ['~/' + homeRelative(f.path, home), ...tokensFromName(f.name)];
    const hidden =
      credentialName(f.name, f.bytes) ||
      decideText({ text: f.name, handles }, rules).action !== 'keep';
    return { ...f, id: shortId(f.path), private: hidden };
  });
  const old = (f: FileEntry) => now - f.touched >= MIN_AGE_DAYS * DAY_MS;
  const used = new Set<string>();
  const groups: PlanGroup[] = [];
  const add = (
    kind: GroupKind,
    key: string,
    title: string,
    reason: string,
    picked: PlanFile[],
    actions: PlanAction[]
  ) => {
    const fresh = picked.filter((f) => !used.has(f.path));
    if (fresh.length === 0) return;
    for (const f of fresh) used.add(f.path);
    fresh.sort((a, b) => b.bytes - a.bytes);
    groups.push({ id: shortId(`${kind}:${key}`, 12), kind, title, reason, files: fresh, actions });
  };
  const trash: PlanAction = { kind: 'trash', label: `Move to ${here.trash}` };

  // 1. Second copies: the same name and size twice, a "(1)" or "copy" of a file, a -lowres version.
  // These may be new: a second copy is never the only one.
  const byNameSize = new Map<string, PlanFile[]>();
  const byDirName = new Map<string, PlanFile>();
  for (const f of files) {
    const k = `${f.name.toLowerCase()}|${f.bytes}`;
    byNameSize.set(k, [...(byNameSize.get(k) ?? []), f]);
    byDirName.set(join(dirname(f.path), f.name).toLowerCase(), f);
  }
  const extra = new Map<string, PlanFile>();
  for (const same of byNameSize.values()) {
    if (same.length < 2) continue;
    const [keep, ...rest] = [...same].sort(
      (a, b) => keepRank(a) - keepRank(b) || a.birthtime - b.birthtime
    );
    for (const f of rest) if (f.loose && f.path !== keep.path) extra.set(f.path, f);
  }
  for (const f of files) {
    if (!f.loose || extra.has(f.path)) continue;
    const base = copyOf(f.name, f.ext);
    if (base) {
      const original = byDirName.get(join(dirname(f.path), base).toLowerCase());
      const elsewhere = byNameSize.get(`${base.toLowerCase()}|${f.bytes}`);
      if ((original && original.bytes === f.bytes) || elsewhere?.length) extra.set(f.path, f);
      continue;
    }
    const full = lowresOf(f.name, f.ext);
    if (full && VIDEO.has(f.ext)) {
      const original = [...VIDEO].some((e) =>
        byDirName.has(join(dirname(f.path), `${full}.${e}`).toLowerCase())
      );
      if (original) extra.set(f.path, f);
    }
  }
  const copies = [...extra.values()];
  const videos = copies.filter((f) => VIDEO.has(f.ext));
  const recordings =
    videos.filter((f) => /^screen recording/i.test(f.name)).length * 2 > videos.length;
  add(
    'duplicates',
    'recordings',
    recordings ? 'Screen recordings saved twice' : 'Videos saved twice',
    `Each one has a second copy or a low-res version. Uuli keeps the full copy and suggests the ${here.trash} for the extra one.`,
    videos,
    [trash]
  );
  add(
    'duplicates',
    'files',
    'Files saved twice',
    'Each one has the same name and size as another file in your folders. Uuli keeps one of each.',
    copies.filter((f) => !VIDEO.has(f.ext)),
    [trash]
  );

  // Everything below leaves new files alone and touches only loose files, never a filed one.
  const loose = files.filter((f) => f.loose && !used.has(f.path));
  const settled = loose.filter(old);

  // 2. Installers for apps already in Applications.
  const apps = opts.apps ?? installedApps();
  add(
    'installers',
    'installers',
    'Installers for apps you already have',
    'These apps are already in Applications, so their installers are not needed to run them.',
    settled.filter((f) => INSTALLER.has(f.ext) && appFor(f.name, apps)),
    [trash]
  );

  // 3. Older versions of the same build: keep the newest of each.
  const builds = new Map<string, { f: PlanFile; version: number[] }[]>();
  for (const f of loose) {
    if (!BUILD.has(f.ext) || used.has(f.path)) continue;
    const v = versionOf(f.name);
    if (v) builds.set(v.key, [...(builds.get(v.key) ?? []), { f, version: v.version }]);
  }
  const older: PlanFile[] = [];
  for (const list of builds.values()) {
    if (list.length < 2) continue;
    list.sort((a, b) => compareVersions(b.version, a.version) || b.f.mtime - a.f.mtime);
    for (const { f } of list.slice(1)) if (old(f)) older.push(f);
  }
  add(
    'old-versions',
    'old-versions',
    'Older versions of the same download',
    `A newer version of each one sits beside it. Uuli keeps the newest and suggests the ${here.trash} for the rest.`,
    older,
    [trash]
  );

  // 4. Loose screenshots older than a month, into a folder for each month.
  const shots = settled.filter(
    (f) => IMAGE.has(f.ext) && SCREENSHOT.test(f.name) && !used.has(f.path)
  );
  if (shots.length) {
    const pictures = rootFor('pictures');
    const dirs = new Map<string, string>();
    for (const f of shots) {
      dirs.set(f.id, join(pictures ?? f.root, 'Screenshots', monthOf(f.mtime)));
    }
    const shown = pictures ? `${basename(pictures)}/Screenshots` : 'a Screenshots folder';
    add(
      'screenshots',
      'screenshots',
      'Screenshots older than a month',
      `Sorted into a folder for each month in ${shown}, so your ${pictures ? 'folders stay' : 'Desktop stays'} clear.`,
      shots,
      [
        {
          kind: 'move',
          label: `Move to ${shown}`,
          dest: pictures ? `${basename(pictures)}/Screenshots` : 'Screenshots',
          dirs
        },
        trash
      ]
    );
  }

  // 5. Big videos and audio nobody has opened or changed in six months.
  const stale = loose.filter(
    (f) =>
      !used.has(f.path) &&
      (VIDEO.has(f.ext) || AUDIO.has(f.ext)) &&
      f.bytes >= (opts.bigMediaBytes ?? BIG_MEDIA_BYTES) &&
      now - Math.max(f.mtime, f.atime, f.birthtime) >= STALE_MEDIA_DAYS * DAY_MS
  );
  if (stale.length) {
    const videos = rootFor('videos');
    const dirs = new Map(stale.map((f) => [f.id, join(videos ?? f.root, 'Archive')]));
    const shown = videos ? `${basename(videos)}/Archive` : 'an Archive folder';
    add(
      'old-media',
      'old-media',
      'Big videos you have not opened in six months',
      `Nobody has opened or changed these since. Archive them out of the way, or move them to the ${here.trash}.`,
      stale,
      [
        {
          kind: 'move',
          label: `Move to ${shown}`,
          dest: videos ? `${basename(videos)}/Archive` : 'Archive',
          dirs
        },
        trash
      ]
    );
  }

  // 6. Files that belong to a topic or project Uuli already knows, filed into Documents.
  const documents = rootFor('documents');
  if (documents && opts.embed && opts.known?.length) {
    const candidates = settled
      .filter(
        (f) =>
          !used.has(f.path) &&
          !VIDEO.has(f.ext) &&
          !AUDIO.has(f.ext) &&
          !BUILD.has(f.ext) &&
          !SCREENSHOT.test(f.name) &&
          ['downloads', 'desktop', 'documents'].includes(f.rootKind) &&
          nameWords(f.name).replace(/[^a-z]/gi, '').length >= 3
      )
      .sort((a, b) => b.touched - a.touched)
      .slice(0, TOPIC_CANDIDATES);
    const own = (opts.ownNames ?? [])
      .map((w) => w.toLowerCase().replace(/[^a-z0-9]/g, ''))
      .filter((w) => w.length >= 3);
    const known = opts.known
      .map((k) => ({ ...k, folder: folderName(k.label, k.type) }))
      .filter(
        (k): k is KnownName & { folder: string } =>
          !!k.folder &&
          !GENERIC.has(k.label.toLowerCase()) &&
          (k.type === 'topic' || k.label.length >= 4) &&
          !own.some((w) => k.label.toLowerCase().startsWith(w)) &&
          decideText({ text: k.label }, rules).action === 'keep'
      );
    if (candidates.length && known.length) {
      const [nameVecs, knownVecs] = [
        await opts.embed(candidates.map((f) => nameWords(f.name))),
        await opts.embed(known.map((k) => k.label))
      ];
      const existing = new Map<string, string>();
      try {
        for (const n of readdirSync(documents)) existing.set(n.toLowerCase(), n);
      } catch {
        // Documents unreadable: new folders only.
      }
      const byKnown = new Map<number, PlanFile[]>();
      candidates.forEach((f, i) => {
        const words = new Set(tokensFromName(f.name));
        const compact = f.name.toLowerCase().replace(/[^a-z0-9]/g, '');
        let best = -1;
        let bestScore = -1;
        let second = -1;
        known.forEach((k, j) => {
          // A project word must appear in the name; a single odd word embeds unpredictably.
          // A named topic matches by meaning.
          const word = k.label.toLowerCase();
          const s =
            k.type === 'entity'
              ? words.has(word) || (word.length >= 6 && compact.includes(word))
                ? 1
                : 0
              : dot(nameVecs[i], knownVecs[j]);
          if (s > bestScore) {
            second = bestScore;
            bestScore = s;
            best = j;
          } else if (s > second) second = s;
        });
        if (best < 0 || bestScore < TOPIC_MATCH || bestScore - second < TOPIC_MARGIN) return;
        byKnown.set(best, [...(byKnown.get(best) ?? []), f]);
      });
      for (const [j, list] of byKnown) {
        if (list.length < TOPIC_MIN_FILES) continue;
        const k = known[j];
        const folder = existing.get(k.folder.toLowerCase()) ?? k.folder;
        const target = join(documents, folder);
        const moving = list.filter((f) => dirname(f.path) !== target);
        if (moving.length < TOPIC_MIN_FILES) continue;
        const what = k.type === 'entity' ? 'a project' : 'a topic';
        add(
          'topic',
          k.id,
          `Files about ${k.type === 'entity' ? titleCase(k.label) : k.label}`,
          `Their names match ${what} Uuli already knows. Filing them together keeps them in one place.`,
          moving,
          [
            {
              kind: 'move',
              label: `Move to Documents/${folder}`,
              dest: `Documents/${folder}`,
              dirs: new Map(moving.map((f) => [f.id, target]))
            }
          ]
        );
      }
    }
  }

  // A group made mostly of private files says nothing about them, not even in its title.
  for (const g of groups) {
    const hidden = g.files.filter((f) => f.private).length;
    if (hidden * 2 > g.files.length) {
      const docs = g.files.filter((f) => DOCUMENT.has(f.ext)).length * 2 > g.files.length;
      g.title = `Private ${docs ? 'documents' : 'files'}, ${g.files.length} files`;
      if (g.kind === 'topic') {
        g.reason =
          'Their names match something Uuli already knows. Filing them together keeps them in one place.';
        g.actions = g.actions.map((a) => ({
          ...a,
          label: 'Move to a folder in Documents',
          dest: 'Documents'
        }));
      }
    }
  }

  const savings = (g: PlanGroup) =>
    g.actions.some((a) => a.kind === 'trash') ? g.files.reduce((s, f) => s + f.bytes, 0) : 0;
  const size = (g: PlanGroup) => g.files.reduce((s, f) => s + f.bytes, 0);
  groups.sort((a, b) => savings(b) - savings(a) || size(b) - size(a));

  return {
    id: randomUUID(),
    at: new Date(now).toISOString(),
    home,
    roots: [...roots.keys()],
    groups,
    skipped: { cloud, unchecked, recent: loose.filter((f) => !old(f) && !used.has(f.path)).length }
  };
}

/** What stands on screen for a character that cannot be seen or would reorder the text. */
export const HIDDEN_MARK = '\uFFFD';

/**
 * Control and format characters and line and paragraph separators, but not the two joiners emoji
 * need. A complete subdivision flag (made of tag characters) is matched first and kept; a loose
 * run of tag characters could carry text the person never sees.
 */
const HIDDEN =
  /(\u{1F3F4}[\u{E0061}-\u{E007A}]+\u{E007F})|(?![\u200C\u200D])[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;

/**
 * A name as it may stand on screen: each hidden character shows as HIDDEN_MARK. Svelte escapes
 * markup, not these, so a right-to-left override could make "fdp.exe" read as ".pdf".
 */
export function visibleName(name: string): string {
  return name.replace(HIDDEN, (_, flag: string | undefined) => flag ?? HIDDEN_MARK);
}

/** What the page sees: ids, sizes and the names the guardrails allow, made safe for screen. */
export function planView(plan: Plan): PlanView {
  const groups: GroupView[] = plan.groups.map((g) => {
    const files: FileView[] = g.files.map((f) => ({
      id: f.id,
      name: f.private ? null : visibleName(f.name),
      ext: f.ext,
      folder: visibleName(homeRelative(dirname(f.path), plan.home)),
      bytes: f.bytes,
      modified: new Date(f.mtime).toISOString()
    }));
    const actions: ActionView[] = g.actions.map((a) => ({
      kind: a.kind,
      label: visibleName(a.label),
      ...(a.dest ? { dest: visibleName(a.dest) } : {})
    }));
    return {
      id: g.id,
      kind: g.kind,
      title: visibleName(g.title),
      reason: visibleName(g.reason),
      count: g.files.length,
      bytes: g.files.reduce((s, f) => s + f.bytes, 0),
      examples: g.files
        .filter((f) => !f.private)
        .slice(0, 3)
        .map((f) => visibleName(f.name)),
      privateCount: g.files.filter((f) => f.private).length,
      actions,
      files
    };
  });
  return {
    planId: plan.id,
    at: plan.at,
    folders: plan.roots.map((r) => visibleName(homeRelative(r, plan.home))),
    freeable: groups
      .filter((g) => g.actions.some((a) => a.kind === 'trash'))
      .reduce((s, g) => s + g.bytes, 0),
    groups,
    skipped: plan.skipped
  };
}

/** The latest plan, so apply only ever acts on files Uuli just proposed. */
const g = globalThis as unknown as { uuliOrganizePlan?: Plan | null };

export function latestPlan(): Plan | null {
  return g.uuliOrganizePlan ?? null;
}

export function rememberPlan(plan: Plan | null): void {
  g.uuliOrganizePlan = plan;
}

/** The plan for this Mac: the saved folder choice, the guardrails, and what memory knows. */
export async function planForThisMac(): Promise<Plan> {
  const mem = await memory();
  const folders = (await mem.getSetting<AccessChoice>('access'))?.folders ?? [];
  const rules = rulesFor('organize', await mem.guardrails());
  const known: KnownName[] = [
    ...(await mem.nodes({ type: 'entity' })).map((n) => ({
      id: n.id,
      label: n.label,
      type: 'entity' as const
    })),
    ...(await mem.nodes({ type: 'topic' })).map((n) => ({
      id: n.id,
      label: n.label,
      type: 'topic' as const
    }))
  ];
  const { embed } = await import('@uuli/models');
  // No full name (none set, or no way to ask here): the home folder name still counts.
  const named = isScratchCopy() ? '' : await accountFullName();
  const fullName = isUnavailable(named) ? '' : named;
  const home = readHome();
  const ownNames = [...(home ? [basename(home)] : []), ...fullName.split(/\s+/)];
  const plan = await buildPlan({ folders, rules, known, embed, ownNames });
  rememberPlan(plan);
  return plan;
}
