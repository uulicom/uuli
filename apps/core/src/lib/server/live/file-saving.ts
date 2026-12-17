import { createHash } from 'node:crypto';
import { memory } from '@uuli/memory';

// Keep grants separate from the general access object and its setup defaults.
export const savingKey = (folder: string) =>
  'file-saving:' + createHash('sha256').update(folder).digest('hex');
export const chatField = (chat: string) => 'chat:' + chat;

export async function fileSaving(folder: string, chat?: string) {
  const choices = await (await memory()).getSetting<Record<string, boolean>>(savingKey(folder));
  const own = chat ? choices?.[chatField(chat)] : undefined;
  const mode =
    own === false
      ? 'ask'
      : choices?.all === true
        ? 'always'
        : own === true
          ? 'chat'
          : choices?.all === false
            ? 'ask'
            : null;
  const overrides = Object.keys(choices ?? {}).filter((key) => key.startsWith('chat:')).length;
  return { mode, overrides, global: choices?.all === true };
}
