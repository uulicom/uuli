import { createHash } from 'node:crypto';
import { memory } from '@uuli/memory';
import { noteRevision } from '../truth/now.ts';

export type DeveloperThread = {
  resume?: string;
  // A new Codex thread is recorded before work begins, but only a completed answer can resume.
  bindCodexTools?: (names: string[]) => boolean;
  recordCodex?: (id: string) => Promise<boolean>;
  unarchive?: boolean;
  prompt: string;
  accept: (id: string) => void;
  finish: () => Promise<void>;
};
type Link = {
  cli?: 'codex';
  profile?: string;
  codexTools?: string;
  scope: string;
  answer: string | null;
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
  state?: { rules?: string | null; connections?: string[]; mode: string; codexProfile?: string }
): Promise<DeveloperThread> {
  const scope = digest(scopeParts);
  const db = await memory();
  // The latest note version signals a change, never the note text.
  const notes = state ? await noteRevision() : undefined;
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
  const profile = state?.codexProfile;
  const resume =
    prior?.scope === scope &&
    (!prior.profile || prior.profile === profile) &&
    prior.answer === through &&
    uuid.test(prior.id) &&
    current()
      ? prior.id
      : undefined;
  let accepted: string | undefined;
  let codexTools: string | undefined;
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
    unarchive: !!(resume && profile && prior?.cli === 'codex' && prior.profile === profile),
    // Only thread/start installs dynamic tools. A pre-launch thread cannot learn
    // the tools for editing a running plan from updated instructions alone.
    bindCodexTools: profile
      ? (names) => {
          codexTools = digest(names.toSorted());
          return prior?.codexTools === codexTools;
        }
      : undefined,
    recordCodex: profile
      ? async (id) => {
          if (!uuid.test(id)) return false;
          const stored = await db.db.query(
            `insert into settings (key,value) select $1,$2::jsonb from chats where id=$3
          on conflict (key) do update set value=excluded.value returning key`,
            [key, JSON.stringify({ cli: 'codex', profile, scope, id, answer: null }), chat]
          );
          return stored.rows.length > 0;
        }
      : undefined,
    prompt: updates ? updates + '\n\n' + message : message,
    accept(id) {
      if (!current() || !uuid.test(id)) return;
      if (accepted !== id && resume && id === resume) reused();
      accepted = id;
    },
    async finish() {
      if (!accepted || !current()) return;
      const value = { scope, answer, id: accepted, ...meta };
      if (!profile) return db.setSetting(key, value);
      // Never restore a pointer removed by a concurrent deletion or reset.
      await db.db.query(
        `update settings set value=$2::jsonb where key=$1 and value->>'id'=$3 and value->>'profile'=$4`,
        [key, JSON.stringify({ ...value, cli: 'codex', profile, codexTools }), accepted, profile]
      );
    }
  };
}

// Take exactly the saved pointers. Profile lookup and local Codex cleanup never delay deletion.
export async function forgetDeveloperThreads(chats: readonly string[]) {
  const { rows } = await (
    await memory()
  ).db.query<{ value: Link }>('delete from settings where key=any($1::text[]) returning value', [
    chats.map(threadKey)
  ]);
  for (const { value } of rows) {
    if (value?.cli !== 'codex' || !value.profile || !uuid.test(value.id)) continue;
    const { profile, id } = value;
    cleanup = cleanup
      .then(async () => {
        await (await import('./call.ts')).removeDeveloperThread(profile, id);
      })
      .catch(() => {});
  }
}
let cleanup = Promise.resolve();
