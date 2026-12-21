import { createHash } from 'node:crypto';
import { memory } from '@uuli/memory';

export type DeveloperThread = {
  resume?: string;
  prompt: string;
  accept: (id: string) => void;
  finish: () => Promise<void>;
};
type Link = {
  scope: string;
  answer: string;
  id: string;
  rules?: string;
  connections?: string;
  mode?: string;
  notes?: string;
};
const digest = (s: unknown) => createHash('sha256').update(JSON.stringify(s)).digest('hex');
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
  reused: () => void,
  state?: { rules?: string | null; connections?: string[]; mode: string }
): Promise<DeveloperThread> {
  const scope = digest(scopeParts);
  const db = await memory();
  // The latest note version signals a change, never the note text.
  const notes = state
    ? await db.db
        .query<{ latest: string }>(
          "select coalesce(max(seq),0)::text as latest from claims where source='you' and slot is null and status='standing'"
        )
        .then((r) => r.rows[0]?.latest)
    : undefined;
  const meta = state
    ? {
        notes,
        rules: digest(state.rules ?? ''),
        connections: digest(state.connections ?? []),
        mode: state.mode
      }
    : {};
  const key = threadKey(chat);
  const prior = await db.getSetting<Link>(key);
  const resume =
    prior?.scope === scope && prior.answer === through && uuid.test(prior.id) && current()
      ? prior.id
      : undefined;
  let accepted: string | undefined;
  const block = '\n\n' + history + '\n\n';
  const at = history ? prompt.indexOf(block) : -1;
  const updates =
    resume && state
      ? [
          prior?.notes !== meta.notes
            ? 'Saved memory changed. Look up relevant details only if needed.'
            : '',
          prior?.rules !== meta.rules
            ? 'User guidance changed. Apply the latest instructions.'
            : '',
          prior?.connections !== meta.connections
            ? 'CLI connections changed. Check folder_settings for current access.'
            : '',
          prior?.mode !== meta.mode ? 'Composer mode changed. Follow the current permissions.' : ''
        ]
          .filter(Boolean)
          .join(' ')
      : '';
  const message =
    at === -1 ? prompt : prompt.slice(0, at) + '\n\n' + prompt.slice(at + block.length);
  return {
    resume,
    prompt: updates ? updates + '\n\n' + message : message,
    accept(id) {
      if (!current() || !uuid.test(id)) return;
      if (accepted !== id && resume && id === resume) reused();
      accepted = id;
    },
    async finish() {
      if (accepted && current()) await db.setSetting(key, { scope, answer, id: accepted, ...meta });
    }
  };
}
