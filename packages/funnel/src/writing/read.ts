// The user's own words, for "Your voice": messages they sent, commit messages they wrote, documents they
// wrote in their picked places, captions of their own videos, and (opt-in)
// the first prompt of their own AI sessions. Only text the user wrote; never
// other people's messages, never downloads, never a code file. Each reader returns
// plain pieces to the caller, which guards and keeps them on this Mac; nothing
// here stores or sends anything.
//
// Every reader takes the home folder, so the environment creator can point it
// at a synthetic person's home instead of the real one.
import { createHash } from 'node:crypto';
import { open } from 'node:fs/promises';
import { basename, extname, join, sep } from 'node:path';
import { available, cloudOnly, downloadMarks, isDownload, os } from '@uuli/platform';
import { findGit, findRepos, isMergeSubject, repoLabel } from '../scanners/git.ts';
import { extractText, readableKind } from '../scanners/documents.ts';
import { mapLimit, run } from '../util/exec.ts';
import {
  OWN_REFS,
  aiWrittenCommit,
  authorArgs,
  gitEnv,
  inRepo,
  isMine,
  readIdentity,
  spreadByWeek,
  type Git
} from '../util/git-commits.ts';
import { DAY_MS, list, statOrNull } from '../util/fs.ts';
import { AI_FILES, AI_FOLDERS } from '../util/never-read.ts';

/** Where a piece of the user's writing came from. */
export type OwnSource = 'messages' | 'mail' | 'commits' | 'documents' | 'videos' | 'prompts';

/** One piece of the user's own writing, before it is guarded. */
export interface OwnWords {
  /** Stable across refreshes: `msg:imessage:123`, `commit:<hash>`, `doc:<file id>:<n>`. */
  id: string;
  source: OwnSource;
  text: string;
  /** When it was written, ISO 8601. */
  at: string;
  /** The app, repo, document or video it came from, as a person would say it. */
  origin: string;
  /** Messages only: sent in a group conversation. */
  group?: boolean;
  /** The file it came from (documents and videos), so a changed file replaces its pieces. */
  file?: string;
  /**
   * Where it lives, so Uuli can cite it and open it again: the app
   * ('Messages', 'WhatsApp', 'Git', 'Document', 'Video captions', 'Claude Code', 'Codex').
   */
  app: string;
  /** The conversation key (`Msg.conversation`), the repo folder, or the file. */
  conversation?: string;
  /** The group's name or the other person's name as Contacts has it; the repo or file name. */
  conversationName?: string;
  /** The reader's own id: `imessage:<ROWID>`, `whatsapp:<Z_PK>`, `<repo>@<sha>`, `<file>#<n>`. */
  nativeId: string;
}

// ---------------------------------------------------------------------------
// Plain text helpers (pure, tested)

const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
const PHONE = /(?<![\w])\+?\d[\d ().-]{7,}\d(?![\w])/g;
const URL_RE = /\bhttps?:\/\/\S+|\bwww\.\S+/gi;
const LONG_NUMBER = /\b\d{7,}\b/g;

/**
 * Takes out what identifies anyone but says nothing about how the user writes: email
 * addresses, phone numbers, long numbers and links. A link stays as "[link]" so the habit of
 * sharing one is still visible.
 */
export function scrub(text: string): string {
  return text
    .replace(URL_RE, '[link]')
    .replace(EMAIL, '[email]')
    .replace(PHONE, '[number]')
    .replace(LONG_NUMBER, '[number]')
    .replace(/[ \t]+/g, ' ')
    .trim();
}

/**
 * A document's text as passages of about 200 to 900 characters: paragraphs (split on blank
 * lines) joined until they reach a passage's size, each kept as written. Markdown headings and
 * fenced code are left out by their format; nothing is judged by its words.
 */
export function passages(text: string, max = 900): string[] {
  const paras = text
    .replace(/\r\n?/g, '\n')
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter((p) => p && !/^#{1,6}\s/.test(p) && !p.startsWith('```'));
  const out: string[] = [];
  let cur = '';
  const flush = () => {
    if (cur) out.push(cur);
    cur = '';
  };
  for (const p of paras) {
    if (p.length > max) {
      flush();
      // A long paragraph is cut on sentence ends.
      let part = '';
      for (const s of p.split(/(?<=[.!?])\s+/)) {
        if (part && part.length + s.length + 1 > max) {
          out.push(part);
          part = '';
        }
        part = part ? `${part} ${s}` : s;
      }
      if (part) out.push(part);
      continue;
    }
    if (cur && cur.length + p.length + 2 > max) flush();
    cur = cur ? `${cur}\n\n${p}` : p;
    if (cur.length >= 200) flush();
  }
  flush();
  return out;
}

/**
 * The spoken words in a caption file (.srt or .vtt), one line: cue numbers, times, tags, sound
 * cues in brackets and repeated lines (rolling captions) are taken out, by the caption format.
 */
export function captionText(raw: string): string {
  const lines = raw.replace(/\r\n?/g, '\n').split('\n');
  const said: string[] = [];
  for (const l of lines) {
    const t = l.trim();
    if (!t || t === 'WEBVTT' || /^(NOTE|STYLE|REGION)\b/.test(t)) continue;
    if (/^\d+$/.test(t)) continue;
    if (/-->/.test(t)) continue;
    const clean = t
      .replace(/<[^>]+>/g, '')
      .replace(/\{[^}]+\}/g, '')
      .replace(/^\[[^\]]*\]\s*/, '')
      .trim();
    if (!clean || clean === said[said.length - 1]) continue;
    said.push(clean);
  }
  return said.join(' ').replace(/\s+/g, ' ').trim();
}

/** Spoken text as passages of about 600 characters, cut on sentence ends, however short. */
export function spokenPassages(text: string, size = 600): string[] {
  const out: string[] = [];
  let cur = '';
  for (const s of text.split(/(?<=[.!?])\s+/)) {
    if (cur && cur.length + s.length + 1 > size) {
      out.push(cur);
      cur = '';
    }
    cur = cur ? `${cur} ${s}` : s;
  }
  if (cur.trim()) out.push(cur);
  return out;
}

/** Commit messages an AI wrote for the user say so in a trailer; they are not the user's words. */
export { aiWrittenCommit };

/** A commit message without its trailers (Signed-off-by, Co-authored-by, Change-Id). */
export function commitText(message: string): string {
  return message
    .split('\n')
    .filter((l) => !/^(signed-off-by|co-authored-by|change-id|reviewed-by|refs?):/i.test(l.trim()))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const fileId = (path: string) => createHash('sha1').update(path).digest('hex').slice(0, 12);

// ---------------------------------------------------------------------------
// Commit messages they wrote

/**
 * The full message of every commit the user authored since `since`, in the repos under the
 * picked folders. The user is who each repo commits as (its own config, else the global, with
 * HOME the home given), counted as the git scanner counts them, so a repo with no identity gives
 * no commits. Merges and AI-written messages are left out. Past `cap`, each repo keeps a share of
 * every week (`spreadByWeek`), newest first.
 */
export async function ownCommits(
  home: string,
  folders: string[],
  since: Date,
  cap = 2_000
): Promise<OwnWords[]> {
  const gitPath = await findGit();
  if (!gitPath) return [];
  const env = gitEnv(home);
  const git: Git = (args, timeoutMs = 20_000) => run(gitPath, args, { env, timeoutMs });
  const repos: { repo: string; root: string }[] = [];
  for (const root of folders) {
    const r = await findRepos(root);
    for (const repo of r.repos) repos.push({ repo, root });
  }
  const seen = new Set<string>();
  const out: OwnWords[] = [];
  await mapLimit(repos, 6, async ({ repo, root }) => {
    const id = await readIdentity(git, repo);
    const who = authorArgs(id);
    if (who.length === 0) return;
    const r = await git([
      ...inRepo(repo),
      'log',
      ...OWN_REFS,
      '--no-merges',
      `--since=${since.toISOString()}`,
      ...who,
      '--format=%H%x1f%at%x1f%an%x1f%ae%x1f%B%x1e'
    ]);
    if (!r.ok) return;
    const label = repoLabel(repo, root);
    for (const rec of r.stdout.split('\x1e')) {
      const [hash, at, name, email, body] = rec.replace(/^\n/, '').split('\x1f');
      if (!hash || !at || seen.has(hash)) continue;
      if (!isMine(id, name ?? '', email ?? '')) continue;
      const message = (body ?? '').trim();
      if (!message || isMergeSubject(message) || aiWrittenCommit(message)) continue;
      const text = commitText(message);
      if (!text) continue;
      seen.add(hash);
      out.push({
        id: `commit:${hash}`,
        source: 'commits',
        text: scrub(text).slice(0, 2_000),
        at: new Date(Number(at) * 1000).toISOString(),
        origin: label,
        app: 'Git',
        conversation: repo,
        conversationName: label,
        nativeId: `${repo}@${hash}`
      });
    }
  });
  // Spread over the weeks as the git scanner's subjects are, so a burst keeps the older weeks.
  return spreadByWeek(
    out,
    cap,
    since.getTime(),
    (w) => Date.parse(w.at),
    (w) => w.conversation ?? ''
  );
}

// ---------------------------------------------------------------------------
// Documents they wrote, and captions of their own videos

/** Documents a person writes in: Word, RTF, OpenDocument, Markdown and plain text. Not PDF. */
const WRITTEN_EXT = new Set(['md', 'markdown', 'txt', 'docx', 'doc', 'rtf', 'odt']);
const CAPTION_EXT = new Set(['srt', 'vtt']);
const VIDEO_EXT = new Set(['mp4', 'mov', 'm4v', 'mkv', 'webm']);
/** Folders whose files someone else wrote: downloads, dependencies, apps, AI memory. */
const NOT_THEIRS = new Set([
  'downloads',
  'node_modules',
  'library',
  '.trash',
  ...AI_FOLDERS,
  'vendor',
  'dist',
  'build'
]);
/** Files a tool's author writes, not the user: a README, a licence, a changelog. */
const TOOL_FILES = /^(readme|license|changelog|contributing)\.md$/i;
/** Files an AI or a tool writes. Never read (hard rule 2 names CLAUDE.md and AI memory). */
const neverRead = (name: string) => AI_FILES.has(name.toLowerCase()) || TOOL_FILES.test(name);
const MAX_WRITTEN_BYTES = 2 * 1024 * 1024;

export interface OwnFile {
  path: string;
  kind: 'document' | 'video';
  /** Size and last change: a different fingerprint means the file changed. */
  fingerprint: string;
  mtime: number;
  /** For a video's captions: the video's file name. */
  video?: string;
}

/** True for a file the browser, Mail, Messages or AirDrop put there: someone else's. */
async function downloaded(paths: string[]): Promise<Set<string>> {
  if (os === 'win32') return windowsDownloaded(paths);
  const out = new Set<string>();
  for (let i = 0; i < paths.length; i += 100) {
    const batch = paths.slice(i, i + 100);
    const r = await run('/usr/bin/xattr', batch, { timeoutMs: 15_000 });
    const quarantined: string[] = [];
    for (const line of r.stdout.split('\n')) {
      if (line.endsWith(': com.apple.metadata:kMDItemWhereFroms'))
        out.add(line.slice(0, -': com.apple.metadata:kMDItemWhereFroms'.length));
      else if (line.endsWith(': com.apple.quarantine'))
        quarantined.push(line.slice(0, -': com.apple.quarantine'.length));
    }
    // Quarantine alone also marks files some sandboxed apps save; only a downloader counts.
    await mapLimit(quarantined, 8, async (p) => {
      const q = await run('/usr/bin/xattr', ['-p', 'com.apple.quarantine', p], {
        timeoutMs: 5_000
      });
      if (
        /safari|chrome|firefox|arc|edge|brave|opera|mail|messages|sharingd|airdrop|slack|whatsapp|telegram|discord/i.test(
          q.stdout
        )
      )
        out.add(p);
    });
  }
  return out;
}

/**
 * On Windows, the files whose Mark of the Web says they came from elsewhere (`isDownload`: any
 * zone but this computer, or any address), and the files whose mark could not be read. An
 * unknown file is left out, one file at a time, and the log counts them: someone else's words
 * kept as the user's would be the worse mistake. A file with no mark is the user's own, as a Mac
 * file with no download attributes is.
 */
async function windowsDownloaded(paths: string[]): Promise<Set<string>> {
  const { marks, unknown } = await downloadMarks(paths);
  if (unknown.size > 0)
    console.warn(
      `Could not read where ${unknown.size} documents came from, so the voice study left them out`
    );
  const out = new Set(unknown);
  for (const [path, mark] of marks) if (isDownload(mark)) out.add(path);
  return out;
}

/** Folder and file names that hold secrets, matched whole, less a file's extension. */
const SECRET_NAMES = new Set(['.env', 'secret', 'secrets', 'password', 'passwords']);

/**
 * A path with a secrets file or folder in it: a part whose own name is one of `SECRET_NAMES`, or
 * `.env.<anything>`. A name that only contains the word ("passwordless-design.md") is not one.
 */
const secretsPath = (path: string): boolean =>
  path.split(sep).some((part) => {
    const name = part.toLowerCase();
    return (
      SECRET_NAMES.has(name) ||
      SECRET_NAMES.has(basename(name, extname(name))) ||
      name.startsWith('.env.')
    );
  });

/**
 * Documents and video captions in the picked folders that are plausibly the user's own: never
 * in Downloads (or a folder of that name), a code repository, a dependency folder or an app,
 * never a file a browser or a chat app saved, never CLAUDE.md or other files a tool writes.
 * Captions count only beside a video with the same name. Newest first, at most `cap`. A file
 * kept only in the cloud is left out, since reading it would download it. Tests pass their own
 * `findCloudOnly`.
 */
export async function ownFiles(
  folders: string[],
  cap = 400,
  findCloudOnly: typeof cloudOnly = cloudOnly
): Promise<OwnFile[]> {
  // Where no download check can run (Linux keeps no download record), every saved file would
  // count as the user's own; so no files at all, rather than someone else's words.
  if (!available('voice-study-documents')) return [];
  const docs: OwnFile[] = [];
  const captions: OwnFile[] = [];
  const walk = async (dir: string, depth: number): Promise<void> => {
    const r = await list(dir);
    if (!r.ok) return;
    if (r.entries.some((e) => e.name === '.git')) return;
    const names = new Set(r.entries.map((e) => e.name));
    const videos = new Map<string, string>();
    for (const n of names) {
      const ext = extname(n).slice(1).toLowerCase();
      if (VIDEO_EXT.has(ext)) videos.set(basename(n, extname(n)).toLowerCase(), n);
    }
    for (const e of r.entries) {
      if (e.name.startsWith('.')) continue;
      const path = join(dir, e.name);
      if (e.isDirectory()) {
        const lower = e.name.toLowerCase();
        if (NOT_THEIRS.has(lower) || /\.(app|bundle|photoslibrary|fcpbundle)$/.test(lower))
          continue;
        if (depth + 1 < 5) await walk(path, depth + 1);
        continue;
      }
      if (!e.isFile()) continue;
      const ext = extname(e.name).slice(1).toLowerCase();
      // `readableKind` drops a kind this system cannot read (the old `.doc` off the Mac), so it
      // never takes a place under the cap.
      const isDoc = WRITTEN_EXT.has(ext) && !neverRead(e.name) && readableKind(ext) !== null;
      // "talk.srt" and "talk.en.vtt" both belong to "talk.mp4".
      const stem = basename(e.name, extname(e.name))
        .replace(/\.[a-z]{2}(-[a-z]{2})?$/i, '')
        .toLowerCase();
      const video = CAPTION_EXT.has(ext) || ext === 'txt' ? videos.get(stem) : undefined;
      if (!isDoc && !video) continue;
      const s = await statOrNull(path);
      if (!s || s.size === 0 || s.size > MAX_WRITTEN_BYTES) continue;
      const f: OwnFile = {
        path,
        kind: video ? 'video' : 'document',
        fingerprint: `${s.size}:${Math.floor(s.mtimeMs)}`,
        mtime: s.mtimeMs,
        video
      };
      (video ? captions : docs).push(f);
    }
  };
  for (const folder of folders) {
    if (NOT_THEIRS.has(basename(folder).toLowerCase())) continue;
    await walk(folder, 0);
  }
  const all = [...captions, ...docs.filter((d) => !secretsPath(d.path))];
  // Never any on the Mac; on Windows, OneDrive's online-only files.
  const online = await findCloudOnly(all.map((f) => f.path));
  const local = all.filter((f) => !online.has(f.path));
  const theirs = await downloaded(local.map((f) => f.path));
  return local
    .filter((f) => !theirs.has(f.path))
    .sort((a, b) => b.mtime - a.mtime)
    .slice(0, cap);
}

async function head(path: string, bytes = 64 * 1024): Promise<string> {
  const fh = await open(path, 'r');
  try {
    const buf = Buffer.alloc(bytes);
    const { bytesRead } = await fh.read(buf, 0, bytes, 0);
    return buf.subarray(0, bytesRead).toString('utf8');
  } finally {
    await fh.close();
  }
}

/** The pieces in one of the user's files: prose passages, or a video's spoken words. */
export async function readOwnFile(f: OwnFile): Promise<OwnWords[]> {
  if (!available('voice-study-documents')) return [];
  const ext = extname(f.path).slice(1).toLowerCase();
  const id = fileId(f.path);
  const at = new Date(f.mtime).toISOString();
  let parts: string[] = [];
  try {
    if (f.kind === 'video') {
      const raw = await head(f.path, 256 * 1024);
      parts = spokenPassages(CAPTION_EXT.has(ext) ? captionText(raw) : raw.replace(/\s+/g, ' '));
    } else if (ext === 'md' || ext === 'markdown' || ext === 'txt') {
      parts = passages(await head(f.path));
    } else {
      // Word, RTF and OpenDocument through the documents reader (collapsed to one line): macOS's
      // own converter on the Mac, `office.ts` elsewhere.
      // A scan is someone else's paper far more often than the user's own words: not read here.
      const doc = await extractText(f.path, ext, { scans: false });
      parts = doc ? spokenPassages(doc.text, 800) : [];
    }
  } catch {
    return [];
  }
  const origin = f.kind === 'video' ? (f.video ?? basename(f.path)) : basename(f.path);
  return parts.slice(0, 40).map((text, n) => ({
    id: `${f.kind === 'video' ? 'video' : 'doc'}:${id}:${n}`,
    source: f.kind === 'video' ? 'videos' : 'documents',
    text: scrub(text),
    at,
    origin,
    file: f.path,
    app: f.kind === 'video' ? 'Video captions' : 'Document',
    conversation: f.path,
    conversationName: origin,
    nativeId: `${f.path}#${n}`
  }));
}

/** The prefix every piece of one file shares, to replace them all when it changes. */
export function filePrefix(f: Pick<OwnFile, 'path' | 'kind'>): string {
  return `${f.kind === 'video' ? 'video' : 'doc'}:${fileId(f.path)}:`;
}

/** The last year, the default reach of a first read. */
export const YEAR_AGO = (now = new Date()) => new Date(now.getTime() - 365 * DAY_MS);
