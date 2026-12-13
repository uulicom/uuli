/**
 * Your people, as the page sees them: the people the owner named in Photos,
 * strongest first, with what the owner has told Uuli about each. The server's
 * `lib/server/people.ts` answers this shape from `/api/people`.
 */
export const RELATIONSHIPS = [
  // The owner, named in their own Photos: shown once, in the centre, never in the ring.
  'me',
  'partner',
  'child',
  'parent',
  'sibling',
  'family',
  'friend',
  'colleague',
  'pet',
  'other'
] as const;
export type Relationship = (typeof RELATIONSHIPS)[number];

export interface Person {
  id: string;
  name: string;
  photos: number;
  first: string | null;
  last: string | null;
  /** The people they appear with most, by shared photos. */
  together: { id: string; photos: number }[];
  relationship?: Relationship;
  note?: string;
  /** How the connected AI names them: a role, their name with names shared, else "contact 3". */
  label?: string;
}

export interface PeopleData {
  access: 'off' | 'ok' | 'no-library' | 'no-access';
  people: Person[];
  shareNames: boolean;
}

/**
 * Someone the People page and what the owner told Uuli disagree about: no role is named until the
 * owner picks one (`told`, the word they told Uuli; `page`, the page's).
 */
export interface UnsurePerson {
  id: string;
  name: string;
  told: string;
  page: string;
}

/** Where a person's face is drawn from. `null`: there is none, so an initial is drawn. */
export type FaceSource = (person: Person) => string | null;

/** This Mac's own crop of the face, made by the server from Photos. */
export const liveFace: FaceSource = (person) =>
  // `v` changes when the crop does, so a browser never keeps an older, smaller face.
  `/api/people/face?id=${encodeURIComponent(person.id)}&v=2`;

/** What the reveal needs to show the people: who they are and where their faces come from. */
export interface RevealPeople {
  people: Person[];
  face: FaceSource;
}
