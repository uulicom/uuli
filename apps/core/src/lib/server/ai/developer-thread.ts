import { createHash } from 'node:crypto';
import { memory } from '@uuli/memory';

export type DeveloperThread = {
  resume?: string;
  prompt: string;
  accept: (id: string) => void;
  finish: () => Promise<void>;
};
type Link = { scope: string; answer: string; id: string };
export const threadKey = (chat: string) => 'developer-thread:' + chat;
const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

// The pointer belongs to one completed answer, never a new chat or an edited
// conversation. No tool outputs, prompt text, credentials or paths in settings.
export async function developerThread(
  chat: string,
  scopeParts: unknown[],
  through: string | undefined,
  answer: string,
  prompt: string,
  history: string,
  current: () => boolean,
  reused: () => void
): Promise<DeveloperThread> {
  const scope = createHash('sha256').update(JSON.stringify(scopeParts)).digest('hex');
  const key = threadKey(chat);
  const db = await memory();
  const prior = await db.getSetting<Link>(key);
  const resume =
    prior?.scope === scope && prior.answer === through && uuid.test(prior.id) && current()
      ? prior.id
      : undefined;
  let accepted: string | undefined;
  const block = '\n\n' + history + '\n\n';
  const at = history ? prompt.indexOf(block) : -1;
  return {
    resume,
    prompt: at === -1 ? prompt : prompt.slice(0, at) + '\n\n' + prompt.slice(at + block.length),
    accept(id) {
      if (!current() || !uuid.test(id)) return;
      accepted = id;
      if (resume && id === resume) reused();
    },
    async finish() {
      if (accepted && current()) await db.setSetting(key, { scope, answer, id: accepted });
    }
  };
}
