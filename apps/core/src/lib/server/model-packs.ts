import { record, framesOf } from './diagnostics.ts';
import { uuliHome } from '@uuli/memory';
import {
  activeStore,
  embedderName,
  usesPacks,
  type ModelPack,
  type EmbedderName
} from '@uuli/models';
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

// Search gates setup. Download voice controls next without loading the classifier
// into memory. A new connection, restart or voice hold can retry a failed transfer.
export async function prepareLocalModels(
  store: NonNullable<ReturnType<typeof modelStore>>,
  search: ModelPack
) {
  await store.ensure(search);
  if (installedMac()) void store.ensure('decima').catch(() => {});
}

export async function ensureModel(key: ModelPack) {
  await modelStore()?.ensure(key);
}
