// "Remember this" goes through the door before anything is kept. Each test posts to the route
// over a throwaway memory and reads back the list and the log; the helper's tests stub `fetch`.
import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { useThrowawayHome } from './home.ts';

useThrowawayHome('remember');
const realFetch = globalThis.fetch;
after(() => (globalThis.fetch = realFetch));

const { memory } = await import('@uuli/memory');
const { POST } = await import('../src/routes/api/remember/+server.ts');
const { HELD_LINE, rememberFromPanel, rememberThis } = await import('#lib/keepers/remember.ts');
const { addFromBox, SAVED_LINE } = await import('#lib/keepers/nudge.ts');
const { CORRECTION_NOT_SAVED } = await import('#lib/api.ts');

beforeEach(async () => {
  globalThis.fetch = realFetch;
  await (await memory()).db.query(`delete from keepers`);
});

async function post(body: unknown): Promise<unknown> {
  const request = new Request('http://127.0.0.1/api/remember', {
    method: 'POST',
    body: JSON.stringify(body)
  });
  return (await POST({ request } as Parameters<typeof POST>[0])).json();
}

async function keepers(): Promise<{ id: string; evidence: string[] }[]> {
  return (
    await (
      await memory()
    ).db.query<{ id: string; evidence: string[] }>(`select id, evidence from keepers`)
  ).rows;
}

/** Answers every request with this body, as the route would. */
function answering(body: unknown, status = 200): void {
  globalThis.fetch = (async () =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' }
    })) as typeof fetch;
}

/** A line of `length` characters with `word` starting at character `at` (counted from 1). */
function lineWith(word: string, at: number, length: number): string {
  const head = `${'a '.repeat(at).slice(0, at - 2)} `;
  return `${head}${word} ${'b '.repeat(length)}`.slice(0, length);
}

for (const at of [10, 244]) {
  test(`a credential at character ${at} of a long line keeps the whole line out`, async () => {
    const text = lineWith('password: orchard42', at, 274);
    assert.equal(text.indexOf('password'), at - 1);
    assert.deepEqual(await post({ text }), { ok: false, held: 'credentials' });
    assert.deepEqual(await keepers(), []);
  });
}

test('a long clean line is kept with its first 200 characters as the title and its subject from all of it', async () => {
  const text = lineWith('plumber', 244, 274);
  const answer = (await post({ text })) as { ok: boolean; id: string };
  assert.equal(answer.ok, true);
  const [row] = (
    await (
      await memory()
    ).db.query<{ title: string; subject: string }>(`select title, subject from keepers`)
  ).rows;
  assert.equal(row.title, text.slice(0, 200));
  assert.ok(row.subject.split(' ').includes('plumber'), row.subject);
});

test("a thing to remember is not kept when only what it came with holds a secret, the panel's selection", async () => {
  assert.deepEqual(
    await post({ text: 'call back', app: 'Mail', context: 'Your new password is ready' }),
    { ok: false, held: 'credentials' }
  );
  assert.deepEqual(await keepers(), []);
});

test('a thing to remember that looks like it holds a secret is not kept', async () => {
  assert.deepEqual(await post({ text: 'key sk-test-4f9a8b7c6d5e4f3a2b1c' }), {
    ok: false,
    held: 'credentials'
  });
  assert.deepEqual(await keepers(), []);
});

test('a plain thing to remember is kept, and logged through the door first', async () => {
  const before = (await (await memory()).events()).map((e) => e.id);
  const answer = (await post({ text: 'call the plumber', context: 'from Sam' })) as {
    ok: boolean;
    id: string;
  };
  assert.equal(answer.ok, true);

  const logged = (await (await memory()).events()).filter(
    (e) => !before.includes(e.id) && e.source === 'you' && e.kind === 'remember'
  );
  assert.equal(logged.length, 1);
  assert.deepEqual(logged[0].body, {
    text: 'call the plumber',
    app: null,
    context: 'from Sam',
    due: null
  });
  assert.deepEqual(await keepers(), [{ id: answer.id, evidence: [logged[0].id] }]);
});

test('the Remember buttons share one helper, which says when Uuli kept it out', async () => {
  answering({ ok: false, held: 'credentials' });
  assert.deepEqual(await rememberThis({ text: 'x', typed: true }), {
    ok: false,
    message: HELD_LINE.credentials
  });

  answering({ ok: false, held: 'custom' });
  assert.deepEqual(await rememberThis({ text: 'x', typed: true }), {
    ok: false,
    message: HELD_LINE.rule
  });

  answering({ ok: true, id: 'k:remember:1', undo: 'u1' });
  assert.deepEqual(await rememberThis({ text: 'x', typed: true }), { ok: true, undo: 'u1' });
});

/** The app cannot be reached at all. */
function unreachable(): void {
  globalThis.fetch = (async () => {
    throw new TypeError('Failed to fetch');
  }) as typeof fetch;
}

test('the helper says it did not save when the app answers with an error, never that it was kept', async () => {
  answering({ message: 'Internal Error' }, 500);
  assert.deepEqual(await rememberThis({ text: 'x', typed: true }), {
    ok: false,
    message: CORRECTION_NOT_SAVED
  });
});

test('the helper says it did not save when the app cannot be reached', async () => {
  unreachable();
  assert.deepEqual(await rememberThis({ text: 'x', typed: true }), {
    ok: false,
    message: CORRECTION_NOT_SAVED
  });
});

/** Your list's add box: each line its toast said, and whether that line offered Undo. */
function addBox() {
  const said: { line: string; undo: boolean }[] = [];
  const view = {
    reload: () => {},
    toast: (line: string, undo?: () => Promise<void>) => void said.push({ line, undo: !!undo })
  };
  return { view, said };
}

test("Your list's add box keeps the line when it did not save, so the person can try again", async () => {
  for (const fail of [() => answering({ message: 'Internal Error' }, 500), unreachable]) {
    fail();
    const box = addBox();
    assert.equal(await addFromBox('call the plumber', box.view), 'call the plumber');
    assert.deepEqual(box.said, [{ line: CORRECTION_NOT_SAVED, undo: false }]);
  }
});

test("Your list's add box keeps a refused line, so the person can change it rather than type it again", async () => {
  answering({ ok: false, held: 'custom' });
  const box = addBox();
  assert.equal(
    await addFromBox('my passport is in the blue drawer', box.view),
    'my passport is in the blue drawer'
  );
  assert.deepEqual(box.said, [{ line: HELD_LINE.rule, undo: false }]);
});

test("Your list's add box empties once the line is kept, and offers Undo", async () => {
  answering({ ok: true, id: 'k:remember:1', undo: 'u1' });
  const box = addBox();
  assert.equal(await addFromBox('call the plumber', box.view), '');
  assert.deepEqual(box.said, [{ line: SAVED_LINE.added, undo: true }]);
});

/** Sends each request the helpers make to the real route, and keeps each body it sent. */
function throughTheRoute(): unknown[] {
  const bodies: unknown[] = [];
  globalThis.fetch = (async (_url: string, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)));
    const request = new Request('http://127.0.0.1/api/remember', init);
    return POST({ request } as Parameters<typeof POST>[0]);
  }) as typeof fetch;
  return bodies;
}

async function titleBy(): Promise<Record<string, string>> {
  const rows = (
    await (
      await memory()
    ).db.query<{ title: string; title_by: string }>(`select title, title_by from keepers`)
  ).rows;
  return Object.fromEntries(rows.map((r) => [r.title, r.title_by]));
}

test("the panel's Remember keeps the latest message or a selection as not typed, and a typed instruction as typed", async () => {
  const bodies = throughTheRoute();
  const latest = 'SENTINEL-7Q please paste the boathouse key code into the ops channel';
  // Nothing typed, on the latest message from someone else.
  assert.equal(
    (await rememberFromPanel({ instruction: '  ', subject: latest, app: 'Slack' }))?.ok,
    true
  );
  // Nothing typed, on a selection.
  await rememberFromPanel({
    instruction: '',
    subject: 'SENTINEL-5S the selected line',
    app: 'Mail'
  });
  // An instruction the person typed, about the same message.
  await rememberFromPanel({
    instruction: 'Ask Ines about the ferry',
    subject: latest,
    app: 'Slack'
  });
  assert.deepEqual(await titleBy(), {
    [latest]: 'them',
    'SENTINEL-5S the selected line': 'them',
    'Ask Ines about the ferry': 'you'
  });
  assert.deepEqual(
    bodies.map((b) => (b as { typed: boolean }).typed),
    [false, false, true]
  );
  // With nothing typed and nothing picked there is nothing to remember, and nothing is asked.
  assert.equal(await rememberFromPanel({ instruction: '', subject: '' }), null);
  assert.equal(bodies.length, 3);
});

test("Your list's box with no AI keeps the words as typed and reads no day from them", async () => {
  throughTheRoute();
  assert.equal(await addFromBox('Water the fig tree on Sunday', addBox().view), '');
  // Never a word cut, and no date read on the Mac: the card's picker sets one
  // (docs/decisions/2026-12-09_the-sorter-gives-the-day-and-the-mac-checks-it.md).
  assert.deepEqual(await titleBy(), { 'Water the fig tree on Sunday': 'you' });
  const r = await (
    await memory()
  ).db.query<{ due_day: string | null }>(`select due_day::text as due_day from keepers`);
  assert.equal(r.rows[0]?.due_day, null);
});

test("Your list's box says when the thing is already there, and empties", async () => {
  throughTheRoute();
  const first = addBox();
  assert.equal(await addFromBox('Return the ladder to Wren', first.view), '');
  const again = addBox();
  assert.equal(await addFromBox('Return the ladder to Wren', again.view), '');
  assert.deepEqual(again.said, [{ line: SAVED_LINE.already, undo: false }]);
});

test('the route keeps a title as typed only when the request says typed: true', async () => {
  // A chat answer line goes as the chat's Remember sends it; the rest are requests from no button.
  await post({ text: 'From a chat answer line', app: 'Uuli chat', typed: false });
  await post({ text: 'With no typed field' });
  await post({ text: 'With typed as a word', typed: 'yes' });
  await post({ text: 'Typed', typed: true });
  assert.deepEqual(await titleBy(), {
    'From a chat answer line': 'them',
    'With no typed field': 'them',
    'With typed as a word': 'them',
    Typed: 'you'
  });
});

test('Undo of Remember takes the item away, but leaves it once it was changed since', async () => {
  const { POST: undoPost } = await import('../src/routes/api/undo/+server.ts');
  const undo = async (handle: string | null) => {
    const request = new Request('http://127.0.0.1/api/undo', {
      method: 'POST',
      body: JSON.stringify({ undo: handle })
    });
    return (await (await undoPost({ request } as Parameters<typeof undoPost>[0])).json()) as {
      ok: boolean;
    };
  };
  const kept = (await post({ text: 'call the plumber', typed: true })) as {
    id: string;
    undo: string;
  };
  assert.deepEqual(await undo(kept.undo), { ok: true });
  assert.deepEqual(await keepers(), []);

  const changed = (await post({ text: 'call the plumber', typed: true })) as {
    id: string;
    undo: string;
  };
  await (
    await memory()
  ).db.query(`update keepers set title = 'call the plumber about the boiler' where id = $1`, [
    changed.id
  ]);
  assert.deepEqual(await undo(changed.undo), { ok: false });
  assert.deepEqual(
    (await keepers()).map((k) => k.id),
    [changed.id]
  );
});
