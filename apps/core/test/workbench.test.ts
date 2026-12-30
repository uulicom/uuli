import assert from 'node:assert/strict';
import { linkedApp, takeRequestedPreviews } from '#lib/chats/app-preview.ts';
import test from 'node:test';
import { dimension, filePane, dockKey, readDock, teamPane } from '#lib/chats/workbench.ts';
import { chatGroups, commandMatches } from '#lib/shell/palette-words.ts';
import { backToSearch, matchScore, ranked, type Command } from '#lib/ui/commands.ts';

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
test('Teams and project tools share position and restore the previous team width', () => {
  assert.deepEqual(teamPane(1200), { size: 468, full: false });
  assert.deepEqual(teamPane(714, 900), { size: 340, full: false });
  assert.equal(teamPane(713).full, true);
  assert.equal(teamPane(1200, 100).size, 340);
  const saved = readDock('{"open":"teams","teamWidth":574,"width":402,"side":"bottom"}');
  assert.equal(saved.open, '');
  const personal = JSON.stringify({
    ...saved,
    open: 'teams',
    team: 'garden',
    expanded: true,
    url: 'ignored'
  });
  assert.deepEqual(readDock(personal, 'chat'), { ...saved, open: 'teams', team: 'garden' });
  assert.deepEqual(readDock(personal), saved);
  assert.equal(readDock('{"open":"teams","team":12}', 'chat').team, undefined);
  assert.equal(readDock('{"open":"changes","expanded":true}', 'chat').expanded, true);
  assert.equal(readDock().side, 'right');
  assert.equal(saved.width, 574);
  assert.equal(saved.side, 'bottom');
  assert.equal(teamPane(1200, saved.width).size, 574);
  assert.equal(readDock('{"teamWidth":"500"}').width, readDock().width);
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

const command = (id: string, label = id, words?: string): Command => ({
  id,
  label,
  words,
  icon: 'branch',
  run: () => assert.fail('Finding a command never runs it')
});
test('Chat commands leave room for navigation while retaining every other command', () => {
  const commands = [
    'toggle-terminal',
    'open-diffs',
    'hosts',
    'open-preview',
    'project-actions',
    'project-action:tests',
    'project-action:docs',
    'find-in-chat'
  ].map((id) => command(id));
  const nav = ['new', 'new-project', 'add-task', '/projects', '/list', '/settings'].map((id) =>
    command(id)
  );
  const [local, go, more] = chatGroups(commands, nav);
  assert.deepEqual(
    local.rows.map((r) => r.id),
    ['toggle-terminal', 'open-diffs', 'open-preview', 'project-actions', 'project-action:tests']
  );
  assert.deepEqual(
    go.rows.map((r) => r.id),
    ['new', '/projects', '/list', '/settings']
  );
  assert.deepEqual(
    more.rows.map((r) => r.id),
    ['hosts', 'project-action:docs', 'find-in-chat']
  );
  assert.deepEqual(
    chatGroups([command('find-in-chat')], [])[0].rows.map((r) => r.id),
    ['find-in-chat']
  );
});
test('A task with a built-in name cannot take over Changes or Project actions', () => {
  const commands = [
    command('project-action:move', 'Changes'),
    command('project-move', 'Move uncommitted changes'),
    command('project-action:diffs', 'Diffs'),
    command('project-action:other', 'Project actions'),
    command('open-diffs', 'Open Changes', 'diffs review changes'),
    command('project-actions', 'Project actions')
  ];
  for (const q of ['changes', ' DIFFS ', 'open changes'])
    assert.equal(commandMatches(commands, q)[0].id, 'open-diffs');
  assert.equal(commandMatches(commands, 'Project actions')[0].id, 'project-actions');
  assert.equal(commandMatches(commands, 'move changes')[0].id, 'project-move');
});

test('only managed links for the chat or visible handoffs open in its workbench', () => {
  const row = { chat: 'c', session: 's', token: 't', port: 3100, ready: true };
  const servers = [{ ...row, endpoints: [{ ...row, token: 'endpoint', port: 3101 }] }];
  const link = 'http://127.0.0.1:3100/';
  for (const raw of [
    'http://example.org:3100/',
    'http://localhost:3100@other/',
    'http://localhost:3100/../',
    'http://localhost:3100/?key=abc',
    'http://localhost:3100//external',
    'http://localhost:3102/'
  ])
    assert.equal(linkedApp(raw, 'c', servers), undefined);
  assert.equal(linkedApp(link, 'other', servers), undefined);
  assert.equal(linkedApp(link, 'c', [{ ...row, ready: false }]), undefined);
  assert.deepEqual(
    linkedApp('http://localhost:3101/path', 'parent', servers, new Map([['c', 'child']]))?.target,
    { chat: 'c', session: 's', token: 'endpoint', port: 3101, path: '/path' }
  );
});

test('a Preview request targets the exact live endpoint and is consumed only once', () => {
  const row = { chat: 'c', session: 'a', token: 'main', port: 3200, ready: true };
  const endpoint = { ...row, token: 'child', port: 3201 };
  const servers = [{ ...row, endpoints: [endpoint] }];
  const request = { ...endpoint, action: 'open' as const, id: 'request', expires: 30 };
  const data = { servers, previewRequests: [request] };
  assert.deepEqual(takeRequestedPreviews('other', data, 10), []);
  assert.deepEqual(takeRequestedPreviews('c', data, 30), []);
  for (const changed of [{ ready: false }, { session: 'stale' }, { token: 'new' }])
    assert.deepEqual(
      takeRequestedPreviews('c', { ...data, servers: [{ ...endpoint, ...changed }] }, 10),
      []
    );
  const [open] = takeRequestedPreviews('c', data, 10);
  assert.ok(open.action === 'open');
  assert.deepEqual(open.app.target, {
    chat: 'c',
    session: 'a',
    token: 'child',
    port: 3201,
    path: undefined
  });
  assert.deepEqual(takeRequestedPreviews('c', data, 11), []);
  const close = { ...request, action: 'close' as const, id: 'close' };
  const stopped = { servers: [], previewRequests: [close] };
  assert.deepEqual(takeRequestedPreviews('c', stopped, 12), [{ action: 'close', request: close }]);
  assert.deepEqual(takeRequestedPreviews('c', stopped, 13), []);
});
