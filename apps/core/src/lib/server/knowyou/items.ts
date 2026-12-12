// The questions Uuli asks to get to know the user
// (docs/decisions/2026-11-25_getting-to-know-you.md). Scored inside Uuli only: the user never sees
// a trait score or a type.
//
// - Personality: the Mini-IPIP (Donnellan, Oswald, Baird and Lucas, 2006), International
//   Personality Item Pool, public domain (ipip.ori.org/newPermission.htm). Four of five traits; the
//   emotional-stability items are left out on purpose: they sit closest to health.
// - Values: Uuli's own items, one for each of Schwartz's ten basic values. Written for Uuli, not
//   taken from a published scale, and not validated: read them as preferences, never as a measure.
// - Working style: Uuli's own, each about something Uuli does differently.
//
// Answers are 1 ("Not me") to 5 ("That's me"). `key` -1 is reverse keyed.

export type Trait = 'outgoing' | 'warm' | 'organised' | 'curious';
export type ItemKind = 'trait' | 'value' | 'style';

export interface Item {
  id: string;
  kind: ItemKind;
  text: string;
  /** The trait, value or preference it informs. */
  about: string;
  key: 1 | -1;
}

const t = (id: string, about: Trait, text: string, key: 1 | -1): Item => ({
  id,
  kind: 'trait',
  about,
  text,
  key
});
const v = (id: string, about: string, text: string): Item => ({
  id,
  kind: 'value',
  about,
  text,
  key: 1
});
const s = (id: string, about: string, text: string): Item => ({
  id,
  kind: 'style',
  about,
  text,
  key: 1
});

/** Mini-IPIP, worded in the first person. */
export const TRAIT_ITEMS: Item[] = [
  t('e1', 'outgoing', 'I am the life of the party.', 1),
  t('e2', 'outgoing', "I don't talk a lot.", -1),
  t('e3', 'outgoing', 'I talk to a lot of different people at parties.', 1),
  // Mini-IPIP's "Keep in the background", said plainly: it read as unclear on its own.
  t('e4', 'outgoing', 'In a group, I tend to stay quiet and let others take the spotlight.', -1),
  t('a1', 'warm', "I sympathise with others' feelings.", 1),
  t('a2', 'warm', "I am not interested in other people's problems.", -1),
  t('a3', 'warm', "I feel others' emotions.", 1),
  t('a4', 'warm', 'I am not really interested in others.', -1),
  t('c1', 'organised', 'I get chores done right away.', 1),
  t('c2', 'organised', 'I often forget to put things back in their proper place.', -1),
  t('c3', 'organised', 'I like order.', 1),
  t('c4', 'organised', 'I make a mess of things.', -1),
  t('o1', 'curious', 'I have a vivid imagination.', 1),
  t('o2', 'curious', 'I am not interested in abstract ideas.', -1),
  t('o3', 'curious', 'I have difficulty understanding abstract ideas.', -1),
  t('o4', 'curious', 'I do not have a good imagination.', -1)
];

/** Uuli's own, one per Schwartz value. Not validated. */
export const VALUE_ITEMS: Item[] = [
  v(
    'v-self',
    'self-direction',
    'Thinking up my own ideas and doing things my own way matters to me.'
  ),
  v('v-stim', 'stimulation', 'I look for new experiences and adventures.'),
  v('v-hedo', 'hedonism', "Having a good time and enjoying life's pleasures matters to me."),
  v('v-achi', 'achievement', 'Being successful, and doing things well, matters to me.'),
  v('v-powr', 'power', 'Being in charge and having a say in how things go matters to me.'),
  v('v-secu', 'security', 'Feeling safe, with things stable around me, matters to me.'),
  v('v-conf', 'conformity', "Following the rules matters to me, even when no one's watching."),
  v('v-trad', 'tradition', 'Keeping the customs and ways I grew up with matters to me.'),
  v('v-bene', 'benevolence', 'Being there for the people close to me matters a lot to me.'),
  v('v-univ', 'universalism', 'Fairness for everyone, and caring for nature, matter to me.')
];

/** Uuli's own: each answer changes something Uuli does. */
export const STYLE_ITEMS: Item[] = [
  s('s-auto', 'autonomy', "I'd rather Uuli just handle small things than ask me first."),
  s('s-hold', 'hold', "When I'm deep in work, I'd rather messages wait until I surface."),
  s('s-short', 'short', 'I like short, to-the-point replies more than chatty ones.'),
  s('s-morn', 'morning', 'I do my best thinking early in the day.'),
  s('s-plan', 'plan', 'I like to plan my day ahead rather than take it as it comes.')
];

export const ITEMS: Item[] = [...TRAIT_ITEMS, ...VALUE_ITEMS, ...STYLE_ITEMS];
export const ITEM = new Map(ITEMS.map((i) => [i.id, i]));

/** The order to ask in, what changes Uuli most first: traits, top style questions, then values. */
export const ORDER: string[] = [
  'c3',
  's-auto',
  'e1',
  'a1',
  'o1',
  's-short',
  'c1',
  'e4',
  'a3',
  'o2',
  's-hold',
  's-morn',
  's-plan',
  'v-bene',
  'v-self',
  'v-achi',
  'v-secu',
  'v-hedo',
  'v-stim',
  'v-univ',
  'v-trad',
  'v-conf',
  'v-powr',
  'c2',
  'e3',
  'a2',
  'o4',
  'c4',
  'e2',
  'a4',
  'o3'
];
