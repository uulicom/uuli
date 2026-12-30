import { detached } from '../runtime.ts';
// The watcher (docs/decisions/2026-11-19_uuli-notes-the-day-with-a-breather.md): while on, it
// reads all sources every two minutes, changed inboxes every three seconds and the front app
// every 20 seconds. The processors turn that into moments
// and keepers. A breather reads nothing; on resume the cursors jump to now, so the gap is never
// read. Off the Mac each reader checks the platform's capability table.
import { DEEP_SWITCHES, type AccessChoice, type DeepChoice, type SourceKind } from '@uuli/contract';
import { rulesFor } from '@uuli/funnel';
import { memory } from '@uuli/memory';
import { AI_READS, nextDeep, type AiReads } from '#lib/switches.ts';
import { modelStore, searchPack } from '../model-packs.ts';
import { readHome } from '../homes.ts';
import { changedInboxes, inboxStamps, INBOX_MS, type Stamps } from './inbox.ts';
import { available } from '@uuli/platform';
import { revealPlaying } from '../after-run.ts';
import { commitments, retrySorts } from '../processors/commitments.ts';
import { PROCESSORS } from '../processors/index.ts';
import { moments } from '../processors/moments.ts';
import { jumpProcessor, processorCursor, type CoreProcessor } from '../processors/run.ts';
import { agentsSource } from '../sources/agents.ts';
import { calendarSource } from '../sources/calendar.ts';
import { filesSource } from '../sources/files.ts';
import { os } from '@uuli/platform';
import { discardFront, FRONT_MS, sampleFront, stopFront } from '../sources/front.ts';
import { raiseWatchFloors } from '../sources/floors.ts';
import { noteGaps } from '../sources/gaps.ts';
import { mailSource } from '../sources/mail.ts';
import { messagesFrom, messagesSource } from '../sources/messages.ts';
import { jumpSource, readSource } from '../sources/read.ts';
import { visitsSource } from '../sources/visits.ts';
import { stopFileNotices } from './file-events.ts';
import { collecting, saveState, watchState, type WatchState } from './state.ts';

// Re-exported for the watch route and the sampler; the state lives in `state.ts`.
export { collecting, watchState } from './state.ts';

const SWEEP_MS = 120_000;

const g = globalThis as unknown as {
  uuliWatch?: {
    sweep?: ReturnType<typeof setInterval>;
    front?: ReturnType<typeof setInterval>;
    running?: boolean;
    checking?: boolean;
    fullPending?: boolean;
    stamps?: Stamps;
    inboxTick?: () => void;
    tick?: () => void;
    sampling?: boolean;
    frontTick?: () => void;
  };
};

// ---------------------------------------------------------------------------
// Turning it on and off

/** On, off, or a breather of `minutes` (null: until turned back on). */
export async function setWatch(
  action: 'on' | 'off' | 'pause' | 'resume',
  minutes?: number | null,
  opts: { now?: Date } = {}
): Promise<WatchState> {
  const now = opts.now ?? new Date();
  const s = await watchState();
  if (action === 'on' || action === 'resume') {
    // A breather whose time is up was not collected either, so its gap is skipped too.
    const wasCollecting = s.on && s.pausedUntil === null;
    s.on = true;
    s.pausedUntil = null;
    // Skip the gap: what happened while off or paused is never read. Before the day's first read
    // there is no gap; only the old watcher's floors move to now.
    if (!wasCollecting) {
      if ((await processorCursor(moments.id)) !== null) await skipGap(now);
      else await raiseWatchFloors(now);
    }
  } else if (action === 'off') {
    s.on = false;
    s.pausedUntil = null;
    stopFileNotices();
  } else if (action === 'pause') {
    s.on = true;
    stopFileNotices();
    // "Until I turn you back on" is a pause with no end, shown as a pause, not as off.
    s.pausedUntil = minutes
      ? new Date(now.getTime() + minutes * 60_000).toISOString()
      : '9999-12-31T00:00:00.000Z';
  }
  if (g.uuliWatch) g.uuliWatch.stamps = undefined;
  await saveState(s);
  if (os === 'linux' && (action === 'off' || action === 'pause')) discardFront();
  else if (action === 'pause' || action === 'off') stopFront();
  if (action === 'on' || action === 'resume') {
    void sweepNow({ now });
    if (os === 'linux') g.uuliWatch?.frontTick?.();
  }
  return s;
}

/**
 * Moves the watcher's sources and the day's processors to now. Only the day's processors skip
 * what a scan logged during the gap: it is a gap in the day, not in what Uuli knows.
 */
async function skipGap(now: Date): Promise<void> {
  for (const source of [messagesSource, mailSource, visitsSource, filesSource, agentsSource])
    await jumpSource(source, { now });
  for (const p of [moments, commitments]) await jumpProcessor(p.id);
}

export async function setAiSort(on: boolean) {
  const s = await watchState();
  s.aiSort = on;
  s.aiSortChosen = true;
  await saveState(s);
}

/** "Note window titles" (Windows and Linux): the person's own yes, asked once on Your day. */
export async function setTitles(on: boolean) {
  const s = await watchState();
  s.titles = on;
  await saveState(s);
  if (os === 'linux' && !on) discardFront('titles');
}

// ---------------------------------------------------------------------------
// Guards

export async function rules() {
  const stored = await (await memory()).guardrails();
  return { store: rulesFor('day', stored), say: rulesFor('say', stored) };
}

// ---------------------------------------------------------------------------
// The sweep

// Use exactly the normal readers, access checks, cursors and processor order for early reads.
async function readInbox(source: typeof messagesSource | typeof mailSource, now: Date) {
  const readers = PROCESSORS.filter(
    (p): p is CoreProcessor => 'run' in p && p.listens.includes('message')
  );
  const from = await messagesFrom(readers, now, source.id);
  return readSource(source, { now, processors: PROCESSORS, from: from ?? undefined });
}

export async function checkInboxes() {
  const state = g.uuliWatch;
  if (
    !state?.stamps ||
    !Object.keys(state.stamps).length ||
    state.running ||
    state.checking ||
    revealPlaying()
  )
    return;
  state.checking = true;
  try {
    const previous = state.stamps;
    const s = await watchState();
    const mem = await memory();
    const current = await inboxStamps(readHome(), s, await mem.getSetting<AccessChoice>('access'));
    if (state.stamps !== previous) return;
    state.stamps = current;
    for (const id of changedInboxes(previous, current)) {
      if (state.stamps !== current || state.fullPending) break;
      const fresh = await watchState();
      if (!fresh.on || fresh.pausedUntil !== null) break;
      const access = await mem.getSetting<AccessChoice>('access');
      if (access?.deep?.[id] !== true) continue;
      const source = id === 'messages' ? messagesSource : mailSource;
      await readInbox(source, new Date());
    }
  } catch (e) {
    console.error('uuli: early inbox check failed', e);
  } finally {
    state.checking = false;
    if (state.fullPending) {
      state.fullPending = false;
      state.tick?.();
    }
  }
}

/** One sweep: each source read into the log, the processors after each. No-op while one runs. */
export async function sweepNow(opts: { now?: Date } = {}): Promise<WatchState['last'] | null> {
  g.uuliWatch ??= {};
  if (g.uuliWatch.running) return null;
  if (g.uuliWatch.checking) {
    g.uuliWatch.fullPending = true;
    return null;
  }
  // Set before the first await: the persona eval waits on it right after turning the watcher on.
  g.uuliWatch.running = true;
  const now = opts.now ?? new Date();
  const t0 = Date.now();
  try {
    let s = await watchState();
    // A breather with an end: when it ends, collection resumes from now and its gap is skipped.
    if (s.on && s.pausedUntil && new Date(s.pausedUntil) <= now)
      s = await setWatch('resume', undefined, { now });
    if (!collecting(s, now)) {
      g.uuliWatch.stamps = undefined;
      stopFileNotices();
      // A breather reads nothing new, but a new item still gets the rules' read. Never the AI's:
      // nothing leaves in a breather.
      if (s.on) await (await import('../reads/index.ts')).refreshReads(now, { ai: false });
      return null;
    }
    // Leave source cursors untouched until the selected pack can serve the processors.
    const store = modelStore();
    const pack = searchPack();
    if (store && !store.status(pack).ready) {
      void store.ensure(pack).catch(() => {});
      return null;
    }
    const mem = await memory();
    const keepers = async () =>
      (await mem.db.query<{ n: number }>('select count(*)::int as n from keepers')).rows[0]?.n ?? 0;
    const before = await keepers();

    if (available('messages') || available('mail'))
      g.uuliWatch.stamps = await inboxStamps(
        readHome(),
        s,
        await mem.getSetting<AccessChoice>('access')
      );
    const messages = await readInbox(messagesSource, now);
    const mail = await readInbox(mailSource, now);
    const read = { now, processors: PROCESSORS };
    const visits = await readSource(visitsSource, read);
    const files = await readSource(filesSource, read);
    await readSource(agentsSource, read);
    // An unsupported source must not replace a restored count with a new, empty read.
    if (available('calendar')) await readSource(calendarSource, read);
    // Lines a failed sort call left for this sweep go to the sorter again, in smaller batches.
    await retrySorts(now).catch((e: unknown) =>
      console.error('uuli: the lines left from a failed sort could not be sorted again', e)
    );

    // App time from before the watcher started, kept before macOS drops it. Loaded lazily:
    // history.ts reads the watcher's state.
    void import('../apptime/history.ts')
      .then((m) => m.importAppHistory())
      .catch((e) => console.error('uuli: app history import failed', e));
    // What matters to the user, read again (at most every 30 minutes). Lazy for the same reason.
    void import('../cares/index.ts')
      .then((m) => m.refreshCares(now))
      .catch((e) => console.error('uuli: reading what matters failed', e));
    // What each open item is about: the rules every sweep, the AI with AI sorting on.
    void import('../reads/index.ts')
      .then((m) => m.refreshReads(now, { ai: true }))
      .catch((e) => console.error('uuli: reading list items failed', e));
    // Where they are: today's time zone, once a day, so travel shows the same day.
    void import('../life/place.ts')
      .then((m) => m.noteZone(now))
      .catch((e) => console.error('uuli: noting the time zone failed', e));
    // The full text: a few hundred more passages read for meaning each sweep, never while a
    // run's reveal plays (`after-run.ts`): the model takes every core.
    if (!revealPlaying())
      void import('../passages/embed.ts')
        .then((m) => m.embedPassages(m.EMBED_PER_SWEEP, m.EMBED_SWEEP_MS))
        .catch((e) => console.error('uuli: reading passages for meaning failed', e));

    // The user may have paused while this sweep ran: their switches win.
    const added = (await keepers()) - before;
    const fresh = await watchState();
    fresh.lastSweep = now.toISOString();
    fresh.started ??= now.toISOString();
    fresh.last = {
      messages: messages.admitted + mail.admitted,
      keepers: added,
      visits: visits.admitted,
      files: files.admitted,
      ms: Date.now() - t0
    };
    await saveState(fresh);
    if (!collecting(fresh)) stopFileNotices();
    return fresh.last;
  } catch (e) {
    console.error('uuli: watch sweep failed', e);
    return null;
  } finally {
    g.uuliWatch.running = false;
  }
}

/** Every deeper read off: what an access saved with none of them said. */
const NONE_SAID: Partial<DeepChoice> = Object.fromEntries(DEEP_SWITCHES.map((k) => [k, false]));

/**
 * Sets the Messages, Mail or Calendar read, or the AI-prompt read level, from Settings. Other deep
 * switches keep their value. Turning one on sweeps now. Lowering the AI level keeps what was built.
 */
export async function setReads(change: {
  messages?: boolean;
  calendar?: boolean;
  mail?: boolean;
  ai?: AiReads;
}) {
  const mem = await memory();
  const access = (await mem.getSetting<AccessChoice>('access')) ?? { sources: {}, folders: [] };
  const was = !!access.deep?.messages;
  const wasMail = !!access.deep?.mail;
  // An access with no deep choices never said yes, so each stays off (hard rule 2).
  const deep = nextDeep(access.deep ?? NONE_SAID, {
    messages: change.messages,
    calendar: change.calendar,
    mail: change.mail,
    ...(change.ai ? AI_READS[change.ai] : {})
  });
  if (g.uuliWatch && (deep.messages !== was || deep.mail !== wasMail))
    g.uuliWatch.stamps = undefined;
  await mem.mergeSetting('access', {
    sources: {
      ...access.sources,
      messages: deep.messages,
      calendar: deep.calendar,
      mail: deep.mail
    },
    deep
  });
  // Turned back on: each read starts from now, so the time it was off is never read. A first
  // yes has no cursor yet, so its first read looks back (`mailSource`: 90 days).
  if (deep.messages && !was) await jumpSource(messagesSource, { now: new Date() });
  if (deep.mail && !wasMail) await jumpSource(mailSource, { now: new Date() });
  if (deep.messages !== was || deep.mail !== wasMail || change.calendar) void sweepNow();
}

/** One sample of the app in front; a failure is stored as a gap in app time. */
export async function sampleFrontOnce(sample: () => Promise<void> = sampleFront): Promise<void> {
  try {
    await sample();
  } catch (e) {
    console.error('uuli: reading the app in front failed', e);
    await noteGaps('apps' satisfies SourceKind, new Date().toISOString(), [
      { part: 'the app in front', why: 'unreadable' }
    ]).catch((err) => console.error('uuli: noting the app in front gap failed', err));
  }
}

/**
 * Starts the watcher's clocks once per process. They call through `g.uuliWatch.tick`, which each
 * module load replaces, so a `vite dev` reload takes effect on the next sweep.
 */
export function startWatcher() {
  g.uuliWatch ??= {};
  g.uuliWatch.tick = () => {
    if (!detached()) void sweepNow();
  };
  g.uuliWatch.inboxTick = () => {
    if (!detached()) void checkInboxes();
  };
  g.uuliWatch.frontTick = () => {
    const watcher = g.uuliWatch;
    if (!watcher || detached() || watcher.sampling) return;
    watcher.sampling = true;
    void sampleFrontOnce().finally(() => {
      watcher.sampling = false;
    });
  };
  if (g.uuliWatch.sweep) return;
  if (available('messages') || available('mail'))
    setInterval(() => g.uuliWatch?.inboxTick?.(), INBOX_MS).unref();
  g.uuliWatch.sweep = setInterval(() => g.uuliWatch?.tick?.(), SWEEP_MS);
  if (available('watch-front-app'))
    g.uuliWatch.front = setInterval(() => g.uuliWatch?.frontTick?.(), FRONT_MS);
  if (os === 'linux' && g.uuliWatch.front) g.uuliWatch.frontTick();
  setTimeout(() => g.uuliWatch?.tick?.(), 5_000);
}
