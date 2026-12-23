import { releaseInfo } from './diagnostic-release.ts';
import { positions } from '../diagnostic-frames.ts';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { logsDir } from '@uuli/platform';
import { desktopDev } from './homes.ts';
import { openHistory, type History } from './diagnostic-store.ts';
import { events, type Fields, type Kind, type Row } from './diagnostic-events.ts';

type Scope = { request: string; span: string; parent?: string; cause: { ai?: string } };
const context = new AsyncLocalStorage<Scope>();
const session = randomUUID();
const sink = new AsyncLocalStorage<History>();
let store: History | undefined;
let retryAt = 0;
export function history() {
  if (sink.getStore()) return sink.getStore();
  if (
    process.env.NODE_TEST_CONTEXT ||
    process.env.UULI_APP !== '1' ||
    process.env.UULI_DIAGNOSTICS !== '1'
  )
    return;
  if (!store && Date.now() >= retryAt) {
    try {
      const dir =
        process.env.VITE_UULI_DESKTOP_DEV === 'fresh'
          ? process.env.UULI_HOME
          : desktopDev()
            ? join(logsDir(), '..', 'Uuli Dev')
            : logsDir();
      if (!dir) return;
      store = openHistory(join(dir, 'Diagnostics'));
      setInterval(() => {
        try {
          store?.prune();
        } catch {}
      }, 3600000).unref();
    } catch {
      retryAt = Date.now() + 60000;
    }
  }
  return store;
}
export function withHistory<T>(db: History, work: () => T) {
  return sink.run(db, work);
}
export function trace<T>(work: () => T): T {
  const id = randomUUID();
  return context.run({ request: id, span: id, cause: {} }, work);
}
export function span<T>(work: () => T): T {
  const outer = context.getStore();
  return outer
    ? context.run(
        { request: outer.request, parent: outer.span, span: randomUUID(), cause: outer.cause },
        work
      )
    : trace(work);
}
export function resume<T>(saved: Scope | undefined, work: () => T): T {
  return saved ? context.run(saved, work) : trace(work);
}
export function scope() {
  return context.getStore();
}
const hash = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 12);
export function framesOf(error: unknown) {
  return positions(error, 'server').map(({ base, line, column }) => ({
    file: hash(base),
    line,
    column
  }));
}
let observer: ((row: Row) => void) | undefined;
export function observeDiagnostics(fn: (row: Row) => void) {
  observer = fn;
}
export function record<K extends Kind>(
  event: K,
  data: Fields<K>,
  level: Row['level'] = 'info',
  frames?: Row['frames'],
  observedAt = Date.now()
) {
  try {
    const db = history();
    if (!db || !Object.hasOwn(events, event)) return;
    const parsed = events[event].safeParse(data);
    if (!parsed.success) return;
    const id = randomUUID();
    const details = parsed.data;
    if (
      event === 'app.interrupted' ||
      (event === 'mcp.live' && 'reason' in details && String(details.reason) === 'failed')
    )
      level = 'error';
    if (level === 'error' && !frames) frames = framesOf(new Error()).slice(1);
    const current = scope();
    const reference =
      event === 'app.crash' && 'reference' in details
        ? details.reference
        : level === 'error'
          ? hash(
              JSON.stringify([
                event,
                'reason' in details ? details.reason : null,
                'provider' in details ? details.provider : null,
                'operation' in details ? details.operation : null,
                'step' in details ? details.step : null,
                event === 'chat.failed' ? current?.cause.ai : null,
                event === 'shell.panic' && 'offsets' in details ? details.offsets : null,
                frames
              ])
            ).toUpperCase()
          : undefined;
    const row = {
      at: new Date(observedAt).toISOString(),
      ...releaseInfo,
      session,
      request: current?.request ?? id,
      span: current?.span ?? id,
      parent: current?.parent,
      uptimeMs: Math.round(process.uptime() * 1000),
      event,
      data: details,
      level,
      frames,
      reference
    };
    if (db.add(row)) {
      try {
        observer?.(row as Row);
      } catch {
        /* Optional. */
      }
      if (current && event === 'ai.ended' && 'purpose' in details && details.purpose === 'chat')
        current.cause.ai = reference;
      return reference;
    }
  } catch {
    /* Diagnostics may never interrupt an action. */
  }
}
