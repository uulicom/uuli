import { matchScore, ranked, type Command } from '../ui/commands.ts';
// The words Command K says around what it found: the dates beside rows, whether the typed words
// read as a question and the question a new chat starts with.
import { dateWords, dayOf } from '@uuli/contract';
import type { FindHit } from './find.ts';

const QUESTION_WORDS = new Set([
  'what',
  'whats',
  "what's",
  'when',
  'where',
  'who',
  'whom',
  'whose',
  'why',
  'how',
  'which',
  'did',
  'do',
  'does',
  'is',
  'are',
  'was',
  'were',
  'can',
  'could',
  'should',
  'would',
  'will',
  'have',
  'has',
  'tell',
  'help',
  'write',
  'draft',
  'plan',
  'remind',
  'summarise',
  'summarize'
]);

/**
 * Whether the words read as something to ask Uuli rather than a name to find: a question mark, a
 * question or request word first, or four words or more. Then Enter starts the chat.
 */
export function asksAQuestion(text: string): boolean {
  const t = text.trim();
  if (!t) return false;
  if (t.endsWith('?')) return true;
  // A filename can start with "draft" or contain several words.
  if (/\.\p{L}[\p{L}\d]{0,11}$/u.test(t) || /^(?:~?\/|\.\.?\/)/.test(t)) return false;
  const words = t.toLowerCase().split(/\s+/);
  return QUESTION_WORDS.has(words[0]) || words.length >= 4;
}

/** A name with no local hit has no default action, even while the search is running. */
export function paletteDefault(text: string, rows: readonly { id: string }[]): number {
  if (!rows.length) return -1;
  if (rows.at(-1)?.id === 'ask' && asksAQuestion(text)) return rows.length - 1;
  return rows[0].id === 'ask' ? -1 : 0;
}

/** A short date in the one date style: "3 Dec" this year, "3 Dec 2025" another. */
export function shortWhen(iso: string, now = new Date()): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : dateWords(dayOf(d), now);
}

/** The day a hit names, for a question: "on Dec 3". */
const onDay = (h: FindHit): string => (h.at ? ` on ${shortWhen(h.at)}` : '');

/**
 * The question "Ask Uuli about it" starts a chat with: built from the name, the sender and the
 * day, never from someone else's words, so a chat reads those through recall, fenced.
 */
export function findQuestion(h: FindHit): string {
  switch (h.kind) {
    case 'file':
      return `What is in my file “${h.title}”?`;
    case 'page':
      return `What was on the page “${h.title}”?`;
    case 'message':
      return h.mine
        ? `What did I write in my message${onDay(h)}?`
        : `What did ${h.who ?? 'they'} say in their message${onDay(h)}?`;
    case 'mail':
      return h.mine
        ? `What did I write in my mail${onDay(h)}?`
        : `What did the mail from ${h.who ?? 'them'}${onDay(h)} say?`;
    default:
      return `Tell me about ${h.title}.`;
  }
}

type Chat = import('#lib/chats/thread.ts').ChatRow;
export type PaletteAgent = { id: string; name: string; role: string; folderId?: string | null };

function rank(lower: string, q: string) {
  if (lower === q) return 0;
  if (lower.startsWith(q)) return 1;
  for (let i = lower.indexOf(q); i > 0; i = lower.indexOf(q, i + 1)) {
    if (!/[\p{L}\p{N}]/u.test(lower[i - 1])) return 2;
  }
  return 3;
}

// Recent and in-chat matches are title-only. Only global search supplies snippets.
export function paletteChatHint(
  chat: Pick<Chat, 'id' | 'title' | 'folder_id' | 'archived_at' | 'private'>,
  query: string,
  paths: ReadonlyMap<string, string>,
  snippets?: ReadonlyMap<string, string | undefined>
) {
  const snippet =
    chat.private || !chat.title.toLowerCase().includes(query) ? snippets?.get(chat.id) : undefined;
  return (
    snippet ??
    (chat.archived_at ? 'Archived chat' : (chat.folder_id && paths.get(chat.folder_id)) || 'Chat')
  );
}

export function paletteChats(
  chats: Chat[],
  q: string,
  snippets: ReadonlyMap<string, string | undefined>,
  allTitles = false
) {
  const titles: Chat[] = [];
  const body: Chat[] = [];
  const seen = new Set<string>();
  const matches = chats.flatMap((chat) => {
    const name = chat.title.toLowerCase();
    const titleMatch = name.includes(q);
    if (!titleMatch && !snippets.has(chat.id)) {
      const score = matchScore(name, q);
      return Number.isFinite(score) ? [{ chat, name, score: 5 + score }] : [];
    }
    return [{ chat, name, score: titleMatch ? rank(name, q) : 4 }];
  });
  matches.sort(
    (a, b) =>
      Number(!!a.chat.archived_at) - Number(!!b.chat.archived_at) ||
      a.score - b.score ||
      Date.parse(b.chat.updated_at) - Date.parse(a.chat.updated_at)
  );
  for (const { chat, name, score } of matches) {
    if (chat.context?.startsWith('handoff:')) {
      const key = chat.context + '\n' + name;
      if (seen.has(key)) continue;
      seen.add(key);
    }
    if (score === 4) body.push(chat);
    else titles.push(chat);
  }
  return { titles: allTitles ? titles : titles.slice(0, 5), body: body.slice(0, 4) };
}

// Reserve the first screen for useful commands and navigation. Other entries
// remain keyboard-reachable below the fold, including models and providers.
export function chatGroups(commands: Command[], destinations: Command[]) {
  const quick = new Set(['toggle-terminal', 'open-diffs', 'open-preview', 'project-actions']);
  const task = commands.find((c) => c.id.startsWith('project-action:'));
  if (task) quick.add(task.id);
  if (!commands.some((c) => c.id === 'toggle-terminal')) quick.add('find-in-chat');
  const top = commands.filter((c) => quick.has(c.id));
  return [
    { heading: 'In this chat', rows: top },
    {
      heading: 'Go to',
      rows: destinations.filter((c) => ['new', '/projects', '/list', '/settings'].includes(c.id))
    },
    { heading: 'More commands', rows: commands.filter((c) => !quick.has(c.id)) }
  ];
}

// A configured task or a branch can also be named "Changes" or "Project actions".
// A literal request to open a built-in view must still land on that view.
export function commandMatches(commands: Command[], q: string) {
  const query = q.trim().toLowerCase();
  const target =
    query === 'changes' || query === 'diffs' || query === 'open changes'
      ? 'open-diffs'
      : query === 'project actions'
        ? 'project-actions'
        : undefined;
  const matches = ranked(commands, q);
  if (target) {
    const at = matches.findIndex((row) => row.id === target);
    if (at > 0) matches.unshift(...matches.splice(at, 1));
  }
  return matches;
}
