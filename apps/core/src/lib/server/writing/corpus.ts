// The corpus: the user's own words in memory's `writing` table, only while "Let my AI study how I
// write" is on. Each source needs its own switch too. Every piece is guarded before storage. Sent
// messages come through the writing processor (so a breather's lines are never studied); the rest
// is read here incrementally (commit date, file fingerprints).
import type { AccessChoice } from '@uuli/contract';
import {
  filePrefix,
  inTitlesOnly,
  ownCommits,
  ownFiles,
  readOwnFile,
  readPrompts,
  rulesFor,
  scrub,
  YEAR_AGO,
  type Msg,
  type OwnWords
} from '@uuli/funnel';
import { memory, type WritingInput } from '@uuli/memory';
import { embed } from '@uuli/models';
import { titlesOnlyFolders } from '../folder-modes.ts';
import { NO_HOME, readHome } from '../homes.ts';
import type { CoreProcessor } from '../processors/run.ts';
import { readBeforeUpdate } from '../sources/floors.ts';
import { messageOf, messagesFrom, messagesSource } from '../sources/messages.ts';
import { readSource } from '../sources/read.ts';
import { guardPiece } from './guard.ts';
import { registerOf } from './register.ts';
import { profileOf } from './style.ts';
import {
  inWritingTurn,
  saveState,
  WRITING_PROCESSOR,
  writingChoice,
  writingState,
  type WritingState
} from './state.ts';

/** The newest pieces kept per source. */
export const CAPS: Record<OwnWords['source'], number> = {
  messages: 6_000,
  mail: 2_000,
  commits: 2_000,
  documents: 3_000,
  videos: 2_000,
  prompts: 1_000
};
/** Pieces shorter than this are kept for the style numbers but not searched by meaning. */
const EMBED_MIN_WORDS = 5;
/** A refresh older than this is run again, in the background, before a writing request. */
export const STALE_MS = 12 * 3_600_000;

const wordCount = (s: string) => (s.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? []).length;

/** What one pass over pieces read and kept, and why the rest were dropped. */
type Counts = Omit<NonNullable<WritingState['last']>, 'ms'>;

const g = globalThis as unknown as {
  uuliWriting?: {
    refresh?: Promise<WritingState['last']>;
    /** What the writing processor kept while a refresh reads Messages, so the refresh counts it. */
    tally?: Counts;
  };
};

const addCounts = (to: Counts, more: Counts) => {
  for (const key of Object.keys(to) as (keyof Counts)[]) to[key] += more[key];
};

/**
 * Guards pieces (a secret or a code is never kept), embeds the newest long enough to search, keeps
 * them. Null when the switch went off while reading: then nothing is kept.
 */
async function keepPieces(pieces: OwnWords[]): Promise<Counts | null> {
  const mem = await memory();
  const rules = rulesFor('writing', await mem.guardrails());
  const counts: Counts = { read: pieces.length, kept: 0, secret: 0, rule: 0 };
  const kept: WritingInput[] = [];
  for (const p of pieces) {
    if (!p.text) continue;
    const why = guardPiece(p.text, rules);
    if (why) {
      counts[why]++;
      continue;
    }
    kept.push({
      id: p.id,
      source: p.source,
      register: registerOf(p),
      text: p.text,
      origin: p.origin,
      words: wordCount(p.text),
      at: p.at,
      embedding: null,
      app: p.app,
      conversation: p.conversation ?? null,
      conversation_name: p.conversationName ?? null,
      is_group: p.source === 'messages' || p.source === 'mail' ? !!p.group : null,
      from_me: true,
      native_id: p.nativeId
    });
  }
  // Only the newest of each source are kept, so only those are embedded.
  const newest = new Set<string>();
  for (const [source, cap] of Object.entries(CAPS))
    kept
      .filter((k) => k.source === source)
      .sort((a, b) => (b.at ?? '').localeCompare(a.at ?? ''))
      .slice(0, cap)
      .forEach((k) => newest.add(k.id));
  const capped = kept.filter((k) => newest.has(k.id));
  const long = capped.filter((k) => k.words >= EMBED_MIN_WORDS);
  const vectors = await embed(long.map((k) => k.text.slice(0, 1000)));
  long.forEach((k, i) => {
    k.embedding = vectors[i];
  });
  const keep = capped;
  if (!(await writingChoice()).study) return null;
  await mem.upsertWriting(keep);
  for (const [source, cap] of Object.entries(CAPS)) await mem.pruneWriting(source, cap);
  counts.kept = keep.length;
  return counts;
}

/** A message the user sent, as a piece of their writing: scrubbed, never as it was. */
function sentPiece(m: Msg): OwnWords {
  return {
    id: `msg:${m.id}`,
    source: m.app === 'Mail' ? 'mail' : 'messages',
    text: scrub(m.text),
    at: m.at,
    origin: m.app,
    group: m.group,
    app: m.app,
    conversation: m.conversation,
    conversationName: m.conversationName,
    nativeId: m.id
  };
}

/**
 * The writing processor: keeps the lines the user sent from the log, so it sees only what the door
 * admitted. Runs while the study and Messages are on; off, it keeps its cursor.
 */
export const writingMessages: CoreProcessor = {
  id: WRITING_PROCESSOR,
  listens: ['message'],
  async active() {
    if (!(await writingChoice()).study) return false;
    const access = await (await memory()).getSetting<AccessChoice>('access');
    return access?.deep?.messages === true || access?.deep?.mail === true;
  },
  async run(events) {
    // A line the old writing collector read before the update is not studied again.
    const readBefore = await readBeforeUpdate('writing');
    const deep = (await (await memory()).getSetting<AccessChoice>('access'))?.deep;
    // Each kind only while its own switch is on: sent mail with Mail, the rest with Messages.
    const on = (m: Msg) => (m.app === 'Mail' ? deep?.mail === true : deep?.messages === true);
    const pieces = events
      .filter((e) => !readBefore(e))
      .map(messageOf)
      .filter((m): m is Msg => m?.fromMe === true && on(m))
      .map(sentPiece);
    if (pieces.length === 0) return;
    const counts = await keepPieces(pieces);
    const tally = g.uuliWriting?.tally;
    if (counts && tally) addCounts(tally, counts);
  }
};

/** Read what is new, guard it, keep it, and measure the style again. One at a time. */
export function refreshCorpus(): Promise<WritingState['last']> {
  g.uuliWriting ??= {};
  const holder = g.uuliWriting;
  holder.refresh ??= inWritingTurn(doRefresh).finally(() => {
    holder.refresh = undefined;
  });
  return holder.refresh;
}

export const refreshing = () => !!g.uuliWriting?.refresh;

async function doRefresh(): Promise<WritingState['last']> {
  const t0 = Date.now();
  const mem = await memory();
  const choice = await writingChoice();
  if (!choice.study) return undefined;
  const access = await mem.getSetting<AccessChoice>('access');
  const state = await writingState();
  state.working = 'reading';
  await saveState(state);
  const home = readHome() ?? NO_HOME;
  const folders = access?.folders ?? [];
  const deep = access?.deep;
  const now = new Date();
  const pieces: OwnWords[] = [];
  const holder = (g.uuliWriting ??= {});
  const tally: Counts = { read: 0, kept: 0, secret: 0, rule: 0 };

  try {
    // Sent messages, with Messages on: the read runs the writing processor, counted in `tally`.
    if (deep?.messages) {
      // Lazy: the processor list imports this file for the writing processor.
      const { PROCESSORS } = await import('../processors/index.ts');
      const from = await messagesFrom([writingMessages], now);
      holder.tally = tally;
      try {
        await readSource(messagesSource, { now, from: from ?? undefined, processors: PROCESSORS });
      } finally {
        holder.tally = undefined;
      }
    }
    // Commit messages, with Your code on. A day of overlap: ids keep it from counting twice.
    if (access?.sources?.git !== false && folders.length) {
      const since = state.commitsSince ? new Date(state.commitsSince) : YEAR_AGO(now);
      pieces.push(...(await ownCommits(home, folders, since, CAPS.commits)));
      state.commitsSince = new Date(now.getTime() - 86_400_000).toISOString();
    }
    // Documents and video captions they wrote, with Documents on; only new or changed files.
    if (deep?.documents && folders.length) {
      // A folder set to titles and dates only is never read; what came from it before goes below.
      const closed = titlesOnlyFolders(access, home);
      const files = (await ownFiles(folders)).filter((f) => !inTitlesOnly(f.path, closed));
      const current = new Set(files.map((f) => f.path));
      for (const [path, was] of Object.entries(state.files)) {
        if (current.has(path)) continue;
        await mem.deleteWriting([], filePrefix({ path, kind: was.kind }));
        delete state.files[path];
      }
      for (const f of files) {
        if (state.files[f.path]?.fp === f.fingerprint) continue;
        await mem.deleteWriting([], filePrefix(f));
        pieces.push(...(await readOwnFile(f)));
        state.files[f.path] = { fp: f.fingerprint, kind: f.kind };
      }
    }
    // Their own AI prompts, only with AI prompts on.
    if (deep?.aiPrompts) {
      // A missed part only means fewer pieces: prompts are added by id, never deleted for absence.
      const r = await readPrompts({ home, folders, now, deep, log: () => {}, missed: () => {} });
      for (const p of r.items)
        if (p.body)
          pieces.push({
            id: `prompt:${p.key}`,
            source: 'prompts',
            text: p.body,
            at: p.at ?? now.toISOString(),
            origin: String(p.facts?.cli ?? 'AI'),
            app:
              p.facts?.cli === 'grok'
                ? 'Grok Build'
                : p.facts?.cli === 'codex'
                  ? 'Codex'
                  : 'Claude Code',
            conversation: String(p.facts?.project ?? ''),
            conversationName: String(p.facts?.project ?? '') || undefined,
            nativeId: p.key
          });
    }

    const counts = await keepPieces(pieces);
    if (!counts) return undefined;
    addCounts(counts, tally);

    // Measure again over everything kept.
    const all = await mem.writingPieces({ limit: 20_000 });
    state.profile = profileOf(all);
    state.refreshedAt = now.toISOString();
    state.last = { ...counts, ms: Date.now() - t0 };
    return state.last;
  } finally {
    state.working = null;
    // The switch may have gone off while reading: then forget, do not save.
    if ((await writingChoice()).study) await saveState(state);
    else await mem.clearWriting();
  }
}

/** Every refresh is quick after the first; this one runs only if the last is old. */
export async function refreshIfStale(): Promise<void> {
  const s = await writingState();
  if (refreshing()) return;
  if (s.refreshedAt && Date.now() - Date.parse(s.refreshedAt) < STALE_MS) return;
  void refreshCorpus().catch((e) => console.error('uuli: writing refresh failed', e));
}
