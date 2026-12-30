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
  ModelDownloadError,
  WHISPER_MODEL,
  type SpeechModel
} from '@uuli/models';
import { isSandboxed, os } from '@uuli/platform';
import { modelStore } from '../model-packs.ts';
import { openGate } from '../gate/index.ts';
import { readHome, windowsSample } from '../homes.ts';
import { record } from '../diagnostics.ts';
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
    detail: 'English · Lightweight',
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
const bundled = (id: string) =>
  id === base ||
  (id === preferred && !usesPacks() && existsSync(join(bundledAssets(), 'dictation', id)));
const directory = (id: string) =>
  id === base
    ? join(assetsDir(), WHISPER_MODEL)
    : bundled(id)
      ? join(bundledAssets(), 'dictation', id)
      : join(root(), id);
const allowed = () =>
  ['darwin', 'win32', 'linux'].includes(os) &&
  !isSandboxed() &&
  readHome() === homedir() &&
  !windowsSample();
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
  const selected = pref.id;
  const engine = choices.find((c) => c.id === selected)?.engine;
  const codes = engine ? languages[engine] : [];
  const warning =
    progress?.id === selected || models.some((m) => m.id === selected && m.installed)
      ? ''
      : 'Your selected speech model is unavailable. Download it again or choose another model.';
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
  // Only the active job can clean up temporary files from an interrupted launch.
  for (const name of await readdir(root()).catch(() => []))
    if (/^\.partial-[a-zA-Z0-9]{6}$/.test(name))
      await rm(join(root(), name), { recursive: true, force: true });
  controller.signal.throwIfAborted();
  const disk = await statfs(uuliHome());
  if (disk.bavail * disk.bsize < size(id)) {
    throw new ModelDownloadError('Free up space on this computer and try again.');
  }
  await installModel(
    directory(id),
    model,
    (url, init) => fetch(url, init),
    AbortSignal.any([controller.signal, AbortSignal.timeout(30 * 60 * 1000)]),
    (bytes) => {
      current.bytes = bytes;
    },
    async (to, urls, receive) => {
      const result = await recorded(
        {
          gate: await openGate('fetch'),
          to,
          profile: null,
          model: id,
          tools: false,
          pieces: urls.length,
          bytes: urls.reduce((sum, url) => sum + Buffer.byteLength(url), 0)
        },
        async () => {
          await receive();
          return { ok: true, tokens: null };
        }
      );
      if (!result.ledgerId)
        throw new ModelDownloadError('Uuli couldn’t record the download. Try again.');
    }
  );
}

function downloadIssue(error: unknown) {
  if (error instanceof ModelDownloadError) return error.message;
  if (error instanceof Error && ['TimeoutError', 'AbortError'].includes(error.name))
    return 'The download timed out. Try again.';
  const code = (error as NodeJS.ErrnoException | null)?.code;
  if (code === 'ENOSPC' || code === 'EDQUOT')
    return 'Free up space on this computer and try again.';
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
  if (action === 'download' && id === preferred && job?.id === id) return;
  if (changing || (job && !(action === 'select' && job.id === preferred)))
    return 'Wait for the current change to finish.';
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
      if (job?.id === preferred && id !== preferred) job.controller.abort();
      return;
    }
    if (bundled(id)) return 'This model comes with Uuli.';
    if ((await lstat(root()).catch(() => null))?.isSymbolicLink()) return 'Check the model folder.';
    if (action === 'remove') {
      const before = await preference();
      if (before.id === id && (await available(id)))
        return 'Switch models before removing this one.';
      await rm(directory(id), { recursive: true, force: true });
      return;
    }
    if (action !== 'download' || !allowed()) return 'Downloads are unavailable in this profile.';
    if (existsSync(directory(id))) return 'Remove the existing copy first.';
    startDownload(choice);
  } finally {
    changing = false;
  }
}

function startDownload(choice: Choice) {
  issue = '';
  const current = (job = { id: choice.id, bytes: 0, controller: new AbortController() });
  const start = performance.now();
  record('model.download', { phase: 'started', ms: 0 });
  void download(current)
    .then(() =>
      record('model.download', { phase: 'received', ms: Math.round(performance.now() - start) })
    )
    .catch((error) => {
      if (!current.controller.signal.aborted) {
        issue = choice.name + ' could not be installed. ' + downloadIssue(error);
        record(
          'model.download',
          { phase: 'failed', ms: Math.round(performance.now() - start) },
          'error'
        );
      }
    })
    .finally(() => {
      job = undefined;
    });
}

// Share the Settings job. Never hold up setup or a recording on the transfer.
let preparing: Promise<void> | undefined;
export function prepareDefaultDictation() {
  return (preparing ??= prepareSelected().finally(() => {
    preparing = undefined;
  }));
}

async function prepareSelected() {
  if (!usesPacks() || !allowed() || job || changing) return;
  if ((await preference()).id !== preferred || (await installed(preferred))) return;
  if ((await lstat(root()).catch(() => null))?.isSymbolicLink() || existsSync(directory(preferred)))
    return;
  // A selection can change while the disk is checked.
  if ((await preference()).id === preferred && !job && !changing)
    startDownload(choices.find((c) => c.id === preferred)!);
}

export class SpeechDownloading extends Error {
  progress: { bytes: number; total: number };
  constructor(bytes: number, total: number) {
    super('Finishing voice setup (' + Math.floor((100 * bytes) / total) + '%). Try again shortly.');
    this.progress = { bytes, total };
  }
  status() {
    return { ready: false, downloading: true, ...this.progress, message: this.message };
  }
}

// Poll without restarting a cancelled or failed transfer.
export async function speechProgress() {
  const { id } = await preference();
  if (job?.id === id) return new SpeechDownloading(job.bytes, size(id)).status();
  if (id === base) {
    const state = modelStore()?.status('dictation');
    if (state?.busy) return new SpeechDownloading(state.bytes, state.total).status();
  }
  return null;
}

export class SpeechModelUnavailable extends Error {}

const checking = new Map<string, Promise<boolean>>();
function installed(id: string) {
  // A quick release can race the press while hashing a newly selected model.
  if (!checking.has(id))
    checking.set(
      id,
      available(id).finally(() => checking.delete(id))
    );
  return checking.get(id)!;
}

// Resolve once per recording so even a spelling retry uses the same weights and language.
export async function selectedSpeechModel(): Promise<SpeechModel> {
  const { id, language } = await preference();
  const choice = choices.find((c) => c.id === id);
  if (!choice) throw new SpeechModelUnavailable();
  if (job?.id === id) throw new SpeechDownloading(job.bytes, size(id));
  if (!(await installed(id))) {
    if (id !== preferred) throw new SpeechModelUnavailable();
    await prepareDefaultDictation();
    if (job?.id === id) throw new SpeechDownloading(job.bytes, size(id));
    if (!(await installed(id))) throw new SpeechModelUnavailable();
  }
  if (id === base) {
    const store = modelStore();
    if (store) {
      const state = store.status('dictation');
      if (!state.ready) {
        void store.ensure('dictation').catch(() => {});
        throw new SpeechDownloading(state.bytes, state.total);
      }
    }
  }
  return { path: directory(id), engine: choice.engine, language: language ?? 'en' };
}
