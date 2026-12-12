// One kept passage as the gate's part: what it is, its title and date, and its words. The gate
// decides how it leaves (`PassagePart` in gate/types.ts): fenced, whoever wrote it, with a label
// saying who (`writerOf`), names as written.
// docs/decisions/2026-12-09_everything-found-is-fenced-and-names-match-as-written.md
import { clock, dayOf, shortDayWords, weekdayOf, WEEKDAYS } from '@uuli/contract';
import type { PassageRow } from '@uuli/memory';
import type { PassagePart } from '../gate/types.ts';
import { scamCheck } from '../scams.ts';

const KIND_WORD: Record<string, string> = {
  doc: 'Document',
  page: 'Page',
  search: 'Search',
  commit: 'Commit',
  prompt: 'AI prompt',
  message: 'Message',
  alert: 'Chat alert',
  event: 'Calendar',
  thought: 'Saved thought'
};

type Row = Pick<PassageRow, 'kind' | 'title' | 'text' | 'at' | 'from_me' | 'who'> &
  Partial<Pick<PassageRow, 'source' | 'url'>> & {
    /**
     * A note said in its head: why it is not the user's to act on (`recall/not-theirs.ts`), or
     * where the list item it is evidence for stands now (`passages/item-aside.ts`).
     */
    aside?: string;
  };

/**
 * Whether the store says the user wrote or sent a passage: its `from_me` field, or a thought they
 * saved. Never read from the words: a message they forwarded is theirs by this, and is fenced and
 * labelled as sent by them like any other.
 */
export const byUser = (p: Pick<PassageRow, 'from_me' | 'kind'>): boolean =>
  p.from_me === true || p.kind === 'thought';

/**
 * Who wrote a passage, as its head says it: "the user sent" a message from their account, "the
 * user wrote" anything else of theirs, "<who> wrote" someone's message (`name` says the person as
 * the exit names them), and "writer not known" for a file, page or event.
 */
export function writerOf(
  p: Pick<PassagePart, 'mine' | 'message' | 'who'>,
  name: (who: string) => string = (who) => who
): string {
  if (p.mine) return p.message ? 'the user sent' : 'the user wrote';
  if (p.message) return `${p.who ? name(p.who) : 'someone'} wrote`;
  return 'writer not known';
}

/** Words cut to `max` characters, with an ellipsis when cut. */
export function cutWords(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

/**
 * A passage as the gate's part, its words cut to `max` characters. A page's head ends with its
 * address, so the answer can give the link. Text read from a page's own site (`source` 'web')
 * keeps its lines and is held when aimed at an AI, as a message is.
 */
export function passagePart(p: Row, max: number): PassagePart {
  const message = p.kind === 'message' || p.kind === 'alert';
  // A message says its time too, so a line the user told Uuli later that day reads as newer
  // (docs/decisions/2026-12-08_what-is-settled-in-one-chat-counts-in-every-chat.md).
  // Its weekday first, worked out here, so the AI never counts one ("Fri Dec 4, 2026").
  const day = p.at ? dayOf(new Date(p.at)) : null;
  const when = day
    ? `${WEEKDAYS[weekdayOf(day)].slice(0, 3)} ${shortDayWords(day)}${message ? `, ${clock(new Date(p.at!))}` : ''}`
    : null;
  const web = p.source === 'web';
  // The same scam check Defender lists by, said in Uuli's words, so a chat calls the same scams.
  const scam =
    message && !byUser(p)
      ? scamCheck({ fromMe: false, text: p.text, sender: p.who ?? undefined })
      : null;
  // Only that, never why: the reason may name a web address, which stays inside their words.
  const flag = scam ? "Uuli's scam check: looks like a scam" : null;
  return {
    passage: web ? cutLines(p.text, max) : cutWords(p.text, max),
    head: [KIND_WORD[p.kind] ?? p.kind, p.title, when, p.url, flag, p.aside]
      .filter(Boolean)
      .join(' · '),
    mine: byUser(p),
    ...(message ? { message: true, who: p.who } : {}),
    ...(web ? { web: true as const } : {})
  };
}

/** Text with its lines, cut to `max` characters at a line where it can be. */
function cutLines(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  const line = cut.lastIndexOf('\n');
  return `${(line > max * 0.6 ? cut.slice(0, line) : cut).trimEnd()}…`;
}
