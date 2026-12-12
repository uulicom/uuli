// A made-up person's memory, for designing and checking the Memory screen without anyone's real
// life (`/memory?fixture=1`, development only). The same Wren the buckets fixture describes: a
// family, a small company that builds tide tools, a newsletter and a makers group. Every person,
// project, site and file here is invented.
//
// It also carries the noise real memory has, so the screen can be seen staying clean: topics
// still called by their keywords, a wordy chore, a topic with no name, and plain words that were
// counted as things.
import { BUCKETS, type BucketSlug, type MemoryEdge, type SourceKind } from '@uuli/contract';
import { fixtureBuckets } from '#lib/buckets/fixture.ts';
import type { BucketsAnswer } from '#lib/buckets/types.ts';
import type { DetailNode, MemoryGraph, Neighbourhood } from '#lib/memory-map/types.ts';
import type { KnownMember } from './known.ts';

type Proof = [SourceKind, string, number];
interface TopicRow {
  id: string;
  label: string;
  area: BucketSlug;
  text: string;
  first: string;
  months: Record<string, number>;
  proof: Proof[];
  with?: string[];
}
interface ThingRow {
  id: string;
  label: string;
  area: BucketSlug;
  kind: 'project' | 'tool' | 'topic';
  text: string;
  aliases?: string[];
  proof: Proof[];
}

const TOPICS: TopicRow[] = [
  {
    id: 'lake-cabin',
    label: 'The lake cabin',
    area: 'play',
    text: 'You plan weekends at the cabin most of the summer: ferry times, the dock repair and what to pack for Otis and Juniper.',
    first: '2026-04-11',
    months: {
      '2026-04': 6,
      '2026-05': 14,
      '2026-06': 31,
      '2026-07': 38,
      '2026-08': 27,
      '2026-09': 9
    },
    proof: [
      ['browser', 'Ferry timetable, Heron Lake', 22],
      ['files', 'cabin-packing-list.md', 9],
      ['calendar', 'Cabin weekend', 7],
      ['messages', 'Hallorans group chat', 40]
    ]
  },
  {
    id: 'harbour-pilots',
    label: 'Harbour pilots',
    area: 'work',
    text: 'The three harbours trying Saltmarsh this year. You track their feedback, the pilot contracts and the visits with Ines.',
    first: '2026-02-03',
    months: {
      '2026-02': 8,
      '2026-03': 19,
      '2026-04': 24,
      '2026-05': 22,
      '2026-06': 30,
      '2026-07': 18,
      '2026-08': 21,
      '2026-09': 44,
      '2026-10': 52,
      '2026-11': 37
    },
    proof: [
      ['files', 'pilot-contract-eastmere.pdf', 12],
      ['browser', 'Harbour pilots board', 61],
      ['messages', '#harbour-pilots', 88],
      ['calendar', 'Pilot check-in', 10]
    ],
    with: ['harbour-api', 'saltmarsh-web', 'Investor update']
  },
  {
    id: 'tide-tables',
    label: 'Tide tables',
    area: 'projects',
    text: 'How Tidewatch works out high and low water: harmonic constants, station data and checking the numbers against the printed tables.',
    first: '2025-12-09',
    months: {
      '2025-12': 12,
      '2026-01': 30,
      '2026-02': 41,
      '2026-03': 28,
      '2026-04': 17,
      '2026-05': 11,
      '2026-06': 9,
      '2026-07': 6,
      '2026-08': 14,
      '2026-09': 33,
      '2026-10': 58,
      '2026-11': 49
    },
    proof: [
      ['git', 'tidewatch: 212 commits about tables', 212],
      ['browser', 'Harmonic constants, station guide', 41],
      ['files', 'tide-harmonics-notes.md', 16],
      ['agents', 'Sessions in tidewatch', 34]
    ],
    with: ['tidewatch', 'tidewatch-ios', 'harbour-api']
  },
  {
    id: 'storm-alerts',
    label: 'Storm alerts',
    area: 'projects',
    text: 'Warnings Gullsight sends when wind and tide line up. You tuned the thresholds through October.',
    first: '2026-08-20',
    months: { '2026-08': 5, '2026-09': 12, '2026-10': 29, '2026-11': 16 },
    proof: [
      ['git', 'gullsight: 64 commits', 64],
      ['browser', 'Marine forecast feeds', 19],
      ['files', 'alert-thresholds.csv', 6]
    ],
    with: ['gullsight', 'tidewatch']
  },
  {
    id: 'writing-in-public',
    label: 'Writing in public',
    area: 'creative',
    text: 'Drafts, subject lines and reader replies for the Sunday letter, and notes on what you would say in a talk.',
    first: '2026-01-18',
    months: {
      '2026-01': 9,
      '2026-02': 13,
      '2026-03': 15,
      '2026-04': 12,
      '2026-05': 16,
      '2026-06': 14,
      '2026-07': 8,
      '2026-08': 10,
      '2026-09': 17,
      '2026-10': 21,
      '2026-11': 19
    },
    proof: [
      ['files', 'sunday-letter-drafts', 52],
      ['browser', 'Newsletter dashboard', 44],
      ['files', 'talk-outline-harbours.md', 9]
    ],
    with: ['The Sunday letter', 'Harbour talks', 'Short videos']
  },
  {
    id: 'pottery-glazes',
    label: 'Pottery glazes',
    area: 'making',
    text: 'Glaze recipes and firing schedules you look up for the kiln, mostly at weekends.',
    first: '2026-05-02',
    months: {
      '2026-05': 7,
      '2026-06': 11,
      '2026-07': 4,
      '2026-09': 6,
      '2026-10': 12,
      '2026-11': 8
    },
    proof: [
      ['browser', 'Cone 6 glaze recipes', 18],
      ['git', 'kilnyard: 95 commits', 95],
      ['files', 'firing-log.numbers', 5]
    ],
    with: ['kilnyard']
  },
  {
    id: 'spring-fair',
    label: 'The spring fair',
    area: 'people',
    text: 'The Lantern Makers fair in April: the hall booking, the table plan and who is bringing what.',
    first: '2026-09-14',
    months: { '2026-09': 6, '2026-10': 15, '2026-11': 24 },
    proof: [
      ['messages', '#spring-fair', 96],
      ['files', 'fair-table-plan.pdf', 4],
      ['calendar', 'Fair planning', 5]
    ]
  },
  // Topics that belong to no part of Wren's life yet.
  {
    id: 'sourdough',
    label: 'Sourdough starters',
    area: 'making',
    text: 'Feeding schedules and hydration tables. It comes up most Friday evenings.',
    first: '2026-06-06',
    months: {
      '2026-06': 4,
      '2026-07': 9,
      '2026-08': 12,
      '2026-09': 10,
      '2026-10': 13,
      '2026-11': 9
    },
    proof: [
      ['browser', 'Starter feeding schedule', 21],
      ['files', 'bread-notes.md', 6]
    ]
  },
  {
    id: 'learning-swift',
    label: 'Learning Swift',
    area: 'learning',
    text: 'Tutorials and questions from building the Tidewatch iPhone app: lists, widgets and background refresh.',
    first: '2026-03-01',
    months: { '2026-03': 22, '2026-04': 35, '2026-05': 18, '2026-06': 7, '2026-10': 5 },
    proof: [
      ['browser', 'Swift lists tutorial', 35],
      ['agents', 'Sessions in tidewatch-ios', 28]
    ],
    with: ['tidewatch-ios', 'Xcode']
  },
  {
    id: 'cargo-bikes',
    label: 'Used cargo bikes',
    area: 'web',
    text: 'Listings and reviews you compared in September, mostly long-tail bikes with two child seats.',
    first: '2026-09-03',
    months: { '2026-09': 26, '2026-10': 8 },
    proof: [['browser', 'Cargo bike listings', 26]]
  },
  {
    id: 'local-models',
    label: 'Local AI models',
    area: 'ai',
    text: 'Running small models on the Mac to label harbour photos without sending them anywhere.',
    first: '2026-07-12',
    months: { '2026-07': 6, '2026-08': 11, '2026-09': 7, '2026-10': 14, '2026-11': 10 },
    proof: [
      ['browser', 'Model cards and quantising guides', 23],
      ['tools', 'A local model runner', 14]
    ]
  },
  {
    id: 'board-games',
    label: 'Board game nights',
    area: 'play',
    text: 'Rules, reviews and the first Friday of the month with the Okafors. Co-operative games, mostly.',
    first: '2026-02-06',
    months: { '2026-02': 5, '2026-03': 7, '2026-05': 6, '2026-08': 4, '2026-10': 9, '2026-11': 7 },
    proof: [
      ['browser', 'Board game reviews', 24],
      ['calendar', 'Games night', 9],
      ['messages', 'Hallorans group chat', 40]
    ]
  },
  {
    id: 'tide-papers',
    label: 'Tide science papers',
    area: 'learning',
    text: 'Papers on shallow water tides and surge that you read and annotate, a few each month.',
    first: '2026-01-14',
    months: { '2026-01': 6, '2026-03': 9, '2026-05': 5, '2026-08': 7, '2026-10': 11, '2026-11': 6 },
    proof: [
      ['files', 'papers-annotated', 27],
      ['browser', 'Open ocean science journal', 17]
    ],
    with: ['tidewatch', 'Obsidian']
  },
  {
    id: 'mac-backups',
    label: 'Backing up the Mac',
    area: 'machine',
    text: 'The weekly backup to the drive in the study, and the time it filled up in August.',
    first: '2026-03-22',
    months: { '2026-03': 3, '2026-08': 12, '2026-09': 4, '2026-11': 2 },
    proof: [
      ['browser', 'Backup drive guides', 11],
      ['apps', 'A disk utility', 10]
    ]
  },
  {
    id: 'early-starts',
    label: 'Early starts',
    area: 'rhythm',
    text: 'Code before the school run: most of your commits to Tidewatch land between six and eight.',
    first: '2026-01-08',
    months: {
      '2026-01': 18,
      '2026-02': 21,
      '2026-03': 17,
      '2026-04': 12,
      '2026-05': 9,
      '2026-09': 16,
      '2026-10': 24,
      '2026-11': 20
    },
    proof: [
      ['git', 'tidewatch: commits before 8 am', 137],
      ['calendar', 'School run', 60]
    ],
    with: ['tidewatch']
  },
  {
    id: 'pair-prompts',
    label: 'Pairing with an AI',
    area: 'ai',
    text: 'How you ask an AI to check the tide maths and write tests, and the notes you keep on what works.',
    first: '2026-04-19',
    months: { '2026-04': 8, '2026-06': 12, '2026-08': 15, '2026-10': 22, '2026-11': 18 },
    proof: [
      ['agents', 'Sessions in tidewatch', 34],
      ['files', 'prompt-notes.md', 13]
    ],
    with: ['tidewatch', 'gullsight']
  },
  {
    id: 'school-rota',
    label: 'The school pickup rota',
    area: 'people',
    text: 'Who collects Otis and Juniper on which day, agreed each Sunday in the family chat.',
    first: '2026-09-01',
    months: { '2026-09': 14, '2026-10': 16, '2026-11': 15 },
    proof: [
      ['messages', 'Hallorans group chat', 40],
      ['calendar', 'School run', 60]
    ]
  },
  // Noise, as real memory has it. None of these may show.
  {
    id: 'kw-money',
    label: 'invoices, taxes, receipts',
    area: 'work',
    text: 'Pages about invoices, taxes and receipts.',
    first: '2026-01-05',
    months: { '2026-01': 9, '2026-04': 13 },
    proof: [['browser', 'Tax office sign-in', 9]]
  },
  {
    id: 'kw-web',
    label: 'youtube, google, deskchair',
    area: 'web',
    text: 'Pages about youtube, google and deskchair.',
    first: '2026-02-01',
    months: { '2026-02': 30, '2026-03': 41 },
    proof: [['browser', 'Video site home', 71]]
  },
  {
    id: 'chore',
    label: 'Merging the release branches into main',
    area: 'projects',
    text: 'Commits about merging branches.',
    first: '2026-10-01',
    months: { '2026-10': 12 },
    proof: [['git', 'Merge commits', 12]]
  },
  {
    id: 'unnamed',
    label: '',
    area: 'web',
    text: '',
    first: '2026-10-01',
    months: { '2026-10': 3 },
    proof: []
  }
];

const THINGS: ThingRow[] = [
  {
    id: 'tidewatch',
    label: 'tidewatch',
    area: 'projects',
    kind: 'project',
    text: 'The tide app. Your most active code this year, with work on it in every month.',
    aliases: ['Tidewatch', 'tidewatch.example'],
    proof: [
      ['git', 'saltmarsh-labs/tidewatch', 880],
      ['browser', 'tidewatch.example', 120],
      ['agents', 'Sessions in tidewatch', 34],
      ['files', 'tidewatch-launch-plan.md', 8]
    ]
  },
  {
    id: 'tidewatch-ios',
    label: 'tidewatch-ios',
    area: 'projects',
    kind: 'project',
    text: 'The iPhone app for Tidewatch. Started in March.',
    proof: [
      ['git', 'saltmarsh-labs/tidewatch-ios', 240],
      ['agents', 'Sessions in tidewatch-ios', 28]
    ]
  },
  {
    id: 'gullsight',
    label: 'gullsight',
    area: 'projects',
    kind: 'project',
    text: 'The storm alert service behind Tidewatch.',
    proof: [
      ['git', 'wren-halloran/gullsight', 130],
      ['browser', 'Marine forecast feeds', 19]
    ]
  },
  {
    id: 'saltmarsh-web',
    label: 'saltmarsh-web',
    area: 'work',
    kind: 'project',
    text: 'The company site and the harbour sign-up pages.',
    proof: [
      ['git', 'saltmarsh-labs/saltmarsh-web', 310],
      ['browser', 'saltmarsh.example', 64]
    ]
  },
  {
    id: 'harbour-api',
    label: 'harbour-api',
    area: 'work',
    kind: 'project',
    text: 'The service harbours send their station readings to.',
    proof: [
      ['git', 'saltmarsh-labs/harbour-api', 190],
      ['files', 'api-notes.md', 7]
    ]
  },
  {
    id: 'investor-update',
    label: 'Investor update',
    area: 'work',
    kind: 'project',
    text: 'The letter you send investors each quarter. The last one went out in October.',
    proof: [
      ['files', 'investor-update-q3.pages', 12],
      ['calendar', 'Investor update due', 4]
    ]
  },
  {
    id: 'sunday-letter',
    label: 'The Sunday letter',
    area: 'creative',
    kind: 'project',
    text: 'Your weekly newsletter. A draft appears most Thursdays and it goes out on Sunday morning.',
    aliases: ['Sunday letter'],
    proof: [
      ['files', 'sunday-letter-drafts', 52],
      ['browser', 'Newsletter dashboard', 44]
    ]
  },
  {
    id: 'harbour-talks',
    label: 'Harbour talks',
    area: 'creative',
    kind: 'project',
    text: 'The talk you give to harbour boards, and its slides.',
    proof: [['files', 'talk-outline-harbours.md', 9]]
  },
  {
    id: 'short-videos',
    label: 'Short videos',
    area: 'creative',
    kind: 'project',
    text: 'One-minute clips about tides, cut from the talk.',
    proof: [
      ['files', 'clips-2026', 31],
      ['apps', 'A video editor', 18]
    ]
  },
  {
    id: 'kilnyard',
    label: 'kilnyard',
    area: 'making',
    kind: 'project',
    text: 'A small site for your firing logs and glaze tests.',
    proof: [['git', 'wren-halloran/kilnyard', 95]]
  },
  // Things that belong to no part of Wren's life yet.
  {
    id: 'xcode',
    label: 'Xcode',
    area: 'tools',
    kind: 'tool',
    text: 'Open most weekdays since March.',
    proof: [
      ['apps', 'Xcode', 140],
      ['tools', 'Command line tools', 3]
    ]
  },
  {
    id: 'obsidian',
    label: 'Obsidian',
    area: 'tools',
    kind: 'tool',
    text: 'Where your notes live. Opened on most days.',
    proof: [
      ['apps', 'Obsidian', 210],
      ['files', 'Notes vault', 60]
    ]
  },
  {
    id: 'figma',
    label: 'Figma',
    area: 'tools',
    kind: 'tool',
    text: 'Used with Callum on the Tidewatch screens.',
    proof: [
      ['apps', 'Figma', 44],
      ['browser', 'Design files', 31]
    ]
  },
  {
    id: 'tide-atlas',
    label: 'Tide Atlas',
    area: 'web',
    kind: 'tool',
    text: 'The station map you check the app against. Open in a tab most working days.',
    proof: [
      ['browser', 'Tide Atlas station map', 96],
      ['files', 'atlas-export-eastmere.csv', 5]
    ]
  },
  {
    id: 'harbour-forum',
    label: 'Harbourmasters forum',
    area: 'web',
    kind: 'tool',
    text: 'Where harbour staff ask each other questions. You read it for what the pilots need.',
    proof: [
      ['browser', 'Harbourmasters forum', 58],
      ['browser', 'Harbour pilots board', 61]
    ]
  },
  {
    id: 'study-drive',
    label: 'The study drive',
    area: 'machine',
    kind: 'tool',
    text: 'The backup drive on your desk. It filled up in August.',
    proof: [
      ['apps', 'A disk utility', 10],
      ['browser', 'Backup drive guides', 11]
    ]
  },
  // Noise: plain words counted as things. None of these may show.
  ...['lol', 'back', 'full', 'head', 'want', 'today', 'time'].map((w, i): ThingRow => ({
    id: `noise-${w}`,
    label: w,
    area: 'web',
    kind: 'topic',
    text: '',
    proof: [
      ['browser', `A page with "${w}" in its title`, 30 - i],
      ['files', `A file with "${w}" in its name`, 12]
    ]
  }))
];

const OBSERVATIONS: [string, string, BucketSlug, string[]][] = [
  [
    'storm-season',
    'Your work on Tidewatch climbs every autumn, before the storms.',
    'rhythm',
    ['tidewatch', 'gullsight']
  ],
  [
    'thursday-draft',
    'The Sunday letter is drafted on Thursdays, never at the weekend.',
    'rhythm',
    ['sunday-letter']
  ],
  ['makes-by-hand', 'You make things by hand to step away from the screen.', 'making', ['kilnyard']]
];

function build() {
  const nodes: DetailNode[] = [];
  const edges: MemoryEdge[] = [];
  const itemIds = new Map<string, string>();
  for (const b of BUCKETS)
    nodes.push({
      id: `b:${b.slug}`,
      type: 'bucket',
      label: b.name,
      bucket: b.slug,
      weight: 0,
      hidden: false
    });

  /** One item per source and label, shared by everything it is proof of. */
  const item = ([source, label, weight]: Proof, area: BucketSlug): string => {
    const k = `${source}:${label}`;
    let id = itemIds.get(k);
    if (!id) {
      id = `i:${itemIds.size.toString(16).padStart(4, '0')}`;
      itemIds.set(k, id);
      nodes.push({ id, type: 'item', label, bucket: area, source, weight, hidden: false });
      edges.push({ from: id, to: `b:${area}`, kind: 'in-bucket', weight: 1 });
    }
    return id;
  };

  for (const t of THINGS) {
    const id = `e:${t.id}`;
    nodes.push({
      id,
      type: 'entity',
      label: t.label,
      bucket: t.area,
      weight: t.proof.reduce((s, p) => s + p[2], 0),
      hidden: false,
      text: t.text,
      facts: { kind: t.kind, items: t.proof.length, aliases: (t.aliases ?? []).join(', ') }
    });
    edges.push({ from: id, to: `b:${t.area}`, kind: 'in-bucket', weight: 1 });
    for (const p of t.proof)
      edges.push({ from: item(p, t.area), to: id, kind: 'mentions', weight: 1 });
  }
  const thingId = (name: string) => {
    const t = THINGS.find((x) => x.id === name || x.label === name);
    return t ? `e:${t.id}` : null;
  };
  for (const t of TOPICS) {
    const id = `t:topic-${t.id}`;
    const seen = Object.keys(t.months).sort();
    nodes.push({
      id,
      type: 'topic',
      label: t.label,
      bucket: t.area,
      weight: Object.values(t.months).reduce((s, n) => s + n, 0),
      hidden: false,
      text: t.text,
      facts: {
        size: Object.values(t.months).reduce((s, n) => s + n, 0),
        months: JSON.stringify(t.months),
        first: t.first,
        last: `${seen[seen.length - 1]}-20`,
        kinds: [...new Set(t.proof.map((p) => p[0]))].join(', ')
      }
    });
    edges.push({ from: id, to: `b:${t.area}`, kind: 'in-bucket', weight: 1 });
    for (const p of t.proof)
      edges.push({ from: item(p, t.area), to: id, kind: 'evidence', weight: 1 });
    for (const w of t.with ?? []) {
      const to = thingId(w);
      if (to) edges.push({ from: id, to, kind: 'related', weight: 1 });
    }
  }
  for (const [oid, text, area, proof] of OBSERVATIONS) {
    nodes.push({
      id: `o:${oid}`,
      type: 'observation',
      label: text,
      bucket: area,
      weight: 3,
      hidden: false
    });
    edges.push({ from: `o:${oid}`, to: `b:${area}`, kind: 'in-bucket', weight: 1 });
    for (const w of proof)
      edges.push({ from: `o:${oid}`, to: `e:${w}`, kind: 'evidence', weight: 1 });
  }
  const detail = new Map(nodes.map((n) => [n.id, n]));
  // What the map counts: every thing in an area, over the whole memory.
  const perBucket: Partial<Record<string, number>> = {};
  for (const n of nodes)
    if (n.type !== 'bucket' && n.bucket) perBucket[n.bucket] = (perBucket[n.bucket] ?? 0) + 1;
  const graph: MemoryGraph = {
    // The whole-graph endpoint sends no sentences or numbers; neither does this.
    nodes: nodes.map(({ id, type, label, bucket, source, weight, hidden }) => ({
      id,
      type,
      label,
      bucket,
      source,
      weight,
      hidden
    })),
    edges,
    kept: Object.values(perBucket).reduce<number>((sum, n) => sum + (n ?? 0), 0),
    perBucket
  };
  return { graph, detail };
}

const built = build();

/** What `/api/graph?limit=500` would answer. `empty` is a memory with nothing in it yet. */
export const fixtureGraph = (variant: string | null): MemoryGraph =>
  variant === 'empty' ? { nodes: [], edges: [], kept: 0, perBucket: {} } : built.graph;

/** What `/api/graph?around=` would answer: the nodes within `depth` steps. */
export async function fixtureAround(id: string, depth: number): Promise<Neighbourhood> {
  const reached = new Set([id]);
  let edge = [id];
  for (let d = 0; d < depth; d++) {
    const next: string[] = [];
    for (const e of built.graph.edges) {
      for (const [a, b] of [
        [e.from, e.to],
        [e.to, e.from]
      ]) {
        // A bucket joins everything in it: stepping through one is not a connection.
        if (edge.includes(a) && !reached.has(b) && !(d > 0 && a.startsWith('b:'))) {
          reached.add(b);
          next.push(b);
        }
      }
    }
    edge = next;
  }
  return {
    nodes: [...reached].flatMap((n) => built.detail.get(n) ?? []),
    edges: built.graph.edges.filter((e) => reached.has(e.from) && reached.has(e.to))
  };
}

/**
 * What `/api/buckets` would answer: Wren's buckets, with each topic and thing carrying the id of
 * its node, as the app's answer does. `loose` is a person with no buckets yet.
 */
export function fixtureLife(variant: string | null): BucketsAnswer {
  const answer = fixtureBuckets(variant === 'empty' || variant === 'loose' ? 'empty' : null).get();
  const idOf = (type: string, label: string) =>
    built.graph.nodes.find((n) => n.type === type && n.label.toLowerCase() === label.toLowerCase())
      ?.id;
  for (const b of answer.buckets) {
    b.members = b.members.map((m): KnownMember => {
      const id =
        m.kind === 'topic'
          ? idOf('topic', m.label)
          : m.kind === 'thing'
            ? idOf('entity', m.label)
            : undefined;
      return id ? { ...m, id } : m;
    });
  }
  return answer;
}
