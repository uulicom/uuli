import test from 'node:test';
import assert from 'node:assert/strict';
import { agyAction, settledAgyActions } from '#lib/server/ai/agy-receipts.ts';
import type { LiveTurn } from '#lib/server/live/turn.ts';

for (const interactive of [false, true])
  for (const resolved of [false, true])
    test(
      'uncollected ' +
        (resolved ? 'completed' : 'open') +
        ' receipt after ' +
        (interactive ? 'interactive' : 'worker') +
        ' exit',
      async (t) => {
        t.mock.timers.enable({ apis: ['setTimeout'] });
        const turn = { signal: new AbortController().signal } as LiveTurn;
        const action = Promise.withResolvers<{ content: [] }>();
        const first = agyAction(turn, () => action.promise);
        t.mock.timers.tick(110000);
        assert.equal((await first)._meta?.['uuli/outcome'], 'waiting');
        if (resolved) action.resolve({ content: [] });
        const finish = settledAgyActions(turn, interactive);
        t.mock.timers.tick(interactive ? 30000 : 2000);
        assert.equal(
          await Promise.race([
            finish,
            new Promise((resolve) => setImmediate(() => resolve('hung')))
          ]),
          false
        );
        assert.equal(await settledAgyActions(turn, interactive), true);
      }
    );
