// The scan as a source: run the scanners, then for each finished source write what is new or
// changed through the door and note its read. Only a full read writes `gone` for what it no longer
// lists. A failed, skipped or switched-off source writes nothing.
import type {
  AccessChoice,
  Missed,
  RawItem,
  ScanProgress,
  SourceKind,
  UuliEvent,
  Withheld
} from '@uuli/contract';
import { DAY_MS, SOURCE_KINDS } from '@uuli/contract';
import {
  fingerprint,
  isCredentialFile,
  itemId,
  runScanOffThread,
  type Msg,
  type ScanOptions
} from '@uuli/funnel';
import { memory } from '@uuli/memory';
import { available } from '@uuli/platform';
import { sanitizeScan } from '../scan-records.ts';
import { admit } from '../core/door.ts';
import { homeOnly, limitedToHome, NO_HOME, readHome } from '../homes.ts';
import { withoutForgotten } from '../item-marks.ts';
import { PROCESSORS } from '../processors/index.ts';
import type { Findings } from '../think.ts';
import { isBodyItem } from '../topics-stage.ts';
import { TOPIC_TEXT_SWITCH } from './index.ts';
import { chatReadNotes, chatReads } from './chat-reads.ts';
import { noteGaps } from './gaps.ts';
import { mailSource } from './mail.ts';
import { messageOf, messagesSource } from './messages.ts';
import { noteRead, readSource, type Read } from './read.ts';
import { mark, timed } from '../timing.ts';

/** How far back the scan re-reads Messages: the messages scanner's own window. */
const MESSAGE_DAYS = 90;

type Phase = ScanProgress['phase'];

type ScanResult = {
  /** New rows each source wrote to the log, its gone events included. */
  admitted: Record<string, number>;
  /** What the door kept out, by category. */
  withheld: Withheld[];
  /** The ids of the items whose new or changed version the door kept out of the log. */
  keptOut: string[];
  /** Pages, searches, documents, commits, prompts and messages: for topics, never logged. */
  bodies: RawItem[];
  credential: Findings['credential'];
  /** How each source's scan ended. `done` and `partial` change the log; only `done` ends items. */
  phases: Record<SourceKind, Phase>;
  /** The sources whose scan finished but named parts it could not read. */
  partial: ReadonlySet<SourceKind>;
  /**
   * The sources read in full, with their deep switch on. Only these may end a topic claim: with
   * the switch off, a missing topic was not looked for.
   */
  readInFull: ReadonlySet<SourceKind>;
};

/**
 * Scans this Mac (or `readHome`'s home) and writes what changed through the door. With Messages on
 * it first reads the messages source, so the scanner opens no chat database. Only a run calls it,
 * inside the run's turn, and only a scan writes `itemId` events, so it needs no other lock.
 * `beforeDoor` sees the bodies first, before anything reaches the log.
 */
export async function scanAll(
  asked: AccessChoice,
  opts: {
    now: Date;
    onProgress(p: ScanProgress): void;
    /** Called once, when the scanners are done and what they found goes through the door. */
    onDoor?(items: RawItem[]): void;
    /** Scanners and topics are done, but the list and passages are still being prepared. */
    onProcessing?(): void;
    scanners?: ScanOptions['scanners'];
    beforeDoor?: (bodies: RawItem[]) => Promise<void>;
  }
): Promise<ScanResult> {
  const { now } = opts;
  // A sandbox can run real scanners too. Only tests that supply their own
  // readers may use fixtures outside the synthetic home.
  const fixtures = process.env.NODE_TEST_CONTEXT && opts.scanners;
  const choice = limitedToHome() && !fixtures ? homeOnly(asked, readHome()) : asked;
  const phases = new Map<SourceKind, Phase>();
  // By the clock: the run's `now` is when it started, and the eval pins it.
  const doneAt = new Map<SourceKind, Date>();
  const missed = new Map<SourceKind, Missed[]>();
  const scanStart = Date.now();
  // The log's messages are read while the other scanners run: only the messages scanner waits on
  // them. A failed read fails that scanner, never the run.
  let logged: LoggedMessages | undefined;
  const feed = choice.deep?.messages ? loggedMessages(now) : undefined;
  const reading = feed
    ? timed(
        'scan.messages-from-log',
        () => feed.ready,
        (m) => ({ messages: m.messages.length })
      ).then((m) => {
        logged = m;
        return m;
      })
    : undefined;
  reading?.catch(() => {});
  // Mail is read into the log beside the scanners, so its passages are there for the reveal's
  // evidence; the mail scanner reads the index's headers on its own.
  const mailing = choice.deep?.mail
    ? timed('scan.mail-read', () =>
        readSource(mailSource, {
          now,
          from: new Date(now.getTime() - MESSAGE_DAYS * DAY_MS),
          processors: PROCESSORS
        })
      ).then(() => undefined)
    : undefined;
  mailing?.catch((e) => console.error('uuli: reading mail failed', e));
  let pending = true;
  const both = Promise.all([reading, feed?.finished, mailing].map((p) => p?.catch(() => {}))).then(
    () => {
      pending = false;
    }
  );
  // A page or site the user forgot stays out of everything the scan feeds (`item-marks.ts`).
  let scanned: RawItem[];
  try {
    scanned = await runScanOffThread(
      choice,
      (reported) => {
        const p = logged ? fedBy(logged, reported) : reported;
        phases.set(p.source, p.phase);
        if (p.phase === 'done' || p.phase === 'partial') doneAt.set(p.source, new Date());
        if (p.missed) missed.set(p.source, p.missed);
        opts.onProgress(p);
      },
      {
        home: readHome() ?? NO_HOME,
        now,
        messages: reading?.then((m) => m.messages),
        scanners: opts.scanners
      }
    )
      .then(sanitizeScan)
      .then(withoutForgotten);
    mark('scan.scanners', { ms: Date.now() - scanStart, items: scanned.length });
    // Topic discovery only needs the scanner output. The reveal still needs processed passages.
    await opts.beforeDoor?.(scanned.filter(isBodyItem));
    if (pending && (feed || mailing)) opts.onProcessing?.();
  } finally {
    await both;
  }
  opts.onDoor?.(scanned);
  const admitted: Record<string, number> = {};
  const withheld = new Map<string, number>();
  const keptOut: string[] = [];
  for (const kind of SOURCE_KINDS) {
    // Only `done` or `partial` changes the log.
    const finished = doneAt.get(kind);
    if (!finished) continue;
    const items = scanned.filter((i) => i.source === kind && !isBodyItem(i));
    const doorStart = Date.now();
    const events = await changes(kind, items, now, { gone: phases.get(kind) === 'done' });
    const changedMs = Date.now() - doorStart;
    const source = { id: kind, runs: 'scan' } as const;
    const r = await admit(
      source,
      events.filter((e) => e.kind !== 'gone')
    );
    if (r.skipped) {
      phases.set(kind, 'partial');
      missed.set(kind, [...(missed.get(kind) ?? []), { part: 'Some records', why: 'unreadable' }]);
    } else {
      const gone = events.filter((e) => e.kind === 'gone');
      if (gone.length) r.admitted += (await admit(source, gone)).admitted;
    }
    mark(`door.${kind}`, {
      ms: Date.now() - doorStart,
      changesMs: changedMs,
      items: items.length,
      events: events.length,
      admitted: r.admitted
    });
    // Whether or not it found anything new. A whole read clears the kind's gaps.
    await noteRead(kind, finished);
    await noteGaps(kind, finished.toISOString(), missed.get(kind) ?? []);
    admitted[kind] = r.admitted;
    for (const w of r.withheld) withheld.set(w.category, (withheld.get(w.category) ?? 0) + w.count);
    const written = new Set(r.written.map((e) => e.id));
    for (const e of events) {
      const id = e.body.itemId;
      if (e.kind === 'item' && !written.has(e.id) && typeof id === 'string') keptOut.push(id);
    }
  }

  return {
    admitted,
    withheld: [...withheld].map(([category, count]) => ({ category, count })),
    keptOut,
    bodies: scanned.filter(isBodyItem),
    credential: credentialIn(scanned, now),
    // The scan reports every kind, and the entries come from `SOURCE_KINDS`, so the cast holds.
    phases: Object.fromEntries(SOURCE_KINDS.map((k) => [k, phases.get(k) ?? 'skipped'])) as Record<
      SourceKind,
      Phase
    >,
    partial: new Set(SOURCE_KINDS.filter((k) => phases.get(k) === 'partial')),
    readInFull: new Set(
      SOURCE_KINDS.filter((k) => {
        const gate = TOPIC_TEXT_SWITCH[k];
        return phases.get(k) === 'done' && (!gate || !!choice.deep?.[gate]);
      })
    )
  };
}

/** The sources whose text becomes topics. Apps, the system, tools, music and screenshots carry none. */
export const TOPIC_SOURCES: readonly SourceKind[] = [
  'git',
  'agents',
  'browser',
  'files',
  'messages',
  'calendar',
  'mail'
];

/**
 * Whether every source that carries topic text ended `done` or `skipped`. Topics are found on
 * every run with text; only a whole read replaces the old ones, since a topic missing from a part
 * read may only be unread (`pipeline.ts`).
 */
export function wholeBodies(phases: Record<SourceKind, Phase>): boolean {
  return TOPIC_SOURCES.every((k) => phases[k] === 'done' || phases[k] === 'skipped');
}

/**
 * What the scan's read of the messages source gave the messages scanner, how it ended, and what
 * the reading screen should say about each chat app and Contacts (`chat-reads.ts`).
 */
type LoggedMessages = { messages: Msg[]; phase: Phase; missed: Missed[]; notes: string[] };

/**
 * Reads the messages source from the scan's window and returns it with text: new rows are logged,
 * logged ones get their text back, a breather's stay out. A first read reaches a year back.
 */
function loggedMessages(now: Date) {
  const from = new Date(now.getTime() - MESSAGE_DAYS * DAY_MS);
  // The scanner's timeout covers the read. Sorting a day's commitments can take much longer.
  const rows = Promise.withResolvers<Read>();
  const finished = readSource(messagesSource, {
    now,
    from,
    processors: PROCESSORS,
    onRead: rows.resolve
  });
  // A failed source returns before onRead. Always settle the scanner's input.
  void finished.then(rows.resolve, rows.reject);
  return { ready: rows.promise.then((read) => scanMessages(read, now)), finished };
}

async function scanMessages(read: Read, now: Date): Promise<LoggedMessages> {
  mark('scan.messages-read', { events: read.events.length });
  const messages = read.events
    .filter((e) => e.kind === 'message' || e.kind === 'alert')
    .map(messageOf)
    .filter((m) => m !== null);
  const notes = chatReadNotes(await chatReads(), now, available('full-disk-access'));
  return { messages, phase: read.phase, missed: read.missed, notes };
}

/**
 * The messages scanner's report against what it was fed. A partial source read makes it partial,
 * or it would end every conversation in the missed part. With no messages it skips. Its line says
 * a chat app or Contacts refused, failed or giving nothing while another read.
 */
function fedBy(logged: LoggedMessages, p: ScanProgress): ScanProgress {
  if (p.source !== 'messages' || p.phase === 'start') return p;
  const said = logged.notes.length
    ? { message: `${p.message.replace(/\.$/, '')}. ${logged.notes.join(' ')}` }
    : {};
  if (logged.phase !== 'partial' || (p.phase !== 'done' && p.phase !== 'partial'))
    return { ...p, ...said };
  return { ...p, ...said, phase: 'partial', missed: [...(p.missed ?? []), ...logged.missed] };
}

/**
 * One finished source's items against the log: an event per new or changed item, and with `gone`
 * (whole reads only) a `gone` event per item no longer listed.
 */
async function changes(
  kind: SourceKind,
  items: RawItem[],
  now: Date,
  read: { gone: boolean }
): Promise<UuliEvent[]> {
  // The wall clock, not `now`: a pinned clock scans one instant more than once, and each scan's
  // events must be new rows, never a rewrite of one with the same id.
  const seen = new Date().toISOString();
  const stored = new Map(
    (await (await memory()).snapshot([kind])).filter((r) => !r.gone).map((r) => [r.itemId, r])
  );
  const out: UuliEvent[] = [];
  const listed = new Set<string>();
  for (const item of items) {
    const id = itemId(item);
    listed.add(id);
    const prev = stored.get(id)?.item;
    if (prev && fingerprint(prev) === fingerprint(item)) continue;
    // The text a body would carry is for topics only, and never reaches the log.
    const { body: _body, ...logged } = item;
    out.push({
      id: `${kind}:${id}@${seen}`,
      at: item.at ?? now.toISOString(),
      seen,
      source: kind,
      kind: 'item',
      handles: [id, item.key],
      body: { itemId: id, item: { ...logged } }
    });
  }
  if (!read.gone) return out;
  for (const id of stored.keys()) {
    if (listed.has(id)) continue;
    out.push({
      id: `${kind}:${id}@${seen}`,
      at: now.toISOString(),
      seen,
      source: kind,
      kind: 'gone',
      handles: [id],
      body: { itemId: id }
    });
  }
  return out;
}

/** The first credential-looking file the scan saw, by type and age only. */
function credentialIn(items: RawItem[], now: Date): Findings['credential'] {
  const file = items.find((i) => !isBodyItem(i) && isCredentialFile(i));
  if (!file) return null;
  const ext = (file.label.match(/\.[a-z0-9]+$/i)?.[0] ?? '').toLowerCase();
  return {
    kind: ext ? `private key or secrets file (${ext})` : 'secrets file',
    ageDays: file.at ? Math.round((now.getTime() - Date.parse(file.at)) / DAY_MS) : 0
  };
}
