// Mail: who writes to you and when, from Apple Mail's own index. Only with the Mail switch on, and
// Full Disk Access. Headers only: no mail's file is opened here (the core's mail source reads the
// text, guarded, as passages).
//
// What becomes an item: one for Mail (counts, how much is from lists, how much you send) and one per
// person you write with most. Subjects of personal mail become topic bodies, which the pipeline
// guards and clusters on the Mac and never stores or sends; their labels say only "Mail".
import type { RawItem } from '@uuli/contract';
import { available } from '@uuli/platform';
import { readMail } from '../mail/read.ts';
import { loadContacts } from '../messages/read.ts';
import { fmt, missedWhy } from '../util/fs.ts';
import { groupBy } from '../util/group.ts';
import { ScanSkipped, type ScanContext, type Scanner } from '../types.ts';
import { partOfDay } from './messages.ts';

const DAYS = 90;
/** People kept as items, most mail first. */
const TOP_PEOPLE = 25;
/** Subjects handed to topic finding, newest first. */
const MAX_BODIES = 2000;
const MIN_BODY = 24;

export const mailScanner: Scanner = {
  kind: 'mail',
  label: 'Mail',
  reads:
    'Apple Mail: who writes to you, when, and what about, Junk and Trash left out. Understood on this Mac.',
  async run(ctx: ScanContext): Promise<RawItem[]> {
    if (!ctx.deep.mail) throw new ScanSkipped('Mail is off');
    const since = new Date(ctx.now.getTime() - DAYS * 86_400_000);
    const contacts = await loadContacts(ctx.home);
    const r = await readMail(
      ctx.home,
      { since, until: ctx.now, limit: 50_000, headersOnly: true },
      contacts
    );
    if (!r.ok) {
      const why = missedWhy(r.reason);
      if (why) ctx.missed('Mail', why);
      throw new ScanSkipped(
        r.reason === 'denied' && available('full-disk-access')
          ? 'Needs Full Disk Access to read Mail'
          : r.reason === 'missing'
            ? 'Mail is not set up on this Mac'
            : 'Could not read Mail'
      );
    }
    const mail = r.messages;
    if (!mail.length) throw new ScanSkipped('No mail found');
    ctx.log(`mail: ${mail.length} in ${DAYS} days`);
    const sent = mail.filter((m) => m.fromMe).length;
    const bulk = mail.filter((m) => m.bulk).length;
    const personal = mail.filter((m) => !m.bulk);
    const people = new Set(personal.map((m) => m.conversation)).size;
    const when = partOfDay(mail.map((m) => new Date(m.at).getHours()));
    const items: RawItem[] = [
      {
        source: 'mail',
        kind: 'mail-app',
        key: 'Mail',
        label: 'Mail',
        text: `Mail: ${fmt(mail.length)} mails in ${DAYS} days with ${fmt(people)} people; you sent ${fmt(sent)}; ${fmt(bulk)} from lists and shops; busiest ${when}.`,
        weight: mail.length,
        at: mail.at(-1)?.at,
        facts: { mails: mail.length, sent, received: mail.length - sent, bulk, people }
      }
    ];
    const byPerson = [...groupBy(personal, (m) => m.conversation)].sort(
      (a, b) => b[1].length - a[1].length
    );
    for (const [key, msgs] of byPerson.slice(0, TOP_PEOPLE)) {
      const first = msgs.find((m) => m.conversationName) ?? msgs[0];
      const mine = msgs.filter((m) => m.fromMe).length;
      const named = !!first.conversationName && first.conversationName !== key;
      items.push({
        source: 'mail',
        kind: 'conversation',
        key,
        label: named ? first.conversationName! : 'Someone not in your contacts (Mail)',
        text: `Mail with ${named ? first.conversationName : 'someone not in your contacts'}: ${fmt(msgs.length)} mails in ${DAYS} days, ${fmt(mine)} from you.`,
        weight: msgs.length,
        at: msgs.at(-1)?.at,
        facts: { app: 'Mail', mails: msgs.length, sent: mine, named }
      });
    }
    const bodies = personal
      .filter((m) => (m.subject ?? '').length >= MIN_BODY)
      .sort((a, b) => b.at.localeCompare(a.at))
      .slice(0, MAX_BODIES);
    for (const m of bodies)
      items.push({
        source: 'mail',
        kind: 'message',
        key: m.id,
        label: 'Mail message',
        text: 'Mail message',
        weight: 1,
        at: m.at,
        body: m.subject!.slice(0, 500)
      });
    return items;
  },
  summarize(items) {
    const app = items.find((i) => i.kind === 'mail-app');
    return `Read ${fmt(app?.weight ?? 0)} mails`;
  }
};
