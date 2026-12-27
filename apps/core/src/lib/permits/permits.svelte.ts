// The tools waiting for the user's yes, heard from `/api/permits` while the dashboard is open. A
// chat shows its own in the chat; the rest show over whatever screen is open (`PermitLayer`).
// docs/decisions/2026-12-10_your-ais-tools-ask-you-first.md
import { SvelteMap } from 'svelte/reactivity';
import { toast } from '#lib/ui/toast.svelte.ts';
import { send } from '#lib/api.ts';
import type { PermitAsk } from './types.ts';
import type { LaunchProject } from '../server/projects.ts';

// A run drawer or detail view can take over an otherwise floating card.
export const inlineRuns = new SvelteMap<string, number>();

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
        const next = JSON.parse(e.data) as PermitAsk[];
        const removed = permits.asks.filter(
          (a) => a.local?.workflowInput && !next.some((n) => n.id === a.id)
        );
        permits.asks = next;
        if (removed.length) {
          void import('#lib/chats/sidebar-runs.svelte.ts').then((m) => m.refreshRuns());
          const chat = permits.shownIn;
          if (chat && removed.some((a) => a.chat === chat)) void refreshChat(chat);
        }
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
    | { changes: string }
    | 'save'
    | 'session'
    | 'prefix'
    | 'always'
    | import('../chats/pull-status.ts').PullStep,
  project?: LaunchProject
): Promise<void> {
  const path = `/api/permits/${encodeURIComponent(ask.id)}`;
  const body = {
    allow,
    code: ask.code,
    ...(ask.recovered && { chat: ask.chat }),
    launchScope,
    launchIndex,
    selection,
    project,
    ...(remember ? { remember } : {})
  };
  const result = project
    ? await startInCopy(path, body)
    : await send<{ outcome?: string }>(path, 'POST', body);
  if (result?.outcome === 'partial') toast('Some workers could not start. Check Team activity.');
  if (result?.outcome === 'failed') toast('No workers started. Review the handoff and try again.');
  permits.asks = permits.asks.filter((a) => a.id !== ask.id);
  if (((ask.recovered && allow) || ask.local?.workflowInput) && ask.chat)
    void refreshChat(ask.chat);
  if (typeof window !== 'undefined')
    window.dispatchEvent(new CustomEvent('uuli-permit-answered', { detail: ask.chat }));
}

export class BuildRefused extends Error {
  constructor(
    message: string,
    readonly switchToAsk: boolean
  ) {
    super(message);
  }
}
async function startInCopy(path: string, body: unknown) {
  const response = await fetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body)
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data?.ok)
    throw new BuildRefused(
      data?.message || 'Check the project and try again.',
      data?.needsAskMode === true
    );
  const { refreshProjects } = await import('../chats/projects.svelte.ts');
  const { work } = await import('../chats/work.svelte.ts');
  void refreshProjects();
  if (work.chat) void work.load(work.chat);
  window.dispatchEvent(new Event('uuli-chat-models'));
  return data;
}

async function refreshChat(chat: string) {
  const { chats } = await import('#lib/chats/store.svelte.ts');
  const { refresh } = await import('#lib/chats/thread.ts');
  await refresh(chats, chat);
}

export const homeRequests = $state<{ slot?: HTMLElement }>({});
