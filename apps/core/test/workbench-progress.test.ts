import assert from 'node:assert/strict';
import { mock, test } from 'node:test';

let listeners = 0;
mock.module('#lib/server/chats.ts', {
  exports: {
    watchAnswer(id: string, hear: (view: unknown) => void) {
      if (id === 'done') return null;
      listeners++;
      if (id === 'writing') hear({ text: 'Draft' });
      return () => listeners--;
    }
  }
});
const { GET } = await import('../src/routes/api/chats/[id]/progress/+server.ts');

test('additional chat panes get the current answer without holding a stream open', async () => {
  for (const id of ['writing', 'starting', 'done']) {
    const url = new URL('http://localhost/api/chats/' + id + '/progress?snapshot=1');
    const response = await GET({ url, request: new Request(url), params: { id } } as Parameters<
      typeof GET
    >[0]);
    assert.equal(listeners, 0);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await response.json(), {
      active: id !== 'done',
      view: id === 'writing' ? { text: 'Draft' } : null
    });
  }
});
test('the primary answer stream releases its listener on cancellation', async () => {
  const url = new URL('http://localhost/api/chats/writing/progress');
  const response = await GET({
    url,
    request: new Request(url),
    params: { id: 'writing' }
  } as Parameters<typeof GET>[0]);
  assert.equal(listeners, 1);
  await response.body?.cancel();
  assert.equal(listeners, 0);
});
