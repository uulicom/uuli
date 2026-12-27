// Keep the host switch atomic with native terminal creation. A list/create
// race cannot launch on a host the user no longer has selected.
import { createHash } from 'node:crypto';
import { memory } from '@uuli/memory';
import type { SSHHost } from './types.ts';

export const selectionKey = (chat: string) => 'project-host:' + chat;
export const switching = new Set<string>();
const terminals = new Map<string, string>();
export const terminalActive = (chat: string) => [...terminals.values()].includes(chat);

export function binding(h: SSHHost | null) {
  return h
    ? createHash('sha256')
        .update(
          JSON.stringify([
            h.hostname,
            h.port,
            h.user ?? '',
            h.key,
            h.folder,
            h.alias,
            h.project ?? ''
          ])
        )
        .digest('hex')
    : null;
}
// A lease covers either a native PTY or the lifetime of one SSH command.
// Native lease IDs arrive from the signed shell, never the web page.
export async function terminalState(
  id: string,
  chat: string,
  opening: boolean,
  expected: string | null
) {
  if (!opening) {
    if (terminals.get(id) === chat) terminals.delete(id);
    return true;
  }
  // Claim before the first await so a switch cannot complete between reading
  // the stored host and checking its project and permissions.
  if (switching.has(chat) || terminals.has(id)) return false;
  terminals.set(id, chat);
  let valid = false;
  try {
    const host = expected
      ? await (await import('./ssh-transport.ts')).remoteHost(chat)
      : await (await memory()).getSetting<SSHHost>(selectionKey(chat));
    valid = terminals.get(id) === chat && expected === binding(host);
    return valid;
  } catch {
    return false;
  } finally {
    if (!valid && terminals.get(id) === chat) terminals.delete(id);
  }
}
