// What Uuli keeps from a chat, and a care's rhythm (2026-11-26): what the AI keeps with its note
// tool is kept as something the user told Uuli, said with its age, and Undo takes it back. A note
// marks no care done (the note tool has no `did` since 9 Dec 2026). A throwaway memory and a
// stand-in AI; every person here is invented.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import type { AccessChoice } from '@uuli/contract';
import { useEmbedder } from '@uuli/models';
import { fakeCli } from './fake-cli.ts';
import { noteThrough } from './tool-notes.ts';

const root = mkdtempSync(join(tmpdir(), 'uuli-noted-'));
const keepHome = process.env.HOME;
process.env.HOME = join(root, 'home');
process.env.UULI_HOME = join(root, 'uuli');
process.env.UULI_NO_WATCH = '1';
mkdirSync(process.env.HOME, { recursive: true });
mkdirSync(process.env.UULI_HOME, { recursive: true });
after(() => {
  process.env.HOME = keepHome;
  rmSync(root, { recursive: true, force: true });
});

const SAME = Array.from({ length: 384 }, (_, i) => (i === 0 ? 1 : 0));
before(() => useEmbedder(async (texts) => texts.map(() => SAME)));
after(() => useEmbedder(null));

const { memory } = await import('@uuli/memory');
const { useCliRunner } = await import('../src/lib/server/ai/run.ts');
const { ago, dueAt, isDue, lastDone, timing, whenLine } =
  await import('../src/lib/server/cares/rhythm.ts');
const { addCare, dueCares, setRhythm } = await import('../src/lib/server/cares/store.ts');
const { recall } = await import('../src/lib/server/recall/index.ts');
const { openGate } = await import('../src/lib/server/gate/index.ts');
const { createChat, getChat, say } = await import('../src/lib/server/chats.ts');
const { unnote } = await import('../src/lib/server/noted.ts');

const DAY = 86_400_000;

/** A care as the rhythm reads it, answered `days` ago. */
const care = (over: Partial<Parameters<typeof lastDone>[0]> = {}) => ({
  status: 'confirmed' as const,
  your_words: null,
  every_days: 7,
  last_done: null,
  last_seen: null,
  rest_until: null,
  answered: '2026-11-01T12:00:00.000Z',
  found: '2026-11-01T12:00:00.000Z',
  ...over
});

test('a rhythm: due a set number of days after it was last done, resting after Not now', () => {
  const now = new Date('2026-11-26T12:00:00.000Z');
  // Never done: counted from when they said yes.
  assert.equal(dueAt(care())!.toISOString(), '2026-11-08T12:00:00.000Z');
  assert.ok(isDue(care(), now));
  // Done yesterday: not due for six more days.
  const done = care({ last_done: '2026-11-25T12:00:00.000Z' });
  assert.ok(!isDue(done, now));
  assert.match(timing(done, now), /last done yesterday; due again in 6 days, so leave it/);
  assert.equal(whenLine(done, now), 'Last done yesterday. Next nudge in 6 days.');
  // A message counts for staying in touch, but not for a care in their own words.
  const seen = { last_seen: '2026-11-24T12:00:00.000Z' };
  assert.equal(lastDone(care(seen))!.toISOString(), seen.last_seen);
  assert.equal(lastDone(care({ ...seen, your_words: 'Call my brother on Sundays' })), null);
  // Not now rests it; nudges off, no rhythm, or Uuli's own guess never nudge.
  assert.ok(!isDue(care({ rest_until: '2026-11-27T00:00:00.000Z' }), now));
  assert.ok(!isDue(care({ every_days: 0 }), now));
  assert.ok(!isDue(care({ every_days: null }), now));
  assert.ok(!isDue(care({ status: 'inferred' as never }), now));
  assert.equal(timing(care({ every_days: null }), now), '');
  assert.equal(ago(new Date('2026-11-12T12:00:00.000Z'), now), '2 weeks ago');
});

test('a chat that tells Uuli what they did: kept, said with its age, and undone', async () => {
  const fake = fakeCli(async (run) => {
    if (!run.args.includes('-p')) return { stdout: '' };
    await noteThrough(run, 'I called my brother tonight.', {
      because: 'I finally called my brother tonight'
    });
    return { text: 'Good to hear.' };
  });
  useCliRunner(fake.runner);
  (await import('@uuli/models')).useReactor(async () => null);
  const agent = { cli: 'claude' as const, profileDir: join(root, 'login') };
  mkdirSync(agent.profileDir, { recursive: true });
  const mem = await memory();
  await mem.setSetting('learn-chats', true);
  await mem.setSetting('access', {
    aiReadsText: true,
    sources: {},
    folders: [],
    agent
  } satisfies AccessChoice);
  after(() => useCliRunner(null));

  const added = await addCare('Call my brother every week');
  const id = added.care!.id;
  await setRhythm(id, 7);
  // Said ten days ago: the nudge is due, and recall says so.
  await mem.db.query(`update cares set answered = now() - interval '10 days' where id = $1`, [id]);
  assert.deepEqual(
    (await dueCares()).map((c) => c.id),
    [id]
  );
  const before = await recall(
    { question: 'How are you?', purpose: 'chat', budget: 4000 },
    { gate: await openGate('chat') }
  );
  assert.ok(before.evidence.some((e) => e.cite === `cares:${id}` && /\(due now\)/.test(e.text)));

  const chat = await createChat({});
  const reply = await say(chat.id, 'I finally called my brother tonight');
  assert.equal(reply?.reply.text, 'Good to hear.');
  const line = (await getChat(chat.id))!.messages.find((m) => m.role === 'you')!;
  assert.equal(line.noted?.length, 1);
  // Kept as the AI wrote it: no code rewrites "tonight" (docs/decisions/2026-12-09_what-the-ai-does-it-does-with-a-tool.md).
  assert.equal(line.noted![0].text, 'I called my brother tonight.');

  // What they told Uuli carries its age. A note changes no care: it is due as it was.
  assert.deepEqual(
    (await dueCares()).map((c) => c.id),
    [id]
  );
  const after1 = await recall(
    { question: 'How are you?', purpose: 'chat', budget: 4000 },
    { gate: await openGate('chat') }
  );
  assert.ok(
    after1.evidence.some((e) =>
      // Their own words, as typed, with when they said it.
      /^They told Uuli \(today, \d{1,2}(:\d\d)? [AP]M\): I finally called my brother tonight \(Uuli's note: I called my brother tonight\.\)$/.test(
        e.text
      )
    )
  );

  // Undo: the note goes, and the line shows nothing.
  assert.ok(await unnote(chat.id, line.id, line.noted![0].id));
  const { standing } = await import('../src/lib/server/truth/now.ts');
  assert.deepEqual(await standing({ handles: [line.noted![0].id] }), []);
  assert.equal((await getChat(chat.id))!.messages.find((m) => m.role === 'you')!.noted, null);
});

test('"done" in a chat is one note per thing said, and its line closes no list item', async () => {
  const mem = await memory();
  await mem.db.query(
    `insert into keepers (id, kind, title, who, app, conversation, due_day, status, evidence, found)
     values ('k:imessage:8101:ask', 'ask', 'Does Saturday work to meet at the boathouse so you can film from the dock?',
             'Robin Vale', 'Messages', 'chat-robin', (now() + interval '1 day')::date, 'open', '["imessage:8101"]', now())`
  );
  const fake = fakeCli(async (run) => {
    if (!run.args.includes('-p')) return { stdout: '' };
    await noteThrough(run, 'I filmed with Robin at the dock already.', {
      because: 'Filming with Robin is already done'
    });
    await noteThrough(run, 'I sent the pier draft.', { because: 'the pier draft is sent too' });
    return { text: 'Nice, two off the list.' };
  });
  useCliRunner(fake.runner);
  const chat = await createChat({});
  await say(chat.id, 'Filming with Robin is already done, and the pier draft is sent too');
  const line = (await getChat(chat.id))!.messages.find((m) => m.role === 'you')!;
  assert.equal(line.noted?.length, 2);
  const filmed = line.noted!.find((n) => n.text.includes('filmed'))!;
  assert.equal(filmed.items, undefined);
  const status = async () =>
    (
      await mem.db.query<{ status: string }>(
        `select status from keepers where id = 'k:imessage:8101:ask'`
      )
    ).rows[0].status;
  // A note never changes the list (docs/decisions/2026-12-09_your-list-item-has-one-state.md):
  // closing it is a list tool's call.
  assert.equal(await status(), 'open');
  assert.ok(await unnote(chat.id, line.id, filmed.id));
  assert.equal(await status(), 'open');
  await mem.db.query(`delete from keepers`);
  useCliRunner(null);
});

test('a long chat keeps what the user said early, by length, not the last 8 lines', async () => {
  const { recentTurns, PAST_BUDGET } = await import('../src/lib/server/ask.ts');
  const history = [
    { role: 'you', text: 'what is on this weekend?' },
    { role: 'uuli', text: 'Saturday: film with Robin at the dock.' },
    { role: 'you', text: 'Filming with Robin is already done.' },
    ...Array.from({ length: 14 }, (_, i) => ({
      role: i % 2 ? 'uuli' : 'you',
      text: `line ${i} ${'x'.repeat(300)}`
    }))
  ];
  const kept = recentTurns(history);
  assert.equal(kept.length, history.length);
  assert.ok(kept.some((h) => h.text === 'Filming with Robin is already done.'));
  // Past the budget, the user's own lines still go, short; Uuli's older lines drop first.
  const long = [
    { role: 'you', text: 'Filming with Robin is already done.' },
    ...Array.from({ length: 30 }, (_, i) => ({ role: 'uuli', text: 'y'.repeat(1500) + i }))
  ];
  const cut = recentTurns(long);
  assert.equal(cut[0].text, 'Filming with Robin is already done.');
  assert.ok(cut.reduce((n, h) => n + h.text.length, 0) <= PAST_BUDGET + 300);
});
