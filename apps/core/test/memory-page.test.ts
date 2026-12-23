// What Memory and See what I know show a person: one entry for a thing seen again and again,
// everything the map holds listed by where it was seen, and a claim's line said from its sources,
// never a note for developers. Pure: no memory, no AI. Every name is made up.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { MemoryEdge, MemoryNode } from '@uuli/contract';
import { concluded, seenOn, timesLine } from '#lib/memory/known.ts';
import { oneEach } from '#lib/memory-map/repeats.ts';
import { spaceHeadings } from '#lib/memory-map/renderer.ts';
import { sourcesLine, whyLine } from '#lib/reveal/sources.ts';
import { assemble } from '#lib/server/reveal/write.ts';

test('Fit shares the available space across all seven headings after a short window resize', () => {
  // Measured centres and approximate text widths in the 540 × 270 embedded map.
  const regions = [
    [215, 55, 75],
    [271, 48, 51],
    [320, 65, 79],
    [187, 168, 130],
    [228, 201, 44],
    [279, 207, 82],
    [346, 195, 58]
  ];
  const labels = regions.map(([x, y, width]) => ({ x, y, width }));
  spaceHeadings(labels, 540);
  assert.equal(labels.length, 7);
  for (const [i, a] of labels.entries()) {
    assert.ok(Math.abs(a.x - regions[i][0]) < 30);
    assert.equal(a.y, regions[i][1]);
    for (const b of labels.slice(i + 1)) {
      if (Math.abs(a.y - b.y) < 16) assert.ok(Math.abs(a.x - b.x) >= (a.width + b.width) / 2 + 8);
    }
  }
  const reversed = [...regions].reverse().map(([x, y, width]) => ({ x, y, width }));
  spaceHeadings(reversed, 540);
  assert.deepEqual(reversed.reverse(), labels);
});

const node = (id: string, over: Partial<MemoryNode> = {}): MemoryNode => ({
  id,
  type: 'item',
  label: 'Harbour standup',
  source: 'calendar',
  bucket: 'people',
  weight: 1,
  hidden: false,
  ...over
});
const edge = (from: string, to: string, kind = 'in-bucket'): MemoryEdge => ({
  from,
  to,
  kind,
  weight: 1
});

test('a meeting seen 3 times is one entry with its count, in the area most of them are in', () => {
  const nodes = [
    node('a', { bucket: 'tools', weight: 2 }),
    node('b'),
    node('c', { label: 'harbour standup ' }),
    node('d', { label: 'Harbour standup', source: 'messages' }),
    node('b:people', { type: 'bucket', label: 'Communication', source: undefined }),
    node('b:tools', { type: 'bucket', label: 'Tools', bucket: 'tools', source: undefined })
  ];
  const edges = [edge('a', 'b:tools'), edge('b', 'b:people'), edge('c', 'b:people')];
  const one = oneEach(nodes, edges);
  assert.deepEqual(
    one.nodes.map((n) => [n.id, n.bucket, n.times]),
    [
      ['a', 'people', 3],
      ['d', 'people', undefined],
      ['b:people', 'people', undefined],
      ['b:tools', 'tools', undefined]
    ]
  );
  // Edges move to the one kept, once each, and only to its own area.
  assert.deepEqual(
    one.edges.map((e) => `${e.from}>${e.to}`),
    ['a>b:people']
  );
  // Nothing repeats: the graph comes back as it was.
  const single = oneEach([node('x')], [edge('x', 'b:people')]);
  assert.equal(single.nodes[0].times, undefined);
});

test('Memory lists what Uuli has seen by where, and what it worked out', () => {
  const graph = {
    nodes: [
      node('m1', { label: 'Yara Haddad', source: 'messages', weight: 3 }),
      node('m2', { label: 'Ollie', source: 'messages', weight: 5 }),
      { ...node('c1', { weight: 1 }), times: 36 },
      node('w1', { label: 'climbshop.example', source: 'browser' }),
      node('o1', { type: 'observation', label: 'You climb on Saturdays.', weight: 2 }),
      node('t1', { type: 'topic', label: 'bouldering' })
    ],
    edges: [],
    kept: 6,
    perBucket: {}
  };
  const seen = seenOn(graph);
  assert.deepEqual(
    seen.map((g) => [g.source, g.things.map((t) => (t.times ? `${t.name} ${t.times}` : t.name))]),
    [
      ['messages', ['Ollie', 'Yara Haddad']],
      ['calendar', ['Harbour standup 36']],
      ['browser', ['climbshop.example']]
    ]
  );
  assert.deepEqual(
    concluded(graph).map((t) => t.name),
    ['You climb on Saturdays.']
  );
  assert.equal(
    timesLine(36, '2026-11-02T09:15:00Z', '2026-12-16T09:15:00Z'),
    '36 times, from Nov 2 to Dec 16.'
  );
  assert.equal(timesLine(1), '');
});

test('a file shows once, with the folder it is in, and a folder count never reads as its heading', () => {
  // A blind run, 8 Dec: "Downloads" sat before "Mum 80th ideas.txt" and read as where it was.
  const file = (id: string, label: string, where: string) => ({
    ...node(id, { label, source: 'files' }),
    where
  });
  const count = (id: string, label: string, weight: number) => ({
    ...node(id, { label, source: 'files', weight }),
    summary: true as const
  });
  const graph = {
    nodes: [
      count('f-docs', 'Documents', 4),
      count('f-dl', 'Downloads', 1),
      file('f1', 'Gran 90th ideas.txt', 'Documents/Gran'),
      file('f2', 'Notes.txt', 'Documents/Work'),
      file('f3', 'Notes.txt', 'Documents/Allotment')
    ],
    edges: [],
    kept: 5,
    perBucket: {}
  };
  const one = oneEach(graph.nodes, []);
  assert.equal(one.nodes.length, 5, 'two files of one name in two folders stay two');
  const seen = seenOn({ ...graph, nodes: one.nodes });
  assert.deepEqual(
    seen.map((g) => g.things.map((t) => `${t.name} in ${t.where}`)),
    [
      [
        'Gran 90th ideas.txt in Documents/Gran',
        'Notes.txt in Documents/Work',
        'Notes.txt in Documents/Allotment'
      ]
    ]
  );
});

test('a claim says where it came from, never that it came from the reveal lab', () => {
  assert.equal(sourcesLine(['calendar', 'messages', 'calendar']), 'Calendar and Messages agree.');
  assert.equal(sourcesLine(['git']), 'From Git history.');
  // A reveal kept from before still shows its sources in place of the note.
  assert.equal(
    whyLine({
      why: 'What Uuli understands, from the reveal lab.',
      evidence: [{ source: 'messages', detail: 'x' }]
    }),
    'From Messages.'
  );
  const reveal = assemble(null, {
    chapters: [
      {
        id: 'people',
        title: 'The ones you show up for',
        opener: 'Here they are.',
        truths: [
          {
            spoken: 'You answer Yara first.',
            confidence: 'high',
            because: [
              { source: 'messages', when: 'Nov', detail: '40 messages' },
              { source: 'calendar', when: 'Nov', detail: '3 dinners' }
            ]
          }
        ]
      }
    ],
    focus: { ask: 'What next?', options: ['A', 'B'] },
    close: 'That is you.'
  });
  assert.deepEqual(
    reveal.observations.map((o) => o.why),
    ['Messages and Calendar agree.']
  );
});
