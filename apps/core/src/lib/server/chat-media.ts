import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { memory, uuliHome } from '@uuli/memory';
import type { GeneratedImage } from '../chats/progress.ts';

export const MAX_IMAGES = 8;
const MAX_BYTES = 20 * 1024 * 1024;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const png = Buffer.from('89504e470d0a1a0a', 'hex');
const extensions = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' } as const;
const root = () => join(uuliHome(), 'chat-media');

function identify(bytes: Buffer): Omit<GeneratedImage, 'id'> | undefined {
  if (bytes.length > MAX_BYTES) return;
  if (bytes.subarray(0, 8).equals(png)) {
    if (
      bytes.length < 33 ||
      bytes.readUInt32BE(8) !== 13 ||
      bytes.toString('latin1', 12, 16) !== 'IHDR'
    )
      return;
    const width = bytes.readUInt32BE(16),
      height = bytes.readUInt32BE(20);
    if (!width || !height || width > 0x7fffffff || height > 0x7fffffff) return;
    return { mime: 'image/png', width, height };
  }
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return { mime: 'image/jpeg' };
  if (bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP')
    return { mime: 'image/webp' };
}

// A screenshot stays on this Mac. Open only the checked regular file and pin its identity.
export async function localChatImage(folder: string, path: string) {
  const requested = resolve(folder, path);
  const forbidden = (p: string) =>
    p.split(sep).some((part) => part.startsWith('.') || /^keychains?$/i.test(part));
  if (forbidden(requested) || path.includes('\0')) return;
  const roots = [folder, tmpdir(), '/private/tmp', '/tmp'];
  const inside = (file: string, root: string) =>
    !!root && root !== sep && file.startsWith(root + sep);
  const canonical = await Promise.all(roots.map((root) => realpath(root).catch(() => '')));
  if (![...roots, ...canonical].some((root) => inside(requested, root))) return;
  const file = await realpath(requested);
  if (forbidden(file) || !canonical.some((root) => inside(file, root))) return;
  const info = await lstat(file);
  if (!info.isFile() || info.nlink !== 1 || info.size <= 0 || info.size > MAX_BYTES) return;
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const current = await handle.stat();
    if (
      !current.isFile() ||
      current.dev !== info.dev ||
      current.ino !== info.ino ||
      current.size !== info.size ||
      (await realpath(requested)) !== file
    )
      return;
    const bytes = Buffer.alloc(info.size);
    let at = 0;
    while (at < bytes.length) {
      const { bytesRead } = await handle.read(bytes, at, bytes.length - at, at);
      if (!bytesRead) return;
      at += bytesRead;
    }
    if (identify(bytes)) return bytes;
  } finally {
    await handle.close();
  }
}

// Only the event payload is eligible. Neither its declared MIME nor a provider path is trusted.
export function decodeGeneratedImage(result: unknown) {
  if (typeof result !== 'string' || result.length > Math.ceil(MAX_BYTES / 3) * 4 + 64) return;
  const data = result.replace(/^data:image\/[a-z0-9.+-]+;base64,/i, '');
  if (!data || data.length % 4 || Buffer.byteLength(data, 'base64') > MAX_BYTES) return;
  const bytes = Buffer.from(data, 'base64');
  if (identify(bytes) && bytes.toString('base64') === data) return bytes;
}

async function directory(chat: string, create: boolean) {
  const base = root(),
    folder = join(base, chat);
  for (const dir of [base, folder]) {
    if (create) await mkdir(dir, { recursive: true, mode: 0o700 });
    if (!(await lstat(dir)).isDirectory()) throw Error('Invalid chat media directory');
  }
  return folder;
}

export async function saveGeneratedImage(chat: string, bytes: Buffer): Promise<GeneratedImage> {
  const info = identify(bytes);
  if (!UUID.test(chat) || !info) throw Error('Invalid chat image');
  const folder = await directory(chat, true);
  const id = randomUUID();
  const temp = join(folder, id + '.tmp');
  try {
    await writeFile(temp, bytes, { mode: 0o600, flag: 'wx' });
    await rename(temp, join(folder, id + '.' + extensions[info.mime]));
    return { id, ...info };
  } catch (error) {
    await rm(temp, { force: true }).catch(() => {});
    throw error;
  }
}

export async function removeImages(chat: string, images: GeneratedImage[]) {
  if (!UUID.test(chat) || !images.length) return;
  const folder = await directory(chat, false);
  for (const image of images)
    if (UUID.test(image.id))
      await rm(join(folder, image.id + '.' + extensions[image.mime]), { force: true });
}

export async function deleteChatMedia(chat: string) {
  if (!UUID.test(chat)) return;
  const base = root();
  try {
    if ((await lstat(base)).isDirectory())
      await rm(join(base, chat), { recursive: true, force: true, maxRetries: 2 });
  } catch (error) {
    // The database deletion has already committed. Do not report the chat as still present.
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
      console.error('uuli: could not remove local media for a deleted chat');
  }
}

export async function readChatImage(chat: string, id: string) {
  if (!UUID.test(chat) || !UUID.test(id)) return;
  const { db } = await memory();
  const { rows } = await db.query<{ images: GeneratedImage[] }>(
    "select trail->'images' as images from chat_messages where chat_id=$1 and role='uuli' and (trail->'images') @> $2::jsonb limit 1",
    [chat, JSON.stringify([{ id }])]
  );
  const image = rows[0]?.images.find((i) => i.id === id);
  if (!image || !Object.hasOwn(extensions, image.mime)) return;
  const ext = extensions[image.mime];
  try {
    const folder = await directory(chat, false);
    const file = await open(
      join(folder, id + '.' + ext),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
    );
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.size > MAX_BYTES) return;
      const bytes = await file.readFile();
      if (identify(bytes)?.mime === image.mime) return { bytes, mime: image.mime, ext };
    } finally {
      await file.close();
    }
  } catch {
    return;
  }
}
