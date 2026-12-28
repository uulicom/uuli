import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';

test('only the local main chat window has terminal IPC permissions', () => {
  const root = new URL('../src-tauri/capabilities/', import.meta.url);
  const allowed = readdirSync(root)
    .filter((file) => file.endsWith('.json'))
    .map((file) => JSON.parse(readFileSync(new URL(file, root), 'utf8')))
    .filter((item) => item.permissions.some((p: string) => p.startsWith('allow-pty-')));
  assert.equal(allowed.length, 1);
  assert.deepEqual(allowed[0].windows, ['main']);
  // Tauri HTTP IPC uses the Origin header, which has no path. Rust verifies
  // window.url() against the exact port and signed /chats/<id> on each call.
  assert.deepEqual(allowed[0].remote.urls, ['http://127.0.0.1:*']);
  assert.equal(allowed[0].local, false);
  assert.deepEqual(allowed[0].permissions.sort(), [
    'allow-pty-activity',
    'allow-pty-attach',
    'allow-pty-close',
    'allow-pty-create',
    'allow-pty-end',
    'allow-pty-list',
    'allow-pty-resize',
    'allow-pty-write'
  ]);
});
