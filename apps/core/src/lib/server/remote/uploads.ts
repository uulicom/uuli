import { FILE_LIMIT, type Peer, type UploadPart } from '@uuli/remote-protocol';
import type { IncomingHttpHeaders } from 'node:http';

const life = 15 * 60_000;
const partSize = 48 * 1024;
type File = { data: Buffer; received: number; expires: number };
type Inbox = Map<string, File>;

export function partOf(headers: IncomingHttpHeaders, size: number): UploadPart | undefined {
  const id = headers['x-uuli-upload'];
  const match = /^bytes (\d{1,8})-(\d{1,8})\/(\d{1,8})$/.exec(headers['content-range'] ?? '');
  if (typeof id !== 'string' || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id) || !match)
    return;
  const [, offset, end, total] = match.map(Number);
  if (
    total <= 16 ||
    total > FILE_LIMIT + 16 ||
    offset % partSize !== 0 ||
    size <= 0 ||
    size !== Math.min(partSize, total - offset) ||
    end !== offset + size - 1
  )
    return;
  return { id, offset, total };
}

// Keep only encrypted data in RAM. The grant is per socket, the inbox per verified device.
export function uploads() {
  const inboxes = new Map<string, Inbox>();
  let used = 0;
  function remove(inbox: Inbox, id: string) {
    const item = inbox.get(id);
    if (item) {
      inbox.delete(id);
      used -= item.data.length;
    }
    return item;
  }
  const owner = (peer: Peer) => [peer.deviceId, peer.identityPubKey, peer.dhPubKey].join(':');
  function sweep(now = Date.now()) {
    for (const [key, inbox] of inboxes) {
      for (const [id, file] of inbox) if (file.expires <= now) remove(inbox, id);
      if (!inbox.size) inboxes.delete(key);
    }
  }
  function forget(peer: Peer) {
    const key = owner(peer);
    const inbox = inboxes.get(key);
    if (inbox) for (const id of inbox.keys()) remove(inbox, id);
    inboxes.delete(key);
  }
  return {
    sweep,
    forget,
    clear() {
      inboxes.clear();
      used = 0;
    },
    put(peer: Peer, part: UploadPart, chunk: Buffer) {
      sweep();
      const key = owner(peer);
      const { id, offset, total } = part;
      const inbox = inboxes.get(key) ?? new Map<string, File>();
      let file = inbox.get(id);
      if (!file) {
        if (offset !== 0) return 0;
        if (used + total > 4 * FILE_LIMIT || inbox.size >= 12) throw Error('Upload limit');
        file = { data: Buffer.alloc(total), received: 0, expires: 0 };
        used += total;
        inbox.set(id, file);
        inboxes.set(key, inbox);
      }
      if (file.data.length !== total || offset > file.received || offset + chunk.length > total)
        throw Error('Upload range');
      if (offset === file.received) {
        chunk.copy(file.data, offset);
        file.received += chunk.length;
      } else if (!file.data.subarray(offset, offset + chunk.length).equals(chunk)) {
        throw Error('Upload changed');
      }
      // A slow later attachment must not expire the first one in the same batch.
      for (const item of inbox.values()) item.expires = Date.now() + life;
      return offset + chunk.length;
    },
    take(peer: Peer, id: string) {
      const inbox = inboxes.get(owner(peer));
      const file = inbox?.get(id);
      if (!inbox || !file || file.received !== file.data.length || file.expires <= Date.now())
        return;
      return remove(inbox, id)?.data;
    }
  };
}
