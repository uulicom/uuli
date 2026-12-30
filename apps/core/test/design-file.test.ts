import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { join } from 'node:path';
import * as threads from 'node:worker_threads';
import { useThrowawayHome } from './home.ts';
const dir = useThrowawayHome('design-errors', { scan: true });
let crash = false;
class FixtureWorker extends threads.Worker {
  constructor(file: string | URL, options?: threads.WorkerOptions) {
    if (crash && String(file).endsWith('generator.mjs'))
      super("throw Error('fixture-worker-failure')", { eval: true, execArgv: [], env: {} });
    else super(file, options);
  }
}
mock.module('node:worker_threads', { exports: { ...threads, Worker: FixtureWorker } });
const { openHistory } = await import('#lib/server/diagnostic-store.ts');
const { withHistory } = await import('#lib/server/diagnostics.ts');
const { memory } = await import('@uuli/memory');
const { openTurn, closeTurn } = await import('#lib/server/live/turn.ts');
const { handleLocalMcp } = await import('#lib/server/live/server.ts');
test('design_file reports script and format errors to the model and reserves failures for worker crashes', async (t) => {
  const access = {
    agent: { cli: 'claude' as const },
    aiReadsText: true,
    liveReads: true,
    liveWrites: true,
    folders: [],
    sources: {}
  };
  await (await memory()).setSetting('access', access);
  const turn = openTurn({
    agent: access.agent,
    access,
    firstLine: 1,
    now: new Date(),
    chat: 'garden'
  })!;
  const db = openHistory(join(dir, 'design-history'));
  t.after(() => {
    closeTurn(turn);
    db.close();
  });
  await withHistory(db, async () => {
    for (const [format, code, expected] of [
      ['txt', "throw new Error('fixture-typo')", /generator failed/],
      ['...', 'return 1', /extension/],
      ['svg', 'return "invalid"', /svg/i],
      ['txt', 'return "hello"', /could not finish/]
    ] as const) {
      crash = code === 'return "hello"';
      const response = await handleLocalMcp(
        new Request('http://localhost/mcp/local', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
            authorization: 'Bearer ' + turn.token,
            'mcp-protocol-version': '2025-06-18'
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: { name: 'design_file', arguments: { format, code } }
          })
        })
      );
      const { result } = await response.json();
      assert.equal(result.isError, true);
      assert.match(JSON.stringify(result.content), expected);
    }
    const rows = db.read(0).filter((r) => r.event === 'mcp.live');
    assert.doesNotMatch(JSON.stringify(rows), /fixture-typo|fixture-worker-failure/);
    assert.deepEqual(
      rows.map((r) => [r.level, (r.data as { reason: string }).reason]),
      [...Array(3).fill(['info', 'refused']), ['error', 'failed']]
    );
  });
});
