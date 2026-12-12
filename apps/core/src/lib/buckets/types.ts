// Your buckets on screen: the shapes `/api/buckets` answers with, and the words and
// marks the screen and the reveal's card share, so the two read as one family.
import type { IconName } from '#lib/ui/Icon.svelte';

export type Member = {
  kind: string;
  label: string;
  weight: number;
  detail?: string;
  /** The source it came from, by id. */
  from?: string;
  /** What it is in memory, when it is something memory holds. */
  id?: string;
  /** The person put it in this bucket by hand. */
  by?: 'you';
};
/** What can be put in a bucket, grouped, as `/api/buckets/options` answers. */
export type Options = Record<
  'people' | 'chats' | 'projects' | 'topics' | 'things' | 'calendars',
  Member[]
>;
export const NO_OPTIONS: Options = {
  people: [],
  chats: [],
  projects: [],
  topics: [],
  things: [],
  calendars: []
};
/** The same thing in two places: its kind and its name, whatever the capitals. */
export const same = (a: Pick<Member, 'kind' | 'label'>, b: Pick<Member, 'kind' | 'label'>) =>
  a.kind === b.kind && a.label.toLowerCase() === b.label.toLowerCase();
/** Something Uuli found that a bucket is made from. `moved`: the person moved it here or split it out. */
export type Source = {
  id: string;
  name: string;
  signals: { kind: string; label: string }[];
  moved?: 'with' | 'alone';
};
export type Field = 'calendar' | 'account' | 'address' | 'money';

export interface Bucket {
  id: string;
  name: string;
  kind: string;
  about: string;
  status: 'suggested' | 'kept' | 'dropped';
  signals: { kind: string; label: string }[];
  members: Member[];
  uses: {
    calendar?: string;
    account?: string;
    address?: { label: string; line: string };
    money?: string;
  };
  set: Field[];
  /** The bucket it sits inside, by id. */
  parent?: string;
  sources: Source[];
  /** Earlier names: what the AI called it, and names before a rename. */
  aka: string[];
  /** Uses taken from the parent because it has none of its own. */
  inherited: Field[];
  /** The person made this bucket; Uuli did not find it. */
  custom: boolean;
}

/** A bucket as an older answer gave it, with the newer parts filled in empty. */
export const tidy = (
  b: Omit<Bucket, 'sources' | 'aka' | 'inherited' | 'custom'> & Partial<Bucket>
): Bucket => ({
  ...b,
  sources: b.sources ?? [],
  aka: b.aka ?? [],
  inherited: b.inherited ?? [],
  custom: b.custom ?? false
});

export interface Where {
  city: string;
  zone: string;
  countryName: string | null;
  money: string | null;
  away: boolean;
}

export interface BucketsAnswer {
  buckets: Bucket[];
  where: Where | null;
  by: 'ai' | 'uuli' | null;
  naming: boolean;
}

/**
 * Each kind of bucket has its own mark and tint. The tint is a token's name (one of the brand's
 * bands or a status colour), always turned far down, as an avatar's is.
 */
export const KINDS: Record<string, { label: string; icon: IconName; tint: string }> = {
  home: { label: 'Home', icon: 'home', tint: 'band-2' },
  work: { label: 'Work', icon: 'briefcase', tint: 'status-busy' },
  business: { label: 'Your business', icon: 'store', tint: 'band-1' },
  'side-project': { label: 'Your own thing', icon: 'sparkle', tint: 'band-3' },
  community: { label: 'Community', icon: 'people', tint: 'band-4' },
  school: { label: 'School', icon: 'book', tint: 'status-success' },
  other: { label: 'Something else', icon: 'layers', tint: 'content-muted' }
};
export const kindOf = (kind: string) => KINDS[kind] ?? KINDS.other;

/** A first guess at a new bucket's kind from its name, until the person picks one. */
export const kindFor = (name: string) =>
  /\b(family|home|house|kids)\b/i.test(name)
    ? 'home'
    : /\b(friends?|club|team|group|church|choir|league|neighbou?rs?)\b/i.test(name)
      ? 'community'
      : /\b(school|class|course|college|university|studies)\b/i.test(name)
        ? 'school'
        : 'other';

/** A topic still called by its keywords ("google, cloudflare, apis") is not shown by name. */
export const keywordsOnly = (label: string) => /,\s/.test(label);

export interface Holds {
  people: Member[];
  /** A few plain lines: what is made here, where it is talked about, what it is about, where it lives. */
  lines: {
    key: string;
    icon: IconName;
    label: string;
    items: { text: string; member: Member }[];
  }[];
  /** How many things it holds in all. */
  count: number;
}

const lives = (m: Member) =>
  m.kind === 'workspace'
    ? `${m.label} on Slack`
    : m.kind === 'calendar'
      ? /calendar$/i.test(m.label)
        ? m.label
        : `${m.label} calendar`
      : `${m.label} browser profile`;

/**
 * What a bucket holds, as a few lines a person can scan: people first, noise left out. Each
 * thing keeps its member, so it can be taken out. The card shows the first few of a line.
 */
export function holds(b: Pick<Bucket, 'members'>): Holds {
  const named = b.members.filter((m) => !keywordsOnly(m.label));
  const of = (...kinds: string[]) =>
    named
      .filter((m) => kinds.includes(m.kind))
      // One name once in a line, whatever kinds carry it (a repo and a project of one name).
      .filter(
        (m, i, all) => all.findIndex((x) => x.label.toLowerCase() === m.label.toLowerCase()) === i
      );
  const line = (
    key: string,
    icon: IconName,
    label: string,
    all: Member[],
    text = (m: Member) => m.label
  ) => ({ key, icon, label, items: all.map((member) => ({ text: text(member), member })) });
  const people = of('person');
  const lines = [
    line('makes', 'box', 'Projects and code', of('project', 'repo', 'thing')),
    line('chats', 'message', 'Chats', of('chat')),
    line('topics', 'bookmark', 'Topics', of('topic')),
    line('lives', 'app', 'Where it lives', of('workspace', 'profile', 'calendar'), lives)
  ].filter((l) => l.items.length);
  return {
    people,
    lines,
    count: people.length + lines.reduce((n, l) => n + l.items.length, 0)
  };
}

/** How Uuli knows: each kind of receipt in plain words, with its mark. */
export const SIGNALS: Record<string, { icon: IconName; words: string }> = {
  code: { icon: 'box', words: 'Who owns your code' },
  folder: { icon: 'organize', words: 'A folder of your code' },
  workspace: { icon: 'chat', words: 'A Slack workspace' },
  profile: { icon: 'globe', words: 'A browser profile you named' },
  account: { icon: 'mail', words: 'An account you are signed in to' },
  calendar: { icon: 'calendar', words: 'A calendar' },
  place: { icon: 'pin', words: 'Your own address' },
  people: { icon: 'people', words: 'Your family' },
  site: { icon: 'globe', words: 'A site you visit' },
  chat: { icon: 'message', words: 'A group chat' }
};
