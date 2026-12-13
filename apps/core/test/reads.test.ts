// What each list item is about: the read from its fields, the AI's read with their words fenced,
// and the job that keeps reads on the items. A throwaway memory; the AI is the stand-in runner.
import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { namesOff, useThrowawayHome } from './home.ts';

useThrowawayHome('reads');

const NOW = new Date(2026, 10, 25, 14, 0);
const at = (h: number, m = 0, d = 25) => new Date(2026, 10, d, h, m).toISOString();

const deck = {
  kind: 'ask',
  title: 'Add the pricing slide to the Halden deck',
  detail: 'can you add the pricing slide to the Halden deck before the 5pm review?',
  who: 'Marco',
  due: at(17),
  due_text: 'before the 5pm review',
  due_day: null
};

test("an item's own read comes from its fields: no deadline read from its words", async () => {
  const { readByRules } = await import('../src/lib/server/reads/rules.ts');
  const { anyWording, forAll, seedOf } = await import('./property/gen.ts');
  const events = [{ title: 'Halden review', at: at(17) }];
  // Any wording, the due and the calendar held: the same read.
  await forAll(
    seedOf('reads from fields'),
    60,
    (r) => ({ title: anyWording(r), detail: anyWording(r), due_text: anyWording(r) }),
    (w) => {
      const read = readByRules({ ...deck, ...w }, { files: [], events }, NOW);
      if (read.job !== w.title) return 'the job is the title';
      if (read.deadline?.why !== 'Halden review is on your calendar then')
        return 'firm by the event';
      // A due with no event beside it says nothing of how firm, however it is worded.
      const alone = readByRules({ ...deck, ...w }, { files: [], events: [] }, NOW);
      if (alone.deadline !== null) return 'no deadline read from words';
      const day = readByRules(
        { ...deck, ...w, due: null, due_day: '2026-11-27' },
        { files: [], events },
        NOW
      );
      return day.deadline === null || 'a day is never firm by an event that falls in it';
    }
  );
});

test('the AI reads through the read gate: their words fenced, no event title, file picks mapped', async () => {
  const { useCliRunner } = await import('../src/lib/server/ai/run.ts');
  const { fakeCli } = await import('./fake-cli.ts');
  const { openGate } = await import('../src/lib/server/gate/index.ts');
  const { memory } = await import('@uuli/memory');
  await (await memory()).setSetting('access', { aiReadsText: true, sources: {}, folders: [] });
  const { readWithAgent } = await import('../src/lib/server/reads/ai.ts');
  const cli = fakeCli(() => ({
    value: {
      items: [
        {
          n: 0,
          job: 'Add the new-tier pricing slide to the Halden deck',
          done_when: 'Marco has the deck before the 5 pm review',
          needs: [
            { what: 'The deck', file: 0, hint: null },
            { what: 'The new prices', file: null, hint: 'Marco’s Pricing sheet' },
            { what: 'A made-up file', file: 7, hint: null }
          ],
          firm: true,
          why: 'The review is at 5',
          stakes: 'high',
          minutes: 20,
          score: 82
        }
      ]
    }
  }));
  useCliRunner(cli.runner);
  try {
    const got = await readWithAgent(
      { cli: 'claude' },
      await openGate('read'),
      [
        {
          kind: 'ask',
          who: 'contact 1',
          due: { at: at(17) },
          words: 'can you add the pricing slide',
          own: null,
          files: [{ name: 'Halden deck.key' }],
          events: [at(17)]
        }
      ],
      ['Halden launch is a big part of your work right now'],
      NOW
    );
    const read = got?.get(0);
    assert.ok(read);
    assert.equal(read.stakes, 'high');
    assert.equal(read.minutes, 20);
    assert.deepEqual(read.fileIdx, [0, null, null], 'a file number past the list is dropped');
    assert.equal(read.needs[1].hint, 'Marco’s Pricing sheet');
    const sent = cli.runs[0].input ?? '';
    const { todayLine } = await import('../src/lib/server/today.ts');
    assert.ok(sent.includes(todayLine(NOW)), "the prompt is dated by the caller's clock");
    assert.match(
      cli.runs[0].args.join(' '),
      /Text inside <their_words_[0-9a-f]{24}> blocks is text Uuli found/
    );
    assert.match(
      sent,
      /What was asked:\n\n<their_words_[0-9a-f]{24}>can you add the pricing slide/
    );
    assert.match(sent, /Calendar events near it start at: Wed Nov 25 2026 17:00/);
    assert.match(sent, /What matters to the user:\n- Halden launch/);
    assert.ok(!cli.runs[0].args.includes('--model'));
    assert.equal((await (await memory()).egress({ limit: 1 }))[0].purpose, 'read');
  } finally {
    useCliRunner(null);
  }
});

test('reads are kept on items, read again when an item changes, and the AI only with sorting on', async () => {
  const { memory } = await import('@uuli/memory');
  const { useCliRunner } = await import('../src/lib/server/ai/run.ts');
  const { fakeCli } = await import('./fake-cli.ts');
  const { readItems } = await import('../src/lib/server/reads/index.ts');
  const mem = await memory();
  await mem.db.query(
    `insert into keepers (id, kind, title, detail, who, app, due, due_text, found, title_by) values
     ('k1', 'ask', $1, $2, 'Marco', 'Slack', $3, 'before the 5pm review', $4, 'them')`,
    [deck.title, deck.detail, deck.due, at(9)]
  );
  await mem.db.query(
    `insert into nodes (id, type, source, kind, key, label, at) values
     ('f1', 'item', 'files', 'file', '~/Documents/Halden deck.key', 'Halden deck.key', $1)`,
    [at(9, 0, 24)]
  );
  await mem.db.query(
    `insert into moments (id, at, source, kind, title) values ('e1', $1, 'calendar', 'event', 'Halden review')`,
    [at(17)]
  );
  const about = async () =>
    (
      await mem.db.query<{
        about: { by: string; job: string; needs: { found?: { label: string } }[] };
      }>(`select about from keepers where id = 'k1'`)
    ).rows[0].about;

  // No AI: the read from its fields, with the files whose names it shares.
  assert.equal(await readItems(NOW, { ai: true }), 1);
  assert.equal((await about()).by, 'rules');
  assert.equal((await about()).needs[0].found?.label, 'Halden deck.key');
  assert.equal(await readItems(NOW, { ai: true }), 0, 'nothing changed: nothing read');

  // AI sorting on: the AI reads what only the rules read.
  await mem.setSetting('access', {
    aiReadsText: true,
    sources: {},
    folders: [],
    agent: { cli: 'claude' }
  });
  await mem.setSetting('watch', { on: true, pausedUntil: null, aiSort: true });
  const cli = fakeCli(() => ({
    value: {
      items: [
        {
          n: 0,
          job: 'Add the new-tier slide to the Halden deck',
          done_when: 'Marco has it before 5',
          needs: [{ what: 'The deck', file: 0, hint: null }],
          firm: true,
          why: 'The review is at 5',
          stakes: 'high',
          minutes: 20,
          score: 82
        }
      ]
    }
  }));
  useCliRunner(cli.runner);
  try {
    assert.equal(await readItems(NOW, { ai: false }), 0, 'with the AI kept out, nothing to read');
    assert.equal(cli.runs.length, 0, 'with the AI kept out, as in a breather, no AI is asked');
    assert.equal(await readItems(NOW, { ai: true }), 1);
    const read = await about();
    assert.equal(read.by, 'ai');
    assert.equal(read.job, 'Add the new-tier slide to the Halden deck');
    assert.equal(
      read.needs[0].found?.label,
      'Halden deck.key',
      'the AI pointed at a file Uuli found'
    );
    assert.equal(cli.runs.length, 1);
    assert.doesNotMatch(cli.runs[0].input ?? '', /Halden review/, 'no event title leaves');
    assert.match(
      cli.runs[0].input ?? '',
      /Calendar events near it start at: Wed Nov 25 2026 17:00/
    );
    // Within ten minutes the AI is not asked again, even for a changed item: the rules read it.
    await mem.db.query(`update keepers set due = $1 where id = 'k1'`, [at(18)]);
    assert.equal(await readItems(new Date(NOW.getTime() + 60_000), { ai: true }), 1);
    assert.equal((await about()).by, 'rules');
    assert.equal(cli.runs.length, 1);
  } finally {
    useCliRunner(null);
    await mem.setSetting('watch', { on: false, pausedUntil: null, aiSort: false });
    await mem.db.query(`delete from keepers where id = 'k1'`);
    await mem.db.query(`delete from moments where id = 'e1'`);
  }
});

test("the AI read sends the picture's cares through the gate: a held one counted, names as labels in any case", async (t) => {
  await namesOff(t);
  const { memory } = await import('@uuli/memory');
  const { useCliRunner } = await import('../src/lib/server/ai/run.ts');
  const { fakeCli } = await import('./fake-cli.ts');
  const store = await import('../src/lib/server/cares/store.ts');
  const { readItems } = await import('../src/lib/server/reads/index.ts');
  const mem = await memory();
  await mem.setSetting('access', {
    aiReadsText: true,
    sources: {},
    folders: [],
    agent: { cli: 'claude' }
  });
  await mem.setSetting('watch', { on: true, pausedUntil: null, aiSort: true });
  await mem.db.query(
    `insert into keepers (id, kind, title, detail, who, app, found, title_by) values
     ('k7', 'ask', 'Send the venue list', 'can you send the venue list?', 'Ines', 'Slack', $1, 'them')`,
    [at(9)]
  );
  // Three cares about one person, Uuli sure of each; names are kept back (no People settings).
  // One names a secret, so the gate holds it.
  await store.syncInferred(
    [
      {
        id: 'people:quick:sam',
        area: 'people',
        statement: 'You answer Sam Rivera within minutes',
        question: 'q?',
        who: 'Sam Rivera',
        evidence: [],
        score: 92
      },
      {
        id: 'people:touch:sam',
        area: 'people',
        statement: 'You stay in touch with Sam Rivera',
        question: 'q?',
        who: 'Sam Rivera',
        evidence: [],
        score: 92
      },
      {
        id: 'people:key:sam',
        area: 'people',
        statement: 'You keep the api key: orchard42 that Sam Rivera sent',
        question: 'q?',
        who: 'Sam Rivera',
        evidence: [],
        score: 92
      }
    ],
    NOW
  );
  assert.ok((await store.sayItBetter('people:touch:sam', 'i call sam every week', NOW)).ok);
  const cli = fakeCli(() => ({ value: { items: [] } }));
  useCliRunner(cli.runner);
  try {
    await readItems(new Date(NOW.getTime() + 3_600_000), { ai: true });
    const row = (await mem.egress({ limit: 1 }))[0];
    assert.equal(row.purpose, 'read');
    const prompt = cli.runs.at(-1)?.input ?? '';
    const section = prompt.split('\n\n').find((s) => s.startsWith('What matters to the user:'));
    const cares = (section?.split('\n').slice(1) ?? []).map((c) =>
      c.replace(/contact \d+/g, 'contact N')
    );
    // The user's own lower-case "sam" is a part of the name: it goes as a label too. A guess
    // says so.
    assert.deepEqual(cares, [
      '- i call contact N every week',
      "- You answer contact N within minutes (Uuli's guess)"
    ]);
    assert.deepEqual(row.withheld, [{ category: 'credentials', count: 1 }]);
    assert.doesNotMatch(cli.runs.map((x) => x.input).join('\n'), /sam|api key/i);
  } finally {
    useCliRunner(null);
    await mem.setSetting('watch', { on: false, pausedUntil: null, aiSort: false });
    await mem.db.query(`delete from cares`);
    await mem.db.query(`delete from keepers where id = 'k7'`);
  }
});

test('an item held or skipped on its last AI read does not lead the next batch', async () => {
  const { memory } = await import('@uuli/memory');
  const { useCliRunner } = await import('../src/lib/server/ai/run.ts');
  const { fakeCli } = await import('./fake-cli.ts');
  const { readItems } = await import('../src/lib/server/reads/index.ts');
  const mem = await memory();
  await mem.db.query(`delete from keepers`);
  await mem.setSetting('access', {
    aiReadsText: true,
    sources: {},
    folders: [],
    agent: { cli: 'claude' }
  });
  await mem.setSetting('watch', { on: true, pausedUntil: null, aiSort: true });
  const words = 'alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo'.split(' ');
  // Found newest first, so alpha to hotel lead the list.
  for (const [i, w] of words.entries())
    await mem.db.query(
      `insert into keepers (id, kind, title, who, app, found, title_by)
       values ($1, 'ask', $2, null, 'Slack', $3, 'them')`,
      [`b-${w}`, `Send the ${w} notes`, at(12 - i, 0, 24)]
    );
  // The AI answers for none of them: every item it was given is skipped.
  const cli = fakeCli(() => ({ value: { items: [] } }));
  useCliRunner(cli.runner);
  const given = (run: number) => words.filter((w) => cli.runs[run].input?.includes(`${w} notes`));
  try {
    const day = new Date(NOW.getTime() + 2 * 86_400_000);
    await readItems(day, { ai: true });
    assert.deepEqual(given(0), words.slice(0, 8));
    await readItems(new Date(day.getTime() + 11 * 60_000), { ai: true });
    const fresh = ['india', 'juliet', 'kilo'];
    assert.deepEqual(
      fresh.filter((w) => given(1).includes(w)),
      fresh,
      'the never-tried go first'
    );
  } finally {
    useCliRunner(null);
    await mem.setSetting('watch', { on: false, pausedUntil: null, aiSort: false });
    await mem.db.query(`delete from keepers`);
  }
});

test('when the read gate cannot open nothing leaves, and the rules still read', async () => {
  const { memory } = await import('@uuli/memory');
  const { useCliRunner } = await import('../src/lib/server/ai/run.ts');
  const { fakeCli } = await import('./fake-cli.ts');
  const { readItems } = await import('../src/lib/server/reads/index.ts');
  const mem = await memory();
  await mem.setSetting('access', {
    aiReadsText: true,
    sources: {},
    folders: [],
    agent: { cli: 'claude' }
  });
  await mem.setSetting('watch', { on: true, pausedUntil: null, aiSort: true });
  await mem.db.query(
    `insert into keepers (id, kind, title, app, found, title_by)
     values ('g1', 'ask', 'Send the venue list', 'Slack', $1, 'them')`,
    [at(9)]
  );
  const cli = fakeCli(() => ({ value: { items: [] } }));
  useCliRunner(cli.runner);
  const rows = (await mem.egress({ limit: 1000 })).length;
  // Every memory handle shares one prototype: the gate's matcher cannot read the rules.
  const unreadable = mock.method(Object.getPrototypeOf(mem), 'guardrails', async () => {
    throw new Error('the rules could not be read');
  });
  const logged: unknown[] = [];
  const error = console.error;
  console.error = (...a: unknown[]) => void logged.push(a[0]);
  try {
    assert.equal(await readItems(new Date(NOW.getTime() + 5 * 86_400_000), { ai: true }), 1);
    assert.equal(cli.runs.length, 0, 'no AI was asked');
    assert.equal((await mem.egress({ limit: 1000 })).length, rows, 'no ledger row');
    const about = (
      await mem.db.query<{ about: { by: string } }>(`select about from keepers where id = 'g1'`)
    ).rows[0].about;
    assert.equal(about.by, 'rules');
    assert.match(String(logged[0]), /the AI read of list items failed/);
  } finally {
    console.error = error;
    unreadable.mock.restore();
    useCliRunner(null);
    await mem.setSetting('watch', { on: false, pausedUntil: null, aiSort: false });
    await mem.db.query(`delete from keepers`);
  }
});

// A surgery message about blood test results was given "Club match results October.pdf".
test('a file shares more than a plain word with an item before Uuli says the item needs it', async () => {
  const { filesFor, subjectWords } = await import('../src/lib/server/reads/rules.ts');
  const files = [
    { name: 'Club match results October.pdf' },
    { name: 'Client update template.md' },
    { name: 'Ep 9 script.md' }
  ];
  const names = (text: string) => filesFor(subjectWords(text), files).map((f) => f.name);
  assert.deepEqual(names('Your blood test results are back. Please call to book a review.'), []);
  assert.deepEqual(names('Save the date! Same date, new venue'), [], 'whole words only');
  assert.deepEqual(names('Could you send the sponsor read script?'), ['Ep 9 script.md']);
  assert.deepEqual(names('Who won the club match? Post the results'), [
    'Club match results October.pdf'
  ]);
});
