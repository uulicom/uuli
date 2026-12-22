// Messages as passages (docs/decisions/2026-12-01_uuli-keeps-the-full-text.md): the
// text of each message and chat alert the door let in is kept, with who said it, the conversation
// and the app, before the log takes the text out. Only while Messages is on; a mail
// Mail passages also require Mail access.
import type { AccessChoice } from '@uuli/contract';

import { prepareBatch, memory, type LoggedEvent, type PassageInput } from '@uuli/memory';
import { judge } from '../core/door.ts';
import type { Msg } from '@uuli/funnel';
import { messageOf } from '../sources/messages.ts';
import type { CoreProcessor } from './run.ts';

export const PASSAGES_PROCESSOR = 'uuli.passages';
/** The longest message kept, in characters. */
export const MESSAGE_MAX = 4_000;

/** One logged message as its passage, or null when it holds no text or the guard holds it. */
export async function messagePassage(
  e: LoggedEvent,
  normalized?: string
): Promise<PassageInput | null> {
  const m = messageOf(e);
  const text = normalized ?? m?.text.replace(/\s+/g, ' ').trim();
  if (!m || !text) return null;
  // A mail's subject and attachment names are stored with it, so they are judged with its text.
  const extra = [m.subject, ...(m.attachments ?? [])].filter(Boolean).join('\n');
  const checked = extra ? `${extra}\n${text}` : text;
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
    for (let i = 0; i < events.length; i += 512) {
      const batch = events
        .slice(i, i + 512)
        .filter((e) => (e.source === 'mail' ? deep?.mail : deep?.messages));
      const texts = await prepareBatch({
        texts: batch.map((e) => (typeof e.body.text === 'string' ? e.body.text : ''))
      });
      for (const [j, e] of batch.entries()) {
        // Each kind only while its own switch is on (hard rule 2).
        if (e.source === 'mail' ? deep?.mail !== true : deep?.messages !== true) continue;
        const p = await messagePassage(e, texts[j]);
        if (p) rows.push(p);
      }
    }
    await (await memory()).upsertPassages(rows);
  }
};
