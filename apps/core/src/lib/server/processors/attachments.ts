// Mail attachments as passages, only with "Mail" and "Read attachments" on
// (docs/decisions/2026-12-07_uuli-reads-mail-with-a-yes.md). The mail source logs the text of each
// PDF or Office file a mail holds as its own event (`sources/mail.ts`); this keeps it as passages
// titled "Attachment to mail from <who>: <name>", guarded as document text is first: a secret or a
// one-time code anywhere holds the whole file, and the scan's rules (every built-in category left
// on, and the user's own) hold each passage that names what they cover. The door already held the
// file whole if a never-store rule names it. Nothing here sends anything: a passage reaches an AI
// only as any passage does (hard rule 1).
import type { AccessChoice, Guardrail } from '@uuli/contract';
import {
  decideText,
  looksLikeOneTimeCode,
  looksSecret,
  rulesFor,
  spokenPassages
} from '@uuli/funnel';
import { memory, type LoggedEvent, type PassageInput } from '@uuli/memory';
import { DOC_PASSAGE_CHARS, DOC_PASSAGES } from '../passages/keep.ts';
import { ATTACHMENT_KIND } from '../sources/mail.ts';
import type { CoreProcessor } from './run.ts';

export const ATTACHMENTS_PROCESSOR = 'uuli.attachments';

const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);

/**
 * An attachment's title: "Attachment to mail from <who>: <name>", or "to <who>" for mail the user
 * sent. The mail's subject follows, so a search for it finds the file too.
 */
export function attachmentTitle(b: LoggedEvent['body']): string {
  const who = str(b.conversationName) ?? str(b.conversation) ?? 'someone';
  const subject = str(b.subject);
  return `Attachment to mail ${b.fromMe === true ? 'to' : 'from'} ${who}: ${str(b.name) ?? 'a file'}${subject ? ` (${subject})` : ''}`;
}

/** One logged attachment as its passages, each judged before it is kept. */
export function attachmentPassages(e: LoggedEvent, rules: Guardrail[]): PassageInput[] {
  if (e.source !== 'mail' || e.kind !== ATTACHMENT_KIND) return [];
  const text = str(e.body.text)?.replace(/\s+/g, ' ').trim();
  if (!text) return [];
  const title = attachmentTitle(e.body);
  const whole = `${title}\n${text}`;
  // Codes come by mail often, a file of them too: either holds the whole file.
  if (looksSecret(whole) || looksLikeOneTimeCode(whole)) return [];
  const conversation = str(e.body.conversation) ?? null;
  const fromMe = e.body.fromMe === true;
  let parts = spokenPassages(text, DOC_PASSAGE_CHARS);
  if (!parts.length) parts = [text.slice(0, DOC_PASSAGE_CHARS * 2)];
  return parts.slice(0, DOC_PASSAGES).flatMap((part, n) => {
    const d = decideText(
      { text: `${title}\n${part}`, handles: conversation ? [conversation] : [] },
      rules
    );
    if (d.action === 'drop') return [];
    return [
      {
        id: `att:${e.id}:${n}`,
        source: 'mail',
        kind: 'doc',
        item: e.id,
        title,
        text: part,
        at: e.at,
        // A file is not the user's own words even on mail they sent: it is always fenced.
        from_me: fromMe ? null : false,
        who: fromMe ? null : (str(e.body.sender) ?? null),
        conversation,
        app: 'Mail'
      }
    ];
  });
}

export const passagesOfAttachments: CoreProcessor = {
  id: ATTACHMENTS_PROCESSOR,
  listens: [ATTACHMENT_KIND],
  async active() {
    const deep = (await (await memory()).getSetting<AccessChoice>('access'))?.deep;
    return deep?.mail === true && deep?.mailAttachments === true;
  },
  async run(events) {
    const mem = await memory();
    const deep = (await mem.getSetting<AccessChoice>('access'))?.deep;
    // Read again at the run: a switch turned off since the read keeps nothing (hard rule 2).
    if (deep?.mail !== true || deep?.mailAttachments !== true) return;
    const rules = rulesFor('scan', await mem.guardrails());
    await mem.upsertPassages(events.flatMap((e) => attachmentPassages(e, rules)));
  }
};
