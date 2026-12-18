import { PERMIT_WAIT_MS } from '../../permits/types.ts';

type Request = { kind: 'start' | 'commands'; target: string; id: string };
type Pending = Request & { finish: (session: string | null) => void };

// One foreground question per chat. Never persist a continuation across a restart.
const pending = ((globalThis as { uuliWorkRequests?: Map<string, Pending> }).uuliWorkRequests ??=
  new Map<string, Pending>());
export function workRequest(chat: string, kind: Request['kind'], target: string) {
  const p = pending.get(chat);
  return p?.kind === kind && p.target === target ? p.id : undefined;
}

export function finishWorkRequest(chat: string, id: unknown, session: string | null) {
  const p = pending.get(chat);
  if (p && p.id === id) p.finish(session);
}

export function waitForWork(
  chat: string,
  kind: Request['kind'],
  target: string,
  signal: AbortSignal,
  show: (kind?: Request['kind']) => void,
  ms = PERMIT_WAIT_MS
) {
  if (signal.aborted || pending.has(chat)) return Promise.resolve(null);
  return new Promise<string | null>((resolve) => {
    const id = crypto.randomUUID();
    const stop = () => finish(null);
    const timer = setTimeout(stop, ms);
    function finish(session: string | null) {
      if (pending.get(chat)?.id !== id) return;
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
      pending.delete(chat);
      show();
      resolve(session);
    }
    pending.set(chat, { kind, target, id, finish });
    signal.addEventListener('abort', stop, { once: true });
    show(kind);
  });
}
