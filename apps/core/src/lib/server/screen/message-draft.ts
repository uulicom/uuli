// Resolve names locally. The picture model never receives a contact list, chat ids or addresses.
import { join } from 'node:path';
import type { AccessChoice } from '@uuli/contract';
import { handleKey, IMESSAGE_DB, loadContacts, queryJson, type Contact } from '@uuli/funnel';
import { memory } from '@uuli/memory';
import { isMessageHandle, isSandboxed } from '@uuli/platform';
import type { MessageThread } from '#lib/screen/destination.ts';
import { isScratchCopy, readHome } from '../homes.ts';

const normalize = (s: string) => s.normalize('NFC').toLowerCase().trim().replace(/\s+/gu, ' ');
const word = /[\p{L}\p{M}\p{N}_]/u;

// Only complete, literal names from the live instruction. Never accept a guessed handle.
export function requestedNames(instruction: string, values: unknown): string[] {
  if (!Array.isArray(values) || !values.length || values.length > 12) return [];
  const question = normalize(instruction);
  const names: string[] = [];
  for (const raw of values) {
    if (typeof raw !== 'string' || raw.length > 100) return [];
    const name = normalize(raw);
    if (!name || names.includes(name)) return [];
    let start = question.indexOf(name);
    while (
      start >= 0 &&
      (word.test(question[start - 1] ?? '') || word.test(question[start + name.length] ?? ''))
    )
      start = question.indexOf(name, start + 1);
    if (start < 0) return [];
    names.push(name);
  }
  return names;
}

type MemberRow = { thread: unknown; address: unknown; title: unknown };
export function matchingThreads(
  names: string[],
  rows: MemberRow[],
  contacts: Map<string, Contact>,
  spoken = false
): MessageThread[] {
  if (!names.length || names.length > 12) return [];
  const chats = new Map<string, MemberRow[]>();
  for (const row of rows) {
    if (typeof row.thread !== 'string') continue;
    const members = chats.get(row.thread) ?? [];
    members.push(row);
    chats.set(row.thread, members);
  }
  const found: MessageThread[] = [];
  // Dictation can add or drop one doubled letter. Only allow that in a unique
  // pair with the other name exact. All competing matches still need a choice.
  function doubled(a: string, b: string) {
    const [longer, shorter] = a.length > b.length ? [a, b] : [b, a];
    return (
      longer.length === shorter.length + 1 &&
      Array.from(longer).some(
        (c, i) =>
          i > 0 && c === longer[i - 1] && longer.slice(0, i) + longer.slice(i + 1) === shorter
      )
    );
  }
  for (const [thread, rows] of chats) {
    if (rows.length !== names.length) continue;
    const group = names.length > 1;
    if (group && !/^(?:chat[0-9]{1,64}|[a-fA-F0-9]{32})$/.test(thread)) continue;
    const members = rows.flatMap(({ address }) => {
      if (typeof address !== 'string' || !isMessageHandle(address)) return [];
      const card = contacts.get(handleKey(address));
      const label = card?.name.trim() || address;
      const full = normalize(label);
      return [
        {
          address,
          label,
          card: card?.card ?? address,
          aliases: [full, full.split(' ')[0], normalize(address)]
        }
      ];
    });
    if (
      members.length !== names.length ||
      new Set(members.map((m) => m.card)).size !== names.length
    )
      continue;
    if (!group && normalize(thread) !== normalize(members[0].address)) continue;
    let variations = 0;
    const matches = names.map((name) => {
      const exact = members.filter((m) => m.aliases.includes(name));
      if (exact.length || name.length < 4 || !/^[\p{L} ]+$/u.test(name)) return exact;
      variations++;
      return members.filter((m) => m.aliases.slice(0, 2).some((alias) => doubled(alias, name)));
    });
    if (matches.some((a) => a.length !== 1) || new Set(matches.flat()).size !== names.length)
      continue;
    const title = typeof rows[0].title === 'string' ? rows[0].title.trim() : '';
    const labels = matches.map(([m]) => m.label);
    found.push({
      thread,
      ...(variations && !(spoken && variations === 1 && names.length === 2)
        ? { confirm: true }
        : {}),
      // A named group or a nonunique match must use an identifier, never a title.
      names: title ? [] : labels,
      handles: members.map((m) => m.address),
      label: [title, labels.join(', ')].filter(Boolean).join(' · ')
    });
  }
  if (found.length !== 1) for (const candidate of found) candidate.names = [];
  return found.sort((a, b) => Number(!!a.confirm) - Number(!!b.confirm));
}

// Count the full membership before resolving contacts, including unknown handles.
export async function threadMembers(database: string, count: number) {
  if (!Number.isInteger(count) || count < 1 || count > 12) return null;
  return queryJson(
    database,
    `select c.chat_identifier as thread, c.display_name as title, h.id as address
       from chat c join chat_handle_join j on j.chat_id=c.rowid left join handle h on h.rowid=j.handle_id
       where coalesce(c.is_archived,0)=0 and coalesce(c.is_filtered,0)=0 and coalesce(c.is_blackholed,0)=0
       and c.rowid in (select chat_id from chat_handle_join group by chat_id having count(*)=${count})`,
    4000
  );
}

export async function messageThreads(names: string[], spoken = false) {
  const home = readHome();
  if (
    !home ||
    isSandboxed() ||
    isScratchCopy() ||
    process.env.UULI_SCAN_HOME ||
    process.platform !== 'darwin'
  )
    return { error: 'Finding a conversation needs the Messages app on this Mac.' };
  const enabled = async () =>
    (await (await memory()).getSetting<AccessChoice>('access'))?.sources?.messages === true;
  if (!(await enabled()))
    return { error: 'Turn on Messages and chats to find an existing conversation.' };
  // No message content. Count everyone before matching so a larger group never qualifies.
  const [contacts, rows] = await Promise.all([
    loadContacts(home),
    threadMembers(join(home, IMESSAGE_DB), names.length)
  ]);
  if (!rows || !(await enabled()))
    return { error: 'I couldn’t check the conversations in Messages.' };
  const matches = matchingThreads(
    names,
    rows.map(({ thread, title, address }) => ({ thread, title, address })),
    contacts,
    spoken
  );
  if (!matches.length)
    return {
      error: 'I couldn’t find a conversation with just those people. Try their full names.'
    };
  if (matches.length > 5) return { error: 'Several conversations match. Try their full names.' };
  return { matches };
}
