import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { useThrowawayHome } from './home.ts';

const scratch = useThrowawayHome('reboot-identity', { scan: true, closeMemory: true });
const fs = await import('node:fs');
const home = fs.realpathSync(join(scratch, 'home'));
const root = join(home, 'Orchard');
const git = join(root, '.git');
const file = join(home, 'gh');
fs.mkdirSync(git, { recursive: true });
fs.writeFileSync(file, 'fixture', { mode: 0o700 });
let device = 9101;
const changed = new Map<string, Partial<import('node:fs').Stats>>();
mock.module('node:fs', {
  exports: {
    ...fs,
    default: { ...fs.default },
    statSync(path: string, ...args: []) {
      const info = fs.statSync(path, ...args);
      if (![root, git, file].includes(path)) return info;
      return Object.assign(info, { dev: device }, changed.get(path));
    }
  }
});
const {
  developerIdentity,
  developerIdentityMatches,
  folderView,
  folderKey,
  developerFolderById,
  checkoutSettings
} = await import('#lib/server/folder-defaults.ts');
const { checkoutIdentity, matchesCheckoutIdentity } =
  await import('#lib/server/live/checkout-identity.ts');
const { executablePin, actionPin } = await import('#lib/server/live/cli-trust.ts');
const { memory } = await import('@uuli/memory');
function legacy(folder: string) {
  const ids = [root, git].map((path) => {
    const stat = fs.statSync(path);
    return [device, stat.ino, stat.birthtimeMs];
  });
  return createHash('sha256')
    .update(JSON.stringify([folder, root, ids]))
    .digest('hex');
}
test('a new mount preserves approved objects while replacements fail verification', async () => {
  const id = 'project';
  const old = legacy(id);
  const stable = developerIdentity(id, root);
  const info = fs.statSync(root);
  const checkout = checkoutIdentity(root);
  const oldRoot = device + ':' + info.ino;
  assert.equal(checkout, info.ino + ':' + info.birthtimeMs);
  assert.ok(matchesCheckoutIdentity(root, oldRoot));
  assert.ok(developerIdentityMatches(old, id, root));
  assert.ok(!developerIdentityMatches(old, id, root, undefined, true));
  assert.ok(!developerIdentityMatches('', id, join(home, 'missing')));
  const mem = await memory();
  await mem.setSetting('access', { folders: [], liveReads: true, liveWrites: true });
  await mem.db.exec("insert into chat_folders(id,name) values('project','Orchard')");
  const { createChat } = await import('#lib/server/chats.ts');
  const chat = await createChat({ folder: id });
  await mem.setSetting(folderKey(id), {
    project: '~/Orchard',
    isolated: true,
    developer: { scope: 'folder', identity: old, connections: [] },
    checkoutSetup: { identity: old, links: [], command: 'npm ci' }
  });
  assert.ok((await developerFolderById(id, 'a', root))?.saved);
  const view = await folderView(id);
  assert.equal(view.developer?.identity, stable);
  assert.equal(view.checkoutSetup?.identity, stable);
  const pin = executablePin(file, root);
  const action = () =>
    actionPin(root, root, file + ' GH_TOKEN', {
      kind: 'read',
      directory: '',
      destination: 'fruit/pear'
    });
  const saved = action();
  assert.ok(pin && saved);
  device++;
  assert.equal(developerIdentity(id, root), stable);
  assert.equal((await developerFolderById(id, 'a', root))?.saved?.identity, stable);
  assert.equal((await checkoutSettings(chat.id, root))?.command, 'npm ci');
  assert.ok(!developerIdentityMatches(old, id, root));
  assert.ok(!matchesCheckoutIdentity(root, oldRoot));
  assert.ok(matchesCheckoutIdentity(root, checkout));
  assert.equal(executablePin(file, root), pin);
  assert.equal(action(), saved);
  for (const path of [root, git, file]) {
    const stat = fs.statSync(path);
    for (const field of ['ino', 'birthtimeMs', 'ctimeMs', 'size'] as const) {
      changed.set(path, { [field]: stat[field] + 5 });
      if (path === file) {
        assert.notEqual(executablePin(file, root), pin);
        assert.notEqual(action(), saved);
      } else if (field === 'ino' || field === 'birthtimeMs') {
        assert.ok(!developerIdentityMatches(stable, id, root));
        if (path === root) {
          assert.ok(!matchesCheckoutIdentity(root, checkout));
          assert.notEqual(action(), saved);
        }
      }
      changed.clear();
    }
  }
  const copy = join(home, 'copy');
  fs.linkSync(file, copy);
  assert.notEqual(executablePin(file), executablePin(copy));
});
