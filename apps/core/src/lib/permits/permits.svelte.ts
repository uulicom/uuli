// The tools waiting for the user's yes, heard from `/api/permits` while the dashboard is open. A
// chat shows its own in the chat; the rest show over whatever screen is open (`PermitLayer`).
// docs/decisions/2026-12-10_your-ais-tools-ask-you-first.md
import { toast } from '#lib/ui/toast.svelte.ts';
import { send } from '#lib/api.ts';
import type { PermitAsk } from './types.ts';

export const reviewTarget = $state<{ current?: { id: string; target: string } }>({});
export const permits = $state<{ asks: PermitAsk[]; shownIn: string | null }>({
  asks: [],
  // The chat whose page is open, which shows that chat's cards itself.
  shownIn: null
});

/** Listens for waiting tools; returns the way to stop. Best effort: a dropped stream reconnects. */
export function followPermits(): () => void {
  let source: EventSource | null = null;
  let stopped = false;
  let retry: ReturnType<typeof setTimeout> | undefined;
  const connect = () => {
    if (stopped || typeof EventSource === 'undefined') return;
    const s = new EventSource('/api/permits');
    source = s;
    s.onmessage = (e: MessageEvent<string>) => {
      try {
        permits.asks = JSON.parse(e.data) as PermitAsk[];
      } catch {
        // A message it cannot read: the next one says it all again.
      }
    };
    s.onerror = () => {
      if (s.readyState !== EventSource.CLOSED) return;
      retry = setTimeout(connect, 1_000);
    };
  };
  connect();
  return () => {
    stopped = true;
    clearTimeout(retry);
    source?.close();
  };
}

/** The user's answer to one card. Throws when the core refuses, so the card can say so. */
export async function answer(
  ask: PermitAsk,
  allow: boolean,
  remember: boolean | 'chat' = false,
  launchScope?: 'chat' | 'always',
  launchIndex?: number,
  selection?:
    | import('../credentials.ts').CliAnswer
    | import('../credentials.ts').CredentialChoice
    | import('./types.ts').ChatSelection
    | string[][]
    | 'save'
    | 'session'
    | 'prefix'
    | 'always'
    | import('../chats/pull-status.ts').PullStep
): Promise<void> {
  const result = await send<{ outcome?: string }>(
    `/api/permits/${encodeURIComponent(ask.id)}`,
    'POST',
    {
      allow,
      code: ask.code,
      ...(ask.recovered && { chat: ask.chat }),
      launchScope,
      launchIndex,
      selection,
      ...(remember ? { remember } : {})
    }
  );
  if (result?.outcome === 'partial') toast('Some workers could not start. Check Team activity.');
  if (result?.outcome === 'failed') toast('No workers started. Review the handoff and try again.');
  permits.asks = permits.asks.filter((a) => a.id !== ask.id);
  if (ask.recovered && allow && ask.chat) {
    const { chats } = await import('#lib/chats/store.svelte.ts');
    const { refresh } = await import('#lib/chats/thread.ts');
    void refresh(chats, ask.chat);
  }
  if (typeof window !== 'undefined')
    window.dispatchEvent(new CustomEvent('uuli-permit-answered', { detail: ask.chat }));
}
