// Messages as passages (docs/decisions/2026-12-01_uuli-keeps-the-full-text.md): the
// text of each message and chat alert the door let in is kept, with who said it, the conversation
// and the app, before the log takes the text out. Only while Messages is on; a mail
// (docs/decisions/2026-12-07_uuli-reads-mail-with-a-yes.md) only while Mail is on. A message is judged
// again with the rules as they are now: a secret, a one-time code or anything a never-store rule
// names is not kept.
import type { AccessChoice } from '@uuli/contract';
import { looksLikeOneTimeCode, looksSecret } from '@uuli/funnel';
import { memory, type LoggedEvent, type PassageInput } from '@uuli/memory';
import { judge } from '../core/door.ts';
import type { Msg } from '@uuli/funnel';
import { messageOf } from '../sources/messages.ts';
import type { CoreProcessor } from './run.ts';

export const PASSAGES_PROCESSOR = 'uuli.passages';
/** The longest message kept, in characters. */
export const MESSAGE_MAX = 4_000;

/** One logged message as its passage, or null when it holds no text or the guard holds it. */
export async function messagePassage(e: LoggedEvent): Promise<PassageInput | null> {
  const m = messageOf(e);
  const text = m?.text.replace(/\s+/g, ' ').trim();
  if (!m || !text) return null;
  // A mail's subject and attachment names are stored with it, so they are judged with its text.
  const extra = [m.subject, ...(m.attachments ?? [])].filter(Boolean).join('\n');
  const checked = extra ? `${extra}\n${text}` : text;
  if (looksSecret(checked) || looksLikeOneTimeCode(checked)) return null;
  const d = await judge({ runs: 'live' }, { text: checked });
  if (d.action === 'drop') return null;
  const mail = m.app === 'Mail';
  const place = m.conversationName ?? (m.group ? 'a group chat' : 'a one-to-one chat');
  return {
    id: `msg:${m.id}`,
    source: mail ? 'mail' : 'messages',
    kind: e.kind,
    item: e.id,
    title: mail ? mailTitle(m) : `${m.app}, ${m.group ? 'in' : 'with'} ${place}`,
    text: text.slice(0, MESSAGE_MAX),
    at: m.at,
    from_me: m.fromMe,
    who: m.fromMe ? null : (m.sender ?? (m.group ? null : (m.conversationName ?? null))),
    conversation: m.conversation,
    app: m.app
  };
}

/**
 * A mail's title: "Mail from <who>: <subject>", or "Mail to <who>" for one the user sent, with its
 * attachments named. Searched with the text, so a subject finds its mail.
 */
export function mailTitle(m: Msg): string {
  const who = m.conversationName ?? m.conversation;
  const head = `Mail ${m.fromMe ? 'to' : 'from'} ${who}${m.subject ? `: ${m.subject}` : ''}`;
  return m.attachments?.length ? `${head} (attached: ${m.attachments.join(', ')})` : head;
}

export const passagesOfMessages: CoreProcessor = {
  id: PASSAGES_PROCESSOR,
  listens: ['message', 'alert'],
  async active() {
    const access = await (await memory()).getSetting<AccessChoice>('access');
    return access?.deep?.messages === true || access?.deep?.mail === true;
  },
  async run(events) {
    const deep = (await (await memory()).getSetting<AccessChoice>('access'))?.deep;
    const rows: PassageInput[] = [];
    for (const e of events) {
      // Each kind only while its own switch is on (hard rule 2).
      if (e.source === 'mail' ? deep?.mail !== true : deep?.messages !== true) continue;
      const p = await messagePassage(e);
      if (p) rows.push(p);
    }
    await (await memory()).upsertPassages(rows);
  }
};
