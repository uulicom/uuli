// Fills a Uuli memory with an invented person's day, for screenshots and
// design work: moments, keepers, chats, a ledger of what left for an AI, Home's
// "Due soon" marks and a made-up AI login. Every name and line is made up.
// Run it against its own memory, never the real one:
//
//   UULI_HOME=/tmp/uuli-demo node scripts/seed-demo.ts
//   UULI_HOME=/tmp/uuli-demo UULI_NO_WATCH=1 npx vite dev --port 4601
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { Withheld } from '@uuli/contract';
import { memory, uuliHome } from '@uuli/memory';
import { FIXTURE_GRAPH } from '../src/lib/memory-map/fixture.ts';
import { runAbilities } from '../src/lib/server/abilities/run.ts';
import type { LedgerPurpose } from '../src/lib/server/ai/purposes.ts';
import { ideaId } from '../src/lib/server/ideas.ts';
import { notRight } from '../src/lib/server/truth/bind.ts';
import { applyLook, type Insight } from '../src/lib/server/mirror.ts';
import type { WatchState } from '../src/lib/server/watch/state.ts';

// Not `childHome`: the person names the folder, and the dev server they start next must open that
// same folder, so it is used as given and never moved under it.
if (!process.env.UULI_HOME) {
  console.error('Set UULI_HOME to a scratch folder: this writes an invented day into it.');
  process.exit(1);
}

const mem = await memory();
const db = mem.db;
const today = new Date();
today.setHours(0, 0, 0, 0);
const at = (h: number, m = 0, dayOffset = 0) =>
  new Date(today.getTime() + dayOffset * 86_400_000 + (h * 60 + m) * 60_000).toISOString();
const ahead = (days: number, h = 0, m = 0) => at(h, m, days);
/** Hours from the moment the seed runs, so "Due soon" always has rows to mark. */
const fromNow = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();

await db.query('delete from moments');
await db.query('delete from keepers');
await db.query('delete from chats');
await db.query('delete from nodes');
await db.query('delete from edges');
await db.query('delete from claims');
await db.query(`delete from events where source = 'you'`);
await db.query('delete from egress');

// The day: Priya runs a small design studio and a weekend bakery stall.
const moments: [
  string,
  string,
  string,
  string,
  string,
  string,
  string | null,
  string | null,
  boolean,
  number | null
][] = [
  // id, at, source, app, kind, title, detail, who, from_me, minutes
  ['focus:1', at(8, 5), 'apps', 'Slack', 'focus', 'Slack', null, null, false, 22],
  [
    'a:1',
    at(8, 12),
    'messages',
    'Slack',
    'alert',
    'Marco in #studio-ops',
    'Morning! The Halden deck is still missing the pricing slide, can you add it before the 2pm call?',
    'Marco',
    false,
    null
  ],
  [
    'm:1',
    at(8, 20),
    'messages',
    'Messages',
    'message',
    'Sam',
    'Don’t forget Leo’s recital is Friday at 6, we need to be there by 5:30',
    'Sam',
    false,
    null
  ],
  [
    'm:2',
    at(8, 22),
    'messages',
    'Messages',
    'message',
    'You to Sam',
    'Got it, I’ll leave the studio at 5',
    null,
    true,
    null
  ],
  [
    'v:1',
    at(8, 40),
    'browser',
    'Google Chrome',
    'visit',
    'Halden Outdoor brand guidelines',
    'drive.google.com',
    null,
    false,
    null
  ],
  ['focus:2', at(9, 0), 'apps', 'Figma', 'focus', 'Figma', null, null, false, 74],
  [
    'f:1',
    at(9, 50),
    'files',
    'Finder',
    'file',
    'Halden pitch v7.fig',
    '~/Documents/Clients/Halden',
    null,
    false,
    null
  ],
  [
    'a:2',
    at(10, 31),
    'messages',
    'Slack',
    'alert',
    'June in #support',
    'Two customers say the order page won’t load on Safari since this morning',
    'June',
    false,
    null
  ],
  [
    'w:1',
    at(10, 45),
    'messages',
    'WhatsApp',
    'message',
    'Market stall group',
    'Saturday market moved to the east car park this week, setup from 7',
    'Ade',
    false,
    null
  ],
  [
    'v:2',
    at(11, 5),
    'browser',
    'Google Chrome',
    'visit',
    'Safari 18 fetch keepalive bug',
    'webkit.org',
    null,
    false,
    null
  ],
  [
    'focus:3',
    at(11, 10),
    'apps',
    'Visual Studio Code',
    'focus',
    'Visual Studio Code',
    null,
    null,
    false,
    48
  ],
  [
    'm:3',
    at(12, 15),
    'messages',
    'Messages',
    'message',
    'Nora',
    'Are we still on for lunch Thursday? Same place?',
    'Nora',
    false,
    null
  ],
  [
    'm:4',
    at(12, 16),
    'messages',
    'Messages',
    'message',
    'You to Nora',
    'Yes! 12:30 at Rosa’s',
    null,
    true,
    null
  ],
  [
    'cal:1',
    at(14, 0),
    'calendar',
    'Calendar',
    'event',
    'Halden Outdoor pitch',
    'Work, video call',
    null,
    false,
    60
  ],
  ['focus:4', at(14, 0), 'apps', 'Zoom', 'focus', 'Zoom', null, null, false, 58],
  [
    'a:3',
    at(15, 20),
    'messages',
    'Slack',
    'alert',
    'Marco in #studio-ops',
    'Great call. Halden want the revised timeline by Monday',
    'Marco',
    false,
    null
  ],
  [
    'm:5',
    at(15, 40),
    'messages',
    'Messages',
    'message',
    'Unknown number',
    'Your parcel could not be delivered. Confirm your address within 24h: parcel-redeliver-help.com',
    null,
    false,
    null
  ],
  [
    'v:3',
    at(16, 2),
    'browser',
    'Google Chrome',
    'visit',
    'Sourdough hydration calculator',
    'breadcalc.app',
    null,
    false,
    null
  ],
  ['focus:5', at(16, 10), 'apps', 'Notion', 'focus', 'Notion', null, null, false, 35],
  [
    'e:1',
    at(16, 30),
    'messages',
    'WhatsApp',
    'message',
    'Dana (cousin)',
    'Save the date! Wedding is May 16 in Lisbon 💛',
    'Dana',
    false,
    null
  ]
];
for (const [id, t, source, app, kind, title, detail, who, fromMe, minutes] of moments) {
  await db.query(
    `insert into moments (id, at, source, app, kind, title, detail, who, conversation, from_me, minutes)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
    [
      id,
      t,
      source,
      app,
      kind,
      title,
      detail,
      who,
      `${app}:${(title ?? '').replace(/^You to /, '')}`,
      fromMe,
      minutes
    ]
  );
}

const keepers: Record<string, unknown>[] = [
  {
    id: 'k1',
    kind: 'ask',
    title: 'Review the Halden moodboard',
    who: 'Marco',
    app: 'Slack',
    due: at(18, 0),
    found: at(15, 21),
    detail: 'Can you review the Halden moodboard before you log off?'
  },
  {
    id: 'k2',
    kind: 'support',
    title: 'Order page won’t load on Safari',
    who: 'June',
    app: 'Slack',
    found: at(10, 31),
    detail: 'Two customers say the order page won’t load on Safari since this morning'
  },
  {
    id: 'k12',
    kind: 'ask',
    title: 'Call the dentist to move Sam’s Tuesday appointment',
    who: 'Sam',
    app: 'Messages',
    found: at(8, 31),
    detail: 'Can you call the dentist to move my Tuesday appointment?'
  },
  {
    id: 'k3',
    kind: 'ask',
    title: 'Be at Leo’s recital by 5:30',
    who: 'Sam',
    app: 'Messages',
    due: ahead(1, 17),
    found: at(8, 20),
    committed: true,
    detail: 'Don’t forget Leo’s recital is Friday at 6, we need to be there by 5:30',
    reply: 'Got it, I’ll leave the studio at 5',
    reply_at: at(8, 22)
  },
  {
    id: 'k4',
    kind: 'ask',
    title: 'Send Halden the revised timeline',
    who: 'Marco',
    app: 'Slack',
    due: ahead(4, 9),
    found: at(15, 20),
    committed: true,
    detail: 'Great call. Halden want the revised timeline by Monday',
    history: [{ at: at(15, 40), change: 'You took it on in Uuli' }]
  },
  {
    id: 'k13',
    kind: 'ask',
    title: 'Add the pricing slide to the Halden deck',
    who: 'Marco',
    app: 'Slack',
    due: at(13, 30),
    found: at(8, 12),
    committed: true,
    detail: 'Halden loved round one. Can you add the pricing slide before the 2pm call?',
    reply: 'I’ll add it tonight',
    reply_at: at(8, 14)
  },
  {
    id: 'k14',
    kind: 'promise',
    title: 'Bring 30 loaves to the market',
    who: 'Ade',
    app: 'WhatsApp',
    due: ahead(2, 7),
    found: at(10, 46),
    committed: true,
    detail: 'Saturday market moved to the east car park this week, setup from 7',
    reply: 'Thanks, I’ll bring 30 loaves',
    reply_at: at(10, 46)
  },
  {
    id: 'k5',
    kind: 'plan',
    title: 'Leo’s recital',
    who: 'Sam',
    app: 'Messages',
    due: ahead(1, 18),
    found: at(8, 20),
    confidence: 'on-calendar'
  },
  {
    id: 'k6',
    kind: 'plan',
    title: 'Lunch with Nora at Rosa’s',
    who: 'Nora',
    app: 'Messages',
    due: ahead(0, 12, 30),
    found: at(12, 15),
    confidence: 'repeated'
  },
  {
    id: 'k7',
    kind: 'plan',
    title: 'Saturday market, east car park, setup from 7',
    who: 'Ade',
    app: 'WhatsApp',
    due: ahead(2, 7),
    found: at(10, 45),
    confidence: 'heard',
    status: 'maybe-changed',
    ask_again: true,
    history: [{ at: at(10, 45), change: 'Ade may have changed it: moved to the east car park' }]
  },
  {
    id: 'k8',
    kind: 'plan',
    title: 'Dana’s wedding in Lisbon',
    who: 'Dana',
    app: 'WhatsApp',
    due_day: '2027-05-16',
    found: at(16, 30),
    confidence: 'heard'
  },
  {
    id: 'k9',
    kind: 'plan',
    title: 'Dentist check-up',
    who: 'Bright Smile',
    app: 'Messages',
    due: ahead(23, 9, 15),
    found: ahead(-140, 9),
    confidence: 'heard',
    ask_again: true
  },
  {
    id: 'k10',
    kind: 'scam',
    title: 'A “parcel redelivery” text with a lookalike link',
    who: 'Unknown number',
    app: 'Messages',
    found: at(15, 40),
    confidence: 'heard'
  },
  {
    id: 'k11',
    kind: 'remember',
    title: 'Ask Marco about the Halden budget split',
    who: 'You',
    app: 'Uuli',
    found: at(15, 30),
    confidence: 'confirmed',
    sorter: 'you',
    committed: true
  },
  {
    id: 'k15',
    kind: 'promise',
    title: 'Send Nora the photos from the market',
    who: 'Nora',
    app: 'Messages',
    due: fromNow(3),
    found: at(12, 20),
    committed: true,
    detail: 'Did you get any photos of the stall on Saturday?',
    reply: 'Loads! I’ll send them this afternoon',
    reply_at: at(12, 21)
  },
  {
    id: 'k16',
    kind: 'plan',
    title: 'Coffee with Tomas about the studio sublet',
    who: 'Tomas',
    app: 'Slack',
    due: fromNow(20),
    found: at(9, 45),
    confidence: 'heard'
  }
];
for (const k of keepers) {
  await db.query(
    `insert into keepers (id, kind, title, who, app, conversation, due, due_day, status, confidence, found, ask_again,
       history, sorter, detail, committed, reply, reply_at)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,$14,$15,$16,$17,$18)`,
    [
      k.id,
      k.kind,
      k.title,
      k.who,
      k.app,
      `${k.app}:${k.who}`,
      k.due ?? null,
      k.due_day ?? null,
      k.status ?? 'open',
      k.confidence ?? 'heard',
      k.found,
      k.ask_again ?? false,
      JSON.stringify(k.history ?? []),
      k.sorter ?? 'ai',
      k.detail ?? null,
      k.committed ?? false,
      k.reply ?? null,
      k.reply_at ?? null
    ]
  );
}

// The Mirror, already looked into once, kept as claims the way a real look keeps them. Priya
// has said the first one is not her, so the card shows "You corrected" with her words.
const insights: Insight[] = [
  {
    claim: 'Your best design hours are before ten, and you spend them in Slack.',
    because: 'Figma gets its longest runs after 9, once the morning threads are answered.',
    confidence: 'high',
    evidence: [
      { source: 'apps', detail: 'Slack is in front first on 19 of the last 22 workdays' },
      { source: 'apps', detail: 'Figma sessions over an hour start after 9:00, never before' }
    ]
  },
  {
    claim: 'The bakery is growing faster than you plan for it.',
    because: 'Market weeks now carry more messages than any client except Halden.',
    confidence: 'medium',
    evidence: [
      {
        source: 'messages',
        detail: 'The market stall group doubled its messages since September'
      },
      { source: 'files', detail: 'Three price lists in Downloads, each a little longer' }
    ]
  },
  {
    claim: 'You say yes fastest to the people who ask last.',
    because: 'Evening asks get a reply within minutes; morning ones wait for lunch.',
    confidence: 'low',
    question: 'Do late asks feel more urgent than they are?',
    evidence: [
      { source: 'messages', detail: 'Replies after 6 pm arrive in a median of four minutes' }
    ]
  }
];
const look = await applyLook(insights, new Date().toISOString());
const first = look.insights[0]?.claimId;
if (first)
  await notRight(first as `c:${string}`, {
    words: 'Mornings are for the bakery. I design best after lunch.'
  });

/** A chat. Uuli's answers carry the claims they were given, so each offers "That's wrong". */
const chat = async (
  title: string,
  context: string | null,
  lines: [string, string][],
  cites: string[] = []
) => {
  const id = crypto.randomUUID();
  await db.query(`insert into chats (id, title, context) values ($1, $2, $3)`, [
    id,
    title,
    context
  ]);
  for (const [role, text] of lines)
    await db.query(
      `insert into chat_messages (id, chat_id, role, text, sources, cites)
       values ($1, $2, $3, $4, $5::jsonb, $6::jsonb)`,
      [
        crypto.randomUUID(),
        id,
        role,
        text,
        JSON.stringify(role === 'uuli' ? ['Your day, as Uuli noted it'] : []),
        role === 'uuli' ? JSON.stringify(cites) : null
      ]
    );
  return id;
};
await chat(
  'What do I owe people?',
  null,
  [
    ['you', 'What do I owe people?'],
    [
      'uuli',
      'Two things today: Marco wants the pricing slide in the Halden deck before your 2pm, and Halden want a revised timeline by Monday. You also told Sam you’d leave the studio at 5 tomorrow for Leo’s recital.'
    ]
  ],
  // Given the Mirror's "yes fastest to the people who ask last": the "That's wrong" to try.
  [look.insights[2].id]
);
await chat('Tell me about my day', `day:${today.toLocaleDateString('en-CA')}`, [
  ['you', 'Tell me about my day'],
  [
    'uuli',
    'You started in Slack, then gave Figma a solid hour on the Halden pitch before a Safari bug pulled you into code. The pitch went well; Marco says Halden want a new timeline by Monday. Still open: June’s Safari report, and that parcel text looks like a scam, so don’t tap its link.'
  ]
]);
// Invented everyday folders, so Organize has a board to show. Old dates, made-up names.
const fake = join(uuliHome(), 'demo-home');
const old = (days: number) => new Date(Date.now() - days * 86_400_000);
const file = (folder: string, name: string, kb: number, daysOld: number, fill = 'x') => {
  // The read-only preview uses the list, without the large Organize sample files.
  if (!import.meta.main) return;
  const dir = join(fake, folder);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, name);
  writeFileSync(path, Buffer.alloc(kb * 1024, fill));
  utimesSync(path, old(daysOld), old(daysOld));
};
for (const [name, kb, days] of [
  ['Figma-126.3.dmg', 9_000, 200],
  ['Zoom.pkg', 6_000, 320],
  ['Notion-4.2.dmg', 8_000, 150],
  ['Halden pitch v1.key', 2_200, 95],
  ['Halden pitch v2.key', 2_300, 90],
  ['Halden pitch v3.key', 2_400, 85],
  ['Halden pitch v4.key', 2_500, 80],
  ['Market stall price list.pdf', 300, 140],
  ['Market stall price list (1).pdf', 300, 139],
  ['Recital rehearsal.mov', 48_000, 400],
  ['Studio walkthrough.mov', 36_000, 260],
  ['Invoice 2041.pdf', 120, 60],
  ['Invoice 2041 (1).pdf', 120, 59],
  ['sourdough-hydration.xlsx', 80, 70]
] as [string, number, number][])
  file('Downloads', name, kb, days, name[0]);
for (let i = 0; i < 18; i++)
  file(
    'Desktop',
    `Screenshot 2026-0${(i % 8) + 1}-1${i % 9} at 10.${10 + i}.2${i % 9}.png`,
    400,
    60 + i * 9,
    String(i % 10)
  );
// More of the list, so every section has something: an overdue commitment, a catch-up from
// before Uuli started, an old ask that is probably handled, and things already done.
const extra: Record<string, unknown>[] = [
  {
    id: 'k20',
    kind: 'ask',
    title: 'Send Ines the invoice for the Fernbank icons',
    who: 'Ines',
    app: 'Messages',
    due: ahead(-1, 17),
    found: ahead(-2, 11, 5),
    committed: true,
    detail: 'Could you send over the invoice for the icon set when you get a sec?',
    reply: 'Yes, will send it tomorrow',
    reply_at: ahead(-2, 11, 9)
  },
  {
    id: 'k21',
    kind: 'ask',
    title: 'Confirm the oven hire for December',
    who: 'Ade',
    app: 'WhatsApp',
    found: ahead(-1, 19, 40),
    catchup: true,
    detail: 'Can you confirm the oven hire for December before they give our slot away?'
  },
  {
    id: 'k22',
    kind: 'ask',
    title: 'Share the studio wifi password with Tomas',
    who: 'Tomas',
    app: 'Slack',
    found: ahead(-12, 9, 30),
    detail: 'Hey, can you share the studio wifi password? I am in on Thursday'
  },
  {
    id: 'k23',
    kind: 'ask',
    title: 'Book the van for Saturday',
    who: 'Ade',
    app: 'WhatsApp',
    found: ahead(-1, 8, 15),
    committed: true,
    status: 'done',
    detail: 'Who is booking the van for Saturday?',
    reply: 'Me, doing it now',
    reply_at: ahead(-1, 8, 16)
  },
  {
    id: 'k24',
    kind: 'remember',
    title: 'Order more rye flour',
    who: 'You',
    app: 'Uuli',
    found: ahead(-1, 20),
    committed: true,
    status: 'done',
    sorter: 'you'
  }
];
for (const k of extra)
  await db.query(
    `insert into keepers (id, kind, title, who, app, conversation, due, status, confidence, found,
       history, sorter, detail, committed, reply, reply_at, catchup)
     values ($1,$2,$3,$4,$5,$6,$7,$8,'heard',$9,'[]'::jsonb,$10,$11,$12,$13,$14,$15)`,
    [
      k.id,
      k.kind,
      k.title,
      k.who,
      k.app,
      `${k.app}:${k.who}`,
      k.due ?? null,
      k.status ?? 'open',
      k.found,
      k.sorter ?? 'ai',
      k.detail ?? null,
      k.committed ?? false,
      k.reply ?? null,
      k.reply_at ?? null,
      k.catchup ?? false
    ]
  );

// Yesterday, briefly, so Your day has another day to open.
const yesterday: [
  string,
  number,
  number,
  string,
  string,
  string,
  string,
  string | null,
  number | null
][] = [
  // id, hour, minute, source, app, kind, title, detail, minutes
  ['y:1', 9, 0, 'apps', 'Figma', 'focus', 'Figma', null, 95],
  [
    'y:2',
    9,
    20,
    'messages',
    'Slack',
    'alert',
    'Marco in #studio-ops',
    'Halden moved the pitch to Thursday at 2',
    null
  ],
  [
    'y:3',
    11,
    10,
    'browser',
    'Google Chrome',
    'visit',
    'Type scales for small screens',
    'fonts.example',
    null
  ],
  ['y:4', 13, 30, 'apps', 'Keynote', 'focus', 'Keynote', null, 52],
  [
    'y:5',
    13,
    45,
    'files',
    'Finder',
    'file',
    'Halden pitch v6.key',
    '~/Documents/Clients/Halden',
    null
  ],
  [
    'y:6',
    16,
    5,
    'messages',
    'WhatsApp',
    'message',
    'Market stall group',
    'Who is booking the van for Saturday?',
    null
  ],
  ['y:7', 16, 30, 'apps', 'Numbers', 'focus', 'Numbers', null, 31]
];
for (const [id, h, m, source, app, kind, title, detail, minutes] of yesterday)
  await db.query(
    `insert into moments (id, at, source, app, kind, title, detail, who, conversation, from_me, minutes)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,false,$10)`,
    [id, at(h, m, -1), source, app, kind, title, detail, null, `${app}:${title}`, minutes]
  );

// She has met Uuli: a short reveal with her first name, so Home can greet her.
await db.query('delete from reveals');
await mem.saveReveal('demo-reveal', 'demo-run', {
  headline: 'You run a small design studio and a weekend bakery stall, and you keep both moving.',
  name: 'Priya',
  observations: [],
  questions: [],
  withheld: [],
  script: [],
  stats: { sources: 3, items: FIXTURE_GRAPH.nodes.length, ms: 5800 },
  generatedBy: 'local',
  createdAt: new Date().toISOString()
});

// What Uuli knows, for the Memory map: the map's own made-up graph.
await mem.upsertNodes(
  FIXTURE_GRAPH.nodes.map((n) => ({
    id: n.id,
    type: n.type,
    label: n.label,
    bucket: n.bucket ?? null,
    source: n.source ?? null,
    weight: n.weight,
    hidden: n.hidden
  }))
);
await mem.upsertEdges(FIXTURE_GRAPH.edges);

// A made-up Claude login in this memory's own folder, with two made-up MCP servers, so Settings
// shows the AI's tools and own-setup rows without reading the real login's files.
const login = join(uuliHome(), 'claude-priya');
if (import.meta.main) {
  mkdirSync(login, { recursive: true });
  writeFileSync(
    join(login, '.claude.json'),
    JSON.stringify(
      {
        mcpServers: {
          'studio-calendar': { type: 'stdio', command: 'studio-calendar-mcp' },
          'bakery-orders': { type: 'stdio', command: 'bakery-orders-mcp' }
        }
      },
      null,
      2
    )
  );
}

// What left for an AI over her day: every kind of request, one that failed, one to Codex, which
// reports no tokens, and what ElevenLabs and her connected AI were sent. Counts only, as the
// ledger keeps them.
const sent: {
  purpose: LedgerPurpose;
  to?: 'claude' | 'codex' | 'elevenlabs' | 'mcp';
  tools?: boolean;
  bytes: number;
  tokens: number | null;
  ok?: boolean;
  ms: number;
  withheld?: Withheld[];
  pieces?: number;
}[] = [
  {
    purpose: 'reveal',
    bytes: 24_310,
    tokens: 15_820,
    ms: 51_200,
    withheld: [{ category: 'health', count: 3 }],
    pieces: 184
  },
  { purpose: 'reveal', bytes: 23_980, tokens: 15_410, ms: 48_900, pieces: 179 },
  { purpose: 'chat', bytes: 6_420, tokens: 4_310, ms: 9_800, pieces: 22 },
  {
    purpose: 'chat',
    bytes: 7_105,
    tokens: 4_880,
    ms: 11_300,
    withheld: [{ category: 'money', count: 1 }],
    pieces: 25
  },
  { purpose: 'chat', tools: true, bytes: 6_990, tokens: 6_240, ms: 21_400, pieces: 24 },
  { purpose: 'chat', bytes: 5_870, tokens: 3_960, ms: 8_700, pieces: 19 },
  { purpose: 'chat', bytes: 6_215, tokens: 4_105, ms: 10_100, pieces: 21 },
  { purpose: 'chat', bytes: 4_930, tokens: 3_520, ms: 7_600, pieces: 16 },
  { purpose: 'chat', bytes: 6_640, tokens: 4_470, ms: 9_300, pieces: 23 },
  { purpose: 'chat', to: 'codex', bytes: 6_080, tokens: null, ms: 14_200, pieces: 20 },
  { purpose: 'panel', bytes: 3_210, tokens: 2_140, ms: 5_400, pieces: 12 },
  { purpose: 'panel', bytes: 2_980, tokens: 1_990, ms: 4_900, pieces: 11 },
  { purpose: 'panel', bytes: 3_350, tokens: null, ok: false, ms: 60_000, pieces: 12 },
  { purpose: 'make', tools: true, bytes: 8_740, tokens: 7_830, ms: 26_500, pieces: 30 },
  { purpose: 'make', bytes: 8_120, tokens: 6_210, ms: 19_800, pieces: 28 },
  { purpose: 'mirror', bytes: 12_400, tokens: 8_950, ms: 31_200 },
  { purpose: 'mirror', bytes: 12_610, tokens: 9_020, ms: 29_700 },
  { purpose: 'change', bytes: 1_840, tokens: 1_230, ms: 3_900 },
  { purpose: 'change', tools: true, bytes: 1_920, tokens: 2_870, ms: 8_100 },
  { purpose: 'sort', bytes: 2_460, tokens: 1_610, ms: 4_200 },
  {
    purpose: 'sort',
    bytes: 2_730,
    tokens: 1_780,
    ms: 4_600,
    withheld: [{ category: 'location', count: 1 }]
  },
  { purpose: 'sort', bytes: 2_310, tokens: 1_540, ms: 3_800 },
  { purpose: 'guide', bytes: 9_870, tokens: 6_730, ms: 22_400 },
  { purpose: 'guide-fix', bytes: 4_120, tokens: 2_980, ms: 9_600 },
  { purpose: 'speech', to: 'elevenlabs', bytes: 412, tokens: null, ms: 1_300 },
  { purpose: 'speech', to: 'elevenlabs', bytes: 389, tokens: null, ms: 1_200 },
  { purpose: 'voice-list', to: 'elevenlabs', bytes: 0, tokens: null, ms: 600 },
  { purpose: 'mcp:who_am_i', to: 'mcp', bytes: 3_960, tokens: null, ms: 180, pieces: 18 },
  { purpose: 'mcp:search_thoughts', to: 'mcp', bytes: 2_740, tokens: null, ms: 140, pieces: 9 }
];
for (const s of sent) {
  const to = s.to ?? 'claude';
  const id = await mem.startEgress({
    purpose: s.purpose,
    to,
    profile: to === 'claude' ? basename(login) : null,
    model: null,
    tools: s.tools ?? false,
    bytes: s.bytes,
    withheld: s.withheld ?? [],
    pieces: s.pieces ?? null
  });
  await mem.finishEgress(id, { ok: s.ok ?? true, tokens: s.tokens, ms: s.ms });
}

if (import.meta.main)
  await mem.setSetting('access', {
    sources: { apps: true, browser: true, files: true },
    folders: [join(fake, 'Downloads'), join(fake, 'Desktop')],
    agent: { cli: 'claude', profileDir: login },
    deep: {
      documents: false,
      searches: true,
      aiPrompts: false,
      fullDisk: true,
      messages: true,
      calendar: true
    }
  });

// Uuli's ideas, as a look after her reveal would leave them, so Home shows the idea card.
const idea = (
  title: string,
  button: string,
  why: string,
  does: string,
  rest: {
    fact?: { value: string; label: string };
    bucket?: string;
    minutes?: number;
    guess?: boolean;
    needs?: string[];
  } = {}
) => ({
  id: ideaId(title),
  title,
  button,
  why,
  does,
  start: { kind: 'chat', ask: `${button}.` },
  needs: rest.needs ?? [],
  items: [],
  guess: rest.guess ?? false,
  restsOn: [],
  ...(rest.fact ? { fact: rest.fact } : {}),
  ...(rest.bucket ? { bucket: rest.bucket } : {}),
  ...(rest.minutes ? { minutes: rest.minutes } : {})
});
await mem.setSetting('ideas', {
  at: new Date().toISOString(),
  ideas: [
    idea(
      'Turn your Halden notes into a client brief',
      'Draft the brief',
      'You opened 9 Halden notes this week and the review is on Thursday, with no brief yet.',
      'Uuli drafts a two-page brief from the notes and puts it in Uuli Drafts.',
      { fact: { value: '9', label: 'Halden notes this week' }, bucket: 'The studio', minutes: 40 }
    ),
    idea(
      'Make a reusable bake sheet for market Saturdays',
      'Make the sheet',
      'You wrote the same loaf counts by hand for the last 4 markets.',
      'Uuli makes one spreadsheet with your loaves, counts and prices, in Documents.',
      {
        fact: { value: '4', label: 'markets planned by hand' },
        bucket: 'The bakery stall',
        minutes: 25,
        needs: ['liveWrites']
      }
    ),
    idea(
      'Want help planning the trip to Lisbon?',
      'Yes, plan it',
      'Dana’s wedding is in Lisbon in 7 weeks, and you have looked at flights twice.',
      'Uuli writes a plan: flights to compare, where to stay, and what to book first.',
      { fact: { value: '7 weeks', label: 'until Dana’s wedding' }, guess: true }
    )
  ]
});

if (import.meta.main) {
  await mem.setSetting('watch', {
    on: true,
    pausedUntil: null,
    aiSort: false,
    lastSweep: new Date().toISOString()
  } satisfies WatchState);
  // Home's "Due soon" marks, as the ability's own clock would leave them.
  await runAbilities();
  const marks = await mem.notes(new Date());
  console.log(`Seeded an invented day into ${uuliHome()}`);
  console.log(`Ledger rows: ${(await mem.egress({ limit: 1_000 })).length}`);
  console.log(`Due soon (${marks.length}): ${marks.map((n) => n.text).join('; ')}`);
  process.exit(0);
}
