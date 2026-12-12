// A correction given once is used everywhere: a chat notes it, Keep as a note keeps a line as
// something the user told Uuli and Add to list makes a list item (their choice, never read from
// their words), and Memory shows the user's words in place of what it said. A throwaway memory and
// a stand-in AI; every person here is invented.
import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { useEmbedder } from '@uuli/models';
import { useThrowawayHome } from './home.ts';

useThrowawayHome('corrections-reach');

const SAME = Array.from({ length: 384 }, (_, i) => (i === 0 ? 1 : 0));
before(() => useEmbedder(async (texts) => texts.map(() => SAME)));
after(() => useEmbedder(null));

const { memory } = await import('@uuli/memory');
const { NOTED_RULE } = await import('../src/lib/server/noted.ts');
const { POST: rememberPost } = await import('../src/routes/api/remember/+server.ts');
const { GET: graphGet } = await import('../src/routes/api/graph/+server.ts');
const { GET: truthGet, POST: truthPost } = await import('../src/routes/api/truth/+server.ts');
const { takeBack } = await import('../src/lib/server/undo.ts');
const { areaOf } = await import('../src/lib/server/cares/infer.ts');
const { ended, standing } = await import('../src/lib/server/truth/now.ts');
const { claimFor, seedBeliefs } = await import('./claims-seed.ts');

beforeEach(async () => {
  const db = (await memory()).db;
  await db.query(`delete from keepers`);
  await db.query(`delete from claims where source = 'you'`);
  await db.query(`delete from cares`);
});

async function post(
  route: (e: { request: Request }) => Promise<Response>,
  body: unknown
): Promise<{ status: number; body: Record<string, unknown> }> {
  const request = new Request('http://127.0.0.1/api', {
    method: 'POST',
    body: JSON.stringify(body)
  });
  const r = await route({ request });
  return { status: r.status, body: (await r.json()) as Record<string, unknown> };
}

const remember = (body: unknown) =>
  post(rememberPost as unknown as (e: { request: Request }) => Promise<Response>, body);

async function keepers() {
  return (
    await (
      await memory()
    ).db.query<{
      title: string;
      kind: string;
      due: string | null;
      due_day: string | null;
    }>(`select title, kind, due::text, due_day::text from keepers order by added`)
  ).rows;
}

test('the note rule asks for a note on a correction, even unasked, and names no control line', () => {
  // The line it fixes is the note tool's `fixes` field (`live/note-tool.ts`).
  assert.match(NOTED_RULE, /shows a numbered line wrong or out of date/);
  assert.match(NOTED_RULE, /call note once for each thing/);
  assert.doesNotMatch(NOTED_RULE, /Noted:|Listed:/);
});

test('Keep as a note on your own chat line keeps it as something you told Uuli, with Undo', async () => {
  const r = await remember({
    text: 'Sam has both kids Tuesday and Thursday nights.',
    app: 'Uuli chat',
    typed: true,
    kind: 'note'
  });
  assert.equal(r.body.ok, true);
  assert.equal(r.body.told, true);
  assert.deepEqual(await keepers(), []);
  const mem = await memory();
  const [told] = await standing({ handles: [String(r.body.id)] });
  assert.equal(told?.source, 'you');
  assert.equal(told?.text, 'Sam has both kids Tuesday and Thursday nights.');
  assert.ok(await takeBack(mem.db, String(r.body.undo)));
  assert.deepEqual(await standing({ handles: [String(r.body.id)] }), []);
  assert.deepEqual(await ended({ handles: [String(r.body.id)] }), []);
  // Told twice, the second press offers no Undo that could take the first telling away.
  const body = { text: 'Gran does Friday pick-up.', app: 'Uuli chat', typed: true, kind: 'note' };
  const first = await remember(body);
  const again = await remember(body);
  assert.equal(again.body.id, first.body.id);
  assert.ok(first.body.undo);
  assert.equal(again.body.undo, null);
});

test('a built-in category never keeps out a fact you asked Uuli to remember', async () => {
  const r = await remember({
    text: 'The kids have school swimming on Wednesdays.',
    app: 'Uuli chat',
    typed: true,
    kind: 'note'
  });
  assert.equal(r.body.ok, true);
  assert.equal(r.body.told, true);
});

test('Add to list on a task with a date puts it on the list, once; no word chooses for them', async () => {
  const body = { text: 'Remind me to ring the vet on Friday', app: 'Uuli chat', typed: true };
  const first = await remember(body);
  assert.equal(first.body.ok, true);
  assert.equal(first.body.told, undefined);
  const second = await remember(body);
  assert.equal(second.body.id, first.body.id);
  assert.equal(second.body.undo, null);
  assert.equal((await keepers()).length, 1);
});

test('"I run a studio" is no joy; "I love to run" is', () => {
  assert.notEqual(areaOf('I run a small studio'), 'joys');
  assert.equal(areaOf('I love to run on Sundays'), 'joys');
});

test('Not right on Memory replaces the claim by id, and Memory shows your words in its place', async () => {
  const mem = await memory();
  const claim = 'You are thinking about a second-hand mini lathe for the workshop.';
  const id = 'finding:lathe';
  await seedBeliefs([
    {
      id,
      statement: claim,
      about: [],
      kind: 'trait',
      confidence: 'medium',
      status: 'heard',
      evidence: [],
      since: new Date().toISOString(),
      lastConfirmed: new Date().toISOString(),
      receipts: [],
      by: 'uuli.reveal'
    }
  ]);
  // The reveal's line kept as its claim, and its node naming that claim, as a run keeps them.
  await mem.upsertNodes([
    {
      id: 'o:becoming-9',
      type: 'observation',
      label: claim,
      bucket: 'making',
      weight: 2,
      facts: { claim: claimFor(id)! }
    }
  ]);
  const words = 'It is a used Myford ML7 now, to restore on the channel.';
  // Memory's "Not right?" names the node, and the press binds to its claim by id.
  const target = (await (
    await truthGet({
      url: new URL('http://127.0.0.1/api/truth?node=o:becoming-9')
    } as unknown as Parameters<typeof truthGet>[0])
  ).json()) as { target: { claim: string } | null };
  assert.ok(target.target, 'the node names a claim');
  const r = await post(truthPost as unknown as (e: { request: Request }) => Promise<Response>, {
    action: 'not-right',
    claim: target.target.claim,
    words
  });
  assert.equal(r.status, 200);
  const [was] = await mem.claims({ ids: [target.target.claim] });
  assert.equal(was.status, 'superseded');

  const read = async (url: string) =>
    (await (
      await graphGet({ url: new URL(url) } as unknown as Parameters<typeof graphGet>[0])
    ).json()) as { nodes: { id: string; label: string; corrected?: true }[] };
  const whole = (await read('http://127.0.0.1/api/graph?limit=500')).nodes.find(
    (n) => n.id === 'o:becoming-9'
  );
  assert.deepEqual([whole?.label, whole?.corrected], [words, true]);
  const near = (await read('http://127.0.0.1/api/graph?around=o:becoming-9&depth=1')).nodes.find(
    (n) => n.id === 'o:becoming-9'
  );
  assert.equal(near?.label, words);

  // A name has no claim of its own: nothing is named, so the page asks in a chat instead.
  await mem.upsertNodes([{ id: 'e:myford', type: 'entity', label: 'Myford', weight: 1 }]);
  const none = (await (
    await truthGet({
      url: new URL('http://127.0.0.1/api/truth?node=e:myford')
    } as unknown as Parameters<typeof truthGet>[0])
  ).json()) as { target: unknown };
  assert.equal(none.target, null);
});
