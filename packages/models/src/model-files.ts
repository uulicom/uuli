import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, mkdir, mkdtemp, open, readdir, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';

type Source = { repo: string; rev: string };
export type ModelFiles = Source & {
  files: [name: string, size: number, sha256: string, source?: Source][];
};

export function modelUrl(model: ModelFiles, file: string) {
  const source = model.files.find(([name]) => name === file)?.[3] ?? model;
  return 'https://huggingface.co/' + source.repo + '/resolve/' + source.rev + '/' + file;
}

type Host = 'huggingface.co' | 'models.uuli.com';
type Transfer = (
  host: Host,
  urls: readonly string[],
  receive: () => Promise<void>
) => Promise<void>;

function mirrorUrl(hash: string) {
  if (!/^[a-f0-9]{64}$/.test(hash)) throw Error('Invalid model digest.');
  return 'https://models.uuli.com/sha256/' + hash;
}

const checked = new Map<string, string>();

// Verify once on first use and again if a file changes. Refuse extra configs and links.
export async function intact(dir: string, model: ModelFiles, verify = true) {
  try {
    if (!(await lstat(dir)).isDirectory()) return false;
    const names = await readdir(dir, { recursive: true, withFileTypes: true });
    if (
      names.some((n) => n.isSymbolicLink()) ||
      names.filter((n) => !n.isDirectory()).length !== model.files.length
    )
      return false;
    for (const [name, size, hash] of model.files) {
      const path = join(dir, name);
      const stat = await lstat(path, { bigint: true });
      if (!stat.isFile() || stat.size !== BigInt(size)) return false;
      if (!verify) continue;
      const key = [stat.ino, stat.ctimeNs, hash].join('/');
      if (checked.get(path) === key) continue;
      const digest = createHash('sha256');
      for await (const chunk of createReadStream(path)) digest.update(chunk);
      if (digest.digest('hex') !== hash) return false;
      checked.set(path, key);
    }
    return true;
  } catch {
    return false;
  }
}

// Only expose messages we create here. A fetch error can contain a signed download URL.
export class ModelDownloadError extends Error {
  retryAfter?: number;

  constructor(message: string, retryAfter?: number) {
    super(message);
    this.retryAfter = retryAfter;
  }
}

// Only a missing file or an outage can switch hosts. Verification failures stop the install.
class Unavailable extends ModelDownloadError {}

function interrupted(): never {
  throw new Unavailable('The model download was interrupted. Try again.', 0);
}

async function response(
  url: URL,
  signal: AbortSignal,
  request: typeof fetch,
  offset: number,
  size: number
) {
  const mirror = /^https:\/\/models\.uuli\.com\/sha256\/[a-f0-9]{64}$/.test(url.href);
  for (let hop = 0; hop < 6; hop++) {
    if (
      url.protocol !== 'https:' ||
      url.port ||
      url.username ||
      url.password ||
      (!mirror && !(url.hostname === 'huggingface.co' || url.hostname.endsWith('.hf.co')))
    )
      break;
    const result = await request(url, {
      signal,
      redirect: 'manual',
      credentials: 'omit',
      headers: offset ? { Range: 'bytes=' + offset + '-', 'Accept-Encoding': 'identity' } : {}
    }).catch(interrupted);
    const { status, headers, body } = result;
    if (status === 200 && body) return { body, append: false };
    if (
      status === 206 &&
      body &&
      offset > 0 &&
      headers.get('content-range') === 'bytes ' + offset + '-' + (size - 1) + '/' + size
    )
      return { body, append: true };
    await body?.cancel().catch(() => {});
    const location = headers.get('location');
    if (location && [301, 302, 303, 307, 308].includes(status)) {
      if (mirror) break;
      url = new URL(location, url);
      continue;
    }
    if (status === 206)
      throw new ModelDownloadError('The server returned the wrong part of the file. Try again.');
    const retry = status === 408 || status === 429 || status >= 500;
    const delay = Number(headers.get('retry-after') ?? 0) * 1000;
    const host = mirror ? 'Uuli’s model server' : 'Hugging Face';
    const Failure = retry || status === 404 || status === 410 ? Unavailable : ModelDownloadError;
    throw new Failure(
      host + ' returned HTTP ' + status + '. Try again later.',
      retry && delay >= 0 && delay <= 30000 ? delay : undefined
    );
  }
  throw new ModelDownloadError('Uuli blocked an unexpected download redirect.');
}

async function downloadFile(
  path: string,
  url: string,
  size: number,
  hash: string,
  request: typeof fetch,
  signal: AbortSignal,
  progress: (bytes: number) => void
) {
  let digest = createHash('sha256');
  let bytes = 0;
  // Reopen the pinned URL each time. Its redirect can expire during a large transfer.
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    try {
      const { body, append } = await response(new URL(url), signal, request, bytes, size);
      if (!append && bytes) {
        // A host can ignore Range and send a fresh copy instead.
        bytes = 0;
        digest = createHash('sha256');
        progress(0);
      }
      const reader = body.getReader();
      try {
        const file = await open(path, append ? 'a' : 'w', 0o600);
        try {
          while (true) {
            signal.throwIfAborted();
            const part = await reader.read().catch(interrupted);
            if (part.done) break;
            if (bytes + part.value.length > size)
              throw new ModelDownloadError('The file was larger than expected. Uuli discarded it.');
            await file.writeFile(part.value);
            digest.update(part.value);
            bytes += part.value.length;
            progress(bytes);
          }
        } finally {
          await file.close();
        }
      } finally {
        await reader.cancel().catch(() => {});
      }
      if (bytes !== size) interrupted();
      break;
    } catch (error) {
      signal.throwIfAborted();
      if (!(error instanceof ModelDownloadError) || error.retryAfter === undefined || attempt >= 3)
        throw error;
      if (bytes === size) break;
      await wait(Math.max(500 * 2 ** attempt, error.retryAfter), undefined, { signal });
    }
  }
  if (digest.digest('hex') !== hash)
    throw new ModelDownloadError('The file failed its integrity check. Uuli discarded it.');
}

// Probe the final byte with the same redirect and range rules as a resumed download.
export async function checkModelHosts(model: ModelFiles, request: typeof fetch = fetch) {
  for (const [name, size, hash] of model.files) {
    const hosts: string[] = [];
    for (const url of [modelUrl(model, name), mirrorUrl(hash)]) {
      try {
        const { body } = await response(
          new URL(url),
          AbortSignal.timeout(30000),
          request,
          size - 1,
          size
        );
        const reader = body.getReader();
        try {
          if ((await reader.read()).value?.length) hosts.push(new URL(url).hostname);
        } finally {
          await reader.cancel();
        }
      } catch (error) {
        // The installer only switches to the mirror on an unavailable source.
        if (!hosts.length && !(error instanceof Unavailable)) throw error;
      }
    }
    if (!hosts.length) throw Error('No download available for ' + name);
    console.log('Available', name, hosts.join(', '));
  }
}

// Development and the profile downloader use these exact bytes.
export async function installModel(
  dir: string,
  model: ModelFiles,
  request: typeof fetch,
  signal: AbortSignal,
  progress: (bytes: number) => void = () => {},
  transfer: Transfer = (_host, _urls, receive) => receive()
) {
  const root = dirname(dir);
  await mkdir(root, { recursive: true, mode: 0o700 });
  if (!(await lstat(root)).isDirectory()) throw new Error('Invalid model folder.');
  const stage = await mkdtemp(join(root, '.partial-'));
  let done = 0;
  let next = 0;
  async function remaining(host: Host) {
    signal.throwIfAborted();
    const urls = model.files
      .slice(next)
      .map(([name, , hash]) =>
        host === 'huggingface.co' ? modelUrl(model, name) : mirrorUrl(hash)
      );
    await transfer(host, Object.freeze(urls), async () => {
      for (const url of urls) {
        signal.throwIfAborted();
        const [name, size, hash] = model.files[next];
        const path = join(stage, name);
        await mkdir(dirname(path), { recursive: true });
        await downloadFile(path, url, size, hash, request, signal, (bytes) =>
          progress(done + bytes)
        );
        done += size;
        next++;
      }
    });
    if (next !== model.files.length) throw Error('Incomplete model download.');
  }
  try {
    try {
      await remaining('huggingface.co');
    } catch (error) {
      signal.throwIfAborted();
      if (!(error instanceof Unavailable)) throw error;
      // Keep verified files. Restart the unfinished file from byte zero on the mirror.
      progress(done);
      await remaining('models.uuli.com');
    }
    signal.throwIfAborted();
    await rename(stage, dir);
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}
