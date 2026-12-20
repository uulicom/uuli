import { randomUUID } from 'node:crypto';
import { open, statfs, unlink, type FileHandle } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { IncomingMessage } from 'node:http';
import { playableVideoTypes, type VideoSpace } from '../../chats/hosted-video.ts';
import { videoType } from '../live/video.ts';

export type LocalVideo = { file: FileHandle; size: number; type: string };
export type VideoOptions = {
  override?: boolean;
  progress?: (received: number, total: number | null) => void;
};
export class VideoSpaceError extends Error {
  readonly space: VideoSpace;
  constructor(space: VideoSpace) {
    super('Low disk space');
    this.space = space;
  }
}

async function diskSpace() {
  const { bavail, bsize } = await statfs(tmpdir());
  return bavail * bsize;
}

export function checkSpace(
  available: number,
  total: number | null,
  received: number,
  next: number,
  override = false
) {
  const remaining = total === null ? next : total - received;
  const missing = Math.max(0, remaining - available);
  if (missing || (!override && available - remaining < 256_000_000))
    throw new VideoSpaceError({ available: available + received, total, missing });
}

// Unlink immediately. Only this open handle can access the bytes, even if Dev quits unexpectedly.
async function privateFile() {
  const path = join(tmpdir(), 'uuli-clip-' + randomUUID());
  const file = await open(path, 'wx+', 0o600);
  try {
    await unlink(path);
    return file;
  } catch (e) {
    await file.close();
    throw e;
  }
}

export async function checkedVideo(
  res: IncomingMessage,
  opts: VideoOptions = {},
  free = diskSpace
): Promise<LocalVideo | null> {
  let file: FileHandle | undefined;
  try {
    const header = res.headers['content-length'];
    const length = header === undefined ? null : Number(header);
    const mime = res.headers['content-type']?.split(';')[0].trim().toLowerCase();
    if (
      res.statusCode !== 200 ||
      (res.headers['content-encoding'] ?? 'identity') !== 'identity' ||
      (mime &&
        !playableVideoTypes.includes(mime) &&
        mime !== 'application/octet-stream' &&
        mime !== 'video/x-m4v') ||
      (length !== null && (!Number.isSafeInteger(length) || length < 16))
    )
      return null;

    let remaining = await free();
    checkSpace(remaining, length, 0, 0, opts.override);
    file = await privateFile();
    let received = 0;
    let nextCheck = 8 * 1024 * 1024;
    let prefix = Buffer.alloc(0);
    const detect = (size: number) =>
      videoType('clip.mp4', prefix, size) ?? videoType('clip.webm', prefix, size);
    const matches = (type: string | null) =>
      type &&
      (!mime ||
        mime === 'application/octet-stream' ||
        (mime === 'video/x-m4v' ? 'video/mp4' : mime) === type);
    for await (const chunk of res) {
      if (!Buffer.isBuffer(chunk) || (length !== null && chunk.length > length - received))
        return null;
      if (prefix.length < 256) {
        prefix = Buffer.concat([prefix, chunk.subarray(0, 256 - prefix.length)]);
        if (prefix.length === 256 && !matches(detect(length ?? Number.MAX_SAFE_INTEGER)))
          return null;
      }
      if (received >= nextCheck) {
        remaining = await free();
        nextCheck = received + 8 * 1024 * 1024;
      }
      checkSpace(remaining, length, received, chunk.length, opts.override);
      await file.writeFile(chunk);
      received += chunk.length;
      remaining -= chunk.length;
      opts.progress?.(received, length);
    }
    if ((length !== null && length !== received) || res.complete === false) return null;
    const type = detect(received);
    if (!type || !matches(type)) return null;
    const result = { file, size: received, type };
    file = undefined;
    return result;
  } finally {
    res.destroy();
    await file?.close();
  }
}

const videos = new Map<string, LocalVideo & { owner: string; timer: NodeJS.Timeout }>();
export function keepVideo(owner: string, video: LocalVideo) {
  const ticket = randomUUID();
  const timer = setTimeout(
    () => {
      void releaseVideo(owner, ticket);
    },
    60 * 60 * 1000
  ).unref();
  videos.set(ticket, { ...video, owner, timer });
  return ticket;
}
export async function releaseVideo(owner: string, ticket: string) {
  const video = videos.get(ticket);
  if (!video || video.owner !== owner) return;
  videos.delete(ticket);
  clearTimeout(video.timer);
  await video.file.close();
}

// WebKit asks for a small range first, then seeks. Reads must have independent offsets.
export function readVideo(owner: string, ticket: string, range: string | null, head = false) {
  const video = videos.get(ticket);
  if (!video || video.owner !== owner) return null;
  const { file, size, type, timer } = video;
  timer.refresh();
  let start = 0,
    end = size - 1;
  const headers = new Headers({
    'accept-ranges': 'bytes',
    'content-type': type,
    'cache-control': 'private, no-store, no-transform',
    'x-content-type-options': 'nosniff',
    'content-security-policy': "default-src 'none'"
  });
  if (range !== null) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (match?.[1]) {
      start = Number(match[1]);
      if (match[2]) end = Math.min(end, Number(match[2]));
    } else if (match?.[2]) start = Math.max(0, size - Number(match[2]));
    else start = size;
    if (start > end || !Number.isSafeInteger(start))
      return new Response(null, { status: 416, headers: { 'content-range': 'bytes */' + size } });
    headers.set('content-range', 'bytes ' + start + '-' + end + '/' + size);
  }
  headers.set('content-length', String(end - start + 1));
  let offset = start;
  const stream = head
    ? null
    : new ReadableStream<Uint8Array>({
        async pull(controller) {
          const chunk = new Uint8Array(Math.min(65536, end - offset + 1));
          const { bytesRead } = await file.read(chunk, 0, chunk.length, offset);
          if (!bytesRead) throw Error('Video closed');
          offset += bytesRead;
          timer.refresh();
          controller.enqueue(chunk.subarray(0, bytesRead));
          if (offset > end) controller.close();
        }
      });
  return new Response(stream, { status: range === null ? 200 : 206, headers });
}

export function allowAuto(
  since: number | null | undefined,
  created: number,
  access: { privateMode?: boolean } | null | undefined
) {
  return (
    !!access &&
    access.privateMode !== true &&
    typeof since === 'number' &&
    since > 0 &&
    created > since
  );
}
