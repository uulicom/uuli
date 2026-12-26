import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  includeFront,
  pinFront,
  pinSelected,
  needsWindowChoice,
  replayHint
} from '../src/routes/hud/front.ts';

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

test('a Windows picker selection pins the chosen app without opening the screenshot canvas', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ on: true }));
  const actions: unknown[] = [];
  const frame = { key: 'overlay', picture: { rgba: 'pixels' }, marks: [] };
  const invoke = async (_: string, args: Record<string, unknown>) => {
    actions.push(args);
    return args.action === 'pin-window' ? 'selected' : [frame];
  };
  const choice = { key: 'once', app: 'Gallery' };
  const target = await pinSelected(invoke, choice);
  assert.deepEqual(target, { key: 'selected', app: 'Gallery' });
  assert.deepEqual(actions, [{ action: 'pin-window', target: 'once' }]);
  assert.deepEqual(await includeFront(invoke, target.key, () => true), [frame]);
  assert.deepEqual(actions[1], { action: 'include-front', target: 'selected' });
  await assert.rejects(pinSelected(async () => null, choice));
});

test('missing context requires an explicit text-only choice before sending', () => {
  for (const front of ['off', 'unavailable'] as const) {
    assert.equal(needsWindowChoice(front, false), true);
    assert.equal(needsWindowChoice(front, true), false);
  }
  assert.equal(needsWindowChoice('omit', false), false);
  assert.equal(needsWindowChoice({ key: 'verified' }, false), false);
});

test('failed replay distinguishes pending GNOME upgrades and changed windows', () => {
  assert.match(replayHint('updating'), /log out and back in/);
  assert.match(replayHint('restart'), /log out and back in/);
  assert.match(replayHint('repair'), /Repair Window Ink/);
  assert.match(replayHint('ready'), /same window/);
  assert.match(replayHint(''), /same window/);
});

test('a GNOME monitor pin is disclosed before asking and still requires sharing at send time', async (t) => {
  let on = true;
  t.mock.method(globalThis, 'fetch', async () => Response.json({ on }));
  const key = 'screen:123';
  const calls: unknown[] = [];
  const invoke = async (_: string, args: Record<string, unknown>) => {
    calls.push(args);
    return key;
  };
  assert.deepEqual(await pinFront(invoke, () => true), { key, screen: true });
  on = false;
  await assert.rejects(includeFront(invoke, key, () => true));
  assert.deepEqual(calls, [{ action: 'front' }]);
});
