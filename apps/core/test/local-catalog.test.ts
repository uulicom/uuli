import assert from 'node:assert/strict';
import { test } from 'node:test';
import { useThrowawayHome } from './home.ts';
const root = useThrowawayHome('catalog', { scan: true, closeMemory: true });
const { localCatalog } = await import('../src/lib/server/ai/local-catalog.ts');
const { openTurn, closeTurn } = await import('../src/lib/server/live/turn.ts');
const agent = { cli: 'claude' as const };
test('deferred tools still require the current turn and the approved scope', async () => {
  const access = { aiReadsText: true, liveReads: true, sources: {}, folders: [], agent };
  const mem = await (await import('@uuli/memory')).memory();
  await mem.setSetting('access', access);
  const turn = openTurn({ agent, access, firstLine: 1, now: new Date() })!;
  const controller = new AbortController();
  try {
    const catalog = await localCatalog(turn);
    assert.ok(catalog);
    assert.ok(!catalog.spec.tools.some((t) => t.name === 'capability_help'));
    assert.equal(catalog.spec.tools.find((t) => t.name === 'read_file')?.deferLoading, false);
    assert.ok(catalog.spec.tools.some((t) => t.deferLoading));
    assert.ok(!catalog.spec.tools.some((t) => t.name === 'write_file'));
    assert.ok(!JSON.stringify(catalog.spec).includes(turn.token));
    assert.equal((await catalog.call('write_file', {}, controller.signal)).isError, true);
    closeTurn(turn);
    assert.equal(
      (await catalog.call('read_file', { path: 'test' }, controller.signal)).isError,
      true
    );
  } finally {
    closeTurn(turn);
  }
});
