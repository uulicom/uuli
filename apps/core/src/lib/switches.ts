// The deeper reads, each a yes the user gives on the access screen or in Settings. No server
// import, so the access screen, Settings and the server share one list.
import { DEEP_SWITCHES, type DeepChoice, type SourceKind, type Switch } from '@uuli/contract';
import { wordsFor, type Words } from './platform.ts';

/**
 * What the user's AI hears from the Messages switch, said the same in Settings and on the access
 * screen. The text is kept as it is and read for what the user asks. The fence marks other people's
 * words as theirs; it cannot stop an AI from following them, so the sentence promises the mark and
 * nothing more. A PC reads chat alerts only.
 */
export function messagesHeard(w: Words): string {
  const others = w.system === 'Windows' ? "other people's chat alerts" : "other people's words";
  return `Kept on this ${w.computer}, word for word; your AI reads them for what you ask, ${others} marked as theirs.`;
}

const messagesReads = (w: Words) => `${w.chats.reads}. ${messagesHeard(w)}`;

/** The Settings row for the Messages switch. */
export const messagesRowText = (w: Words) =>
  `${messagesReads(w)} Turning it on reads the last two days once, then keeps up.`;

/** What Mail reads, said the same in Settings and on the access screen. */
export const MAIL_READS =
  "Each mail in Apple Mail: who sent it, the subject and the text, never Junk or Trash. Attachments are named, not opened, unless you turn on Read attachments. Kept on this Mac, word for word; your AI reads them for what you ask, other people's words marked as theirs. Needs Full Disk Access.";

/** The Settings row for the Mail switch. */
export const mailRowText = `${MAIL_READS} Turning it on reads the last 90 days once, then keeps up.`;

/** What Read attachments reads, said in its own Settings row under Mail. */
export const MAIL_ATTACHMENTS_READS =
  'The text of PDFs and Office files attached to the mail Uuli reads, from mail that arrives once this is on. Never a picture. Kept on this Mac like your documents; your AI reads them for what you ask, marked as not your words. Needs Read my mail.';

function promptReads(key: 'aiPrompts' | 'aiTurns', w: Words): string {
  const apps = `Claude Code, ${w.system === 'macOS' ? 'the Claude app, ' : ''}Codex, Grok Build, Cursor and Antigravity CLI`;
  return key === 'aiPrompts'
    ? `The first message you type in ${apps}`
    : `Each message you type in ${apps} on this ${w.computer}. Uuli skips AI replies, files and long pastes. With full text on, your AI can read matching prompts.`;
}

/** A switch's label and words on the access screen, in this computer's words. */
export function switchText(key: keyof DeepChoice, w: Words): { label: string; reads: string } {
  if (w.system === 'Linux') {
    if (key === 'searches')
      return {
        label: SWITCHES.searches.label,
        reads:
          'Page titles, full addresses and searches from supported browsers. Turn off Sites you visit to skip browser history. Browser window titles also need Note window titles.'
      };
    if (key === 'mail') return { label: 'Mail', reads: 'Mail messages and attachments.' };
    if (key === 'calendar')
      return { label: SWITCHES.calendar.label, reads: 'Appointments and upcoming events.' };
    if (key === 'messages') return { label: w.chats.name, reads: w.chats.reads };
  }
  if (key === 'messages') return { label: w.chats.name, reads: messagesReads(w) };
  const s = SWITCHES[key];
  if (key === 'aiPrompts' || key === 'aiTurns')
    return { label: s.label, reads: promptReads(key, w) };
  return { label: s.label, reads: readsHere(s, w) };
}

export const SWITCHES: Record<keyof DeepChoice, Switch> = {
  documents: {
    id: 'documents',
    label: 'Inside documents',
    reads: 'The text of PDFs, Word, Markdown and notes in your places, understood on this Mac',
    contents: true
  },
  searches: {
    id: 'searches',
    label: 'Searches and pages',
    reads:
      'Every page title and search in your browser, grouped by meaning, and browser window titles in your Day and the panel',
    contents: true
  },
  aiPrompts: {
    id: 'aiPrompts',
    label: 'What you ask your AI',
    reads: promptReads('aiPrompts', wordsFor('Mac')),
    contents: true
  },
  aiTurns: {
    id: 'aiTurns',
    label: 'Everything you type to your AI',
    reads: promptReads('aiTurns', wordsFor('Mac')),
    contents: true
  },
  messages: {
    id: 'messages',
    label: 'Messages and chats',
    reads: messagesReads(wordsFor('Mac')),
    contents: true
  },
  mail: {
    id: 'mail',
    label: 'Mail',
    reads: MAIL_READS,
    contents: true
  },
  mailAttachments: {
    id: 'mailAttachments',
    label: 'Read attachments',
    reads: MAIL_ATTACHMENTS_READS,
    contents: true
  },
  calendar: {
    id: 'calendar',
    label: 'Your calendar',
    reads:
      "Every calendar added to your Mac's Calendar app: what kinds of things fill your week, and what is coming. Your AI sees event titles too, never notes, places or who is invited.",
    contents: true
  },
  fullDisk: {
    id: 'fullDisk',
    label: 'Full Disk Access',
    reads:
      'Lets Uuli read Messages, Mail, Calendar, Photos, Screen Time and Safari. You switch it on in System Settings.',
    contents: false
  }
};

/** A switch's words on this computer: the list is written for the Mac, so "Mac" becomes its word. */
export const readsHere = (s: Switch, w: Words): string => s.reads.replaceAll('Mac', w.computer);

type DeepSwitch = (typeof DEEP_SWITCHES)[number];

/** Before the user has chosen: document text and searches on, every other deep read off. */
const DEEP_DEFAULT: Record<DeepSwitch, boolean> = {
  documents: true,
  searches: true,
  aiPrompts: false,
  aiTurns: false,
  fullDisk: false,
  messages: false,
  calendar: false,
  mail: false,
  mailAttachments: false
};

/**
 * The deep choice after a change: `change`, else what was stored, else the default, so a screen
 * never turns off switches it does not show. "Every message" needs "first message": with the
 * first off, every message is off too, so a later yes to the first never brings it back. Read
 * attachments needs Mail the same way.
 */
export function nextDeep(
  stored: Partial<DeepChoice> | undefined,
  change: Partial<DeepChoice>
): DeepChoice {
  const next = { ...DEEP_DEFAULT };
  for (const key of DEEP_SWITCHES)
    next[key] = !!(change[key] ?? stored?.[key] ?? DEEP_DEFAULT[key]);
  if (!next.aiPrompts) next.aiTurns = false;
  if (!next.mail) next.mailAttachments = false;
  return next;
}

/** How much of what the user types to their AI Uuli reads: nothing, each first message, or all. */
export type AiReads = 'off' | 'first' | 'all';

/** The two switches each level sets. */
export const AI_READS: Record<AiReads, Pick<DeepChoice, 'aiPrompts' | 'aiTurns'>> = {
  off: { aiPrompts: false, aiTurns: false },
  first: { aiPrompts: true, aiTurns: false },
  all: { aiPrompts: true, aiTurns: true }
};

export function isAiReads(value: unknown): value is AiReads {
  return typeof value === 'string' && Object.hasOwn(AI_READS, value);
}

/** The level a deep choice reads at. */
export function aiReads(deep: Partial<DeepChoice> | undefined): AiReads {
  if (!deep?.aiPrompts) return 'off';
  return deep.aiTurns ? 'all' : 'first';
}

/** The three sensitive sources have separate permissions in setup and Settings. */
export const sourceTile = (source: { kind: SourceKind }) =>
  source.kind !== 'messages' && source.kind !== 'calendar' && source.kind !== 'mail';

/** Platform capability used by each deeper switch in setup and Settings. */
export function deepNeeds(key: keyof DeepChoice) {
  const needs = {
    searches: 'browser',
    aiPrompts: 'agents',
    messages: 'messages',
    calendar: 'calendar',
    mail: 'mail'
  } as const;
  return key in needs ? needs[key as keyof typeof needs] : undefined;
}
