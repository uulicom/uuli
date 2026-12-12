import type { Person, Relationship } from './types.ts';

export const RELATION_LABEL: Record<Relationship, string> = {
  me: 'This is me',
  partner: 'Partner',
  child: 'Child',
  parent: 'Parent',
  sibling: 'Sibling',
  family: 'Family',
  friend: 'Friend',
  colleague: 'Colleague',
  pet: 'Pet',
  other: 'Other'
};

/**
 * The four circles a relationship puts someone in. Each has one band, and one
 * distance from the owner: home nearest, then family, friends, and the wider world.
 */
export type Circle = 'home' | 'family' | 'friends' | 'wider';

export function circleOf(relationship: Relationship | undefined): Circle | undefined {
  if (!relationship || relationship === 'me') return undefined;
  if (relationship === 'partner' || relationship === 'child' || relationship === 'pet')
    return 'home';
  if (relationship === 'friend') return 'friends';
  if (relationship === 'colleague' || relationship === 'other') return 'wider';
  return 'family';
}

/** The band (0 to 3) a circle is drawn in. */
export const CIRCLE_BAND: Record<Circle, number> = { home: 2, family: 1, friends: 0, wider: 3 };

const NUMBERS = [
  'No',
  'One',
  'Two',
  'Three',
  'Four',
  'Five',
  'Six',
  'Seven',
  'Eight',
  'Nine',
  'Ten',
  'Eleven',
  'Twelve',
  'Thirteen',
  'Fourteen',
  'Fifteen',
  'Sixteen',
  'Seventeen',
  'Eighteen',
  'Nineteen',
  'Twenty'
];

/** Where People's people come from, under every state of the page, so none says Photos alone. */
export const PEOPLE_FROM =
  'Uuli lists the people you name in Apple Photos. With their switches on, people you message in Messages or WhatsApp, named from your Contacts, come up under Same person? when two share a name.';

/** "Nine people fill your photos." The count is a word while a word is natural. */
export function peopleLine(count: number): string {
  const n = NUMBERS[count] ?? count.toLocaleString('en-US');
  return count === 1 ? 'One person fills your photos.' : `${n} people fill your photos.`;
}

export function photosLabel(count: number): string {
  return count === 1 ? '1 photo' : `${count.toLocaleString('en-US')} photos`;
}

/** "since 2016", or "in 2024" when every photo is from one year. */
export function yearsLabel(person: Person): string {
  const first = person.first?.slice(0, 4);
  const last = person.last?.slice(0, 4);
  if (!first) return '';
  return last && last !== first ? `since ${first}` : `in ${first}`;
}

export function firstName(name: string): string {
  return name.trim().split(/\s+/)[0] ?? name;
}

export function initial(name: string): string {
  return (name.trim()[0] ?? '?').toUpperCase();
}
