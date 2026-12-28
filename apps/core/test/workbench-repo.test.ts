import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { b64, session } from '../../../packages/remote-protocol/crypto.ts';
import { PNG } from 'pngjs';
import type { Action, Peer, RepoAction } from '@uuli/remote-protocol';
import { useThrowawayHome } from './home.ts';

const home = realpathSync(join(useThrowawayHome('phone-repo', { scan: true }), 'home'));
const { memory } = await import('@uuli/memory');
const { createChat } = await import('#lib/server/chats.ts');
const { markPrivate } = await import('#lib/server/chat-privacy.ts');
const { projectKey } = await import('#lib/server/folder-defaults.ts');
const { startSession } = await import('#lib/server/live/session.ts');
const { withCheckpoint } = await import('#lib/server/live/checkpoints.ts');
const { desktopBridge } = await import('#lib/server/remote/bridge.ts');
const { repoAction, repoSummary } = await import('#lib/server/remote/workbench-repo.ts');
const { repoPreview } = await import('#lib/server/remote/workbench-repo-preview.ts');
const mem = await memory();
const peer: Peer = {
  deviceId: randomUUID(),
  label: 'Pocket',
  identityPubKey: 'fixture',
  dhPubKey: 'fixture'
};
const access = { liveReads: true, liveWrites: true, aiReadsText: true, folders: [], sources: {} };
const size = (data: unknown) => Buffer.byteLength(JSON.stringify(data));
function assertWire(result: unknown) {
  const a = randomUUID(),
    b = randomUUID();
  const key = crypto.getRandomValues(new Uint8Array(32)),
    id = b64(crypto.getRandomValues(new Uint8Array(32)));
  const desktop = session(a, b, key.slice(), id, false),
    phone = session(b, a, key, id, true);
  const message = { type: 'response', nonce: randomUUID(), result };
  const wire = desktop.encrypt(message);
  assert.ok(size(wire) < 64 * 1024);
  assert.deepEqual(phone.decrypt(wire), JSON.parse(JSON.stringify(message)));
}

async function project(t: TestContext) {
  const root = join(home, 'Shop ' + randomUUID());
  mkdirSync(join(root, 'src'), { recursive: true });
  const chatId = (await createChat({ title: 'Delivery' })).id;
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', root, '-c', 'core.hooksPath=/dev/null', ...args], {
      encoding: 'utf8'
    }).trim();
  const path = (name: string) => join(root, name);
  const put = (name: string, value: string | Buffer) => writeFileSync(path(name), value);
  const get = (name: string) => readFileSync(path(name), 'utf8');
  const bridge = desktopBridge(
    () => true,
    async () => {}
  );
  t.after(() => bridge.close());
  const ask = (action: Action, who = peer) => bridge.action(action, [], () => {}, who);
  await mem.setSetting('access', { ...access, writeFolders: [{ path: root, kind: 'code' }] });
  await mem.setSetting(projectKey(chatId), root);
  assert.equal(!!(await repoSummary(chatId)).repository, false);
  git('init', '-b', 'main');
  git('config', 'user.name', 'Garden club');
  git('config', 'user.email', 'club@example.invalid');
  git('config', 'core.autocrlf', 'false');
  put('src/cart.ts', 'const fee = 599\n');
  put('.gitignore', 'ignore.txt\n');
  git('add', '.');
  git('commit', '-m', 'Begin');
  assert.equal(startSession(chatId, root, access).ok, true);
  assert.equal(!!(await repoSummary(chatId)).repository, true);
  return { root, git, put, get, path, chatId, ask, bridge };
}

test('the phone follows a turn into a diff without receiving a checkout path or an active SVG', async (t) => {
  const { ask, chatId, root, git, put } = await project(t);
  const turnId = randomUUID();
  git('switch', '-c', 'free-shipping');
  const svg = (side: number) =>
    '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="' +
    side +
    '" height="30" fill="red"/></svg>';
  put('cart.svg', svg(8));
  await withCheckpoint(chatId, turnId, async () => {
    put('src/cart.ts', 'const fee = 0\n');
    put('cart.svg', svg(24));
  });
  const { repoChanges: list } = await ask({ type: 'repo.changes', chatId, scope: 'turn' });
  assert.ok(list && list.writable);
  assert.equal(list.branch, 'free-shipping');
  assert.equal(list.turnId, turnId);
  const summary = await repoSummary(chatId);
  assert.equal(summary.repoTurn?.turnId, turnId);
  assert.equal(summary.repoTurn?.filesChanged, 2);
  assert.ok(!JSON.stringify(summary).includes(root));
  assert.equal(list.total, 2);
  assert.equal(list.turns.at(0)?.turnId, turnId);
  assert.ok(!JSON.stringify(list).includes(root));
  const [art, source] = list.files;
  const diff = {
    type: 'repo.diff',
    chatId,
    scope: 'turn',
    turnId,
    path: source.path,
    revision: source.revision
  } as const;
  const { repoDiff } = await ask(diff);
  assert.ok(repoDiff);
  assert.deepEqual(
    repoDiff.lines.map((l) => [l.op, l.old, l.new]),
    [
      ['-', 1, null],
      ['+', null, 1]
    ]
  );
  assert.ok((await ask({ ...diff, scope: 'working' })).issue);
  assert.ok((await ask({ ...diff, path: art.path })).issue);
  assert.ok((await ask(diff, { ...peer, deviceId: randomUUID() })).issue);
  const image = await ask({ ...diff, path: art.path, revision: art.revision });
  assert.ok(image.repoDiff);
  assertWire(image);
  assert.ok(image.repoDiff.beforeImage?.startsWith('data:image/png;base64,'));
  assert.ok(image.repoDiff.afterImage?.startsWith('data:image/png;base64,'));
  assert.notEqual(image.repoDiff.beforeImage, image.repoDiff.afterImage);
  assert.equal(
    await repoPreview(Buffer.from('<svg width="40" height="20"><script>1</script></svg>')),
    undefined
  );
  const focused = await ask({
    type: 'repo.changes',
    chatId,
    scope: 'turn',
    turnId,
    focus: source.path
  });
  assert.equal(focused.repoChanges?.files[0].path, source.path);
  const branch = await ask({ type: 'repo.changes', chatId, scope: 'branch' });
  assert.equal(branch.repoChanges?.base, 'main');
  assert.equal(branch.repoChanges.total, 2);
});

test('only an exact working review can change the index or discard unstaged edits', async (t) => {
  const { ask, chatId, git, put, get, bridge } = await project(t);
  const path = 'src/cart.ts';
  const working = async () => {
    const { repoChanges } = await ask({ type: 'repo.changes', chatId, scope: 'turn' });
    assert.equal(repoChanges?.scope, 'working');
    const file = repoChanges.files.find((f) => f.path === path);
    assert.ok(file);
    return file;
  };
  put(path, 'edited\n');
  const file = await working();
  const stage = {
    type: 'repo.change',
    chatId,
    path,
    action: 'stage',
    confirm: true,
    revision: file.revision
  } as const;
  await assert.rejects(ask({ ...stage, confirm: false } as unknown as Action));
  assert.ok((await ask(stage, { ...peer, deviceId: randomUUID() })).issue);
  bridge.unsubscribe(peer.deviceId);
  assert.ok((await ask(stage)).issue);
  const again = await working();
  put(path, 'changed\n');
  assert.match((await ask({ ...stage, revision: again.revision })).issue!, /Refresh/);
  assert.equal(git('show', ':' + path), 'const fee = 599');
  const now = await working();
  const latest = { ...stage, revision: now.revision };
  assert.equal((await ask(latest)).saved, 'changed');
  assert.ok((await ask(latest)).issue);
  assert.equal(git('show', ':' + path), 'changed');
  put(path, 'later\n');
  const both = await working();
  assert.ok(both.staged && both.unstaged);
  assert.equal(
    (await ask({ ...stage, action: 'discard', revision: both.revision })).saved,
    'changed'
  );
  assert.equal(get(path), 'changed\n');
  assert.equal(git('show', ':' + path), 'changed');
  const staged = await working();
  assert.equal(
    (await ask({ ...stage, action: 'unstage', revision: staged.revision })).saved,
    'changed'
  );
  assert.equal(git('show', ':' + path), 'const fee = 599');
  assert.equal(get(path), 'changed\n');
});

test('a phone can undo a reviewed turn but cannot overwrite later work', async (t) => {
  const { ask, chatId, put, get, path } = await project(t);
  const turnId = randomUUID();
  await withCheckpoint(chatId, turnId, async () => {
    put('src/cart.ts', 'free\n');
    put('added.txt', 'new\n');
  });
  const preview = { type: 'repo.revert', chatId, turnId } as const;
  const { repoRevert: plan } = await ask(preview);
  assert.ok(plan && plan.files.length === 2);
  const confirm = { ...preview, confirm: true, revision: plan.revision } as const;
  put('src/cart.ts', 'later\n');
  assert.ok((await ask(confirm)).issue);
  const { repoRevert: next } = await ask(preview);
  assert.ok(next?.files.some((f) => f.manual));
  assert.ok((await ask({ ...confirm, revision: next!.revision })).issue);
  assert.equal(get('src/cart.ts'), 'later\n');
  put('src/cart.ts', 'free\n');
  const reviewed = await ask(preview);
  const result = await ask({ ...confirm, revision: reviewed.repoRevert!.revision });
  assert.deepEqual(result, { saved: 'changed' });
  assert.equal(get('src/cart.ts'), 'const fee = 599\n');
  assert.equal(existsSync(path('added.txt')), false);
});

test('browse only ordinary checkout files and respect private chats, read access, ignores and links', async (t) => {
  const { path, put, ask, chatId } = await project(t);
  const protectedFiles = ['.env', 'ignore.txt', 'credentials.json', '.npmrc', 'key.pem'];
  for (const name of protectedFiles) put(name, 'never return this');
  mkdirSync(path('node_modules'));
  put('node_modules/dep.js', 'never return this');
  if (process.platform !== 'win32') {
    symlinkSync(path('ignore.txt'), path('alias'));
    linkSync(path('ignore.txt'), path('linked.txt'));
  }
  put('src/echo.ts', 'export const echo=1');
  const list = await ask({ type: 'repo.files', chatId });
  assert.equal(list.repoFiles?.entries.find((e) => e.path === 'src')?.directory, true);
  const found = await ask({ type: 'repo.files', search: 'eChO', chatId });
  assert.deepEqual(found.repoFiles?.entries, [
    { path: 'src/echo.ts', directory: false, changed: true }
  ]);
  const folder = await ask({ type: 'repo.files', directory: 'src', chatId });
  assert.deepEqual(
    folder.repoFiles?.entries.map((e) => e.path),
    ['src/cart.ts', 'src/echo.ts']
  );
  const working = await ask({ type: 'repo.changes', scope: 'working', chatId });
  for (const page of [working, list])
    assert.doesNotMatch(
      JSON.stringify(page),
      /never return this|ignore\.txt|\.env|credentials\.json|\.npmrc|key\.pem|node_modules|alias|linked\.txt/
    );
  for (const name of [
    '../shop',
    '.git/index',
    '/etc/passwd',
    'app\\a',
    'src/../cart.ts',
    '.env',
    'node_modules/dep.js',
    'key.pem'
  ]) {
    await assert.rejects(ask({ type: 'repo.read', chatId, path: name }));
  }
  for (const name of ['.npmrc', 'ignore.txt', 'credentials.json', 'alias', 'linked.txt']) {
    assert.ok((await ask({ type: 'repo.read', chatId, path: name })).issue);
  }
  await markPrivate(chatId, true);
  assert.equal(!!(await repoSummary(chatId)).repository, false);
  await assert.rejects(ask({ type: 'repo.files', chatId }));
  await markPrivate(chatId, false);
  await mem.setSetting('access', { ...access, liveReads: false });
  assert.equal(!!(await repoSummary(chatId)).repository, false);
  assert.ok((await ask({ type: 'repo.files', chatId })).issue);
  await mem.setSetting('access', { ...access, privateMode: true });
  await assert.rejects(ask({ type: 'repo.files', chatId }));
});

test('review pages remain within the wire budget, and a read continuation needs the same live file', async (t) => {
  const { ask, chatId, put } = await project(t);
  const path = 'large.txt';
  const original = 'z'.repeat(49151) + '🍊\n' + 'f\n'.repeat(1900);
  put(path, original);
  const read = { type: 'repo.read', chatId, path } as const;
  const first = await ask(read);
  assert.ok(first.repoSource?.next && size(first) < 96 * 1024);
  const { next: offset, revision } = first.repoSource;
  const second = await ask({ ...read, offset, revision });
  assert.ok(second.repoSource && size(second) < 96 * 1024);
  assert.equal(first.repoSource.text + second.repoSource.text, original);
  const { repoChanges } = await ask({ type: 'repo.changes', scope: 'working', chatId });
  const diff = {
    type: 'repo.diff',
    chatId,
    path,
    scope: 'working',
    revision: repoChanges!.files[0].revision
  } as const;
  const lines = await ask(diff);
  assert.ok(lines.repoDiff?.next);
  assertWire({ repoChanges });
  assert.doesNotMatch(JSON.stringify(repoChanges), /zzzz|🍊|Image|lines/);
  assertWire(lines);
  const more = await ask({ ...diff, offset: lines.repoDiff.next });
  assertWire(more);
  assert.equal(more.repoDiff?.lines[0].new, 1);
  assert.equal(more.repoDiff.lines[0].continuation, true);
  assert.equal(lines.repoDiff.lines[0].text + more.repoDiff.lines[0].text, original.split('\n')[0]);
  assert.equal(more.repoDiff.lines[1].new, 2);
  put(path, 'different\n');
  assert.ok((await ask({ ...read, offset, revision })).issue);
  assert.ok((await ask({ ...read, offset })).issue);
  const image = new PNG({ width: 480, height: 640 });
  for (let i = 0; i < image.data.length; i++) image.data[i] = (i * 7 + (i % 109)) % 256;
  const thumb = await repoPreview(PNG.sync.write(image));
  assert.ok(thumb && thumb.length < 42 * 1024);
});

test('losing the mobile grant during a review prevents the final write', async (t) => {
  const { chatId, put, get } = await project(t);
  const path = 'src/cart.ts';
  put(path, 'keep\n');
  const page = await repoAction(
    { type: 'repo.changes', chatId, scope: 'working' },
    () => true,
    'first'
  );
  assert.ok(page.repoChanges);
  const action: RepoAction = {
    type: 'repo.change',
    chatId,
    path,
    action: 'discard',
    confirm: true,
    revision: page.repoChanges.files[0].revision
  };
  let checks = 0;
  assert.ok((await repoAction(action, () => ++checks < 3, 'first')).issue);
  assert.equal(get(path), 'keep\n');
});

test('reviews cannot follow a checkout switch, even when both projects have the same relative file', async (t) => {
  const current = await project(t);
  const other = await project(t);
  const { chatId, ask, git, put, get } = current;
  const path = 'src/cart.ts';
  put(path, 'one\n');
  other.put(path, 'two\n');
  const requests = await Promise.all(
    Array.from({ length: 5 }, () => ask({ type: 'repo.changes', chatId, scope: 'working' }))
  );
  const revision = requests[0].repoChanges!.files[0].revision;
  for (const result of requests) assert.equal(result.repoChanges?.files[0].revision, revision);
  const stage = {
    type: 'repo.change',
    chatId,
    path,
    revision,
    action: 'stage',
    confirm: true
  } as const;
  git('switch', '-c', 'same-commit');
  assert.ok((await ask(stage)).issue);
  assert.equal(git('show', ':' + path), 'const fee = 599');
  assert.equal(startSession(chatId, other.root, access).ok, true);
  assert.ok((await ask({ type: 'repo.diff', scope: 'working', chatId, path, revision })).issue);
  assert.ok((await ask(stage)).issue);
  assert.equal((await ask({ type: 'repo.read', chatId, path })).repoSource?.text, 'two\n');
  assert.equal(other.git('show', ':' + path), 'const fee = 599');
  assert.equal(get(path), 'one\n');
});

test('privacy changes during the final check cancel a discard', async (t) => {
  const { chatId, put, get } = await project(t);
  const path = 'src/cart.ts';
  put(path, 'keep\n');
  const { repoChanges } = await repoAction(
    { type: 'repo.changes', chatId, scope: 'working' },
    () => true,
    'primary'
  );
  assert.ok(repoChanges);
  const action: RepoAction = {
    type: 'repo.change',
    chatId,
    path,
    action: 'discard',
    confirm: true,
    revision: repoChanges.files[0].revision
  };
  let steps = 0;
  let privacy: Promise<boolean> | undefined;
  const result = await repoAction(
    action,
    () => {
      if (++steps === 2) privacy = markPrivate(chatId, true);
      return true;
    },
    'primary'
  );
  assert.ok(await privacy);
  assert.ok(result.issue);
  assert.equal(get(path), 'keep\n');
});

const { askLocal, openPermitCall, closePermitCall } = await import('#lib/server/ai/permits.ts');
const { bindProposal } = await import('#lib/server/live/proposal.ts');

test('commit review only grants the exact selection on the reviewing device and connection', async (t) => {
  const { root, chatId, ask, put, get, bridge } = await project(t);
  const call = openPermitCall({ scope: 'chat:' + chatId, chat: chatId, where: 'A chat' }, [], true);
  t.after(() => closePermitCall(call));
  const path = 'src/cart.ts';
  put(path, 'selected\n');
  put('outside.txt', 'unrelated\n');
  const waiting = askLocal(
    call,
    bindProposal(
      { title: 'Commit?', detail: 'Only selected files', commit: true },
      {
        kind: 'commit',
        folder: root,
        files: [path],
        stillCurrent: () => get(path) === 'selected\n'
      }
    ),
    { Folder: 'Shop', Branch: 'main', Message: 'Cart', Reason: '', Files: path },
    new AbortController().signal
  );
  const [card] = (await ask({ type: 'permits.list', watch: true })).permits!;
  assert.equal(card.proposal, 'commit');
  const query = { chatId, approvalId: card.approvalId, scope: 'working' } as const;
  const summary = { type: 'repo.changes', ...query } as const;
  const { repoChanges: page } = await ask(summary);
  assert.ok(page?.proposal);
  assert.deepEqual(
    page.files.map((f) => f.path),
    [path]
  );
  assert.equal(page.writable, false);
  assert.doesNotMatch(JSON.stringify(page), /selected|unrelated|Image/);
  const file = { type: 'repo.diff', ...query, path, revision: page.files[0].revision } as const;
  assert.equal((await ask(file)).repoDiff?.lines.at(-1)?.text, 'selected');
  assert.ok((await ask({ ...file, path: 'outside.txt' })).issue);
  assert.ok((await ask({ ...file, approvalId: undefined })).issue);
  const grant = {
    type: 'permits.decide',
    approvalId: card.approvalId,
    chatId,
    choice: 0,
    decision: 'allow',
    proposalRevision: page.proposal.revision
  } as const;
  await assert.rejects(ask({ ...grant, proposalRevision: undefined }));
  await assert.rejects(ask(grant, { ...peer, deviceId: randomUUID() }));
  put(path, 'replaced\n');
  assert.ok((await ask(file)).issue);
  await assert.rejects(ask(grant));
  put(path, 'selected\n');
  bridge.unsubscribe(peer.deviceId);
  await assert.rejects(ask(grant));
  const fresh = (await ask(summary)).repoChanges!;
  put('outside.txt', 'other edits');
  await ask({ ...grant, proposalRevision: fresh.proposal!.revision });
  assert.equal(await waiting, true);
  assert.ok((await ask(summary)).issue);
  await assert.rejects(ask(grant));
});

test('PR review uses committed head and destination, blocks changed base and never includes loose edits', async (t) => {
  const { root, chatId, ask, put, git } = await project(t);
  const call = openPermitCall({ scope: 'chat:' + chatId, chat: chatId, where: 'A chat' }, [], true);
  t.after(() => closePermitCall(call));
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
  git('switch', '-c', 'pricing');
  put('src/cart.ts', 'committed\n');
  git('commit', '-am', 'Adjust cart');
  put('src/cart.ts', 'not committed\n');
  put('local.txt', 'loose');
  const head = git('rev-parse', 'HEAD');
  const proposal: import('#lib/server/live/proposal.ts').PullProposal = {
    kind: 'pull',
    folder: root,
    head,
    current: async () => true
  };
  const waiting = askLocal(
    call,
    bindProposal(
      { title: 'Open?', detail: 'Team/shop', pullRequest: { suggested: 'create' } },
      proposal
    ),
    { Branch: 'pricing', Commit: head },
    new AbortController().signal
  );
  const [card] = (await ask({ type: 'permits.list', watch: true })).permits!;
  assert.equal(card.proposal, 'pull');
  const query = { chatId, approvalId: card.approvalId, scope: 'branch' } as const;
  const summary = { type: 'repo.changes', ...query } as const;
  const page = (await ask(summary)).repoChanges;
  assert.ok(page?.proposal);
  assert.equal(page.base, 'main');
  assert.equal(page.total, 1);
  assert.deepEqual(
    card.choices?.map((c) => c.label),
    ['Create PR', 'Monitor checks', 'Merge when green', 'Monitor merge CI']
  );
  const file = {
    type: 'repo.diff',
    ...query,
    path: 'src/cart.ts',
    revision: page.files[0].revision
  } as const;
  assert.equal((await ask(file)).repoDiff?.lines.at(-1)?.text, 'committed');
  const grant = {
    type: 'permits.decide',
    approvalId: card.approvalId,
    chatId,
    choice: 0,
    decision: 'allow',
    proposalRevision: page.proposal.revision,
    confirmed: true
  } as const;
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  assert.ok((await ask(file)).issue);
  await assert.rejects(ask(grant));
  git('update-ref', 'refs/remotes/origin/main', 'main');
  await ask(grant);
  assert.equal(await waiting, true);
  assert.equal(proposal.approved?.oid, git('rev-parse', 'main'));
});

test('a hidden selection cannot yield a partial approval or a working-tree fallback', async (t) => {
  const { chatId, ask, put, root } = await project(t);
  put('public.md', 'included');
  put('credentials.txt', 'protected');
  const files = ['public.md', 'credentials.txt'];
  const call = openPermitCall({ scope: 'chat:' + chatId, chat: chatId, where: 'A chat' }, [], true);
  t.after(() => closePermitCall(call));
  const waiting = askLocal(
    call,
    bindProposal(
      { title: 'Commit?', detail: 'Local only', commit: true },
      { kind: 'commit', folder: root, files, stillCurrent: () => true }
    ),
    { Folder: 'Shop', Branch: 'main', Message: 'Work', Reason: '', Files: files.join('\n') },
    new AbortController().signal
  );
  const [card] = (await ask({ type: 'permits.list', watch: true })).permits!;
  const summary = await ask({
    type: 'repo.changes',
    chatId,
    scope: 'working',
    approvalId: card.approvalId
  });
  assert.ok(summary.issue);
  assert.equal(summary.repoChanges, undefined);
  await ask({ type: 'permits.decide', chatId, approvalId: card.approvalId, decision: 'deny' });
  assert.equal(await waiting, false);
});

test('oversize source listings mark partial previews and withhold file contents', async (t) => {
  const { chatId, ask, put } = await project(t);
  put('large.txt', 'local content\n'.repeat(50001));
  const result = await ask({ type: 'repo.changes', chatId, scope: 'working' });
  assert.equal(result.repoChanges?.files[0].truncated, true);
  assert.doesNotMatch(JSON.stringify(result), /local content|beforeImage|afterImage|lines/);
  assertWire(result);
});
