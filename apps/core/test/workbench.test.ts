import assert from 'node:assert/strict';
import test from 'node:test';
import { dimension, filePane, dockKey, readDock } from '#lib/chats/workbench.ts';
import { backToSearch, matchScore, ranked } from '#lib/ui/commands.ts';

const key = (partial: Partial<KeyboardEvent>) => partial as KeyboardEvent;
test('Only empty, deliberate Backspace goes up to chats and projects', () => {
  const back = key({ key: 'Backspace' });
  assert.ok(backToSearch(back, ''));
  assert.ok(!backToSearch(back, 'x'));
  assert.ok(!backToSearch(back, ' '));
  for (const modifier of ['isComposing', 'repeat', 'altKey', 'shiftKey', 'ctrlKey', 'metaKey'])
    assert.ok(!backToSearch(key({ ...back, [modifier]: true }), ''));
  assert.ok(!backToSearch(key({ key: 'Escape' }), ''));
});
test('Workbench shortcuts match system modifier without intercepting editing, split terminal or IME', () => {
  for (const mac of [true, false]) {
    const base = mac ? { metaKey: true } : { ctrlKey: true };
    for (const [code, shiftKey, tool] of [
      ['KeyJ', false, 'terminal'],
      ['KeyD', true, 'changes'],
      ['KeyP', true, 'preview']
    ] as const) {
      const e = key({ ...base, code, shiftKey });
      assert.equal(dockKey(e, mac), tool);
      assert.equal(dockKey(e, !mac), undefined);
      for (const modifier of ['defaultPrevented', 'altKey', 'isComposing'])
        assert.equal(dockKey(key({ ...e, [modifier]: true }), mac), undefined);
    }
    assert.equal(dockKey(key({ ...base, code: 'KeyD' }), mac), undefined);
  }
});
test('Dock layout restores only recognized choices and remains bounded by available space', () => {
  assert.deepEqual(readDock('bad'), readDock());
  assert.deepEqual(readDock('{"open":"x","side":"left","width":-1,"height":"auto"}'), readDock());
  const dock = { open: 'preview', side: 'right', width: 411, height: 194 };
  assert.deepEqual(readDock(JSON.stringify({ ...dock, path: 'unused' })), dock);
  assert.equal(dimension(950, 950, true), 576);
  assert.equal(dimension(90, 900, true), 320);
  assert.equal(dimension(0, 650, false), 224);
  assert.equal(dimension(999, 650, false), 314);
  assert.equal(dimension(500, 166, false), 0);
});
test('Ranking favors exact commands over fuzzy keywords, with stable ties', () => {
  const list = [
    { label: 'Check', words: 'terminal' },
    { label: 'Toggle terminal' },
    { label: 'Terminal settings' },
    { label: 'Terminal' }
  ];
  assert.deepEqual(
    ranked(list, 'terminal').map((c) => c.label),
    ['Terminal', 'Check', 'Terminal settings', 'Toggle terminal']
  );
  assert.equal(ranked(list, 'tgltrm')[0]?.label, 'Toggle terminal');
  assert.equal(ranked(list, 'zz').length, 0);
  assert.equal(matchScore('Développement', 'DÉV'), 1);
});

test('Changes fits the file list to this dock without losing the stored preference', () => {
  assert.equal(filePane(undefined, 920, 1280).size, 294);
  assert.equal(filePane(40, 920, 1280).size, 176);
  assert.equal(filePane(1000, 1920, 1920).size, 640);
  const saved = readDock('{"fileWidth":480}');
  assert.equal(filePane(saved.fileWidth, 680, 1280).size, 296);
  assert.equal(filePane(saved.fileWidth, 1000, 1280).size, 480);
  for (const invalid of [null, '500', -8, 0, 10001]) {
    assert.equal(readDock(JSON.stringify({ fileWidth: invalid })).fileWidth, undefined);
  }
});
