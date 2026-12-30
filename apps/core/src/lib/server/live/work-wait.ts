import { windowLifetime } from '../runtime.ts';
import { pauseForDecision } from '../decision-time.ts';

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

export function cancelWorkRequest(chat: string) {
  pending.get(chat)?.finish(null);
}

export function cancelWorkRequests() {
  for (const request of pending.values()) request.finish(null);
}

export function waitForWork(
  chat: string,
  kind: Request['kind'],
  target: string,
  signal: AbortSignal,
  show: (kind?: Request['kind']) => void
) {
  signal = AbortSignal.any([signal, windowLifetime()]);
  if (signal.aborted || pending.has(chat)) return Promise.resolve(null);
  return new Promise<string | null>((resolve) => {
    const id = crypto.randomUUID();
    const stop = () => finish(null);
    const resume = pauseForDecision(chat);
    function finish(session: string | null) {
      if (pending.get(chat)?.id !== id) return;
      resume();
      signal.removeEventListener('abort', stop);
      pending.delete(chat);
      resolve(session);
      show();
    }
    pending.set(chat, { kind, target, id, finish });
    signal.addEventListener('abort', stop, { once: true });
    show(kind);
  });
}
