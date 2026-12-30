import { record, framesOf } from './diagnostics.ts';
import { memory, uuliHome } from '@uuli/memory';
import {
  activeStore,
  embedderName,
  usesPacks,
  type ModelPack,
  type EmbedderName
} from '@uuli/models';
import { prepareDefaultDictation } from './ai/dictation-models.ts';
import { recorded } from './ai/ledger.ts';
import { installedMac } from './homes.ts';
import { openGate } from './gate/index.ts';

export async function recordModelDownload(url: string, receive: () => Promise<void>) {
  const row = await recorded(
    {
      gate: await openGate('models'),
      to: 'models.uuli.com',
      profile: null,
      model: null,
      tools: false,
      bytes: Buffer.byteLength(url),
      pieces: 0
    },
    async () => {
      const start = performance.now();
      record('model.download', { phase: 'started', ms: 0 });
      try {
        await receive();
        record('model.download', { phase: 'received', ms: Math.round(performance.now() - start) });
      } catch (error) {
        record(
          'model.download',
          { phase: 'failed', ms: Math.round(performance.now() - start) },
          'error',
          framesOf(error)
        );
        throw error;
      }
      return { ok: true, tokens: null };
    }
  );
  if (!row.ledgerId) throw Error('Could not record the model download');
}

export function modelStore() {
  return usesPacks() ? activeStore(uuliHome(), recordModelDownload) : undefined;
}

export function searchPack(name: EmbedderName = embedderName()): ModelPack {
  return name === 'bge-small-en' ? 'english' : 'search';
}

export async function restoreLocalModels(chosen: EmbedderName) {
  const store = modelStore();
  if (store && (await (await memory()).getSetting('access')))
    await prepareLocalModels(store, searchPack(chosen));
}

// Only search gates setup. Speech and Mac voice controls can download concurrently.
export async function prepareLocalModels(
  store: NonNullable<ReturnType<typeof modelStore>>,
  search: ModelPack
) {
  await store.ensure(search);
  void prepareDefaultDictation().catch(() => {});
  if (installedMac()) void store.ensure('decima').catch(() => {});
}

export async function ensureModel(key: ModelPack) {
  await modelStore()?.ensure(key);
}
