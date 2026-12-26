import { test } from 'node:test';
import assert from 'node:assert/strict';
import { includeFront, pinFront } from '../src/routes/hud/front.ts';

test('Ask remembers a reference, then captures exactly one window with no drawing', async (t) => {
  const actions: unknown[] = [];
  const frame = { key: 'replay', picture: { rgba: 'pixels' }, marks: [] };
  t.mock.method(globalThis, 'fetch', async () => Response.json({ on: true }));
  const invoke = async (cmd: string, args: Record<string, unknown>) => {
    assert.equal(cmd, 'hud_action');
    actions.push(args);
    return args.action === 'front' ? 'original' : [frame];
  };
  assert.deepEqual(await pinFront(invoke, () => true), { key: 'original' });
  assert.deepEqual(actions, [{ action: 'front' }]);
  assert.deepEqual(await includeFront(invoke, 'original', () => true), [frame]);
  assert.deepEqual(actions[1], { action: 'include-front', target: 'original' });
});

test('no capture after permission revocation, a closed HUD or a failed permission check', async (t) => {
  let on = false;
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => Response.json({ on }));
  const invoke = async () => ++calls;
  assert.equal(await pinFront(invoke, () => true), 'off');
  await assert.rejects(includeFront(invoke, 'old', () => true));
  on = true;
  await assert.rejects(includeFront(invoke, 'old', () => false));
  assert.equal(await pinFront(invoke, () => false), 'unavailable');
  assert.equal(calls, 0);
});

test('unavailable and ambiguous captures are never treated as text questions', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ on: true }));
  assert.equal(
    await pinFront(
      async () => Promise.reject(),
      () => true
    ),
    'unavailable'
  );
  for (const result of [[], [{}], [{}, {}], null]) {
    await assert.rejects(
      includeFront(
        async () => result,
        'old',
        () => true
      )
    );
  }
});
