import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { LiveTurn } from '../src/lib/server/live/turn.ts';
import { useThrowawayHome } from './home.ts';

useThrowawayHome('preview-wait');

test('a pending start is visible only to its session, blocks duplicate prompts and releases on stop', async (t) => {
  let cards = 0;
  const shown = Promise.withResolvers<void>();
  t.mock.module('../src/lib/server/live/preview-approval.ts', {
    exports: {
      previewAllowed: async () => true,
      approvePreview: async (...args: unknown[]) => {
        cards++;
        if (cards > 1) return false;
        const cancel = args.at(-1) as AbortSignal;
        shown.resolve();
        return new Promise<boolean>((resolve) =>
          cancel.addEventListener('abort', () => resolve(false))
        );
      }
    }
  });
  const { manageServer, previewRows, stopPreview } =
    await import('../src/lib/server/live/dev-server.ts');
  const turn = (id: string) =>
    ({ chat: id, write: { session: { id, chat: id, worktree: {} } } }) as LiveTurn;
  const mine = turn('first');
  const other = turn('second');
  const start = { action: 'start', command: 'never-run', port: 4400 } as const;
  const first = manageServer(mine, start);
  await shown.promise;
  try {
    assert.deepEqual(previewRows(), []);
    for (const request of [
      { action: 'status' },
      { action: 'status', port: 4400 },
      start,
      { ...start, port: 4401 }
    ] as const) {
      const result = await manageServer(mine, request);
      assert.match(result.notes[0], /Waiting for your approval.*4400/);
      assert.doesNotMatch(result.notes[0], /never-run/);
    }
    assert.equal(cards, 1);
    assert.doesNotMatch(
      (await manageServer(other, { action: 'status' })).notes[0],
      /approval|4400/
    );
    await stopPreview('second', 4400);
    assert.match((await manageServer(mine, { action: 'status' })).notes[0], /approval/);
    await manageServer(mine, { action: 'stop', port: 4400 });
    assert.match((await first).notes[0], /did not run/);
    assert.doesNotMatch((await manageServer(mine, { action: 'status' })).notes[0], /approval/);
    await manageServer(mine, start);
    assert.equal(cards, 2);
    const status = async (turn: LiveTurn, port?: number) =>
      (await manageServer(turn, { action: 'status', port })).notes[0];
    for (const port of [undefined, 4400]) {
      const note = await status(mine, port);
      assert.match(note, /declined, cancelled or expired/);
      assert.doesNotMatch(note, /never-run/);
      assert.doesNotMatch(await status(other, port), /Last preview/);
    }
    assert.doesNotMatch(await status(mine, 4401), /Last preview/);
    await stopPreview('first', 4400);
    assert.doesNotMatch(await status(mine), /Last preview/);
  } finally {
    await stopPreview('first');
  }
});
