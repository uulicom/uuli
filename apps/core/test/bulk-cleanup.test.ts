import assert from 'node:assert/strict';
import { after, mock, test, type TestContext } from 'node:test';
import { setImmediate } from 'node:timers/promises';

Object.defineProperty(globalThis, '$state', { configurable: true, value: (v: unknown) => v });
after(() => {
  Reflect.deleteProperty(globalThis, '$state');
});
const warnings: string[] = [];
mock.module('#lib/ui/toast.svelte.ts', {
  namedExports: { toast: (text: string) => warnings.push(text) }
});
const { cleanup, reviewTrees, setAllChoice, confirmCleanup, cancelCleanup } =
  await import('#lib/chats/cleanup.svelte.ts');

function tree(name: string, chats = [name], parent?: string) {
  return {
    name,
    chats,
    chat: chats[0],
    parent,
    active: false,
    dirty: false,
    token: 'trash-' + name,
    deleteToken: 'delete-' + name
  };
}

async function dialog(t: TestContext, trees: ReturnType<typeof tree>[]) {
  const bodies: { action: string; ids: string[]; name: string; token: string; mode: string }[] = [];
  const pending: PromiseWithResolvers<Response>[] = [];
  warnings.length = 0;
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    if (body.action === 'review-trees')
      return Response.json({ trees, count: trees.length, workers: 0 });
    bodies.push(body);
    const call = Promise.withResolvers<Response>();
    pending.push(call);
    return call.promise;
  });
  const resolved: boolean[] = [];
  const action = reviewTrees(['root'], 'Delete').then((ok) => resolved.push(ok));
  await setImmediate();
  const review = cleanup.review;
  assert.ok(review && review.trees.every((row) => row.choice === 'keep'));
  setAllChoice('permanent');
  const reply = async (index: number, result: object = { ok: true }) => {
    pending[index].resolve(Response.json(result));
    await setImmediate();
  };
  return { review, resolved, action, bodies, pending, reply };
}

test('two requests at a time, refilling the first free slot with the selected mode and token', async (t) => {
  const { review, bodies, reply, action, resolved } = await dialog(
    t,
    ['a', 'b', 'c', 'd'].map((name) => tree(name))
  );
  review.trees[0].choice = 'trash';
  review.trees[2].choice = 'keep';
  const done = confirmCleanup();
  assert.deepEqual(bodies, [
    { action: 'clean-tree', ids: ['a'], name: 'a', mode: 'trash', token: 'trash-a' },
    { action: 'clean-tree', ids: ['b'], name: 'b', mode: 'permanent', token: 'delete-b' }
  ]);
  await reply(1);
  assert.equal(bodies[2].name, 'd');
  await reply(2);
  assert.deepEqual(resolved, []);
  await reply(0);
  await done;
  await action;
  assert.deepEqual(resolved, [true]);
  assert.equal(review.completed, 3);
  assert.equal(cleanup.review, null);
});

for (const [label, first, next] of [
  ['shared chat', tree('a', ['a', 'shared']), tree('b', ['b', 'shared'])],
  ['same folder', tree('a'), tree('a', ['b'])],
  ['source first', tree('a'), tree('b', ['b'], 'a')],
  ['source second', tree('a', ['a'], 'b'), tree('b')]
] as const) {
  test(label + ' holds the next row and all later rows in order', async (t) => {
    const { bodies, reply } = await dialog(t, [first, next, tree('c')]);
    const done = confirmCleanup();
    assert.equal(bodies.length, 1);
    await reply(0);
    assert.deepEqual(
      bodies.map((b) => b.ids),
      [first.chats, next.chats, ['c']]
    );
    await reply(1);
    await reply(2);
    await done;
  });
}

test('a free slot cannot skip a conflict, and two failures keep the first error', async (t) => {
  const { bodies, reply, review, action, resolved } = await dialog(t, [
    tree('a'),
    tree('b'),
    tree('c', ['c'], 'a'),
    tree('d'),
    tree('e')
  ]);
  const done = confirmCleanup();
  await reply(1, { ok: true, warning: 'Check b.' });
  assert.equal(bodies.length, 2);
  await reply(0, { ok: true, warning: 'Check a.' });
  assert.deepEqual(
    bodies.map((body) => body.name),
    ['a', 'b', 'c', 'd']
  );
  await reply(2, { ok: false, message: 'Check c.' });
  assert.ok(cleanup.busy);
  await reply(3, { ok: false, message: 'Check d.' });
  await done;
  assert.equal(bodies.length, 4);
  assert.equal(review.completed, 2);
  assert.deepEqual(warnings, ['Check b.', 'Check a.']);
  assert.deepEqual(
    review.trees.map((row) => row.choice),
    ['keep', 'keep', 'permanent']
  );
  assert.equal(cleanup.error, 'Check c.');
  assert.deepEqual(resolved, []);
  cancelCleanup();
  await action;
  assert.deepEqual(resolved, [false]);
});

for (const refused of [true, false]) {
  test(
    (refused ? 'refusal' : 'network error') + ' drains a late success and allows retry',
    async (t) => {
      const { review, bodies, pending, reply, action, resolved } = await dialog(t, [
        tree('a'),
        tree('b'),
        tree('c')
      ]);
      const done = confirmCleanup();
      if (refused) await reply(1, { ok: false, message: 'Review again' });
      else {
        pending[1].reject(new Error());
        await setImmediate();
      }
      assert.ok(cleanup.busy);
      cancelCleanup();
      await confirmCleanup();
      assert.equal(bodies.length, 2);
      await reply(0, { ok: true, warning: 'Git still lists it.' });
      await done;
      assert.deepEqual(warnings, ['Git still lists it.']);
      assert.deepEqual(resolved, []);
      assert.equal(cleanup.busy, false);
      assert.match(cleanup.error, refused ? /Review again/ : /interrupted/);
      assert.equal(review.completed, 1);
      assert.deepEqual(
        review.trees.map((row) => [row.name, row.choice]),
        [
          ['b', refused ? 'keep' : 'permanent'],
          ['c', 'permanent']
        ]
      );
      setAllChoice('trash');
      const retry = confirmCleanup();
      assert.deepEqual(
        bodies.map((b) => b.token),
        ['delete-a', 'delete-b', 'trash-b', 'trash-c']
      );
      await reply(2);
      await reply(3);
      await retry;
      await action;
      assert.deepEqual(resolved, [true]);
      assert.equal(cleanup.error, '');
    }
  );
}
