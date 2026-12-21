// read_page: one web page's text, for the chat's question. A page Uuli read in the last week comes
// from what it keeps on the Mac; otherwise the page is got from its site (`ai/page.ts`, recorded
// first), turned into readable lines, kept as passages of that page (guarded first, line by line,
// source 'web') and given fenced, any part aimed at an AI held by the gate. A hold says its kind
// and count and gives the page's address, never the words (P7 of the durable plan). In a tainted
// turn a page the user did not give waits on a card showing its whole address (`pageWait`): an
// address the AI makes up could carry what it read to any site.
// docs/decisions/2026-12-07_uuli-keeps-page-addresses-and-reads-pages-on-ask.md
// docs/decisions/2026-12-10_after-someone-elses-words-every-change-waits.md
import { createHash, randomUUID } from 'node:crypto';
import { DAY_MS, dateWords, dayOf } from '@uuli/contract';
import {
  decideText,
  looksLikeOneTimeCode,
  looksSecret,
  pageAddress,
  pageText,
  rulesFor
} from '@uuli/funnel';
import { memory, type PassageInput, type PassageRow } from '@uuli/memory';
import type { AccessChoice, AgentChoice } from '@uuli/contract';
import { askLocal, type PermitCall } from '../ai/permits.ts';
import type { ChatMode } from '../../chats/models.ts';
import { logApproval } from '../approval-history.ts';
import { chatChoiceKey, chatTarget, idOf } from '../chat-models.ts';
import { fullTextAllowed } from '../mcp-grants.ts';
import { allowPages, pageAccess, type PageScope } from './page-access.ts';
import { getPage } from '../ai/page.ts';
import { openGate, type Gate } from '../gate/index.ts';
import type { KeptNote } from '../noted.ts';
import { passagePart } from '../passages/part.ts';
import { said, type LiveLine, type LiveRead } from './lines.ts';
import { tainted, type TurnTaint } from './taint.ts';

/** The most of one page's text a read gives, in characters. */
export const PAGE_CHARS = 8_000;
/** About how long each kept passage of a page is. */
const PART_CHARS = 1_500;
/** How long a page Uuli read is answered from the Mac before it is asked of its site again. */
export const PAGE_FRESH_DAYS = 7;

const LABEL = 'A page, read from its site';

/** The item a page's passages belong to: one per address. */
export const pageItem = (address: string): string =>
  `web:${createHash('sha256').update(address).digest('hex').slice(0, 20)}`;

/**
 * The address the AI gave or the one a kept passage carries (a `passage:` id search_memory gave).
 * A bare "host/path" is read as https.
 */
async function addressOf(asked: string): Promise<string | null> {
  const a = asked.trim();
  if (passageAsked(a)) {
    const p = await (await memory()).passage(a.replace(/^passage:/, ''));
    return p?.url ?? null;
  }
  return pageAddress(/^[a-z][a-z0-9+.-]*:/i.test(a) ? a : `https://${a}`);
}

/** A `passage:` id, or a bare id with no "/" or ".": the address is one Uuli keeps. */
const passageAsked = (a: string): boolean =>
  /^passage:/.test(a.trim()) || (!a.includes('/') && !a.includes('.'));

/** Lines cut into passages of about `PART_CHARS`, at line ends. */
function parts(lines: string[]): string[] {
  const out: string[] = [];
  let cur = '';
  for (const line of lines) {
    if (cur && cur.length + line.length + 1 > PART_CHARS) {
      out.push(cur);
      cur = '';
    }
    cur = cur ? `${cur}\n${line}` : line;
  }
  if (cur) out.push(cur);
  return out;
}

/** The text a page gives, at most `PAGE_CHARS`, each line at most 1,000 characters. */
function capped(lines: string[]): { lines: string[]; cut: boolean } {
  const out: string[] = [];
  let used = 0;
  for (const raw of lines) {
    const line = raw.length > 1_000 ? `${raw.slice(0, 999)}…` : raw;
    if (used + line.length > PAGE_CHARS) return { lines: out, cut: true };
    out.push(line);
    used += line.length + 1;
  }
  return { lines: out, cut: false };
}

/** A page's passages as the tool's lines; the first carries the address. */
function linesOf(rows: Pick<PassageRow, 'id' | 'title' | 'text' | 'at' | 'url'>[]): LiveLine[] {
  return rows.map((r, i) => ({
    cite: `passage:${r.id}`,
    text: '',
    label: LABEL,
    passage: passagePart(
      {
        kind: 'page',
        source: 'web',
        title: r.title,
        text: r.text,
        at: r.at,
        from_me: null,
        who: null,
        url: i === 0 ? r.url : null
      },
      PART_CHARS + 200
    ),
    ...(r.at ? { at: new Date(r.at).toISOString() } : {})
  }));
}

/** Why a line of a page was held: it looks like a key or password, a sign-in code, or a rule names it. */
export type PageHold = 'key' | 'code' | 'rule';

/** What a page's read held, by kind: lines, and whole parts a line-by-line read could not clear. */
export type PageHeld = Record<PageHold, number>;

/**
 * Why one piece of a page is held, or null when it may be kept. The detectors are the funnel's
 * own (`looksSecret`, `looksLikeOneTimeCode`) and the user's never-store rules, unchanged.
 */
function holdOf(text: string, judged: (t: string) => boolean): PageHold | null {
  if (looksSecret(text)) return 'key';
  if (looksLikeOneTimeCode(text)) return 'code';
  return judged(text) ? 'rule' : null;
}

/**
 * One part of a page with every held line taken out, line by line, and what each was held for.
 * Then the part left is judged again whole: a key or a code split over lines (a key block, "your
 * code is" above the number) holds the whole part, as before. So nothing held before is let out.
 */
export function holdLines(
  part: string,
  judged: (t: string) => boolean
): { text: string | null; held: PageHeld } {
  const held: PageHeld = { key: 0, code: 0, rule: 0 };
  const kept: string[] = [];
  for (const line of part.split('\n')) {
    const why = line.trim() ? holdOf(line, judged) : null;
    if (why) held[why] += 1;
    else kept.push(line);
  }
  const text = kept.join('\n').trim();
  const whole = text ? holdOf(text, judged) : null;
  if (whole) {
    held[whole] += kept.filter((l) => l.trim()).length;
    return { text: null, held };
  }
  return { text: text || null, held };
}

/**
 * Keeps a page's text as passages of its address, each guarded first, line by line: a never-store
 * rule (the address judged with it), a secret or a one-time code holds that line (`holdLines`).
 * Returns the kept rows and the held lines by kind.
 */
async function keepPage(
  asked: string,
  address: string,
  title: string,
  texts: string[],
  now: Date
): Promise<{ rows: PassageInput[]; held: PageHeld }> {
  const mem = await memory();
  const rules = rulesFor('scan', await mem.guardrails());
  // Kept under the address asked for, so the next ask finds it even when the site sent Uuli on.
  const item = pageItem(asked);
  const handles = [...new Set([asked, address])];
  const judged = (t: string) =>
    decideText({ text: `${title}\n${t}`, handles }, rules).action === 'drop';
  const rows: PassageInput[] = [];
  const held: PageHeld = { key: 0, code: 0, rule: 0 };
  texts.forEach((part, n) => {
    const h = holdLines(part, judged);
    for (const k of Object.keys(held) as PageHold[]) held[k] += h.held[k];
    if (!h.text) return;
    rows.push({
      id: `${item}:${n}`,
      source: 'web',
      kind: 'page',
      item,
      title: title || null,
      text: h.text,
      at: now.toISOString(),
      from_me: null,
      // Keep the address requested, not a redirect with a transient login path.
      url: asked
    });
  });
  await mem.upsertPassages(rows);
  // A page read again keeps only what it says now.
  if (rows.length)
    await mem.prunePassages(
      [item],
      rows.map((r) => r.id)
    );
  else await mem.deletePassages({ items: [item] });
  return { rows, held };
}

/**
 * The line a hold says: how many lines, of which kind, and the page's own address so the person
 * can open it in their browser. Never the words held. "Allow it for this page" does not exist: a
 * line shaped like a key never goes to an AI.
 */
export function heldNote(held: PageHeld, address: string): string | null {
  const kinds: [PageHold, string, string][] = [
    ['key', 'looks like a key or password', 'look like a key or password'],
    ['code', 'looks like a sign-in code', 'look like a sign-in code'],
    ['rule', 'a rule of theirs holds', 'a rule of theirs holds']
  ];
  const parts = kinds
    .filter(([k]) => held[k] > 0)
    .map(
      ([k, one, many]) => `${held[k]} ${held[k] === 1 ? `line that ${one}` : `lines that ${many}`}`
    );
  if (!parts.length) return null;
  const all = held.key + held.code + held.rule;
  const which =
    parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;
  return `Uuli held ${all === 1 ? 'one line' : `${all} lines`} of this page: ${which}. Say so in those words, and that they can read it on the page itself: ${address}`;
}

/**
 * One page's text for the chat. `asked` is an address or a `passage:` id. Nothing is got from the
 * site when a rule of theirs holds the address, or when Uuli read the page in the last week.
 */
export async function readPage(
  asked: string,
  gate: Gate,
  now: Date,
  signal?: AbortSignal,
  /** Asked just before the site would be: a read to give instead (a card), or null to go on. */
  wait?: (address: string) => Promise<LiveRead | null>
): Promise<LiveRead> {
  const address = await addressOf(asked);
  if (!address)
    return said(
      'Give the page as its web address, or a passage: id with an address from search_memory.'
    );
  // Their rules hold an address as they hold any line: nothing is asked of a site they hold.
  if (!(await gate.keep([{ text: address }])).length)
    return said('A rule of theirs holds this page, so Uuli did not open it.');
  const mem = await memory();
  const kept = await mem.db.query<PassageRow & { added: Date }>(
    `select id, source, kind, item, title, text, at, from_me, who, conversation, app, url, added
       from passages where item = $1 order by id`,
    [pageItem(address)]
  );
  const fresh =
    kept.rows.length &&
    now.getTime() - new Date(kept.rows[0].added).getTime() < PAGE_FRESH_DAYS * DAY_MS;
  if (fresh)
    return {
      page: { host: new URL(address).hostname, outcome: 'cached' },
      heading: 'A page Uuli read from its site before, kept on this Mac',
      lines: linesOf(kept.rows),
      notes: [
        `Uuli read ${address} on ${dateWords(dayOf(new Date(kept.rows[0].added)))}; nothing was asked of the site now.`
      ]
    };
  const waits = wait ? await wait(address) : null;
  if (waits) return waits;
  const host = new URL(address).hostname;
  const got = await getPage(address, { signal });
  if (!got.ok) return { ...said(got.why), page: { host, outcome: 'unavailable' } };
  const page = pageText(got.html);
  const { lines, cut } = capped(page.lines);
  const pageVisit = { host: new URL(got.address).hostname, outcome: 'fetched' as const };
  if (!lines.length) return { ...said('The page has no text Uuli can read.'), page: pageVisit };
  const texts = parts(lines);
  const { rows, held } = await keepPage(address, got.address, page.title, texts, now);
  const heldLine = heldNote(held, address);
  return {
    page: pageVisit,
    heading: `A page, read from ${new URL(got.address).hostname} just now`,
    lines: linesOf(
      rows.map((r) => ({
        id: r.id,
        title: r.title ?? null,
        text: r.text,
        at: now,
        url: r.url ?? null
      }))
    ),
    notes: [
      ...(got.address !== address ? [`The site redirected to ${pageVisit.host}.`] : []),
      ...(cut
        ? [`Only the first ${PAGE_CHARS.toLocaleString('en')} characters of the page are here.`]
        : []),
      ...(heldLine ? [heldLine] : [])
    ]
  };
}

// ---- A page in a tainted turn ---------------------------------------------------------------

/** What read_page needs of its turn: whether it is tainted, what the user typed, where a card goes. */
export interface PageTurn extends TurnTaint {
  mode?: ChatMode;
  agent: AgentChoice;
  signal: AbortSignal;
  pagePermit?: PermitCall;
  typed: string;
  list?: { chat: string | null; line: string | null };
}

/** The card's button. */
export const PAGE_ACT = 'Read it';
/** Where the card says it is. */
const PAGE_WHERE = 'A web page';

/** Something in what the user typed that reads as a web address. */
const ADDRESS_LIKE = /(?:https?:\/\/)?[^\s<>"'()[\]{}]+\.[^\s<>"'()[\]{}]+/gi;

/**
 * Each web address the user typed this turn, as `pageAddress` reads it (a bare "host/path" as
 * https). A sentence's own closing mark is not part of the address.
 */
export function typedAddresses(typed: string): Set<string> {
  const out = new Set<string>();
  for (const m of typed.matchAll(ADDRESS_LIKE)) {
    const raw = m[0].replace(/[.,;:!?]+$/, '');
    const a = pageAddress(/^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : `https://${raw}`);
    if (a) out.add(a);
  }
  return out;
}

/**
 * What read_page checks before it asks a site, in a tainted turn: a page the user typed this turn,
 * or one Uuli keeps by its `passage:` id, goes on; any other address waits on a card with its
 * whole address. Untainted, every page goes on. Read from where the address came from, never what
 * the page or the address says.
 */
export function pageWait(
  turn: PageTurn,
  asked: string
): (address: string) => Promise<LiveRead | null> {
  return async (address) => {
    if (passageAsked(asked) || !tainted(turn)) return null;
    if (typedAddresses(turn.typed).has(address)) return null;
    const chat = turn.chat;
    if (!chat) return offerPage(turn, address);
    const profile = idOf(turn.agent);
    const call = turn.pagePermit;
    const active = async () =>
      !turn.signal.aborted && !call?.closed && (await current(chat, turn.agent));
    if (!(await active())) return said('Page access changed. This page was not opened.');
    if (await pageAccess(profile, chat)) return null;
    if (
      turn.mode === 'auto' &&
      (await chatTarget(chat))?.mode === 'auto' &&
      (await active()) &&
      (await logApproval(chat, 'web-page', 'allowed', 'request', turn.agent))
    )
      return null;
    if (!call || call.chat !== chat) return offerPage(turn, address);

    // Leave the tool call open so an approval returns the page to this answer.
    const allowed = await askLocal(
      call,
      {
        pages: true,
        title: 'Read ' + address + '?',
        detail:
          'Allow public pages for this chat or always for this AI profile. Sites receive the full address, which could include private details.'
      },
      {},
      turn.signal,
      async (pending, chatOnly) => {
        if (!(await active())) return false;
        const scope = chatOnly ? 'chat' : 'always';
        const saved = await allowPages(profile, chat, scope, pending);
        if (saved)
          call.decision?.(
            chatOnly
              ? 'You allowed public web pages for this chat with this AI profile.'
              : 'You always allow public web pages for this AI profile.'
          );
        return saved;
      }
    );
    if (!allowed || !(await active()))
      return said('The page was declined, expired or is no longer available. Do not retry it.');
    return null;
  };
}

// Tool requests arrive outside the chat's async context. Check the actual selected login.
async function current(chat: string, agent: AgentChoice) {
  const mem = await memory();
  const access = await mem.getSetting<AccessChoice>('access');
  if (!access?.agent || !access.liveReads || !(await fullTextAllowed(access, agent))) return false;
  const choice = await mem.getSetting<{ profile: string }>(chatChoiceKey(chat));
  return (choice?.profile ?? idOf(access.agent)) === idOf(agent);
}

/** A card under the user's line: "Read <address>?", with Read it and Not now. */
async function offerPage(turn: PageTurn, address: string): Promise<LiveRead> {
  const chat = turn.list?.chat ?? null;
  const line = turn.list?.line ?? null;
  if (!chat || !line)
    return said(
      "Uuli did not read that page: someone else's words were read in this conversation, so a page the user did not give waits for their yes, and there is nowhere to ask here. Tell them they can paste its address in a message to read it."
    );
  const db = (await memory()).db;
  const r = await db.query<{ noted: KeptNote[] | null }>(
    `select noted from chat_messages where id = $1 and chat_id = $2 and role = 'you'`,
    [line, chat]
  );
  const there = (r.rows[0]?.noted ?? []).some((n) => n.waiting && n.page === address);
  if (!there) {
    const card: KeptNote = {
      id: `page:${randomUUID()}`,
      text: `Read ${address}?`,
      fresh: false,
      cares: [],
      tool: 'read_page',
      where: PAGE_WHERE,
      waiting: true,
      act: PAGE_ACT,
      pageProfile: idOf(turn.agent),
      page: address
    };
    await db.query(
      `update chat_messages set noted = coalesce(noted, '[]'::jsonb) || $2::jsonb
       where id = $1 and chat_id = $3 and role = 'you'`,
      [line, JSON.stringify([card]), chat]
    );
  }
  return said(
    `Not read yet: someone else's words (a message, a mail, a page or a file) were read in this chat, so a page the user did not give waits on a card under their message, with its whole address, ${PAGE_ACT} and Not now. Say so plainly, and that pasting the address in a message reads it at once. Never say what the page says.`
  );
}

/**
 * Read it on a page card: the page is read from its site now, kept on this Mac for a week like
 * any page read, and the card leaves the line. The press is the user's yes. Null when the card is
 * not a page card, so the caller tries its own.
 */
export async function pressPage(
  chat: string,
  line: string,
  id: string,
  now = new Date(),
  scope?: PageScope
): Promise<{ ok: true; text: string } | { ok: false; why: string } | null> {
  const db = (await memory()).db;
  const r = await db.query<{ noted: KeptNote[] | null }>(
    `select noted from chat_messages where id = $1 and chat_id = $2 and role = 'you'`,
    [line, chat]
  );
  const all = r.rows[0]?.noted ?? [];
  const card = all.find((n) => n.id === id);
  if (!card?.page) return null;
  if (!card.waiting) return { ok: false, why: 'That card is no longer here.' };
  const agent = (await chatTarget(chat))?.agent;
  if (
    !agent ||
    !(await current(chat, agent)) ||
    (card.pageProfile && card.pageProfile !== idOf(agent))
  )
    return { ok: false, why: 'Check the AI profile and page access for this chat.' };
  // Existing cards have already returned to the AI. Read the pending pages on
  // this message into the local cache, without re-running the original turn.
  const batch = all.filter(
    (n) =>
      n.id === id ||
      (scope && n.waiting && n.page && (!n.pageProfile || n.pageProfile === idOf(agent)))
  );
  if (scope && !(await allowPages(idOf(agent), chat, scope, () => true)))
    return { ok: false, why: 'Couldn’t save web page access. Try again.' };
  const done: string[] = [];
  let count = 0;
  let why = '';
  for (const item of batch) {
    if (!item.page || !(await current(chat, agent))) break;
    if (scope && !(await pageAccess(idOf(agent), chat))) break;
    const read = await readPage(item.page, await openGate('live:read_page'), now);
    if (read.lines.length) count++;
    else why = read.notes[0] ?? 'Uuli could not read that page.';
    done.push(item.id);
  }
  // Keep any unrelated cards that arrived during the fetch.
  await db.query(
    `update chat_messages set noted = (select jsonb_agg(n) from jsonb_array_elements(noted) n
    where not (n->>'id' = any($2::text[]))) where id=$1 and chat_id=$3`,
    [line, done, chat]
  );
  if (!count) return { ok: false, why: why || 'Page access changed.' };
  return {
    ok: true,
    text:
      batch.length === 1
        ? `Read ${new URL(card.page).hostname}. Ask again to use the saved page.`
        : `Read ${count} of ${batch.length} pages. Ask again to use the saved pages.`
  };
}
