// Runs the processors over the log, each from its own cursor, in the log's turn (shared with a
// source's write and Forget). Callers pass the list, so a test can run its own.
import type { Processor } from '@uuli/contract';
import { backgroundWork, memory, type LoggedEvent, type Memory } from '@uuli/memory';
import { timed } from '../timing.ts';

/**
 * A processor that is part of Uuli itself. It decides whether it runs now (`active`); an inactive
 * one keeps its cursor and catches up later.
 */
export type CoreProcessor = {
  id: string;
  listens: string[];
  active(now: Date): Promise<boolean>;
  run(events: LoggedEvent[], now: Date): Promise<void>;
};

/** Where one processor has read up to. `version` is a contract processor's, so a bump replays. */
type Cursor = { seq: number; version?: number };

const SETTING = 'processors';

/**
 * Event kinds that leave the log once every listener has passed them: their moment is the record.
 * Calendar events go too, so each read logs the window afresh and a deleted event does not stay.
 */
const HANDOFF_KINDS = [
  'visit',
  'window',
  'focus',
  'file',
  'agent',
  'calendar-event',
  'calendar-read'
];

/** Kinds whose text leaves the log once a call has processed them; a re-read puts it back. */
const TEXT_KINDS = ['message', 'alert', 'attachment'];

// The turn lives on globalThis, so a development reload of this module still runs one at a time.
const g = globalThis as unknown as { uuliLogTurn?: Promise<unknown> };

/**
 * Runs `job` after every job queued before it, success or not, so a Forget never lands between a
 * read of the log and the write after it. A job must never wait on another turn (it would wait on
 * itself).
 */
export function inLogTurn<T>(job: () => Promise<T>): Promise<T> {
  const next = (g.uuliLogTurn ?? Promise.resolve()).then(job, job);
  // The turn only orders jobs; each caller gets its own job's failure.
  g.uuliLogTurn = next.catch(() => {});
  return next;
}

async function cursors(mem: Memory): Promise<Record<string, Cursor>> {
  return (await mem.getSetting<Record<string, Cursor>>(SETTING)) ?? {};
}

async function saveCursor(mem: Memory, id: string, cursor: Cursor): Promise<void> {
  await mem.setSetting(SETTING, { ...(await cursors(mem)), [id]: cursor });
}

const isContract = (p: Processor | CoreProcessor): p is Processor => 'apply' in p;

/**
 * Runs one contract processor up to `head`. A new version deletes what it wrote and replays from the
 * start. A failing event stops it there, to retry next call.
 */
async function runContract(mem: Memory, p: Processor, head: number): Promise<void> {
  const stored = (await cursors(mem))[p.id];
  let seq = stored?.seq ?? 0;
  if (stored?.version !== p.version) {
    await mem.deleteThingsBy(p.id);
    seq = 0;
  }
  if (stored?.version === p.version && seq === head) return;
  const writer = mem.writer(p.id);
  try {
    for await (const page of mem.eventPages({
      kinds: p.listens,
      afterSeq: seq,
      throughSeq: head
    })) {
      for (const e of page) {
        await p.apply(e, writer);
        seq = e.seq;
      }
    }
    seq = head;
  } finally {
    await saveCursor(mem, p.id, { seq, version: p.version });
  }
}

/**
 * Runs one core processor up to `head`, when active. It stops before a message whose text was
 * stripped, until a re-read puts it back; one in `unreturned` never will be, so it is skipped.
 */
async function runCore(
  mem: Memory,
  p: CoreProcessor,
  call: { head: number; now: Date; unreturned: ReadonlySet<string> }
): Promise<void> {
  if (!(await p.active(call.now))) return;
  const stored = (await cursors(mem))[p.id];
  if (stored?.seq === call.head) return;
  // A stripped message can hold several readers at the same place across many sweeps. Stop
  // fetching at that page. Still give the processor one ordered batch and save only on success.
  const ready: LoggedEvent[] = [];
  let last = stored?.seq ?? 0;
  let seq = call.head;
  pages: for await (const page of mem.eventPages({
    kinds: p.listens,
    afterSeq: last,
    throughSeq: call.head
  })) {
    for (const e of page) {
      if (TEXT_KINDS.includes(e.kind) && typeof e.body.text !== 'string') {
        if (!call.unreturned.has(e.id)) {
          seq = last;
          break pages;
        }
      } else ready.push(e);
      last = e.seq;
    }
  }
  if (ready.length) await p.run(ready, call.now);
  if (seq !== stored?.seq) await saveCursor(mem, p.id, { seq });
}

/** Deletes each hand-off kind up to the lowest cursor among its listeners; none listening, none. */
async function pruneHandoffs(mem: Memory, list: (Processor | CoreProcessor)[]): Promise<void> {
  const at = await cursors(mem);
  for (const kind of HANDOFF_KINDS) {
    const readers = list.filter((p) => p.listens.includes(kind));
    if (readers.length === 0) continue;
    const lowest = Math.min(...readers.map((p) => at[p.id]?.seq ?? 0));
    if (lowest > 0) await mem.pruneEvents(kind, lowest);
  }
}

/**
 * Runs every processor in `list` in the log's turn, then prunes hand-off kinds and strips message
 * text. A failing processor keeps its cursor; the others still run.
 */
export async function runProcessors(
  list: (Processor | CoreProcessor)[],
  opts: { now: Date; unreturned?: ReadonlySet<string> }
): Promise<void> {
  await inLogTurn(() =>
    backgroundWork(async () => {
      const mem = await memory();
      const head = await mem.headSeq();
      for (const p of list) {
        try {
          await timed(`processor.${p.id}`, async () => {
            if (isContract(p)) await runContract(mem, p, head);
            else
              await runCore(mem, p, {
                head,
                now: opts.now,
                unreturned: opts.unreturned ?? new Set()
              });
          });
        } catch (e) {
          // Database errors can carry the entire message in the query parameters.
          const code = e && typeof e === 'object' && 'code' in e ? e.code : null;
          const reason =
            typeof code === 'string' && /^[A-Z0-9_]{1,40}$/.test(code) ? code : 'unknown';
          console.error(`uuli: processor ${p.id} failed (${reason})`);
        }
      }
      await timed('processor.prune-and-strip', async () => {
        await pruneHandoffs(mem, list);
        await mem.stripText(TEXT_KINDS, head);
      });
    })
  );
}

/** Where a processor has read up to in the log, or null when it has no cursor yet. */
export async function processorCursor(id: string): Promise<number | null> {
  return (await cursors(await memory()))[id]?.seq ?? null;
}

/** Moves a processor with a cursor to the log's head, skipping what was logged while paused. */
export async function jumpProcessor(id: string): Promise<void> {
  await inLogTurn(async () => {
    const mem = await memory();
    const at = await cursors(mem);
    if (at[id]) await saveCursor(mem, id, { ...at[id], seq: await mem.headSeq() });
  });
}

/** Forgets a processor's cursor, so its next run starts from the log's start. */
export async function resetProcessor(id: string): Promise<void> {
  await inLogTurn(async () => {
    const mem = await memory();
    const { [id]: _gone, ...rest } = await cursors(mem);
    await mem.setSetting(SETTING, rest);
  });
}
