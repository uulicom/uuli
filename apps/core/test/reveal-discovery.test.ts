import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AccessChoice, SourceKind, Topic } from '@uuli/contract';
import type { Scene } from '#lib/server/reveal/discovery.ts';
import { useThrowawayHome } from './home.ts';

useThrowawayHome('reveal-discovery', { closeMemory: true, scan: true });
const { discover, sampleScenes } = await import('#lib/server/reveal/discovery.ts');
const { scanSources, sentScenes, studyEvidence, scanScenes, recipientsOf } =
  await import('#lib/server/reveal/study.ts');
const { memory } = await import('@uuli/memory');
const { splitWords } = await import('#lib/reveal/voice.ts');
const { writeReveal, PORTRAIT_SYSTEM } = await import('#lib/server/reveal/write.ts');
const { useCliRunner } = await import('#lib/server/ai/run.ts');
const { fakeCli } = await import('./fake-cli.ts');

const now = new Date(2026, 10, 25, 12);
function scene(
  id: string,
  weeks: number,
  source: SourceKind = 'messages',
  text = 'a kiln with glaze ' + id
): Scene {
  return {
    id,
    item: id,
    group: 'a',
    kind: source === 'messages' ? 'message' : source === 'git' ? 'commit' : 'doc',
    at: new Date(2026, 10, 25 - weeks * 7, 12),
    source,
    title: '',
    text,
    from_me: source === 'messages' ? true : null,
    who: null
  };
}
const vectors = async (texts: string[]) => texts.map(() => [1, 0]);
const cluster: Parameters<typeof discover>[1] = async (rows) => {
  const work = rows[0].source === 'git';
  return [
    {
      members: rows.map((r) => r.id),
      keywords: work ? ['exporter', 'captions'] : ['kiln', 'glaze']
    } as Topic
  ];
};

test('busy weeks, long files and one busy conversation cannot crowd out the rest', () => {
  const rows = [
    ...Array.from({ length: 100 }, (_, i) => scene('a' + i, 0)),
    { ...scene('b', 0), group: 'b' },
    scene('e', 11),
    scene('f', 5)
  ];
  assert.deepEqual(
    sampleScenes(rows, 4).map((r) => r.id),
    ['a0', 'f', 'e', 'b']
  );
  assert.equal(
    sampleScenes(
      [
        { ...scene('doc', 1), item: 'doc' },
        { ...scene('doc-2', 1), item: 'doc' }
      ],
      10
    ).length,
    1
  );
});

test('an older passage outside the first sample can complete the pattern, once', async () => {
  const rows = [
    scene('a', 0),
    scene('b', 1),
    scene('c', 2, 'files', 'amber kiln glaze notes'),
    { ...scene('d', 2, 'files', 'floor plan'), item: 'c', id: 'aaa' }
  ];
  assert.deepEqual(
    sampleScenes(
      rows.filter((r) => r.source === 'files'),
      800
    ).map((r) => r.id),
    ['aaa']
  );
  const out = await discover(rows, cluster, vectors);
  assert.equal(out.length, 1);
  assert.equal(out[0].rows.filter((r) => r.id === 'c').length, 1);
  assert.equal(
    (await discover([scene('a', 0), scene('b', 0), scene('c', 0)], cluster, vectors)).length,
    0
  );
  assert.equal((await discover([], cluster, vectors)).length, 0);
});

const access: AccessChoice = {
  sources: { messages: true, git: true, files: true },
  deep: { documents: false, searches: false, aiPrompts: false, messages: true, fullDisk: false },
  folders: [],
  agent: { cli: 'claude' }
};
test('the sample respects switches and only reads dated sent messages within the window', async () => {
  const mem = await memory();
  assert.deepEqual(scanSources(access), {
    git: true,
    files: false,
    agents: false,
    browser: false,
    calendar: false
  });
  await mem.upsertPassages(
    [
      scene('yes', 0),
      scene('in', 0),
      scene('old', 14),
      scene('future', -1),
      scene('mail', 2, 'mail')
    ].map((r) => ({
      ...r,
      kind: 'message',
      app: 'Chat',
      conversation: 'one',
      title: 'Chat, with Pops',
      text: 'Can you save the glaze for the kiln?',
      at: r.at.toISOString(),
      from_me: r.id !== 'in'
    }))
  );
  assert.deepEqual(
    (await sentScenes(mem.db, access, now)).map((r) => r.id),
    ['yes']
  );
  const [sent] = await sentScenes(mem.db, access, now);
  assert.equal(sent.direct, true);
  assert.equal(sent.group, 'Chat:one');
  assert.equal(sent.title, '');
  assert.deepEqual(await sentScenes(mem.db, { ...access, sources: {} }, now), []);
  assert.deepEqual(await sentScenes(mem.db, { ...access, deep: undefined }, now), []);
});

test('a project keeps its name and agent credit, and a change has no assumed writer', async () => {
  const [r] = await scanScenes(
    [
      {
        source: 'git',
        kind: 'commit',
        key: '123',
        label: 'Update',
        text: 'change',
        weight: 1,
        body: 'Add captions to the exporter',
        at: now.toISOString(),
        facts: { repo: 'Waveglass', agent: true }
      }
    ],
    now
  );
  assert.match(r.title, /Waveglass.*AI agent/);
  assert.equal(r.from_me, null);
});

test('the writer sees separate work and personal examples fenced, with verified dates and sources', async () => {
  const mem = await memory();
  await mem.setSetting('access', { ...access, aiReadsText: true });
  const work = [0, 1, 2].map((i) => scene('w' + i, i, 'git', 'exporter captions change ' + i));
  const threads = await discover(
    [...work, scene('p', 0), scene('q', 2), scene('r', 4)],

    cluster,
    vectors
  );
  assert.deepEqual(
    threads.map((t) => t.origin),
    ['git', 'messages']
  );
  const direct = threads[1].rows;
  direct[0].direct = true;
  direct[1].direct = true;
  direct[1].group = 'another';
  const study = studyEvidence(
    {
      packs: [],
      profile: [],
      chars: 0,
      scanned: 6,
      ms: { scan: 0, build: 0 },
      withheld: [],
      cites: {},
      momentTags: []
    },
    threads,
    new Map(),
    new Map([
      ['a', { label: 'contact 31', persons: ['e:rio'] }],
      ['another', { label: 'contact 32', persons: ['e:jules'] }]
    ])
  );
  const truth = (subject: string, refs: number[]) => ({
    subject,
    spoken: subject,
    confidence: 'medium',
    because: refs.map((ref) => ({ ref, source: 'browser', when: 'wrong', detail: 'shown' }))
  });
  const fake = fakeCli(() => ({
    value: {
      open: 'You tune the captions.',
      lead: 1,
      ask: 'Which next?',
      suggestions: [],
      close: 'Let me help plan the next firing.',
      chapters: [
        {
          id: 'work',
          title: 'Captions',
          opener: '',
          truths: [truth('Captions', [1, 2, 3, 4]), truth('Invented', [1, 6])]
        },
        {
          id: 'love',
          title: 'Glaze',
          opener: '',
          truths: [{ ...truth('Glaze', [5, 6, 7, 8]), about: ['P1', 'P3'] }]
        }
      ],
      headline: [{ sentence: 'You tune the captions.', rests_on: ['work-1'] }]
    }
  }));
  useCliRunner(fake.runner);
  try {
    const written = await writeReveal(access.agent!, study.evidence.portrait, { study, now });
    assert.equal(fake.runs.length, 1);
    const { args } = fake.runs[0];
    const system = args[args.indexOf('--system-prompt') + 1];
    assert.match(system, /500 to 700 spoken words/);
    assert.match(system, /12 to 18 distinct observations/);
    assert.match(system, /Speak as Uuli in the first person/);
    assert.match(system, /overlooked strength, or a possible blind spot/);
    assert.match(system, /leave room to disagree/);
    assert.doesNotMatch(system, /130 to 190|two or three chapters|one short story/i);
    assert.match(PORTRAIT_SYSTEM, /130 to 190/);
    assert.doesNotMatch(PORTRAIT_SYSTEM, /500 to 700/);
    assert.match(fake.runs[0].input, /example 6, subject 5[^\n]*sent to contact 31 \[P1\]/);
    assert.match(fake.runs[0].input, /example 7, subject 5[^\n]*sent to contact 32 \[P2\]/);
    assert.equal(fake.runs[0].input.match(/sent to contact/g)?.length, 2);
    assert.deepEqual(written?.reveal.observations[1].about, ['e:rio']);
    assert.equal(written?.reveal.script.at(-1)?.text, "I'm here to help plan the next firing.");
    assert.match(fake.runs[0].input, /example 2, subject 1/);
    assert.match(fake.runs[0].input, /writer not known\] <their_words_\w+>.*exporter/s);
    assert.match(fake.runs[0].input, /the user sent\] <their_words_\w+>.*kiln/s);
    assert.deepEqual(
      written?.reveal.observations.map((o) => o.claim),
      ['Captions', 'Glaze']
    );
    assert.ok(
      written?.reveal.observations[0].evidence.some(
        (e) => e.source === 'git' && e.detail.includes('2026-11-25')
      )
    );
    assert.equal(written?.reveal.headline, 'You tune the captions.');
    assert.equal(written?.reveal.observations[0].evidence.length, 3);
  } finally {
    useCliRunner(null);
  }
});

test('a broad study can keep a full story with three supported Mirror insights', async () => {
  const mem = await memory();
  const agent = { cli: 'codex' } as const;
  await mem.setSetting('access', { ...access, agent, aiReadsText: true });
  const rows = Array.from({ length: 22 }, (_, i) => {
    const word = 'exporter' + String.fromCharCode(97 + i);
    return [0, 1, 2].map((w) =>
      scene(
        word + '-' + w,
        w,
        i < 6 ? 'messages' : i < 12 ? 'files' : 'git',
        word + ' ' + w + ' ' + 'studio notes '.repeat(34)
      )
    );
  }).flat();
  const threads = await discover(
    rows,

    async (sample) =>
      [...Map.groupBy(sample, (r) => r.id.split('-')[0])].map(
        ([word, group]) => ({ members: group.map((r) => r.id), keywords: [word] }) as Topic
      ),
    vectors
  );
  assert.equal(threads.length, 20);
  assert.equal(threads.filter((t) => t.origin === 'files').length, 6);
  for (const t of threads) {
    assert.equal(t.rows.length, 3);
    for (const r of t.rows) r.title = 'studio '.repeat(14);
  }
  const study = studyEvidence(
    {
      packs: [],
      profile: [],
      chars: 0,
      scanned: rows.length,
      ms: { scan: 0, build: 0 },
      withheld: [],
      cites: {},
      momentTags: []
    },
    threads,
    new Map()
  );
  const passages = study.evidence.portrait.packs.flatMap((p) => p.lines.filter((l) => l.passage));
  assert.equal(passages.length, 60);
  assert.ok(passages.reduce((n, l) => n + l.text.length, 0) <= 30_000);
  assert.match(passages[0].text, /studio notes/);
  const truth = (subject: string, refs: number[], rests_on: string[] = []) => ({
    subject,
    spoken:
      'In ' +
      subject +
      ', you return to the studio to see how the new glaze has settled. You make a small change to the mix and leave a note for the next firing.',
    confidence: 'high',
    rests_on,
    because: refs.map((ref) => ({ ref, source: 'git', when: 'today', detail: 'studio notes' }))
  });
  const sceneAt = (n: number) =>
    truth(
      'draft ' + n,
      [1, 2, 3, 4].map((ref) => ref + 4 * n)
    );
  const chapters = ['people', 'work', 'love', 'becoming'].map((id, i) => ({
    id,
    title: id,
    opener: '',
    truths: Array.from({ length: i === 3 ? 3 : 4 }, (_, j) => sceneAt(i * 4 + j))
  }));
  // Remove a repeat even when relabeled and given different examples.
  chapters[0].truths.splice(1, 0, { ...sceneAt(16), spoken: sceneAt(0).spoken.toUpperCase() });
  chapters.push({
    id: 'mirror',
    title: 'Mirror',
    opener: '',
    truths: [
      truth('same chapter', [1, 5], ['people-1', 'people-3']),
      truth('extra subject', [1, 17, 33], ['people-1', 'work-1', 'love-1']),
      truth('wrong link', [1, 21], ['people-1', 'work-1']),
      truth('one', [1, 17], ['people-1', 'work-1']),
      truth('same pair again', [17, 1], ['work-1', 'people-1']),
      truth('two', [5, 21], ['people-3', 'work-2']),
      truth('three', [33, 49], ['love-1', 'becoming-1'])
    ]
  });
  const fake = fakeCli(() => ({
    value: {
      open: 'You are back in the studio.',
      lead: 1,
      ask: 'What comes next?',
      suggestions: [],
      close: "I'm here to help plan the next firing.",
      chapters,
      headline: []
    }
  }));
  useCliRunner(fake.runner);
  try {
    const written = await writeReveal(agent, study.evidence.portrait, { study, now });
    assert.ok(written);
    assert.equal(written.reveal.generatedBy, 'codex');
    assert.equal(fake.runs[0].args[0], 'app-server');
    assert.equal(fake.runs[0].chatInput?.effort, 'low');
    assert.equal(fake.runs[0].ms, 300_000);
    assert.ok(fake.runs[0].args.includes('web_search="disabled"'));
    assert.equal(written.reveal.chapters?.length, 5);
    assert.equal(written.reveal.observations.length, 18);
    const words = written.reveal.script.reduce((n, b) => n + splitWords(b.text).length, 0);
    assert.ok(words >= 500 && words <= 700);
    assert.equal(written.mirror.length, 3);
    assert.equal(written.reveal.chapters?.at(-1)?.title, 'The Mirror');
    const mirror = written.reveal.script.filter((b) => b.chapterId === 'mirror');
    assert.deepEqual(
      mirror.map((b) => b.kind),
      ['chapter', 'observation', 'observation', 'observation']
    );
    assert.equal(mirror[0].text, 'I call this the Mirror.');
    assert.deepEqual(written.mirror[1].lines, ['mirror-2', 'people-2', 'work-2']);
    assert.deepEqual(
      written.reveal.observations.slice(-3).map((o) => o.claim.split(',')[0]),
      ['In one', 'In two', 'In three']
    );
    const complete = {
      ...chapters[0],
      opener_rests_on: [],
      truths: [sceneAt(0), truth('unsupported', [90001])]
    };
    const delta = '{"chapters":[' + JSON.stringify(complete) + ',{"title":"cut';
    const interrupted = fakeCli(() => ({
      timedOut: true,
      stream: [{ type: 'item.updated', item: { type: 'agent_message' }, delta }]
    }));
    useCliRunner(interrupted.runner);
    const recovered = await writeReveal(agent, study.evidence.portrait, { study, now });
    assert.equal(recovered?.reveal.chapters?.length, 1);
    assert.equal(recovered?.reveal.observations.length, 1);
    assert.equal(recovered?.reveal.observations[0].claim, sceneAt(0).spoken);
  } finally {
    useCliRunner(null);
  }
});

test('a sustained project can surface even when each feature happened only once', async () => {
  const rows = [
    'Faster captions for shared films',
    'Restore lost edits',
    'Keep theme preferences on upgrade'
  ].map((text, i) => ({
    ...scene(String(i), i, 'git', text),
    title: 'Waveglass',
    group: 'Waveglass'
  }));
  const out = await discover(rows, async () => [], vectors);
  assert.equal(out.length, 1);
  assert.equal(out[0].project, true);
  assert.equal(out[0].rows.length, 3);
});

test('matching words without matching meaning do not complete a topic', async () => {
  const rows = [
    scene('a', 0),
    scene('b', 1),
    scene('c', 2, 'files', 'kiln glaze as names on a map')
  ];
  const out = await discover(rows, cluster, async (texts) =>
    texts.map((text) => (text.includes('map') ? [0, 1] : [1, 0]))
  );
  assert.equal(out.length, 0);
});
test('an excerpt follows a match deep in a file and stays within the passage budget', async () => {
  const rows = [
    scene('a', 0),
    scene('b', 1),
    scene('c', 2, 'files', 'notes '.repeat(130) + 'the kiln glaze cracked')
  ];
  const [thread] = await discover(rows, cluster, vectors);
  const file = thread.rows.find((r) => r.source === 'files')!;
  assert.ok(file.text.length <= 400);
  assert.match(file.text, /kiln glaze/);
});

test('only selected, allowed direct contacts are labeled through the name gate', async () => {
  const person = {
    who: 'Rio',
    nameSource: 'contacts' as const,
    directGroups: ['Chat:one', 'Other:one'],
    persons: ['e:rio']
  };
  const selected = await recipientsOf(
    new Set(['Chat:one', 'Chat:two', 'Chat:three', 'Chat:four', 'Chat:five']),
    [
      person,
      { ...person, who: 'Pops', nameSource: 'chat', directGroups: ['Chat:two'] },
      { ...person, nameSource: 'conflicting-cards', directGroups: ['Chat:three'] },
      { ...person, who: 'Lee', directGroups: ['Chat:four'] },
      { ...person, who: 'Jo', directGroups: ['Chat:five'] }
    ],
    {
      keep: async (lines) => lines.filter((l) => l.text !== 'Lee'),
      name: (n) => (n === 'Jo' ? 'a contact' : 'contact 31')
    }
  );
  assert.deepEqual([...selected], [['Chat:one', { label: 'contact 31', persons: ['e:rio'] }]]);
});

test('writer failures keep only a reason and distinguish sign-in, empty and rejected chapters', async () => {
  const mem = await memory();
  await mem.setSetting('access', { ...access, aiReadsText: true });
  const chapter = {
    id: 'work',
    title: 'Workshop',
    opener: '',
    truths: [{ spoken: 'A test claim.', because: [{ ref: 92 }], confidence: 'medium' }]
  };
  for (const [answer, reason] of [
    [
      {
        code: 1,
        stdout: JSON.stringify({
          type: 'result',
          is_error: true,
          result: 'Not logged in. Please run /login. Private detail.'
        })
      },
      'sign-in'
    ],
    [{ code: 1 }, 'failed'],
    [{ timedOut: true }, 'timeout'],
    [{ stdout: 'invalid' }, 'unreadable'],
    [{ value: { chapters: [] } }, 'empty'],
    [{ value: { chapters: [chapter] } }, 'rejected']
  ] as const) {
    const fake = fakeCli(() => answer);
    useCliRunner(fake.runner);
    const reasons: string[] = [];
    try {
      const out = await writeReveal(
        access.agent!,
        {
          profile: [],
          packs: [],
          chars: 0,
          scanned: 0,
          ms: { scan: 0, build: 0 },
          withheld: [],
          cites: {},
          momentTags: []
        },
        { onFailure: (r) => reasons.push(r) }
      );
      assert.equal(out, null);
      assert.deepEqual(reasons, [reason]);
    } finally {
      useCliRunner(null);
    }
  }
});
