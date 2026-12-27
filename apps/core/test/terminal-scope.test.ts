import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { randomBytes } from 'node:crypto';
import { useThrowawayHome } from './home.ts';

const home = realpathSync(join(useThrowawayHome('terminal-scope', { scan: true }), 'home'));
const homes = await import('#lib/server/homes.ts');
mock.module('#lib/server/homes.ts', { exports: { ...homes, macDesktop: () => true } });
const mac = await import('#lib/server/live/mac-command.ts');
mock.module('#lib/server/live/mac-command.ts', {
  exports: {
    ...mac,
    macCommandsAvailable: () => true,
    macCommandEnv: () => ({ HOME: home, PATH: '/usr/bin:/bin' })
  }
});
const { memory } = await import('@uuli/memory');
const { startSignIn } = await import('#lib/server/sign-in.ts');
const { createChat } = await import('#lib/server/chats.ts');
const { projectKey } = await import('#lib/server/folder-defaults.ts');
const { terminalScope, sharedTerminalCheckout } = await import('#lib/server/live/terminal.ts');
const { beginWork } = await import('#lib/server/live/worktree.ts');
const { stopSession } = await import('#lib/server/live/session.ts');

test(
  'the terminal can open before work and return to a saved checkout after work',
  { skip: process.platform !== 'darwin' },
  async () => {
    const stdin = new PassThrough();
    const ready = startSignIn({ env: { UULI_APP: '1' }, stdin });
    stdin.end(randomBytes(32).toString('hex') + '\n');
    await ready;
    const mem = await memory();
    const access = { folders: [], sources: {}, liveReads: true, liveWrites: true };
    await mem.setSetting('access', access);
    const root = join(home, 'Garden');
    mkdirSync(root);
    const git = (...args: string[]) =>
      execFileSync('git', [
        '-C',
        root,
        '-c',
        'core.hooksPath=/dev/null',
        '-c',
        'user.name=Test',
        '-c',
        'user.email=test@example.invalid',
        ...args
      ]);
    git('init', '-b', 'main');
    git('commit', '--allow-empty', '-m', 'Start');
    const { id } = await createChat({});
    assert.equal(await terminalScope(id, ''), null);
    await mem.setSetting(projectKey(id), '~/Garden');
    const pathOf = async (chat: string, session = '', original?: string) => {
      const grant = await terminalScope(chat, session, original);
      assert.ok(grant && typeof grant === 'object' && 'payload' in grant);
      return JSON.parse(grant.payload).scope.worktreePath;
    };
    assert.equal(await pathOf(id), root);
    assert.ok(await sharedTerminalCheckout(id, ''));
    await mem.db.query('update chats set title_private=true where id=$1', [id]);
    assert.equal(await sharedTerminalCheckout(id, ''), undefined);
    assert.equal(await pathOf(id), root);
    const { id: other } = await createChat({});
    const started = await beginWork(other, root, 'head');
    assert.ok(started.ok, started.ok ? '' : started.message);
    const folder = started.session.folder;
    assert.notEqual(folder, root);
    assert.equal(await terminalScope(other, ''), null);
    assert.equal(await pathOf(other, started.session.id), folder);
    assert.ok(await sharedTerminalCheckout(other, started.session.id));
    stopSession(other);
    assert.equal(await pathOf(other), folder);
    await mem.setSetting(projectKey(other), '~/Garden');
    git('worktree', 'remove', folder);
    assert.equal(await sharedTerminalCheckout(other, ''), undefined);
    const offer = await terminalScope(other, '');
    assert.ok(offer && typeof offer === 'object' && 'recovery' in offer);
    assert.equal(offer.recovery.project, '~/Garden');
    const original = offer.recovery.original;
    assert.ok(original);
    assert.equal(await terminalScope(other, '', 'stale'), null);
    assert.equal(await terminalScope(id, '', original), null);
    assert.equal(await pathOf(other, '', original), root);
    await mem.setSetting('access', { ...access, privateMode: true });
    assert.equal(await terminalScope(other, ''), null);
    assert.equal(await terminalScope(other, '', original), null);
    await mem.setSetting('access', { ...access, liveWrites: false });
    assert.equal(await terminalScope(other, '', original), null);
    await mem.setSetting('access', access);
    mkdirSync(folder);
    assert.equal(await terminalScope(other, '', original), 'unavailable');
    const fresh = await beginWork(other, root, 'head');
    assert.ok(fresh.ok, fresh.ok ? '' : fresh.message);
    assert.notEqual(fresh.session.folder, folder);
    assert.equal(await pathOf(other, fresh.session.id), fresh.session.folder);
    assert.equal(await terminalScope(other, '', original), null);
    git('worktree', 'remove', fresh.session.folder);
    assert.equal(await terminalScope(other, ''), 'unavailable');
    stopSession(other);
    assert.equal(await terminalScope(other, '', original), null);
  }
);
