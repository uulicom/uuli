import type { NativeProvider } from '../../chats/models.ts';
// The status panel never keeps tool inputs, outputs, paths, URLs or credentials.
type State = 'configured' | 'connected' | 'pending' | 'failed' | 'sign-in needed';
type Turn = {
  provider: NativeProvider;
  profile: string;
  scope?: string;
  servers: Map<string, State>;
  succeeded: number;
  failed: number;
  finished: boolean;
};
const recent = new Map<string, Turn>();
export function beginDeveloperStatus(
  id: string,
  provider: Turn['provider'],
  profile: string,
  scope?: string
) {
  const last = recent.get(id);
  const turn: Turn = {
    provider,
    profile,
    scope,
    servers: new Map(),
    succeeded: 0,
    failed: 0,
    finished: false
  };
  recent.delete(id);
  recent.set(id, turn);
  if (recent.size > 64) recent.delete(recent.keys().next().value!);
  return {
    previous:
      scope &&
      last?.scope === scope &&
      last.profile === profile &&
      last.provider === provider &&
      last.finished &&
      (last.succeeded || last.failed)
        ? 'Last turn in this checkout reported ' +
          last.succeeded +
          ' successful tool results and ' +
          last.failed +
          ' failures. Continue from the conversation. Verify current state before retrying any changes. '
        : '',
    configure(names: string[]) {
      for (const name of names.slice(0, 64))
        if (/^[a-zA-Z0-9_:-]{1,120}$/.test(name)) turn.servers.set(name, 'configured');
    },
    update(name: string, status: unknown) {
      if (!turn.servers.has(name)) return;
      if (status === 'ready' || status === 'connected') turn.servers.set(name, 'connected');
      else if (status === 'needs-auth') turn.servers.set(name, 'sign-in needed');
      else if (status === 'failed' || status === 'pending') turn.servers.set(name, status);
    },
    result(success: boolean) {
      if (success) turn.succeeded++;
      else turn.failed++;
    },
    finish() {
      turn.finished = true;
    }
  };
}
export function developerStatus(id: string, profile: string) {
  const turn = recent.get(id);
  if (!turn || turn.profile !== profile) return;
  return Array.from(turn.servers, ([name, status]) => ({ name, status }));
}
