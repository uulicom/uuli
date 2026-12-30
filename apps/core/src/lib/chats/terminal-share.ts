import { send } from '../api.ts';
import type { TerminalClient } from './terminal-client.ts';

type Poll = {
  version: number;
  pending?: string;
  controlling: boolean;
  task?: { id: string; since: number; size?: { cols: number; rows: number } } | { id: string };
};

export type SharedTab = {
  pty: string;
  link: string;
  pending?: string;
  controlling?: boolean;
  stopped: boolean;
  closed?: boolean;
};

// The native process owns the PTY. Claim each write once, right before delivery.
export async function serveTerminal(
  endpoint: string,
  s: SharedTab,
  client: TerminalClient,
  alive: () => boolean,
  dedicated?: AbortSignal
) {
  const link = s.link;
  let version = 0;
  let lease = Date.now();
  while (!s.stopped) {
    const state = await send<Poll>(
      endpoint,
      'POST',
      { action: 'poll', link, version },
      undefined,
      dedicated
    );
    if (s.stopped) return;
    version = state.version;
    s.pending = state.pending;
    s.controlling = state.controlling;
    if (dedicated && Date.now() - lease >= 35_000) {
      const listed = await client.list();
      if (!listed.tabs.some((t) => t.ptyId === s.pty)) throw Error();
      lease = Date.now();
      if (s.stopped) return;
    }
    const task = state.task;
    if (!task) continue;
    let frame;
    if ('since' in task) {
      if (task.size) {
        if (!dedicated || !alive()) throw Error();
        await client.resize(s.pty, task.size.cols, task.size.rows);
        if (s.stopped || dedicated.aborted) return;
      }
      frame = await client.attach(s.pty, task.since);
    } else {
      if (!state.controlling || !alive()) throw Error();
      const { data, until, end } = await send<{ data?: string; until?: number; end?: boolean }>(
        endpoint,
        'POST',
        {
          action: 'claim',
          link,
          id: task.id
        },
        undefined,
        dedicated
      );
      if (s.stopped || dedicated?.aborted) return;
      if (!until) continue;
      if (!s.controlling || !alive() || Date.now() >= until) {
        // Drop the grant without acknowledging an unexecuted write or end.
        await send(endpoint, 'POST', { action: 'release', link }, undefined, dedicated);
        continue;
      }
      if (end) {
        if (!dedicated || dedicated.aborted || data !== undefined) throw Error();
        await client.close(s.pty);
        s.closed = true;
      } else if (data) await client.write(s.pty, data, until);
      else continue;
    }
    if (s.stopped) return;
    await send(
      endpoint,
      'POST',
      { action: 'finish', link, id: task.id, frame },
      undefined,
      dedicated
    );
    if (s.closed) {
      // The acknowledged close also removed this share on the server.
      s.stopped = true;
      return;
    }
  }
}
