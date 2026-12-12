// The one scam check with no AI. The watcher (Your list, Home and Defender), the passages a chat,
// the panel and the MCP server read, Make something's reply picker and the panel's draft all ask
// it, so what one calls a scam every other does too. It reads one format, never wording: a link
// whose host holds a known firm's name and is not that firm's own address
// (paypal-secure-login.example). With "Let my AI sort what Uuli flags" on, the user's AI also says
// when a line is a scam (the sorter's `scam` kind, `watch/sort.ts`). With it off, this check, and
// one more (`unknownWithLink`): a message with a link from someone not in the user's Contacts and
// not a person they told Uuli about is never an ask; its card says "Check this before you act".
// That reads only who sent it, by handle, and whether a link is there, never the words (decision 16
// of round 2, docs/decisions/2026-12-09_the-list-reads-no-words-without-your-ai.md).
// Decisions: docs/decisions/2026-12-07_held-never-missing.md, "Scams";
// docs/decisions/2026-12-09_the-list-reads-no-words-without-your-ai.md.
import type { Msg } from '@uuli/funnel';

/** Why a message looks like a scam, and how a card names it. */
export interface ScamVerdict {
  /** Why, in Uuli's words: "has a link made to look like a known firm's". */
  why: string;
  /** Its first words with links taken out. */
  names: string;
  /** Not called a scam: a link from someone the user does not know, to check first. */
  check?: true;
}

/** What the check reads of a message. */
export type ScamInput = Pick<Msg, 'text' | 'fromMe'> &
  Partial<Pick<Msg, 'sender' | 'conversationName'>>;

// A web address: with its scheme, with a common ending, with a path after any ending, or a
// hyphenated host such as verify-login.example, the shape most phishing hosts take.
export const LINK =
  /https?:\/\/[^\s]+|\b[a-z0-9-]+\.(com|net|org|info|top|xyz|click|link|live|shop|co|io|me|support|help)(\/\S*)?\b|\b[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,24}\/\S*|\b[a-z0-9]+(-[a-z0-9]+)+\.[a-z]{2,24}\b/i;
const LINKS = new RegExp(LINK.source, 'gi');
const BRANDS =
  /(paypal|apple|icloud|amazon|netflix|usps|fedex|ups|dhl|chase|wellsfargo|bankofamerica|coinbase|microsoft|google|irs|dmv|hmrc|royalmail)/i;
const BRAND_HOME = new RegExp(`(^|\\.)(${BRANDS.source.slice(1, -1)})\\.(com|co\\.uk|gov)$`, 'i');

/** The first words of a message with its links taken out, cut to about `max` characters. */
export function firstWords(text: string, max = 70): string {
  const t = text.replace(LINKS, 'a link').replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  const space = cut.lastIndexOf(' ');
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,;:.]+$/, '')}…`;
}

/**
 * Why a message looks like a scam, or null. The user's own lines never do. A known firm's name
 * inside someone else's web address is enough from anyone.
 */
export function scamCheck(msg: ScamInput): ScamVerdict | null {
  if (msg.fromMe) return null;
  const link = LINK.exec(msg.text)?.[0] ?? '';
  const host = link
    .replace(/^https?:\/\//, '')
    .split('/')[0]
    .toLowerCase();
  if (host && BRANDS.test(host) && !BRAND_HOME.test(host))
    return { why: "has a link made to look like a known firm's", names: firstWords(msg.text) };
  return null;
}

/** What a card says of a link from someone the user does not know. */
export const CHECK_FIRST = 'Check this before you act';

/** A scam card's title: it names the message by its first words, never by its link. */
export function scamTitle(v: Pick<ScamVerdict, 'names' | 'check'>): string {
  return `${v.check ? CHECK_FIRST : 'Looks like a scam'}: "${v.names}"`;
}

/**
 * With sorting off: a message from someone the user does not know (`known` false: not in their
 * Contacts, not a person they told Uuli about, each by handle) that carries a link. Reads only the
 * sender and whether a link is there, never the words.
 */
export function unknownWithLink(msg: ScamInput, known: boolean): ScamVerdict | null {
  if (msg.fromMe || known || !LINK.test(msg.text)) return null;
  return {
    why: 'is from someone not in your contacts and has a link',
    names: firstWords(msg.text),
    check: true
  };
}

/** What the panel says instead of drafting a reply to a message that looks like a scam. */
export function noReplyLine(v: ScamVerdict): string {
  return `This looks like a scam: it ${v.why}. Uuli did not draft a reply. Don't answer it or open its link. If it names your bank or a service you use, contact them on a number you already have.`;
}

/** Words folded for comparing a selection with a kept message: lower case, single spaces. */
const folded = (s: string): string => s.toLowerCase().replace(/\s+/g, ' ').trim();

/**
 * Whether text the user selected is a scam: a message Uuli already flagged (`flagged`, each
 * warning's words, the selection found whole in them or they in it), or one the link check flags.
 */
export function selectedScam(
  text: string,
  flagged: { detail: string | null; why?: string | null }[]
): ScamVerdict | null {
  const said = folded(text);
  if (said.length >= 12)
    for (const f of flagged) {
      const theirs = folded(f.detail ?? '');
      if (theirs.length >= 12 && (theirs.includes(said) || said.includes(theirs)))
        return {
          why: f.why ?? scamCheck({ fromMe: false, text: f.detail ?? '' })?.why ?? 'was flagged',
          names: firstWords(f.detail ?? '')
        };
    }
  return scamCheck({ fromMe: false, text });
}
