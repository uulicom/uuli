// The release runs this before npm ci. Keep it dependency-free.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import runtime from '../runtime.json' with { type: 'json' };

type Pin = { url: string; sha256: string };
const digest = (data: Buffer) => createHash('sha256').update(data).digest('hex');

export async function fetchPinned(
  what: string,
  pin: Pin,
  { headers, accessHelp }: { headers?: Record<string, string>; accessHelp?: string } = {},
  request = fetch,
  wait: (ms: number) => Promise<void> = delay
) {
  for (let attempt = 1; ; attempt++) {
    let response: Response | undefined;
    let bytes: Buffer;
    try {
      response = await request(pin.url, { headers, signal: AbortSignal.timeout(300_000) });
      if (response.ok) bytes = Buffer.from(await response.arrayBuffer());
      else {
        await response.body?.cancel();
        throw Error(`${response.status} ${response.statusText}`);
      }
    } catch (error) {
      const status = response?.status;
      if (accessHelp && (status === 401 || status === 403))
        throw Error(`Hugging Face refused ${what} (${status}).\n${accessHelp}`);
      // A disconnect during the body read also needs a new request.
      const retry =
        !response || response.ok || status === 408 || status === 429 || response.status >= 500;
      const reason = error instanceof Error ? error.message : String(error);
      if (!retry || attempt === 3) throw Error(`${what}: ${reason} (${pin.url})`);
      console.warn(`${what}: ${reason}. Retrying (${attempt}/2).`);
      await wait(2000 * attempt);
      continue;
    }
    const got = digest(bytes);
    if (got !== pin.sha256)
      throw Error(`${what} is not the pinned file: sha256 ${got}, expected ${pin.sha256}`);
    return bytes;
  }
}

// The reviewed model archive already contains the version with local paths.
// A clean setup also verifies the original download before changing those paths.
export async function ensureVoiceConfig(
  path: string,
  download: () => Promise<Buffer>,
  expected = runtime.packs.voice.files.find((f) => f.path === 'pocket-tts/model/english.yaml')
    ?.sha256
) {
  if (!expected) throw Error('Missing voice configuration pin in runtime.json');
  if (existsSync(path) && digest(readFileSync(path)) === expected) return;
  const config = (await download()).toString('utf8');
  const local = config
    .replace(/^weights_path: .*$/m, 'weights_path: model.safetensors')
    .replace(/^weights_path_without_voice_cloning: .*\n/m, '')
    .replace(/^(\s*)tokenizer_path: .*$/m, '$1tokenizer_path: tokenizer.json');
  if (/hf:\/\//.test(local) || digest(Buffer.from(local)) !== expected)
    throw Error('The prepared voice configuration does not match runtime.json');
  writeFileSync(path, local);
}
