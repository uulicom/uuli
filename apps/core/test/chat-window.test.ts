import assert from 'node:assert/strict';
import { test } from 'node:test';
import { useThrowawayHome } from './home.ts';
useThrowawayHome('chat-window', { scan: true, closeMemory: true });
test('history adapts to attachments and preserves long answers and corrections intact', async () => {
  const { fitHistory, historyBudget, coverage } = await import('../src/lib/server/chat-window.ts');
  const { contextLines } = await import('../src/lib/chats/context.ts');
  const history = Array.from({ length: 50 }, (_, i) => ({
    id: String(i),
    role: i % 2 ? 'uuli' : 'you',
    text: '文'.repeat(i === 0 ? 100 : 5400) + ' marker ' + i
  }));
  const limit = historyBudget({ cli: 'codex' }, {});
  assert.ok(historyBudget({ cli: 'claude', model: 'claude-opus-5' }, {}) > limit);
  assert.ok(
    historyBudget(
      { cli: 'codex' },
      { attachments: [{ marker: 'file', text: 'x'.repeat(20000) }] }
    ) < limit
  );
  assert.deepEqual(fitHistory(history.slice(0, 7), limit), history.slice(0, 7));
  const kept = fitHistory(history, limit);
  assert.ok(kept.length < history.length);
  assert.equal(kept[0], history[0]);
  assert.equal(kept.at(-1), history.at(-1));
  assert.ok(kept.every((line) => history.includes(line)));
  assert.ok(kept.reduce((n, m) => n + Buffer.byteLength(m.text), 0) <= limit);
  const report = { provider: 'claude' as const, ...coverage(history, kept) };
  assert.deepEqual(contextLines(history, report), kept);
  assert.ok(!JSON.stringify(report).includes('marker'));
  assert.deepEqual(fitHistory(history, 0), []);
});

test('after compaction only named unambiguous generated files get fresh same-chat receipts', async () => {
  const { compactedFileReviews } = await import('../src/lib/server/live/inputs.ts');
  const item = (name: string, state: import('../src/lib/server/live/changes.ts').ItemState) => ({
    id: name,
    added: 0,
    removed: 0,
    path: '/never-shared/' + name,
    root: '/never-shared',
    shown: name,
    state,
    kind: 'create' as const,
    doc: { name: 'image', bytes: 42, source: 'private', generated: true as const }
  });
  const card = item('rooms.png', 'waiting');
  const sets = [
    {
      chat: 'here',
      message: 'm',
      items: [
        card,
        item('other.png', 'applied'),
        item('double.png', 'waiting'),
        item('double.png', 'applied'),
        { ...item('local.txt', 'applied'), doc: undefined }
      ]
    },
    { chat: 'elsewhere', message: 'm', items: [item('foreign.png', 'applied')] },
    { chat: 'here', message: null, items: [item('unfinished.png', 'waiting')] }
  ];
  const get = () =>
    compactedFileReviews(
      'here',
      'rooms.png was pending. double.png local.txt foreign.png unfinished.png',
      sets
    );
  assert.deepEqual(get(), ['rooms.png (awaiting review)']);
  assert.deepEqual(compactedFileReviews('here', 'previous-rooms.png rooms.png.bak', sets), []);
  card.state = 'applied';
  assert.deepEqual(get(), ['rooms.png (saved)']);
  card.state = 'undone';
  assert.deepEqual(get(), ['rooms.png (undone)']);
});
