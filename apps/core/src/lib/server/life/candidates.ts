// The parts of a person's life, found on their Mac with no AI and no names given in advance
// (docs/decisions/2026-12-04_uuli-finds-the-parts-of-your-life.md). Each signal is a
// fact the Mac records: who owns a repo where it is hosted, the folder it sits in, a Slack
// workspace, a browser profile and the account it is signed in to, which account a calendar is
// in, the labels on the person's own addresses, the family they described on the People page.
// Borrowed from NVIDIA's auto-ontology:
// - facts before guesses (derive.py): these signals are read, never inferred;
// - duplicate names merge (consolidate.py): "New-Altitude", "New Altitude" and newaltitude.ai;
// - a link is kept only when independent signals agree (semantic_fk.py): a candidate is
//   confirmed with two kinds of signal, and a weaker one is offered only as part of another.
// The AI then names them, choosing only among these (`suggest.ts`).
import { memory, type NodeRow } from '@uuli/memory';
import { peopleSettings, readPeople, type Person } from '../people.ts';
import { plainWord } from '../processors/plain-words.ts';
import { FREE_MAIL, NOT_A_NAME, isOwnName, nameKey, nameWords, sameKey } from './keys.ts';

/** What a signal is. Two different kinds make a candidate confirmed. */
export type SignalKind =
  | 'code' // a repo's owner where it is hosted, or the repo itself
  | 'folder' // a folder holding two or more repos
  | 'workspace' // a Slack workspace
  | 'profile' // a browser profile the person named
  | 'account' // an account a profile or calendar is signed in to
  | 'calendar' // a calendar by its own name
  | 'place' // one of their own addresses
  | 'people' // family they described on the People page
  | 'site' // a site they visit with the same name
  | 'chat' // a group chat with the same name
  | 'topic'; // a topic of theirs with the same name

export interface Signal {
  kind: SignalKind;
  label: string;
}

/** Something that belongs to a candidate: shown on its card, and how recall places a request. */
export interface Member {
  kind:
    | 'repo'
    | 'project'
    | 'thing'
    | 'topic'
    | 'chat'
    | 'person'
    | 'calendar'
    | 'profile'
    | 'workspace'
    | 'place';
  label: string;
  /** How much it weighs: commits, items, a topic's size, a chat's messages. */
  weight: number;
  /** A place's full address, a calendar's or profile's account. */
  detail?: string;
  /** The source (candidate) it came from, once a bucket joins several. */
  from?: string;
  /** The memory node it is, for a topic or a thing: the map can find it. */
  id?: string;
  /** The person put it here by hand. */
  by?: 'you';
}

export interface Candidate {
  /** Its key: the same name always comes to the same id, so the person's choices hold. */
  id: string;
  /** Its best name, as the Mac writes it. */
  name: string;
  signals: Signal[];
  members: Member[];
  /** Two kinds of signal agree. */
  confirmed: boolean;
  /** Home, from free mail, family, home calendars and the Home address. */
  home: boolean;
  /** Named for the person themselves: their own brand. */
  own: boolean;
  /** A project inside a bigger candidate (its repos all belong to that owner). */
  within?: string;
  weight: number;
}

/** The person's own place: from their own card, by its label. */
export interface PlaceFact {
  id: string;
  label: string;
  line: string;
  city: string;
  region: string;
  country: string;
  countryCode: string;
}

/** Folder and repo names that say nothing about whose they are. */
const GENERIC = new Set(
  `gitroot repositories repository repos repo src source code projects project github gitlab dev
   development documents desktop downloads users home sandbox scratch misc old archive clones forks
   tools tool parked tmp temp test tests lib libs apps app packages platform web site sites main
   master playground experiments learning`
    .split(/\s+/)
    .filter(Boolean)
);

/** Calendars every Mac has: they say nothing about a part of life. */
const SYSTEM_CALENDAR =
  /^(birthdays|.*holidays|found in .*|scheduled reminders|siri suggestions|default|calendar|reminders|subscribed calendars|other)$/i;

/** Calendar names that are home's. */
const HOME_CALENDAR = /^(home|family|personal|kids|household)$/i;

/** People page relationships that are family. */
const FAMILY = new Set(['partner', 'child', 'parent', 'sibling', 'family']);

interface Anchor {
  key: string;
  labels: Map<string, number>;
  signals: Signal[];
  members: Member[];
  weight: number;
  own: boolean;
  /** Repo owners whose repos this folder or project holds. */
  owners: Map<string, number>;
  /** Words that name it on a topic, a chat or a thing. */
  words: Set<string>;
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/** The words of a name that are specific enough to find it elsewhere. */
function nameWordsOf(label: string): string[] {
  return nameWords(label).filter((w) => w.length >= 4 && !GENERIC.has(w) && !NOT_A_NAME.has(w));
}

/** The folder a repo sits in, when it names something ("~/code/acme/site" is acme). */
function folderOf(key: string): string | null {
  const parts = key.replace(/^~\/?/, '').split('/').filter(Boolean);
  const above = parts.slice(0, -1).filter((p) => !GENERIC.has(p.toLowerCase()));
  return above[0] ?? null;
}

export interface Found {
  candidates: Candidate[];
  places: PlaceFact[];
  /** Work signals with no name of their own (a "Work" address or calendar): the AI places them. */
  unplaced: Member[];
}

/** Every candidate part of their life, strongest first, from what memory holds now. */
export async function findCandidates(): Promise<Found> {
  const mem = await memory();
  const items = await mem.nodes({ type: 'item' });
  const things = await mem.nodes({ type: 'entity' });
  const topics = await mem.nodes({ type: 'topic' });
  const identity = items.find((i) => i.kind === 'identity');
  const fullName = str(identity?.facts.fullName) || null;

  const anchors = new Map<string, Anchor>();
  const anchor = (key: string, label: string): Anchor | null => {
    if (!key) return null;
    const k = isOwnName(key, fullName) ? 'own' : key;
    let a = anchors.get(k);
    if (!a) {
      a = {
        key: k,
        labels: new Map(),
        signals: [],
        members: [],
        weight: 0,
        own: k === 'own',
        owners: new Map(),
        words: new Set()
      };
      anchors.set(k, a);
    }
    a.labels.set(label, (a.labels.get(label) ?? 0) + 1);
    for (const w of nameWordsOf(label)) a.words.add(w);
    return a;
  };
  const signal = (a: Anchor | null, kind: SignalKind, label: string) => {
    if (a && !a.signals.some((s) => s.kind === kind && s.label === label))
      a.signals.push({ kind, label });
  };
  const member = (a: Anchor | null, m: Member) => {
    if (!a) return;
    const same = a.members.find((x) => x.kind === m.kind && x.label === m.label);
    if (same) same.weight += m.weight;
    else a.members.push(m);
    a.weight += m.weight;
  };

  // Repos: who owns each where it is hosted, and the folder it sits in.
  const repos = items.filter((i) => i.source === 'git' && i.kind === 'repo' && i.key);
  const ownerRepos = new Map<string, NodeRow[]>();
  for (const r of repos) {
    const owner = str(r.facts.owner);
    if (owner) ownerRepos.set(owner, [...(ownerRepos.get(owner) ?? []), r]);
  }
  const folderRepos = new Map<string, NodeRow[]>();
  for (const r of repos) {
    const folder = folderOf(r.key!);
    if (folder) folderRepos.set(folder, [...(folderRepos.get(folder) ?? []), r]);
  }
  const commits = (r: NodeRow) => num(r.facts.commits90d);
  // An owner is theirs when they committed to one of its repos lately, or keep two or more of
  // its repos: one stranger's repo cloned once says nothing.
  for (const [owner, list] of ownerRepos) {
    if (list.length < 2 && !list.some((r) => commits(r) > 0)) continue;
    const a = anchor(nameKey(owner), owner);
    signal(a, 'code', owner);
    for (const r of list) member(a, { kind: 'repo', label: r.label, weight: commits(r) + 1 });
  }
  for (const [folder, list] of folderRepos) {
    const key = nameKey(folder);
    const owners = new Map<string, number>();
    for (const r of list) {
      const o = str(r.facts.owner);
      if (o) owners.set(nameKey(o), (owners.get(nameKey(o)) ?? 0) + 1);
    }
    if (list.length >= 2) {
      const a = anchor(key, folder);
      signal(a, 'folder', folder);
      for (const r of list) member(a, { kind: 'repo', label: r.label, weight: commits(r) + 1 });
      for (const [o, n] of owners) a?.owners.set(o, n);
    } else {
      // One repo in a folder of its own is a project: its folder's name is the project's.
      const r = list[0];
      const a = anchor(key, folder);
      signal(a, 'code', r.label === folder ? folder : `${folder}/${r.label}`);
      member(a, { kind: 'project', label: folder, weight: commits(r) + 1 });
      for (const [o, n] of owners) a?.owners.set(o, n);
    }
  }

  // Slack workspaces.
  for (const w of items.filter((i) => i.kind === 'workspace')) {
    const a = anchor(nameKey(w.label), w.label);
    signal(a, 'workspace', w.label);
    member(a, { kind: 'workspace', label: w.label, weight: 1 });
  }

  // Browser profiles: the name the person gave it, and the account it is signed in to.
  for (const p of items.filter((i) => i.kind === 'browser-profile')) {
    const name = str(p.facts.name);
    const account = str(p.facts.account);
    const domain = str(p.facts.domain).toLowerCase();
    const browser = str(p.facts.browser);
    const m: Member = {
      kind: 'profile',
      label: `${browser}: ${name || account}`,
      // Active minutes since 2026-12-08; a profile stored before then still says visits.
      weight: num(p.facts.minutes30d ?? p.facts.visits30d),
      ...(account ? { detail: account } : {})
    };
    if (name) {
      const a = anchor(nameKey(name), name);
      signal(a, 'profile', `${browser} profile "${name}"`);
      member(a, m);
    }
    if (account) {
      const a = anchor(FREE_MAIL.has(domain) ? 'home' : nameKey(account), account);
      signal(a, 'account', account);
      if (!name) member(a, m);
    }
  }

  // Calendars: by the account they are in, and by their own name.
  for (const c of items.filter((i) => i.source === 'calendar' && i.kind === 'calendar')) {
    if (SYSTEM_CALENDAR.test(c.label)) continue;
    const account = str(c.facts.account);
    const m: Member = {
      kind: 'calendar',
      label: c.label,
      weight: c.weight,
      ...(account ? { detail: account } : {})
    };
    if (HOME_CALENDAR.test(c.label)) {
      const a = anchor('home', 'Home');
      signal(a, 'calendar', `the "${c.label}" calendar`);
      member(a, m);
    } else if (/@/.test(account) || /@/.test(c.label)) {
      const email = /@/.test(account) ? account : c.label;
      const a = anchor(nameKey(email), email);
      signal(a, 'account', email);
      member(a, m);
    } else if (/^icloud$/i.test(account)) {
      const a = anchor('home', 'Home');
      signal(a, 'account', 'iCloud');
      member(a, m);
    } else {
      const a = anchor(nameKey(c.label), c.label);
      signal(a, 'calendar', `the "${c.label}" calendar`);
      member(a, m);
    }
  }

  // Their own addresses, by label: Home is home's; Work waits for the AI to place it; any other
  // label names its own part of life ("Studio", "PO Box" stays for the AI too).
  const places: PlaceFact[] = [];
  const unplaced: Member[] = [];
  for (const p of items.filter((i) => i.source === 'system' && i.kind === 'place')) {
    const place: PlaceFact = {
      id: `place:${places.length + 1}`,
      label: str(p.facts.label) || p.label,
      line: str(p.facts.line),
      city: str(p.facts.city),
      region: str(p.facts.region),
      country: str(p.facts.country),
      countryCode: str(p.facts.countryCode)
    };
    places.push(place);
    const m: Member = { kind: 'place', label: place.label, weight: 1, detail: place.line };
    if (/^home$/i.test(place.label)) {
      const a = anchor('home', 'Home');
      signal(a, 'place', 'Home, on their own card');
      member(a, m);
    } else {
      const key = nameKey(place.label);
      const a = key && anchors.get(key);
      if (a) {
        signal(a, 'place', `${place.label}, on their own card`);
        member(a, m);
      } else unplaced.push(m);
    }
  }

  // Family, as they described them on the People page.
  const people = await readPeople().catch(() => [] as Person[]);
  const about = (await peopleSettings().catch(() => ({ about: {} }))).about as Record<
    string,
    { relationship?: string }
  >;
  const family = people.filter((p) => FAMILY.has(about[p.id]?.relationship ?? ''));
  if (family.length) {
    const a = anchor('home', 'Home');
    signal(a, 'people', `${family.length} family on the People page`);
    for (const p of family)
      member(a, {
        kind: 'person',
        label: p.name,
        weight: p.photos,
        detail: about[p.id]?.relationship
      });
  }

  // Merge the same name said differently: equal keys, or one starting the other.
  const keys = [...anchors.keys()].sort((a, b) => b.length - a.length);
  for (const k of keys) {
    const a = anchors.get(k);
    if (!a || k === 'home' || k === 'own') continue;
    const into = [...anchors.values()].find(
      (b) =>
        b !== a &&
        b.key !== 'home' &&
        b.key !== 'own' &&
        b.key.length > a.key.length &&
        sameKey(a.key, b.key)
    );
    if (!into) continue;
    for (const [l, n] of a.labels) into.labels.set(l, (into.labels.get(l) ?? 0) + n);
    for (const s of a.signals) signal(into, s.kind, s.label);
    for (const m of a.members) member(into, m);
    for (const w of a.words) into.words.add(w);
    for (const [o, n] of a.owners) into.owners.set(o, (into.owners.get(o) ?? 0) + n);
    into.own ||= a.own;
    anchors.delete(k);
  }

  // Sites with the same name: a second, independent signal for a name already found.
  for (const d of items.filter((i) => i.source === 'browser' && i.kind === 'domain')) {
    const key = nameKey(d.label);
    const a = [...anchors.values()].find((x) => x.key !== 'home' && sameKey(key, x.key));
    if (a) signal(a, 'site', d.label);
  }

  // Projects: each folder's own name, and every repo's, find its things, topics and chats.
  const placed = (words: string[]): Anchor | null => {
    let best: Anchor | null = null;
    let bestN = 0;
    for (const a of anchors.values()) {
      const names = new Set([
        ...a.words,
        ...a.members
          .filter((m) => m.kind === 'repo' || m.kind === 'project')
          .flatMap((m) => nameWordsOf(m.label))
      ]);
      const n = words.filter((w) => names.has(w)).length;
      if (n > bestN) {
        best = a;
        bestN = n;
      }
    }
    return best;
  };
  for (const t of things) {
    // An everyday word is no thing to show.
    if (plainWord(t.label)) continue;
    const a = placed(nameWordsOf(t.label));
    if (a) member(a, { kind: 'thing', label: t.label, weight: num(t.facts.items) || 1, id: t.id });
  }
  for (const t of topics) {
    // A topic is named by its strongest few words, not every word it holds.
    const words = [...new Set([...t.tokens.slice(0, 5), ...nameWords(t.label)])].filter(
      (w) => w.length >= 4 && !GENERIC.has(w) && !NOT_A_NAME.has(w)
    );
    const a = placed(words);
    if (a) {
      member(a, { kind: 'topic', label: t.label, weight: num(t.facts.size) || t.weight, id: t.id });
      signal(a, 'topic', t.label);
    }
  }
  for (const c of items.filter((i) => i.source === 'messages' && i.kind === 'conversation')) {
    if (/^group chat\b/i.test(c.label)) continue;
    const a = placed(nameWordsOf(c.label));
    if (a) {
      member(a, { kind: 'chat', label: c.label, weight: c.weight });
      signal(a, 'chat', c.label);
    }
  }

  // A project whose repos all belong to one owner sits within that owner's candidate.
  const out: Candidate[] = [];
  for (const a of anchors.values()) {
    const kinds = new Set(a.signals.map((s) => s.kind));
    const [owner] = [...a.owners.entries()].sort((x, y) => y[1] - x[1]);
    const ownerKey = owner ? (isOwnName(owner[0], fullName) ? 'own' : owner[0]) : undefined;
    const parent = ownerKey && ownerKey !== a.key && anchors.has(ownerKey) ? ownerKey : undefined;
    const name =
      a.key === 'home'
        ? 'Home'
        : // The name said most, and of those the one written as a name ("Acme Labs", not "acme").
          [...a.labels.entries()].sort(
            (x, y) =>
              y[1] - x[1] ||
              Number(/[A-Z]/.test(y[0])) - Number(/[A-Z]/.test(x[0])) ||
              Number(/\s/.test(y[0])) - Number(/\s/.test(x[0])) ||
              x[0].length - y[0].length
          )[0][0];
    out.push({
      id: a.key,
      name: a.own && fullName ? fullName : name,
      signals: a.signals,
      members: a.members.sort((x, y) => y.weight - x.weight),
      confirmed: kinds.size >= 2,
      home: a.key === 'home',
      own: a.own,
      ...(parent ? { within: parent } : {}),
      weight: a.weight
    });
  }
  out.sort(
    (x, y) =>
      Number(y.home) - Number(x.home) ||
      Number(y.confirmed) - Number(x.confirmed) ||
      y.weight - x.weight
  );
  return { candidates: out, places, unplaced };
}
