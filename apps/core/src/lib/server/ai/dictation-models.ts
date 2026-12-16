import { existsSync } from 'node:fs';
import { lstat, readdir, rm, statfs } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { memory, uuliHome } from '@uuli/memory';
import {
  assetsDir,
  bundledAssets,
  usesPacks,
  dictationFiles,
  installModel,
  intact,
  modelUrl,
  ModelDownloadError,
  transcribe,
  WHISPER_MODEL,
  type SpeechModel
} from '@uuli/models';
import { isSandboxed, os } from '@uuli/platform';
import { ensureModel } from '../model-packs.ts';
import { openGate } from '../gate/index.ts';
import { readHome } from '../homes.ts';
import { recorded } from './ledger.ts';

const key = 'dictationModel';
const preferred = 'parakeet-v2';
const base = 'base-en';
const languages: Record<SpeechModel['engine'], string[]> = {
  whisper:
    'af am ar as az ba be bg bn bo br bs ca cs cy da de el en es et eu fa fi fo fr gl gu haw ha he hi hr ht hu hy id is it ja jw ka kk km kn ko la lb ln lo lt lv mg mi mk ml mn mr ms mt my ne nl nn no oc pa pl ps pt ro ru sa sd si sk sl sn so sq sr su sv sw ta te tg th tk tl tr tt uk ur uz vi yi yo zh'.split(
      ' '
    ),
  cohere2: 'unklang ar de el en es fr it ja ko nl pl pt vi zh'.split(' '),
  cohere: 'ar de el en es fr it ja ko nl pl pt vi zh'.split(' '),
  english: [],
  parakeet: []
};

type Choice = { id: string; name: string; detail: string; engine: SpeechModel['engine'] };
const choices: Choice[] = [
  {
    id: preferred,
    name: 'Parakeet V2',
    detail: 'English · Fast, with punctuation',
    engine: 'parakeet'
  },
  {
    id: base,
    name: 'Whisper Base English',
    detail: 'English · Lightweight fallback',
    engine: 'english'
  },
  {
    id: 'parakeet-v3',
    name: 'Parakeet V3',
    detail: '25 languages · Automatic detection',
    engine: 'parakeet'
  },
  {
    id: 'cohere-2-nano',
    name: 'Cohere Transcribe 2 Nano',
    detail: '14 languages · Smaller, faster download',
    engine: 'cohere2'
  },
  {
    id: 'cohere-2',
    name: 'Cohere Transcribe 2',
    detail: '14 languages · Full-size model',
    engine: 'cohere2'
  },
  {
    id: 'cohere',
    name: 'Cohere Transcribe',
    detail: '14 languages · Punctuation and capitalization',
    engine: 'cohere'
  },
  ...Object.entries({
    Tiny: 'Smallest download',
    Base: 'Lightweight',
    Small: 'Everyday dictation',
    Medium: 'More detail, slower results',
    'Large V3 Turbo': 'Faster version of Large V3',
    'Large V3': 'Largest Whisper model'
  }).map(([size, description]) => ({
    id: 'whisper-' + size.toLowerCase().replaceAll(' ', '-'),
    name: 'Whisper ' + size,
    detail: 'Multilingual · ' + description,
    engine: 'whisper' as const
  }))
];
const root = () => join(uuliHome(), 'dictation-models');
const bundled = (id: string) => id === preferred || id === base;
const directory = (id: string) =>
  id === base
    ? join(assetsDir(), WHISPER_MODEL)
    : id === preferred
      ? join(bundledAssets(), 'dictation', id)
      : join(root(), id);
const allowed = () => os === 'darwin' && !isSandboxed() && readHome() === homedir();
const size = (id: string) =>
  dictationFiles[id]?.files.reduce((sum, [, bytes]) => sum + bytes, 0) ?? 0;

type Preference = { id: string; language: string; byModel?: Record<string, string> };
async function preference(): Promise<Preference> {
  return (await (await memory()).getSetting<Preference>(key)) ?? { id: preferred, language: 'en' };
}

async function available(id: string, verify = true) {
  if (id === base) return usesPacks() || existsSync(join(directory(base), 'onnx'));
  if (!bundled(id) && !(await lstat(root()).catch(() => null))?.isDirectory()) return false;
  return intact(directory(id), dictationFiles[id], verify);
}

let job: { id: string; bytes: number; controller: AbortController } | undefined;
let issue = '';
let changing = false;

export async function modelStatus() {
  const pref = await preference();
  // A download can finish during the file checks. Keep polling until a full
  // scan starts after installation, so a stale file list never looks final.
  const progress = job ? { id: job.id, bytes: job.bytes } : null;
  const models = await Promise.all(
    choices.map(async ({ id, name, detail }) => ({
      id,
      name,
      detail,
      bytes: size(id),
      bundled: bundled(id),
      onDemand: id === base && usesPacks(),
      installed: await available(id, id === pref.id),
      removable: !bundled(id) && existsSync(directory(id))
    }))
  );
  const selected = models.find((m) => m.id === pref.id && m.installed)?.id ?? base;
  const engine = choices.find((c) => c.id === selected)!.engine;
  const codes = languages[engine];
  const warning =
    selected !== pref.id
      ? 'Your selected model is unavailable. Uuli is using Whisper Base English.'
      : '';
  return {
    models,
    selected,
    languages: codes,
    language: codes.includes(pref.language) ? pref.language : 'en',
    canDownload: allowed(),
    issue: issue || warning,
    progress
  };
}
export type ModelStatus = Awaited<ReturnType<typeof modelStatus>>;

async function download(current: NonNullable<typeof job>) {
  const { id, controller } = current;
  const model = dictationFiles[id];
  const disk = await statfs(uuliHome());
  if (disk.bavail * disk.bsize < size(id)) {
    issue = 'Free up space on this Mac and try again.';
    return;
  }
  const gate = await openGate('fetch');
  const result = await recorded(
    {
      gate,
      to: 'huggingface.co',
      profile: null,
      model: id,
      tools: false,
      pieces: model.files.length,
      bytes: model.files.reduce((sum, [file]) => sum + Buffer.byteLength(modelUrl(model, file)), 0)
    },
    async () => {
      await installModel(
        directory(id),
        model,
        (url, init) => fetch(url, init),
        AbortSignal.any([controller.signal, AbortSignal.timeout(30 * 60 * 1000)]),
        (bytes) => {
          current.bytes = bytes;
        }
      );
      return { ok: true, tokens: null };
    }
  );
  if (!result.ledgerId) issue = 'Uuli couldn’t record the download. Try again.';
}

function downloadIssue(error: unknown) {
  if (error instanceof ModelDownloadError) return error.message;
  if (error instanceof Error && ['TimeoutError', 'AbortError'].includes(error.name))
    return 'The download timed out. Try again.';
  const code = (error as NodeJS.ErrnoException | null)?.code;
  if (code === 'ENOSPC' || code === 'EDQUOT') return 'Free up space on this Mac and try again.';
  if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS')
    return 'Uuli doesn’t have permission to write to its model folder.';
  if (code === 'ENOTEMPTY' || code === 'EEXIST')
    return 'A copy is already installed. Refresh Settings.';
  return 'Uuli couldn’t save the model. Try again.';
}

export async function changeModel(action: unknown, id: unknown, language?: unknown) {
  const choice = choices.find((c) => c.id === id);
  if (!choice || typeof id !== 'string') return 'Choose a model from the list.';
  if (action === 'cancel' && job?.id === id) {
    job.controller.abort();
    return;
  }
  if (changing || job) return 'Wait for the current change to finish.';
  changing = true;
  try {
    issue = '';
    if (action === 'select') {
      const before = await preference();
      const code = language ?? before.byModel?.[id] ?? 'en';
      if (typeof code !== 'string' || (code !== 'en' && !languages[choice.engine].includes(code)))
        return 'Choose a language from the list.';
      if (!(await available(id)))
        return 'This model is missing or damaged. Remove it and download it again.';
      await (
        await memory()
      ).setSetting(key, { id, language: code, byModel: { ...before.byModel, [id]: code } });
      return;
    }
    if (bundled(id)) return 'This model comes with Uuli.';
    if ((await lstat(root()).catch(() => null))?.isSymbolicLink()) return 'Check the model folder.';
    if (action === 'remove') {
      const before = await preference();
      if (before.id === id && (await available(id)))
        return 'Switch models before removing this one.';
      await rm(directory(id), { recursive: true, force: true });
      if (before.id === id)
        await (await memory()).setSetting(key, { ...before, id: base, language: 'en' });
      return;
    }
    if (action !== 'download' || !allowed()) return 'Downloads are unavailable in this profile.';
    if (existsSync(directory(id))) return 'Remove the existing copy first.';
    // An interrupted download never replaces a working model.
    for (const name of await readdir(root()).catch(() => []))
      if (/^\.partial-[a-zA-Z0-9]{6}$/.test(name))
        await rm(join(root(), name), { recursive: true, force: true });
    const current = (job = { id, bytes: 0, controller: new AbortController() });
    void download(current)
      .catch((error) => {
        if (!current.controller.signal.aborted)
          issue = choice.name + ' could not be installed. ' + downloadIssue(error);
      })
      .finally(() => {
        job = undefined;
      });
  } finally {
    changing = false;
  }
}

export async function dictate(samples: Float32Array) {
  const pref = await preference();
  const choice = choices.find((c) => c.id === pref.id);
  if (choice && choice.id !== base) {
    const { id, engine } = choice;
    if (await available(id)) {
      try {
        const text = await transcribe(samples, {
          model: { path: directory(id), engine, language: pref.language }
        });
        if (text) return text;
      } catch {
        issue = 'Couldn’t use ' + choice.name + '. Uuli tried Whisper Base English instead.';
      }
    } else if (!bundled(id)) {
      issue = 'Your model is missing or damaged. Download it again to use it.';
    }
  }
  return transcribeBase(samples);
}

export class DictationDownloadError extends Error {}

export async function transcribeBase(samples: Float32Array, hintUuli = false) {
  try {
    await ensureModel('dictation');
  } catch {
    throw new DictationDownloadError('Dictation needs a download.');
  }
  return transcribe(samples, { hintUuli });
}
