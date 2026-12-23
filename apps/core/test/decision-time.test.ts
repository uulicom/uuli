import assert from 'node:assert/strict';
import { test } from 'node:test';
import { activeDeadline, pauseForDecision } from '../src/lib/server/decision-time.ts';

test('a tool and its provider keep only unused active time across overlapping decisions', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const fired: string[] = [];
  const timer = (name: string, ms: number, scope?: string) =>
    activeDeadline(ms, () => fired.push(name), scope);
  timer('provider', 20, 'one');
  timer('unrelated', 10, 'two');
  const tool = timer('tool', 15);
  timer('parallel tool', 14);
  t.mock.timers.tick(5);
  const resume = await tool.run(async () => {
    await Promise.resolve();
    return pauseForDecision('one');
  });
  // A second card reached the same provider in a separate MCP request.
  const second = pauseForDecision('one');
  t.mock.timers.tick(90 * 24 * 60 * 60_000);
  assert.deepEqual(fired, ['unrelated', 'parallel tool']);
  resume();
  resume();
  t.mock.timers.tick(9);
  assert.deepEqual(fired, ['unrelated', 'parallel tool']);
  t.mock.timers.tick(1);
  assert.deepEqual(fired, ['unrelated', 'parallel tool', 'tool']);
  second();
  t.mock.timers.tick(14);
  assert.equal(fired.length, 3);
  t.mock.timers.tick(1);
  assert.equal(fired.at(-1), 'provider');
});

test('stopped work cannot restart its deadline when a card is closed', (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const deadline = activeDeadline(1, () => assert.fail('stopped'), 'stopped');
  const resume = pauseForDecision('stopped');
  deadline.stop();
  resume();
  t.mock.timers.tick(1000);
});
