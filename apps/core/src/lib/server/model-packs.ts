import { uuliHome } from '@uuli/memory';
import {
  activeStore,
  embedderName,
  usesPacks,
  type ModelPack,
  type EmbedderName
} from '@uuli/models';
import { recorded } from './ai/ledger.ts';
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
      await receive();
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

export async function ensureModel(key: ModelPack) {
  await modelStore()?.ensure(key);
}
