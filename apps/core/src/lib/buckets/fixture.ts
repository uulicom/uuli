// A made-up person's buckets, for designing and checking the screen without anyone's real life
// (`/buckets?fixture=1`, development only). Every person, company, address and account here is
// invented. It answers as `/api/buckets` does, and takes the same actions in memory, so every
// control on the screen can be tried: making a bucket, putting things in it, taking them out.
import {
  KINDS,
  same,
  type Bucket,
  type BucketsAnswer,
  type Field,
  type Member,
  type Options,
  type Source,
  type Where
} from './types.ts';

type Own = Partial<Record<Field, string>>;
interface Shell {
  id: string;
  name: string;
  kind: string;
  about: string;
  status: Bucket['status'];
  parent?: string;
  aka: string[];
  /** What the Mac shows it uses. */
  found: Own & { addressLabel?: string };
  /** What the person set. */
  set: Own;
  /** The person made it. */
  custom?: boolean;
  /** What the person put in it by hand. */
  added?: Member[];
  /** What the person took out of it. */
  removed?: Member[];
}
interface Piece extends Source {
  /** The bucket Uuli put it in. */
  home: string;
  /** The bucket it is in now. */
  at: string;
  members: Member[];
}

const m = (kind: string, label: string, weight: number, detail?: string | null): Member => ({
  kind,
  label,
  weight,
  ...(detail ? { detail } : {})
});
const s = (kind: string, label: string) => ({ kind, label });

const WHERE: Where = {
  city: 'Chicago',
  zone: 'America/Chicago',
  countryName: 'United States',
  money: 'USD',
  away: false
};

const SHELLS: Shell[] = [
  {
    id: 'home',
    name: 'Home',
    kind: 'home',
    about: 'Your family and the house: school runs, the garden, weekends at the lake.',
    status: 'kept',
    aka: [],
    found: {
      calendar: 'Family',
      account: 'wren@halloran.example',
      address: '12 Heron Row, Eastmere, IL 60000',
      addressLabel: 'Home',
      money: 'USD'
    },
    set: {}
  },
  {
    id: 'saltmarsh',
    name: 'Saltmarsh Labs',
    kind: 'business',
    about: 'Your company. It builds tide and weather tools for small harbours.',
    status: 'kept',
    aka: ['Saltmarsh'],
    found: {
      calendar: 'Saltmarsh',
      account: 'wren@saltmarsh.example',
      address: '40 Quay Street, Suite 3, Eastmere, IL 60000',
      addressLabel: 'Work'
    },
    set: { money: 'USD' }
  },
  {
    id: 'tidewatch',
    name: 'Tidewatch',
    kind: 'side-project',
    about: 'The tide app Saltmarsh ships, and the alerts service behind it.',
    status: 'kept',
    parent: 'saltmarsh',
    aka: [],
    found: {},
    set: {}
  },
  {
    id: 'wren-writes',
    name: 'Wren Writes',
    kind: 'side-project',
    about: 'Your own name: the newsletter, the talks and the short videos.',
    status: 'suggested',
    aka: [],
    found: { account: 'hello@wrenwrites.example' },
    set: {}
  },
  {
    id: 'lantern',
    name: 'Lantern Makers',
    kind: 'community',
    about: 'The makers group you help run: a Slack, a monthly meetup and the spring fair.',
    status: 'suggested',
    aka: [],
    found: { calendar: 'Lantern meetups' },
    set: {}
  },
  {
    id: 'dotfiles',
    name: 'Dotfiles',
    kind: 'other',
    about: 'Your shell and editor settings.',
    status: 'dropped',
    aka: [],
    found: {},
    set: {}
  }
];

const PIECES: Piece[] = [
  {
    id: 'home',
    name: 'Home',
    home: 'home',
    at: 'home',
    signals: [
      s('place', 'Home, on their own card'),
      s('people', 'Mara, Otis and Juniper'),
      s('calendar', 'the "Family" calendar')
    ],
    members: [
      m('person', 'Mara', 9, 'wife'),
      m('person', 'Otis', 8, 'son'),
      m('person', 'Juniper', 8, 'daughter'),
      m('person', 'Teodor', 3, 'father'),
      m('chat', 'Hallorans', 240),
      m('topic', 'The lake cabin', 40),
      m('topic', 'invoices, taxes, receipts', 22),
      m('calendar', 'Family', 1),
      m('place', 'Home', 1, '12 Heron Row, Eastmere, IL 60000')
    ]
  },
  {
    id: 'saltmarsh',
    name: 'Saltmarsh',
    home: 'saltmarsh',
    at: 'saltmarsh',
    signals: [
      s('code', 'saltmarsh-labs/saltmarsh-web'),
      s('workspace', 'Saltmarsh Labs'),
      s('account', 'wren@saltmarsh.example'),
      s('place', 'Work, on their own card')
    ],
    members: [
      m('person', 'Ines Okafor', 6, 'co-founder'),
      m('person', 'Callum Reyes', 4, 'designer'),
      m('repo', 'saltmarsh-web', 310),
      m('repo', 'harbour-api', 190),
      m('project', 'Investor update', 12),
      m('chat', '#harbour-pilots', 420),
      m('topic', 'Harbour pilots', 60),
      m('workspace', 'Saltmarsh Labs', 1),
      m('profile', 'Saltmarsh', 1, 'wren@saltmarsh.example')
    ]
  },
  {
    id: 'tidewatch',
    name: 'Tidewatch',
    home: 'tidewatch',
    at: 'tidewatch',
    signals: [s('code', 'saltmarsh-labs/tidewatch'), s('site', 'tidewatch.example')],
    members: [
      m('repo', 'tidewatch', 880),
      m('repo', 'tidewatch-ios', 240),
      m('topic', 'Tide tables', 75),
      m('chat', '#tidewatch', 300)
    ]
  },
  {
    id: 'gullsight',
    name: 'Gullsight',
    home: 'gullsight',
    at: 'tidewatch',
    moved: 'with',
    signals: [s('code', 'wren-halloran/gullsight'), s('topic', 'Gullsight')],
    members: [m('repo', 'gullsight', 130), m('topic', 'Storm alerts', 30)]
  },
  {
    id: 'wren-writes',
    name: 'Wren Writes',
    home: 'wren-writes',
    at: 'wren-writes',
    signals: [
      s('site', 'wrenwrites.example'),
      s('profile', 'Wren Writes'),
      s('account', 'hello@wrenwrites.example')
    ],
    members: [
      m('project', 'The Sunday letter', 52),
      m('project', 'Harbour talks', 9),
      m('thing', 'Short videos', 31),
      m('topic', 'Writing in public', 44),
      m('profile', 'Wren Writes', 1, 'hello@wrenwrites.example')
    ]
  },
  {
    id: 'kilnyard',
    name: 'Kilnyard',
    home: 'wren-writes',
    at: 'wren-writes',
    signals: [s('code', 'wren-halloran/kilnyard'), s('folder', 'kilnyard')],
    members: [m('repo', 'kilnyard', 95), m('topic', 'Pottery glazes', 18)]
  },
  {
    id: 'lantern',
    name: 'Lantern Makers',
    home: 'lantern',
    at: 'lantern',
    signals: [
      s('workspace', 'Lantern Makers'),
      s('calendar', 'the "Lantern meetups" calendar'),
      s('chat', 'Lantern organisers')
    ],
    members: [
      m('person', 'Bao Tran', 3, 'co-organiser'),
      m('person', 'Sunniva', 2),
      m('chat', 'Lantern organisers', 180),
      m('chat', '#spring-fair', 96),
      m('topic', 'The spring fair', 35),
      m('workspace', 'Lantern Makers', 1),
      m('calendar', 'Lantern meetups', 1)
    ]
  },
  {
    id: 'dotfiles',
    name: 'Dotfiles',
    home: 'dotfiles',
    at: 'dotfiles',
    signals: [s('code', 'wren-halloran/dotfiles'), s('folder', 'dotfiles')],
    members: [m('repo', 'dotfiles', 40)]
  }
];

const FIELDS: Field[] = ['calendar', 'account', 'address', 'money'];

/** What else Uuli knows that could go in a bucket: more invented people, chats and the rest. */
const KNOWN: Options = {
  people: [
    m('person', 'Dalia Brandt', 7, 'friend'),
    m('person', 'Kofi Mensah', 6, 'friend'),
    m('person', 'Petra Lindqvist', 5, 'friend'),
    m('person', 'Anselm Vogt', 3, 'neighbour'),
    m('person', 'Rosalind Achebe', 2)
  ],
  chats: [m('chat', 'Friday supper club', 150), m('chat', 'Lake weekend', 60)],
  projects: [m('project', 'Cabin roof repair', 8)],
  topics: [m('topic', 'Board game nights', 26), m('topic', 'Sourdough', 14)],
  things: [m('thing', 'Kayak rack', 5)],
  calendars: [m('calendar', 'Friends', 1), m('calendar', 'Birthdays', 1)]
};
const GROUP: Record<string, keyof Options> = {
  person: 'people',
  chat: 'chats',
  project: 'projects',
  repo: 'projects',
  topic: 'topics',
  thing: 'things',
  calendar: 'calendars'
};

/** One made-up life, held in memory: what `/api/buckets` would answer, and its actions. */
export function fixtureBuckets(variant: string | null) {
  let shells: Shell[] = structuredClone(variant === 'empty' || variant === 'naming' ? [] : SHELLS);
  let pieces: Piece[] = structuredClone(shells.length ? PIECES : []);
  if (variant === 'new') for (const b of shells) b.status = 'suggested';

  const shell = (id: string) => shells.find((b) => b.id === id);
  const own = (b: Shell, f: Field) => b.set[f] ?? b.found[f];

  function view(): Bucket[] {
    // A thing put somewhere by hand leaves the buckets Uuli had put it in.
    const byHand = shells.flatMap((b) => (b.added ?? []).map((x) => ({ at: b.id, x })));
    const gone = (b: Shell, x: Member) =>
      (b.removed ?? []).some((r) => same(r, x)) ||
      byHand.some((h) => h.at !== b.id && same(h.x, x));
    return shells
      .filter((b) => b.custom || pieces.some((p) => p.at === b.id))
      .map((b) => {
        const mine = pieces.filter((p) => p.at === b.id);
        const up = b.parent ? shell(b.parent) : undefined;
        const inherited = FIELDS.filter((f) => !own(b, f) && up && own(up, f));
        const from = (f: Field) => (inherited.includes(f) ? up! : b);
        const use = (f: Exclude<Field, 'address'>) => own(from(f), f);
        const line = own(from('address'), 'address');
        const whose = from('address');
        return {
          id: b.id,
          name: b.name,
          kind: b.kind,
          about: b.about,
          status: b.status,
          ...(up ? { parent: up.id } : {}),
          aka: b.aka,
          signals: mine.flatMap((p) => p.signals),
          members: [
            ...(b.added ?? []).map((x) => ({ ...x, by: 'you' as const })),
            ...mine.flatMap((p) =>
              p.members
                .filter((x) => !gone(b, x) && !(b.added ?? []).some((a) => same(a, x)))
                .map((x) => ({ ...x, from: p.id }))
            )
          ],
          sources: mine.map(({ id, name, signals, moved }) => ({
            id,
            name,
            signals,
            ...(moved ? { moved } : {})
          })),
          uses: {
            calendar: use('calendar'),
            account: use('account'),
            money: use('money'),
            ...(line
              ? {
                  address: {
                    label: whose.set.address ? 'Yours' : (whose.found.addressLabel ?? 'Yours'),
                    line
                  }
                }
              : {})
          },
          set: FIELDS.filter((f) => b.set[f] !== undefined),
          inherited,
          custom: b.custom ?? false
        };
      });
  }

  /** A bucket for a source that has none: the one Uuli suggested, or a new one of its own. */
  function ensure(id: string, name: string) {
    if (shell(id)) return;
    const was = SHELLS.find((b) => b.id === id);
    shells.push(
      was
        ? { ...structuredClone(was), status: 'suggested' }
        : { id, name, kind: 'other', about: '', status: 'suggested', aka: [], found: {}, set: {} }
    );
  }

  /** What can be added, by name: everything in a bucket now, and what else Uuli knows. */
  function options(q: string): Options {
    const out: Options = {
      people: [],
      chats: [],
      projects: [],
      topics: [],
      things: [],
      calendars: []
    };
    const want = q.trim().toLowerCase();
    const all = [
      ...Object.values(KNOWN).flat(),
      ...view().flatMap((b) => (b.status === 'dropped' ? [] : b.members))
    ];
    for (const x of all) {
      const group = GROUP[x.kind];
      if (!group || /,\s/.test(x.label) || !x.label.toLowerCase().includes(want)) continue;
      if (out[group].length < 20 && !out[group].some((o) => same(o, x)))
        out[group].push(m(x.kind, x.label, x.weight, x.detail));
    }
    return out;
  }

  let made = 0;
  function post(body: Record<string, unknown>): { ok: true; buckets: Bucket[]; id?: string } {
    const id = String(body.id ?? '');
    const member = body.member as Member | undefined;
    if (body.action === 'create' && typeof body.name === 'string' && body.name.trim()) {
      const kind = String(body.kind ?? 'other');
      const fresh = `mine:${++made}`;
      shells.push({
        id: fresh,
        name: body.name.trim(),
        kind: kind in KINDS ? kind : 'other',
        about: typeof body.about === 'string' ? body.about.trim() : '',
        status: 'kept',
        aka: [],
        found: {},
        set: {},
        custom: true
      });
      return { ok: true, buckets: view(), id: fresh };
    }
    const b = shell(id);
    const piece = pieces.find((p) => p.id === body.source);
    const into = String(body.into ?? '');
    if (body.action === 'keep' && b) b.status = 'kept';
    else if (body.action === 'drop' && b) b.status = 'dropped';
    else if (body.action === 'restore' && b) b.status = 'suggested';
    else if (body.action === 'set' && b) {
      if (typeof body.name === 'string' && body.name && body.name !== b.name) {
        b.aka = [...new Set([...b.aka, b.name])].filter((n) => n !== body.name);
        b.name = body.name;
      }
      if (typeof body.kind === 'string' && body.kind in KINDS) b.kind = body.kind;
      if (typeof body.about === 'string') b.about = body.about.trim();
      for (const f of FIELDS) {
        const v = body[f];
        if (typeof v !== 'string') continue;
        if (v) b.set[f] = f === 'money' ? v.toUpperCase() : v;
        else delete b.set[f];
      }
    } else if (body.action === 'add' && b && member) {
      // Putting back what was taken out is all it takes; anything else is added by hand.
      const out = (b.removed ?? []).some((r) => same(r, member));
      b.removed = (b.removed ?? []).filter((r) => !same(r, member));
      if (!out && !(b.added ?? []).some((a) => same(a, member)))
        b.added = [...(b.added ?? []), m(member.kind, member.label, 1, member.detail)];
    } else if (body.action === 'remove' && b && member) {
      if ((b.added ?? []).some((a) => same(a, member)))
        b.added = (b.added ?? []).filter((a) => !same(a, member));
      else b.removed = [...(b.removed ?? []), member];
    } else if (body.action === 'transfer' && b && member && shell(into)) {
      // Out of the one, into the other, by hand.
      post({ action: 'remove', id, member });
      post({ action: 'add', id: into, member });
    } else if (body.action === 'delete' && b?.custom) {
      shells = shells.filter((x) => x.id !== id);
      for (const child of shells.filter((x) => x.parent === id)) delete child.parent;
    } else if (body.action === 'merge' && b && shell(into)) {
      // A bucket the person made takes what they put in it along, and is gone.
      const to = shell(into)!;
      for (const x of b.added ?? [])
        if (!(to.added ?? []).some((a) => same(a, x))) to.added = [...(to.added ?? []), x];
      if (b.custom) shells = shells.filter((x) => x.id !== id);
      for (const p of pieces.filter((x) => x.at === id)) {
        p.at = into;
        p.moved = 'with';
      }
      for (const child of shells.filter((x) => x.parent === id)) child.parent = into;
    } else if (body.action === 'move' && piece && shell(into)) {
      piece.at = into;
      piece.moved = 'with';
    } else if (body.action === 'alone' && piece) {
      // Its own id when that is free, as the app does; a bucket can keep an id its source left.
      const taken = pieces.some((p) => p.at === piece.id && p.id !== piece.id);
      const to = taken ? `${piece.id}-alone` : piece.id;
      if (!shell(to))
        shells.push({
          id: to,
          name: piece.name,
          kind: 'other',
          about: '',
          status: 'suggested',
          aka: [],
          found: {},
          set: {}
        });
      piece.at = to;
      piece.moved = 'alone';
    } else if (body.action === 'unplace' && piece) {
      ensure(piece.home, piece.name);
      piece.at = piece.home;
      delete piece.moved;
    } else if (body.action === 'nest' && b) {
      if (body.under && shell(String(body.under))) b.parent = String(body.under);
      else delete b.parent;
    }
    return { ok: true, buckets: view() };
  }

  // `fixture=long`: values that do not fit, to see that nothing leaves its card.
  if (variant === 'long') {
    const home = shell('home')!;
    home.found.address =
      '1200 North Meadowlark Boulevard, Building C, Apartment 4117, Eastmere, IL 60000';
    home.found.account = 'wren.halloran.family.household.accounts@halloran-family-mail.example';
    const wren = shell('wren-writes')!;
    wren.name = 'Wren Writes and the Sunday letter for harbour people everywhere';
    const salt = pieces.find((p) => p.id === 'saltmarsh')!;
    salt.members.push(
      m('project', 'Harbourmaster-pilot-programme-renewal-2027-budget', 300),
      m('chat', '#harbour-pilots-and-coastal-partners-announcements', 200),
      ...Array.from({ length: 22 }, (_, i) =>
        m(
          'person',
          `${['Avery', 'Bram', 'Cleo', 'Dov'][i % 4]} ${['Quillfeather', 'Okonkwo-Larsen', 'Vanterpool'][i % 3]} ${i + 1}`,
          1,
          i % 5 ? undefined : 'harbour partnerships lead'
        )
      ),
      ...Array.from({ length: 8 }, (_, i) => m('repo', `saltmarsh-service-${i + 1}`, 5))
    );
    // Many sources in one bucket: "Made from" names a few and counts the rest.
    for (let i = 1; i <= 9; i++)
      pieces.push({
        id: `long-${i}`,
        name: `tidewatch-experiment-${i}`,
        home: 'wren-writes',
        at: 'wren-writes',
        signals: [s('code', `wren-halloran/tidewatch-experiment-${i}`)],
        members: [m('repo', `tidewatch-experiment-${i}`, 3)]
      });
  }

  // `fixture=friends`: a bucket the person made, with three friends and its own calendar.
  if (variant === 'friends') {
    const { id } = post({
      action: 'create',
      name: 'Friends',
      kind: 'community',
      about: 'The people you make time for outside work.'
    });
    for (const member of KNOWN.people.slice(0, 3)) post({ action: 'add', id, member });
    post({ action: 'set', id, calendar: 'Friends' });
  }

  return {
    get: (): BucketsAnswer => ({
      buckets: view(),
      where: WHERE,
      by: shells.length ? 'ai' : null,
      naming: variant === 'naming'
    }),
    post,
    options
  };
}

/** The same made-up buckets for the reveal's card (`/dev/reveal?buckets=fixture`). */
export const fixtureAnswer = (variant: string | null = null) => fixtureBuckets(variant).get();
