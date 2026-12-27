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
        .update(JSON.stringify([h.hostname, h.port, h.user ?? '', h.key, h.folder, h.alias]))
        .digest('hex')
    : null;
}
// Called only with the launch key from native code. The identifier is a new,
// random value issued per PTY, independent from any visible terminal ID.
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
  const host = await (await memory()).getSetting<SSHHost>(selectionKey(chat));
  if (switching.has(chat) || expected !== binding(host) || terminals.has(id)) return false;
  terminals.set(id, chat);
  return true;
}
