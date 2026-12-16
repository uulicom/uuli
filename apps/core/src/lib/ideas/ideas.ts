// The page's calls for Uuli's ideas, and the words a card says. Plain TypeScript, so a node test
// drives them. docs/decisions/2026-12-10_uuli-suggests-what-it-could-do-next.md
import { get, send } from '#lib/api.ts';
import {
  IDEA_CONTEXT,
  MAKE_IDEA_CONTEXT,
  type IdeaKind,
  type IdeasView,
  type IdeaSwitch,
  type IdeaView
} from './types.ts';

export const loadIdeas = (): Promise<IdeasView> => get<IdeasView>('/api/ideas');

/** A new look now; the answer is the view as it stands, `looking` while the look runs. */
export const lookAgain = (): Promise<IdeasView> =>
  send<IdeasView>('/api/ideas', 'POST', { again: true });

/** The user's answer to one idea. */
export const answerIdea = (id: string, answer: 'not-for-me' | 'sorted' | 'started' | 'later') =>
  send<{ ok: boolean }>('/api/ideas', 'POST', { id, answer });

/** Takes an answer back: the idea shows again. */
export const unanswerIdea = (id: string) =>
  send<{ ok: boolean }>('/api/ideas', 'POST', { id, undo: true });

/** Each switch an idea may need, by the route Settings turns it on with. */
const SWITCH_ROUTE: Record<IdeaSwitch, string> = {
  liveReads: '/api/live-reads',
  liveWrites: '/api/live-writes'
};

/** Turns on the switches an idea needs, reads before writes. */
export async function turnOn(needs: readonly IdeaSwitch[]): Promise<void> {
  for (const k of ['liveReads', 'liveWrites'] as const)
    if (needs.includes(k)) await send(SWITCH_ROUTE[k], 'POST', { on: true });
}

/** Undo of `turnOn`: writes before reads. */
export async function turnOff(needs: readonly IdeaSwitch[]): Promise<void> {
  for (const k of ['liveWrites', 'liveReads'] as const)
    if (needs.includes(k)) await send(SWITCH_ROUTE[k], 'POST', { on: false });
}

export type MakeIdea = { id: string; ask: string; context: string };
let pending: MakeIdea | undefined;

/** Hand the selected idea to Make once, without writing it into history or a personal draft. */
export async function openMakeIdea(
  id: string,
  ask: string,
  navigate: (url: string) => Promise<void>
) {
  const selected = { id, ask, context: `${MAKE_IDEA_CONTEXT}${id}` };
  pending = selected;
  try {
    await navigate(IDEA_PLACE.make);
  } finally {
    if (pending === selected) pending = undefined;
  }
}

export function takeMakeIdea() {
  const selected = pending;
  pending = undefined;
  return selected;
}

/** Where an idea that is not a chat opens. */
export const IDEA_PLACE: Record<Exclude<IdeaKind, 'chat'>, string> = {
  make: '/make',
  organize: '/organize',
  people: '/people',
  buckets: '/buckets',
  defender: '/defender'
};

/** A chat started from an idea carries it as its context, so its first line counts as not typed. */
export const ideaContext = (id: string): string => `${IDEA_CONTEXT}${id}`;

/** The start button's words: an idea that needs a switch says it turns it on. */
export function startWords(i: Pick<IdeaView, 'button' | 'needs'>): string {
  if (!i.needs.length) return i.button;
  return `Turn it on and ${i.button.charAt(0).toLowerCase()}${i.button.slice(1)}`;
}

/** The line under a card that needs a switch. */
export function needsLine(i: Pick<IdeaView, 'needsSaid'>): string {
  const names = i.needsSaid.map((n) => `"${n}"`);
  const said = names.length === 2 ? `${names[0]} and ${names[1]}` : names.join(', ');
  return `Needs ${said}. Starting turns ${names.length === 1 ? 'it' : 'them'} on, and you can turn ${names.length === 1 ? 'it' : 'them'} off in Settings.`;
}

/** What the card says beside its start: the time it saves, or that it is a guess. */
export function besideStart(i: Pick<IdeaView, 'minutes' | 'guess'>): string {
  if (i.guess) return "Uuli's guess";
  if (!i.minutes) return '';
  if (i.minutes < 60) return `About ${i.minutes} minutes saved`;
  const h = Math.round(i.minutes / 30) / 2;
  return `About ${h} ${h === 1 ? 'hour' : 'hours'} saved`;
}

/** The counter on the card: "Uuli's idea · 1 of 5". */
export const counterLine = (at: number, of: number): string =>
  of > 1 ? `Uuli's idea · ${at + 1} of ${of}` : "Uuli's idea";

export const IDEAS_DONE = {
  title: "That's all of today's ideas.",
  line: 'New ones come tomorrow. Or ask Uuli for anything above.',
  again: 'See them again'
};

export const IDEAS_LOOKING = 'Uuli is thinking about what it could take off your plate.';
