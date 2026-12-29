import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:net';
import { setTimeout as wait } from 'node:timers/promises';
import {
  reservePreviewPort,
  portReserved,
  claimPreviewPort,
  releasePreviewPort
} from '../src/lib/server/live/preview-ports.ts';

const available = () => false;
function bind(port: number) {
  const listener = createServer();
  return new Promise<void>((resolve, reject) => {
    listener.once('error', reject);
    listener.listen(port, '127.0.0.1', () => listener.close(() => resolve()));
  });
}

test('parallel workers hold distinct loopback sockets, even while launch approval waits', async () => {
  const agents = Array.from({ length: 8 }, (_, i) => ({
    id: 'session-' + i,
    turn: new AbortController()
  }));
  try {
    const ports = await Promise.all(
      agents.map(({ id, turn }) => reservePreviewPort(id, turn.signal, available))
    );
    assert.equal(new Set(ports).size, agents.length);
    for (const [i, port] of ports.entries()) {
      const { id, turn } = agents[i];
      assert.ok(port && port >= 1024);
      assert.equal(await reservePreviewPort(id, turn.signal, available), port);
      assert.equal(
        await reservePreviewPort(id, new AbortController().signal, available),
        undefined
      );
      assert.equal(
        claimPreviewPort(id, agents[(i + 1) % agents.length].turn.signal, port),
        undefined
      );
      const claim = claimPreviewPort(id, turn.signal, port);
      assert.ok(claim);
      assert.equal(claimPreviewPort(id, turn.signal, port), undefined);
      await assert.rejects(bind(port), { code: 'EADDRINUSE' });
      assert.equal(claim.handoff(port + 1), false);
      assert.ok(portReserved(port));
      assert.equal(claim.handoff(port), true);
      assert.equal(claim.handoff(port), false);
      assert.ok(!portReserved(port));
      await bind(port);
    }
  } finally {
    for (const a of agents) a.turn.abort();
  }
});

test('expiry, cancellation and session teardown release only the matching lease', async () => {
  const turn = new AbortController();
  const port = await reservePreviewPort('expires', turn.signal, available, 10);
  assert.ok(port);
  await wait(35);
  assert.ok(!portReserved(port));
  const pending = await reservePreviewPort('cancel', turn.signal, available);
  const owned = await reservePreviewPort('stop', turn.signal, available, 30);
  assert.ok(owned && pending);
  const old = claimPreviewPort('stop', turn.signal, owned);
  assert.ok(old);
  await wait(35);
  assert.ok(portReserved(owned));
  releasePreviewPort('stop');
  assert.ok(!portReserved(owned));
  const next = await reservePreviewPort('stop', turn.signal, available);
  assert.equal(old.handoff(owned), false);
  old.release();
  assert.ok(next && portReserved(next));
  const aborted = claimPreviewPort('cancel', turn.signal, pending);
  assert.ok(aborted);
  turn.abort();
  assert.equal(aborted.handoff(pending), false);
  assert.ok(!portReserved(pending) && !portReserved(next));
  assert.equal(await reservePreviewPort('closed', turn.signal, available), undefined);
  assert.equal(
    await reservePreviewPort('busy', new AbortController().signal, () => true),
    undefined
  );
});
