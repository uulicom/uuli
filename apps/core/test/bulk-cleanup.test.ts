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
const {
  checking,
  cleanup,
  reviewTrees,
  setAllChoice,
  confirmCleanup,
  enablePermanent,
  cancelCleanup
} = await import('#lib/chats/cleanup.svelte.ts');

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
  assert.deepEqual(checking.ids, ['root']);
  await setImmediate();
  assert.deepEqual(checking.ids, []);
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

function archiveRequests(
  t: TestContext,
  shortcut: boolean,
  fresh: object[],
  stillEnabled = shortcut,
  permanent = false,
  stillPermanent = permanent
) {
  const calls: { action: string; mode?: string; token?: string }[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    calls.push(body);
    if (body.action === 'review-trees')
      return Response.json({
        shortcut,
        permanent,
        archiveFolder: 'first',
        count: 1,
        workers: 0,
        stop: 'running',
        trees: [{ chat: 'a', chats: ['a'], name: 'a', reason: 'busy', retry: true }]
      });
    if (body.action === 'stop-review')
      return Response.json({
        shortcut: stillEnabled,
        permanent: stillPermanent,
        archiveFolder: 'first',
        count: 1,
        workers: 0,
        trees: fresh
      });
    return Response.json({ ok: true });
  });
  return calls;
}

test('archive combines stopping and Trash with fresh approval and explicit opt-in', async (t) => {
  const calls = archiveRequests(t, false, [{ ...tree('a'), dirty: true }]);
  const preference = { remember: false };
  const result = reviewTrees(['a'], 'Archive', undefined, preference);
  await setImmediate();
  assert.equal(calls.length, 1);
  assert.equal(cleanup.review?.trees[0].choice, 'trash');
  assert.equal(cleanup.review?.remember, false);
  assert.equal(cleanup.review?.global, false);
  cleanup.review!.remember = true;
  await confirmCleanup();
  assert.equal(await result, true);
  assert.equal(preference.remember, true);
  assert.equal(calls[2].token, 'trash-a');
});

test('saved shortcut skips review and never selects permanent deletion', async (t) => {
  const calls = archiveRequests(t, true, [tree('a')]);
  assert.equal(await reviewTrees(['a'], 'Archive'), true);
  assert.deepEqual(
    calls.map((c) => c.action),
    ['review-trees', 'stop-review', 'clean-tree']
  );
  assert.equal(calls[2].mode, 'trash');
  assert.equal(cleanup.review, null);
});

for (const row of [tree('b'), { ...tree('a'), orphan: true }, { ...tree('a'), reason: 'locked' }]) {
  test(
    'archive returns to review for ' +
      ('reason' in row ? 'locked' : 'orphan' in row ? 'missing project' : 'changed tree'),
    async (t) => {
      const calls = archiveRequests(t, true, [row]);
      const result = reviewTrees(['a'], 'Archive');
      await setImmediate();
      assert.equal(cleanup.review?.automatic, false);
      assert.equal(cleanup.review?.trees[0].choice, 'keep');
      assert.equal(calls.length, 2);
      cancelCleanup();
      assert.equal(await result, false);
    }
  );
}

test('archive shortcut does not bypass Delete', async (t) => {
  const calls = archiveRequests(t, true, [tree('a')]);
  const result = reviewTrees(['a'], 'Delete');
  await setImmediate();
  assert.equal(cleanup.review?.trees[0].choice, 'keep');
  assert.equal(calls.length, 1);
  cancelCleanup();
  assert.equal(await result, false);
});

test('recheck shortcut after stopping before trashing files', async (t) => {
  const calls = archiveRequests(t, true, [tree('a')], false);
  const result = reviewTrees(['a'], 'Archive');
  await setImmediate();
  assert.equal(calls.length, 2);
  assert.equal(cleanup.review?.automatic, false);
  assert.equal(cleanup.review?.trees[0].choice, 'keep');
  cancelCleanup();
  assert.equal(await result, false);
});

test('unfiled chats wait for review even without worktrees', async (t) => {
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ trees: [], count: 1, workers: 0 })
  );
  const result = reviewTrees(['a'], 'Archive');
  await setImmediate();
  assert.ok(cleanup.review);
  assert.equal(cleanup.review.archiveFolder, undefined);
  cancelCleanup();
  assert.equal(await result, false);
});

test('permanent opt-in waits for the second confirmation before stopping or deleting', async (t) => {
  const calls = archiveRequests(t, false, [tree('a')]);
  const pref = { remember: false, permanent: false, global: false };
  const result = reviewTrees(['a'], 'Archive', undefined, pref);
  await setImmediate();
  const review = cleanup.review!;
  review.trees[0].choice = 'permanent';
  review.remember = true;
  review.global = true;
  await confirmCleanup();
  assert.equal(review.warning, true);
  assert.equal(calls.length, 1);
  assert.equal(pref.remember, false);
  await enablePermanent();
  assert.equal(await result, true);
  assert.equal(calls[2].token, 'delete-a');
  assert.equal(pref.remember && pref.permanent && pref.global, true);
});

test('cancelling permanent setup leaves work running and saves nothing', async (t) => {
  const calls = archiveRequests(t, false, [tree('a')]);
  const pref = { remember: false };
  const result = reviewTrees(['a'], 'Archive', undefined, pref);
  await setImmediate();
  cleanup.review!.trees[0].choice = 'permanent';
  cleanup.review!.remember = true;
  await confirmCleanup();
  cancelCleanup();
  assert.equal(await result, false);
  assert.equal(pref.remember, false);
  assert.equal(calls.length, 1);
});

test('approved permanent cleanup uses the fresh deletion token', async (t) => {
  const calls = archiveRequests(t, true, [tree('a')], true, true);
  assert.equal(await reviewTrees(['a'], 'Archive'), true);
  assert.equal(calls[2].mode, 'permanent');
  assert.equal(calls[2].token, 'delete-a');
});

test('changed cleanup method after stopping requires another review', async (t) => {
  const calls = archiveRequests(t, true, [tree('a')], true, true, false);
  const result = reviewTrees(['a'], 'Archive');
  await setImmediate();
  assert.equal(calls.length, 2);
  assert.equal(cleanup.review?.trees[0].choice, 'keep');
  cancelCleanup();
  assert.equal(await result, false);
});

test('a failed review clears the pending chat row', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 503 }));
  const request = reviewTrees(['a'], 'Archive');
  assert.deepEqual(checking.ids, ['a']);
  assert.equal(await request, false);
  assert.deepEqual(checking.ids, []);
  assert.equal(cleanup.review, null);
});
