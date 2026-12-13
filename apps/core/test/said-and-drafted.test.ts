// Drafts that follow what was just settled (round 9 of the blind runs, 7 Dec): a tool's name never
// shows, and a draft from a list item carries what a chat settled about it. No code reads the
// answer's words for a check (decision 4, 2026-12-09). Every name, event and line here is made up,
// in wording written for this file.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { useThrowawayHome } from './home.ts';

useThrowawayHome('said-and-drafted');

const { shownDraft } = await import('../src/lib/server/chat-progress.ts');
const { withoutToolTags } = await import('../src/lib/server/recall/used.ts');

test('a read tool’s name in brackets never shows, as it streams or as it is kept', () => {
  assert.equal(
    withoutToolTags('All day: nothing on your calendar [read_calendar].'),
    'All day: nothing on your calendar.'
  );
  assert.equal(shownDraft('Nothing booked that day [search_files].'), 'Nothing booked that day.');
  // A link's text in brackets is the answer's own.
  assert.equal(
    withoutToolTags('See [read_file](https://example.com).'),
    'See [read_file](https://example.com).'
  );
});

/** A local time in January 2027. */
const jan = (d: number, h = 0, m = 0) => new Date(2027, 0, d, h, m);
const NOW = new Date(2027, 0, 5, 18, 30);

test('Get it ready carries what a chat settled about the item, by id, in the user’s words', async () => {
  const { memory } = await import('@uuli/memory');
  const { apply } = await import('../src/lib/server/truth/apply.ts');
  const { chatLinesAbout } = await import('../src/lib/server/chat-said.ts');
  const { readyPrompt } = await import('../src/lib/server/ready/index.ts');
  const { openGate } = await import('../src/lib/server/gate/index.ts');
  const mem = await memory();
  await mem.setSetting('access', {
    aiReadsText: true,
    sources: {},
    folders: [],
    agent: { cli: 'claude' }
  });
  await mem.db.query(
    `insert into keepers (id, kind, title, detail, who, app, due, found, title_by, committed, reply)
     values ('k-kiln', 'ask', 'Can you help load the kiln at 10 on Sunday?', null, 'Wren', 'WhatsApp',
       $1, $2, 'them', true, 'maybe, I have the market first')`,
    [jan(10, 10).toISOString(), jan(4, 9).toISOString()]
  );
  const at = (m: number) => new Date(NOW.getTime() - (60 - m) * 60_000).toISOString();
  await mem.db.query(`insert into chats (id, title) values ('ch-1', 'Sunday')`);
  const lines: [string, 'you' | 'uuli', string, string[] | null, unknown][] = [
    ['m1', 'you', 'Help me plan Sunday, the market runs till 11', null, null],
    ['m2', 'uuli', 'The market till 11, then the kiln.', ['item:k-other'], null],
    ['m3', 'you', 'What if I leave the market at 10:30 and get to the kiln by 11?', null, null],
    ['m4', 'uuli', 'That works: the kiln by 11.', ['item:k-kiln'], null],
    [
      'm5',
      'you',
      'Good, go with that. Kiln by 11.',
      null,
      [{ id: 'list:x', text: 'Changed', changed: [{ id: 'k-kiln' }] }]
    ],
    ['m6', 'uuli', 'Kept.', [], null],
    ['m7', 'you', 'Unrelated: what is the weather like?', null, null]
  ];
  for (const [i, [id, role, text, refs, noted]] of lines.entries())
    await mem.db.query(
      `insert into chat_messages (id, chat_id, role, text, refs, noted, created_at)
       values ($1, 'ch-1', $2, $3, $4::jsonb, $5::jsonb, $6)`,
      [id, role, text, refs && JSON.stringify(refs), noted && JSON.stringify(noted), at(i)]
    );
  // A decision on the item's time, kept as a slot claim: Uuli's text, the user's words.
  await apply('test', [
    {
      op: 'add',
      claim: {
        subject: 'item:k-kiln',
        slot: 'item.owner',
        value: { owner: 'you' },
        text: 'You said you will do it.',
        words: 'help Wren load the kiln Sunday at 11',
        wordsBy: 'you',
        source: 'you',
        force: 'settles',
        bound: 'sure'
      }
    }
  ]);
  try {
    // The user's own lines, by the item's id: the ones before the first tie, and none after the last.
    assert.deepEqual(await chatLinesAbout('k-kiln'), [
      'Help me plan Sunday, the market runs till 11',
      'What if I leave the market at 10:30 and get to the kiln by 11?',
      'Good, go with that. Kiln by 11.'
    ]);
    assert.deepEqual(await chatLinesAbout('k-nothing'), []);
    const k = (await mem.db.query(`select * from keepers where id = 'k-kiln'`)).rows[0] as never;
    const sealed = await readyPrompt(k, await openGate('ready'), NOW);
    const prompt = sealed?.prompt.text ?? '';
    assert.match(prompt, /What they said in a chat with Uuli about this/);
    assert.match(prompt, /- Good, go with that\. Kiln by 11\./);
    assert.match(prompt, /You told Uuli: help Wren load the kiln Sunday at 11/);
    assert.doesNotMatch(prompt, /what is the weather like/);
    assert.doesNotMatch(prompt, /That works: the kiln by 11/, "Uuli's answers are not a source");
  } finally {
    await mem.db.query(`delete from chat_messages`);
    await mem.db.query(`delete from chats`);
    await mem.db.query(`delete from keepers`);
  }
});
