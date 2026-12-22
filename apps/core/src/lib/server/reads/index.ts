// Keeps a read of what each open item is about (`keepers.about`), with the signature of its input
// (`about_key`) so a changed item is read again. Run from the sweep: the rules read every item;
// with AI sorting on, the user's AI also reads up to eight a sweep, sealed by the read's gate.
import { type AccessChoice, type AgentChoice, DAY_MS, dueFrom, dueStart } from '@uuli/contract';
import { backgroundPaused } from '../ai/plan-usage.ts';
import { backgroundWork, memory } from '@uuli/memory';
import { EXITS, openGate, type Gate } from '../gate/index.ts';
import { readPicture } from '../picture/index.ts';
import { linesFor } from '../picture/effects.ts';
import { titleIsUsersOwn } from '../watch/context.ts';
import type { Keeper } from '../watch/keepers.ts';
import { watchState } from '../watch/state.ts';
import { readWithAgent, type ReadInput } from './ai.ts';
import { aboutKey } from './key.ts';
import {
  filesFor,
  readByRules,
  subjectWords,
  type EventSignal,
  type FileSignal,
  type ItemRead
} from './rules.ts';

/** The most items the AI reads in one sweep. */
const AI_BATCH = 8;
/** The AI is asked at most this often, so a failing call does not repeat every sweep. */
const AI_EVERY_MS = 10 * 60_000;
const g = globalThis as unknown as {
  uuliReads?: Promise<number>;
  uuliReadsAiAt?: number;
  /** When the AI was last given each item, so one it held or skipped does not lead every batch. */
  uuliReadsTried?: Map<string, number>;
};

type Row = Keeper;

/** The user's own line a promise was made in, when the item is one they made in a message. */
const promiseOf = (k: Pick<Keeper, 'kind' | 'reply'>): string | null =>
  k.kind === 'promise' ? k.reply?.trim() || null : null;

/** Files Uuli knows by name: the scan's file items, and files changed in the last two days. */
async function knownFiles(): Promise<FileSignal[]> {
  const db = (await memory()).db;
  const scanned = await db.query<{ label: string; key: string | null; at: Date | null }>(
    `select label, key, at from nodes where type = 'item' and source = 'files' and kind = 'file'
       and not hidden order by at desc nulls last limit 2000`
  );
  const changed = await db.query<{ title: string; detail: string | null; at: Date }>(
    `select title, detail, at from moments where kind = 'file' order by at desc limit 500`
  );
  const seen = new Set<string>();
  const out: FileSignal[] = [];
  for (const f of [
    ...changed.rows.map((r) => ({
      name: r.title,
      path: r.detail ?? undefined,
      at: new Date(r.at).toISOString()
    })),
    ...scanned.rows.map((r) => ({
      name: r.label,
      path: r.key ?? undefined,
      at: r.at ? new Date(r.at).toISOString() : undefined
    }))
  ]) {
    const key = f.path ?? f.name;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(f);
  }
  return out;
}

/** Calendar events from a day ago to two weeks ahead. */
async function nearEvents(now: Date): Promise<EventSignal[]> {
  const r = await (
    await memory()
  ).db.query<{ title: string; at: Date }>(
    `select title, at from moments where kind = 'event' and at between $1 and $2 order by at`,
    [
      new Date(now.getTime() - DAY_MS).toISOString(),
      new Date(now.getTime() + 14 * DAY_MS).toISOString()
    ]
  );
  return r.rows.map((e) => ({ title: e.title, at: new Date(e.at).toISOString() }));
}

/**
 * The picture's care lines as they leave on this gate, people named as the exit names them. A line
 * goes only when its own text and the text that leaves both pass (a rule on a name holds once the
 * name is a label); a held line counts once.
 */
async function careLines(gate: Gate<'read'>): Promise<string[]> {
  const hears = EXITS[gate.exit].picture;
  if (!hears) return [];
  const picture = await readPicture();
  const own = new Map(
    picture.lines.filter((l) => l.section === 'cares').map((l) => [l.id, l.text])
  );
  const heard = linesFor(picture, { hears, speak: gate.name }).cares;
  const ownKept = await gate.keep(
    heard.map((line) => ({ line, text: own.get(line.id) ?? line.text }))
  );
  return (await gate.keep(ownKept.map(({ line }) => ({ text: line.text })))).map((l) => l.text);
}

/** The AI's batch: never-given first, then oldest, so held items do not lead. Records this try. */
function nextBatch(stale: Row[], now: Date): Row[] {
  const tried = (g.uuliReadsTried ??= new Map());
  const ids = new Set(stale.map((k) => k.id));
  for (const id of tried.keys()) if (!ids.has(id)) tried.delete(id);
  const batch = [...stale]
    .sort((a, b) => (tried.get(a.id) ?? 0) - (tried.get(b.id) ?? 0))
    .slice(0, AI_BATCH);
  for (const k of batch) tried.set(k.id, now.getTime());
  return batch;
}

/**
 * The AI's reads of the next batch through one read gate: an item goes only when it passes whole.
 * Throws when the gate cannot open, so nothing leaves ungated.
 */
async function readBatch(
  agent: AgentChoice,
  stale: Row[],
  signals: { files: FileSignal[]; events: EventSignal[] },
  now: Date
) {
  const gate = await openGate('read');
  const kept = await gate.keep(
    nextBatch(stale, now).map((k) => ({
      k,
      text: `${k.title} ${k.detail ?? ''} ${promiseOf(k) ?? ''} ${k.who ?? ''}`
    }))
  );
  const inputs: { k: Row; input: ReadInput }[] = kept.map(({ k }) => {
    const own = titleIsUsersOwn(k) ? k.title : null;
    const due = dueFrom(k.due, k.due_day);
    const reach = (due ? dueStart(due) : now).getTime();
    // A promise is read from the user's own line. The line before it may be about something else,
    // so it goes apart, never as what was asked.
    const said = promiseOf(k);
    return {
      k,
      input: {
        kind: k.kind,
        who: k.who ? gate.name(k.who) : null,
        due,
        words:
          [own ? '' : k.title, said ? '' : (k.detail ?? '')]
            .map((t) => t.trim())
            .filter(Boolean)
            .join('\n') || null,
        own,
        said,
        before: said ? k.detail?.trim() || null : null,
        files: filesFor(subjectWords(`${k.title} ${said ?? k.detail ?? ''}`), signals.files)
          .slice(0, 3)
          .map((f) => ({ name: f.name, ...(f.at ? { at: f.at } : {}) })),
        events: signals.events
          .filter((e) => Math.abs(new Date(e.at).getTime() - reach) <= DAY_MS)
          .slice(0, 3)
          .map((e) => e.at)
      }
    };
  });
  const got = await readWithAgent(
    agent,
    gate,
    inputs.map((x) => x.input),
    await careLines(gate),
    now
  );
  return { inputs, got };
}

/** Reads what needs reading and saves it; returns the count. `ai` false (breather): rules only. */
export async function readItems(now: Date, opts: { ai: boolean }): Promise<number> {
  const mem = await memory();
  const r = await mem.db.query<Row>(
    `select * from keepers where status in ('open', 'maybe-changed') and kind <> 'scam'
     order by (due is null), due, found desc limit 200`
  );
  const access = await mem.getSetting<AccessChoice>('access');
  const aiOn =
    opts.ai &&
    !!access?.agent &&
    !backgroundPaused(access.agent) &&
    (await watchState()).aiSort &&
    now.getTime() - (g.uuliReadsAiAt ?? 0) >= AI_EVERY_MS;
  // Changed or never read: the rules read it. With the AI on, one only the rules read waits for it.
  const changed = (k: Row) => !k.about || k.about_key !== aboutKey(k);
  const stale = r.rows.filter((k) => changed(k) || (aiOn && k.about?.by !== 'ai'));
  if (!stale.length) return 0;
  const [files, events] = await Promise.all([knownFiles(), nearEvents(now)]);
  const ctx = { files, events };
  const reads = new Map<string, ItemRead>(
    stale.filter(changed).map((k) => [k.id, readByRules(k, ctx, now)])
  );

  // The user's AI adds what the rules cannot tell, only with AI sorting on.
  if (aiOn && access?.agent) {
    g.uuliReadsAiAt = now.getTime();
    const { inputs, got } = await readBatch(access.agent, stale, { files, events }, now).catch(
      (e) => {
        console.error('uuli: the AI read of list items failed; the rules read them', e);
        return { inputs: [], got: null };
      }
    );
    for (const [n, a] of got ?? []) {
      const { k, input } = inputs[n];
      const rules = reads.get(k.id) ?? readByRules(k, ctx, now);
      const all = filesFor(subjectWords(`${k.title} ${k.detail ?? ''}`), files).slice(0, 3);
      const { fileIdx, ...read } = a;
      reads.set(k.id, {
        ...read,
        needs: read.needs.map((nd, i) => {
          const f = fileIdx[i] !== null ? all[fileIdx[i]!] : undefined;
          return f && input.files[fileIdx[i]!]
            ? {
                what: nd.what,
                found: {
                  kind: 'file' as const,
                  label: f.name,
                  ...(f.path ? { path: f.path } : {}),
                  ...(f.at ? { at: f.at } : {})
                }
              }
            : nd;
        }),
        // The rules know the calendar; the AI's firmness stands only when it gave a reason.
        deadline: read.deadline?.why ? read.deadline : rules.deadline,
        by: 'ai',
        at: now.toISOString()
      });
    }
  }

  await mem.db.transaction(async (tx) => {
    for (const k of stale) {
      const read = reads.get(k.id);
      if (!read) continue;
      await tx.query(`update keepers set about = $2::jsonb, about_key = $3 where id = $1`, [
        k.id,
        JSON.stringify(read),
        aboutKey(k)
      ]);
    }
  });
  return stale.length;
}

/** `readItems`, one at a time. */
export async function refreshReads(now: Date, opts: { ai: boolean }): Promise<void> {
  if (g.uuliReads) {
    await g.uuliReads;
    return;
  }
  g.uuliReads = backgroundWork(() => readItems(now, opts))
    .catch((e) => {
      console.error('uuli: reading list items failed', e);
      return 0;
    })
    .finally(() => (g.uuliReads = undefined));
  await g.uuliReads;
}
