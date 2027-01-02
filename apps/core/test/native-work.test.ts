import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import {
  realpathSync,
  rmSync,
  symlinkSync,
  mkdirSync,
  renameSync,
  readFileSync,
  writeFileSync,
  existsSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { useThrowawayHome } from './home.ts';
import type { LiveTurn } from '../src/lib/server/live/turn.ts';

if (process.platform === 'darwin') process.env.TMPDIR = realpathSync(tmpdir());
// Spaces keep the random fixture path out of credential screening for one-off access.
useThrowawayHome('native n', { scan: true });
process.env.UULI_APP = '1';
process.env.VITE_UULI_DESKTOP_DEV = 'daily';
const mac = await import('../src/lib/server/live/mac-command.ts');
mock.module('../src/lib/server/live/mac-command.ts', {
  exports: { ...mac, macCommandsAvailable: () => true }
});
mock.module('../src/lib/server/live/github.ts', {
  exports: {
    ...(await import('../src/lib/server/live/github.ts')),
    signedInUser: async () => ({ login: 'meadow', id: '17' })
  }
});
let revision = 'a'.repeat(40);
const trees = await import('../src/lib/server/live/worktree.ts');
mock.module('../src/lib/server/live/worktree.ts', {
  exports: {
    ...trees,
    previewHead: async () => revision,
    unignoredPreviewFile: async () => undefined
  }
});
const { memory } = await import('@uuli/memory');
const { createChat } = await import('../src/lib/server/chats.ts');
const { idOf } = await import('../src/lib/server/chat-models.ts');
const { permitAsks, answerPermit } = await import('../src/lib/server/ai/permits.ts');
const { sessionOf, setPreset, setCommandsFine, startSession, stopSession } =
  await import('../src/lib/server/live/session.ts');
const { offerNativeWork, binding } = await import('../src/lib/server/ai/native-work.ts');
const { filteredOutput } = await import('../src/lib/server/live/cli-output.ts');
await import('./no-codex-system-files.ts');
const mem = await memory();

test('Auto keeps an alternate Antigravity login on managed tools and explains why', async (t) => {
  const home = process.env.UULI_SCAN_HOME!;
  const agent = { cli: 'agy' as const, profileDir: join(home, '.gemini', 'antigravity-cli-work') };
  mkdirSync(agent.profileDir, { recursive: true, mode: 0o700 });
  mkdirSync(join(home, 'Alternate', '.git'), { recursive: true });
  await mem.setSetting('access', {
    agent,
    liveReads: true,
    liveWrites: true,
    aiReadsText: true,
    folders: [],
    sources: {}
  });
  const chat = (await createChat({})).id;
  const session = startSession(chat, '~/Alternate', { folders: [] });
  assert.ok(session.ok);
  t.after(() => {
    stopSession(chat);
  });
  assert.ok(setPreset(chat, session.session.id, idOf(agent), 'auto', false, true, true));
  const signal = AbortSignal.timeout(3000);
  const notices: string[] = [];
  const grant = await offerNativeWork(
    {
      chat,
      agent,
      mode: 'auto',
      signal,
      write: { chat, session: sessionOf(chat), macCommand: {} }
    } as LiveTurn,
    signal,
    (message) => notices.push(message)
  );
  assert.equal(grant, undefined);
  assert.match(notices.join(' '), /default Antigravity login.*managed tools/);
  assert.equal(permitAsks().length, 0);
});

for (const cli of ['codex', 'claude', 'grok'] as const)
  test(
    cli +
      ' native access needs an explicit review, expires with the session and cannot follow a replaced folder',
    async () => {
      const agent = { cli };
      await mem.setSetting('access', {
        agent,
        liveReads: true,
        liveWrites: true,
        aiReadsText: true,
        folders: [],
        sources: {}
      });
      const { createFolder } = await import('../src/lib/server/chat-folders.ts');
      const folder = (await createFolder('Native ' + cli))!.id;
      const chat = (await createChat({ folder })).id;
      const dir = join(process.env.UULI_SCAN_HOME!, 'tools ' + cli);
      mkdirSync(join(dir, '.git'), { recursive: true });
      const start = () => {
        const s = startSession(chat, '~/tools ' + cli, { folders: [] });
        assert.ok(s.ok);
        return s.session.id;
      };
      const id = start();
      const controller = new AbortController();
      const signal = controller.signal;
      const notices: string[] = [];
      const review = () =>
        offerNativeWork(
          {
            chat,
            agent,
            mode: 'auto',
            signal,
            write: { chat, session: sessionOf(chat), macCommand: {} }
          } as LiveTurn,
          signal,
          (message) => notices.push(message)
        );
      const respond = async (yes: boolean) => {
        const result = review();
        for (let i = 0; i < 100 && !permitAsks().length; i++) await wait(10);
        const card = permitAsks()[0];
        assert.ok(card?.local?.nativeWork);
        if (cli === 'grok') assert.equal(card.local.nativeWork, 'Grok Build');
        assert.ok(answerPermit(card.id, card.code, yes));
        return result;
      };
      assert.equal(await review(), undefined);
      assert.ok(setPreset(chat, id, idOf(agent), 'auto', false, true, true));
      assert.equal(await respond(false), undefined);
      assert.equal(await review(), undefined);
      assert.ok(setPreset(chat, id, idOf(agent), 'auto', false, true, true));
      const grant = await respond(true);
      assert.ok(grant && grant.current());
      notices.length = 0;
      const pending = grant.command(
        'npm run build\nnpm test\t-- --help',
        folder,
        'Build and test',
        signal
      );
      for (let i = 0; i < 100 && !permitAsks().length; i++) await wait(10);
      const approval = permitAsks()[0];
      assert.ok(approval?.local?.nativeCommand);
      assert.equal(
        approval.fields.find((f) => f.name === 'Command')?.value,
        'npm run build\nnpm test\t-- --help'
      );
      assert.ok(approval.created <= Date.now());
      assert.equal('until' in approval, false);
      assert.equal(approval.local.repeat, undefined);
      assert.ok(!answerPermit(approval.id, approval.code, true, undefined, undefined, 'prefix'));
      assert.ok(answerPermit(approval.id, approval.code, true));
      assert.equal(await pending, true);
      async function decide(command: string, selection?: 'session' | 'prefix', action?: string) {
        const request = grant!.command(command, dir, 'Test', signal, action);
        for (let i = 0; i < 100 && !permitAsks().length; i++) await wait(10);
        const card = permitAsks()[0];
        assert.ok(card?.local?.nativeCommand);
        if (selection === 'prefix') assert.equal(card.local.repeat?.prefix, 'git status');
        assert.ok(answerPermit(card.id, card.code, !!selection, undefined, undefined, selection));
        assert.equal(await request, !!selection);
      }
      // The third card is a tip, not permission to run. Declining clears it.
      for (const [n, allow] of [true, true, false, false].entries()) {
        const request = grant.command('git diff --stat', dir, 'Review the diff', signal);
        for (let i = 0; i < 100 && !permitAsks().length; i++) await wait(10);
        const card = permitAsks()[0];
        assert.ok(card.local?.nativeCommand);
        assert.equal(!!card.local.repeat?.suggestSession, n === 2);
        assert.equal(card.local.repeat?.selected, undefined);
        assert.ok(answerPermit(card.id, card.code, allow));
        assert.equal(await request, allow);
      }
      await decide('npm test', 'session');
      assert.equal(await grant.command('npm test', dir, 'Again', signal), true);
      await decide('npm test -- --help');
      await decide('npm test', undefined, 'background command');
      await decide('git status -sb', 'prefix');
      const newTurn = await review();
      assert.equal(await newTurn?.command('git status --short', dir, 'Again', signal), true);
      await decide('git status && npm test');
      await decide('git status --help');
      await decide('git status --short', undefined, 'network access');
      const repeated = await mem.db.query(
        "select scope from approval_history where chat_id=$1 and category='native-command' and scope='session'",
        [chat]
      );
      assert.equal(repeated.rows.length, 4);
      assert.equal(await grant.command('git status\u202e', folder, 'Review', signal), false);
      assert.match(notices.pop()!, /hidden characters/);
      await grant.review('allowed');
      assert.deepEqual(notices, []);
      const audits = await mem.db.query(
        "select 1 from approval_history where chat_id=$1 and category='native-review' and decision='allowed'",
        [chat]
      );
      assert.equal(audits.rows.length, 1);
      await grant.review('declined');
      assert.equal(notices.length, 1);
      assert.match(notices[0], /declined/);
      assert.equal(grant.githubDirectory, undefined);
      const { githubKey } = await import('../src/lib/server/live/github-profile.ts');
      await mem.setSetting(githubKey(folder), 'other');
      const offline = await review();
      assert.ok(
        offline && offline.current() && offline.githubUnavailable && offline.githubDirectory
      );
      assert.deepEqual((await import('node:fs')).readdirSync(offline.githubDirectory), []);
      await mem.setSetting(githubKey(folder), 'meadow');
      const scoped = await review();
      assert.ok(scoped?.githubDirectory);
      const config = join(scoped.githubDirectory, 'hosts.yml');
      assert.match(readFileSync(config, 'utf8'), /user: "meadow"/);
      await mem.setSetting(githubKey(folder), '');
      assert.ok((await review())?.current());
      assert.equal(permitAsks().length, 0);
      const row = { id: 'test', service: 'cli' as const, label: 'Studio' };
      assert.equal(grant.connection('tool', row, 'v1'), false);
      assert.ok(grant.addConnection('tool', row, 'v1'));
      assert.ok(grant.connection('tool', row, 'v1'));
      assert.notEqual(binding('tool', row, 'v1'), binding('tool', row, 'v2'));
      assert.equal(grant.connection('tool', row, 'v2'), false);
      assert.ok((await review())?.connection('tool', row, 'v1'));
      assert.ok(setCommandsFine(chat, id, false));
      assert.equal(grant.current(), false);
      assert.ok(setPreset(chat, id, idOf(agent), 'auto'));
      const renewed = await respond(true);
      assert.ok(renewed && renewed.current());
      const fresh = renewed.command('npm test', dir, 'Again', signal);
      for (let i = 0; i < 100 && !permitAsks().length; i++) await wait(10);
      const asked = permitAsks()[0];
      assert.ok(asked?.local?.nativeCommand);
      assert.ok(answerPermit(asked.id, asked.code, false));
      assert.equal(await fresh, false);
      renameSync(dir, dir + '-previous');
      mkdirSync(dir);
      assert.equal(renewed.current(), false);
      assert.equal(await review(), undefined);
      stopSession(chat);
      assert.equal(await review(), undefined);
      const records = await mem.db.query(
        "select scope,decision from approval_history where category='native-work' and chat_id=$1",
        [chat]
      );
      controller.abort();
      for (let n = 0; n < 100 && existsSync(config); n++) await wait(10);
      assert.equal(existsSync(config), false);
      assert.equal(records.rows.length, 3);
      assert.ok(records.rows.every((r) => r.scope === 'session'));
    }
  );
test('command output preserves plain tables, short labels and long results', () => {
  const header = 'PostgreSQL 18.7 (70668ff2) on aarch64-unknown-linux-gnu';
  const table = header + '\n' + 'API_KEY=foo | code 123456 | amber\n'.repeat(600);
  assert.equal(filteredOutput(table, ['amber', 'foo']), table);
  assert.equal(filteredOutput(table, []), table);
});

test('CLI failures replace only exact injected values across stdout and stderr', () => {
  const value = 'orchard / fixture!';
  const raw =
    'Worker not found [code: 123456]\npassword=example\n' +
    value +
    ' ' +
    value +
    '\n' +
    encodeURIComponent(value);
  assert.equal(filteredOutput(raw, [value]), raw.replaceAll(value, '[private]'));
});

test('Codex native work follows the selected profile rules directly and leaves MCP and login configuration separate', async () => {
  const { useCodexRules } = await import('../src/lib/server/ai/run.ts');
  const root = process.env.UULI_SCAN_HOME!;
  const source = join(root, 'profile'),
    home = join(root, 'turn');
  mkdirSync(join(source, 'rules'), { recursive: true });
  mkdirSync(home);
  writeFileSync(join(source, 'rules/default.rules'), 'one');
  writeFileSync(join(source, 'config.toml'), 'not shared');
  writeFileSync(join(source, 'AGENTS.md'), 'guidance');
  useCodexRules(source, home);
  assert.equal(readFileSync(join(home, 'rules/default.rules'), 'utf8'), 'one');
  writeFileSync(join(source, 'rules/default.rules'), 'two');
  assert.equal(readFileSync(join(home, 'rules/default.rules'), 'utf8'), 'two');
  assert.equal(readFileSync(join(home, 'AGENTS.md'), 'utf8'), 'guidance');
  assert.equal(existsSync(join(home, 'config.toml')), false);
});

test('Codex only forwards the selected GitHub configuration into its shell', async () => {
  const { nativeCodexArgs } = await import('../src/lib/server/ai/codex-app.ts');
  assert.ok(!nativeCodexArgs().join(' ').includes('GH_CONFIG_DIR'));
  const args = nativeCodexArgs('/private/tmp/example profile');
  assert.ok(
    args.includes('shell_environment_policy.set.GH_CONFIG_DIR="/private/tmp/example profile"')
  );
  assert.match(
    args.find((a) => a.startsWith('shell_environment_policy.include_only'))!,
    /GH_CONFIG_DIR/
  );
  assert.doesNotMatch(
    args.join(' '),
    /GH_TOKEN|GITHUB_TOKEN|browser_use|computer_use|view_image|allow_login_shell=false/
  );
});

test('Developer Mode follows the approved folder across profiles, verifies revisions and revokes access', async (t) => {
  const home = realpathSync(process.env.UULI_SCAN_HOME!);
  const agent = { cli: 'claude' as const, profileDir: join(home, '.claude') };
  mkdirSync(agent.profileDir, { recursive: true });
  writeFileSync(join(agent.profileDir, 'settings.json'), '{}');
  const bin = join(home, 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'claude'), '', { mode: 0o700 });
  process.env.PATH = bin + ':' + process.env.PATH;
  const profile = idOf(agent);
  const codex = { cli: 'codex' as const, profileDir: join(home, '.codex') };
  mkdirSync(codex.profileDir, { recursive: true });
  writeFileSync(join(codex.profileDir, 'config.toml'), '');
  writeFileSync(join(bin, 'codex'), '', { mode: 0o700 });
  await mem.setSetting('dev-ai:codex:' + codex.profileDir, true);
  const other = idOf(codex);
  await mem.setSetting('access', {
    agent,
    liveReads: true,
    liveWrites: true,
    aiReadsText: true,
    folders: [],
    sources: {}
  });
  const { createFolder } = await import('../src/lib/server/chat-folders.ts');
  const { saveDefaults, folderDefaults } = await import('../src/lib/server/folder-defaults.ts');
  const folder = (await createFolder('Studio'))!.id;
  const source = join(home, 'Studio'),
    common = join(source, '.git');
  mkdirSync(common, { recursive: true });
  const project = '~/Studio';
  await saveDefaults(folder, { project, isolated: true });
  const create = async (name: string, connectors = true) => {
    const chat = (await createChat({ folder })).id;
    const checkout = join(home, 'Uuli Worktrees', name),
      branch = 'uuli/' + name;
    const reg = join(common, 'worktrees', name);
    mkdirSync(reg, { recursive: true });
    mkdirSync(checkout, { recursive: true });
    writeFileSync(join(checkout, '.git'), 'gitdir: ' + reg);
    writeFileSync(join(reg, 'HEAD'), 'ref: refs/heads/' + branch);
    writeFileSync(join(reg, 'commondir'), '../..');
    writeFileSync(join(reg, 'gitdir'), join(checkout, '.git'));
    const s = startSession(
      chat,
      checkout,
      { folders: [] },
      Date.now(),
      {
        folder: checkout,
        source,
        common,
        branch,
        initial: 'a'.repeat(40)
      },
      connectors
    );
    assert.ok(s.ok);
    assert.ok(setPreset(chat, s.session.id, profile, 'auto'));
    const review = async (selected: typeof agent | typeof codex = agent, typed = '') => {
      const signal = AbortSignal.timeout(3000);
      return offerNativeWork(
        {
          chat,
          agent: selected,
          typed,
          mode: 'auto',
          signal,
          write: { chat, session: sessionOf(chat), macCommand: {} }
        } as LiveTurn,
        signal,
        () => {}
      );
    };
    return { chat, review };
  };
  const binding = { orchard: 'read' };
  await mem.setSetting('folder-defaults:' + folder, { project, isolated: true, mcp: binding });
  const first = await create('one');
  const offer = first.review();
  for (let i = 0; i < 100 && !permitAsks().length; i++) await wait(10);
  const card = permitAsks()[0];
  assert.ok(card?.local?.developer);
  assert.ok(answerPermit(card.id, card.code, true, undefined, undefined, 'always'));
  const grant = await offer;
  assert.ok(grant && grant.current());
  const saved = await folderDefaults(folder);
  assert.deepEqual(
    (await mem.getSetting<{ mcp: unknown }>('folder-defaults:' + folder))?.mcp,
    binding
  );
  assert.equal(saved.developer?.scope, 'folder');
  assert.equal(saved.choice?.mode, 'auto');
  assert.equal(await first.review(agent, 'Check out #644 and proceed.'), undefined);
  assert.equal(permitAsks().length, 0);
  const oldChat = (await createChat({ folder })).id;
  const { folderOffer } = await import('../src/lib/server/live/mode.ts');
  const key = 'chat-model:' + oldChat;
  await mem.setSetting(key, { profile });
  const priorOffer = await folderOffer(oldChat, profile);
  assert.equal(priorOffer?.project, project);
  const models = await import('../src/routes/api/chat-models/+server.ts');
  const apply = (useFolder: unknown) =>
    models.POST({
      request: new Request('http://localhost/api/chat-models', {
        method: 'POST',
        body: JSON.stringify({ chat: oldChat, choice: { profile, mode: 'auto' }, useFolder })
      })
    } as Parameters<typeof models.POST>[0]);
  await assert.rejects(() => apply({ ...priorOffer, identity: 'stale' }));
  await t.test('useFolder invalidates outstanding peer requests', async () => {
    const { exchanges } = await import('#lib/server/coordination.ts');
    const pendingReview = exchanges.request(
      { id: oldChat, label: 'source', stamp: 's' },
      { id: first.chat, label: 'target', stamp: 't' },
      'review',
      'question',
      'folder'
    )!;
    await apply(priorOffer);
    assert.ok(pendingReview.controller.signal.aborted);
    assert.ok(!exchanges.rows.includes(pendingReview));
  });
  assert.deepEqual(await mem.getSetting(key), { profile, mode: 'auto', autoProject: project });
  assert.equal(await folderOffer(oldChat, profile), undefined);
  await mem.setSetting(key, { profile, mode: 'plan' });
  assert.equal(await folderOffer(oldChat, profile), undefined);
  const second = await create('two');
  const automatic = await second.review();
  assert.ok(automatic && automatic.current());
  assert.equal(automatic.trusted, true);
  assert.equal(automatic.linkFiles, undefined);
  const tree = sessionOf(second.chat)!.worktree!;
  const registration = join(common, 'worktrees', 'two');
  const headPath = join(registration, 'HEAD');
  const attached = readFileSync(headPath, 'utf8');
  for (const kind of ['rebase-merge', 'rebase-apply']) {
    const dir = join(registration, kind);
    mkdirSync(dir);
    writeFileSync(headPath, 'c'.repeat(40) + '\n');
    const ref = join(dir, 'head-name');
    writeFileSync(ref, 'refs/heads/' + tree.branch + '\n');
    assert.equal(trees.linkedBranch(tree), tree.branch);
    assert.ok(trees.linked(tree));
    assert.ok(automatic.current());
    writeFileSync(ref, 'refs/heads/another-branch');
    assert.equal(sessionOf(second.chat)?.worktree?.branch, 'another-branch');
    assert.equal(trees.linked(tree), false);
    renameSync(ref, join(registration, 'outside'));
    symlinkSync(join(registration, 'outside'), ref);
    assert.equal(trees.linkedBranch(tree), false);
    assert.equal(sessionOf(second.chat)?.worktree?.branch, tree.branch);
    rmSync(dir, { recursive: true });
  }
  for (const length of [40, 64]) {
    writeFileSync(headPath, 'd'.repeat(length));
    assert.equal(trees.linked(tree), false);
    assert.equal(sessionOf(second.chat)?.worktree?.branch, tree.branch);
    assert.ok(automatic.current());
  }
  for (const file of [
    join(tree.folder, '.git'),
    join(registration, 'gitdir'),
    join(registration, 'commondir')
  ]) {
    const original = readFileSync(file);
    writeFileSync(file, 'wrong');
    assert.equal(sessionOf(second.chat), null);
    assert.equal(automatic.current(), false);
    rmSync(file);
    assert.equal(sessionOf(second.chat), null);
    writeFileSync(file, original);
  }
  writeFileSync(headPath, 'not-a-commit');
  assert.equal(sessionOf(second.chat), null);
  writeFileSync(headPath, attached);
  assert.ok(automatic.current());
  const envFile = '.env.local';
  writeFileSync(join(source, envFile), 'APP_NAME=Studio');
  const withFiles = {
    ...saved,
    development: {
      command: 'npm run dev',
      port: 4821,
      install: '',
      browser: 'Default',
      files: [envFile],
      credentials: []
    }
  };
  await saveDefaults(folder, withFiles);
  assert.equal((await second.review())?.linkFiles, undefined);
  await assert.rejects(saveDefaults(folder, { ...withFiles, nativeFiles: ['.env'] }));
  await assert.rejects(
    saveDefaults(folder, { ...withFiles, developer: undefined, nativeFiles: [envFile] })
  );
  await saveDefaults(folder, { ...withFiles, nativeFiles: [envFile] });
  const optedIn = await second.review();
  assert.ok(optedIn?.linkFiles);
  const controller = new AbortController();
  const sessions = await import('../src/lib/server/live/session.ts');
  const live = sessionOf(second.chat)!;
  assert.equal(sessionOf(second.chat, Date.parse(live.ends) + 86400000)?.id, live.id);
  sessions.rememberPreview(live.id, 'Site', folder);
  assert.ok(
    sessions.previousPreviews().some((s) => s.configuration === 'Site' && s.session === live.id)
  );
  sessions.rememberPreview(live.id, 'Site');
  assert.ok(!sessions.previousPreviews().some((s) => s.session === live.id));
  revision = 'c'.repeat(40);
  const release = await optedIn.linkFiles(controller.signal);
  revision = 'a'.repeat(40);
  assert.ok(release);
  const destination = join(optedIn.folder, envFile);
  assert.equal(readFileSync(destination, 'utf8'), 'APP_NAME=Studio');
  await saveDefaults(folder, saved);
  assert.equal(existsSync(destination), false);
  release();
  assert.equal(await optedIn.linkFiles(controller.signal), undefined);
  assert.ok(automatic.threadScope);
  assert.equal((await second.review())?.threadScope, automatic.threadScope);
  assert.equal(permitAsks().length, 0);
  const { POST } = await import('../src/routes/api/chat-models/+server.ts');
  const post = async (chat: string, choice: unknown, switchProfile?: string) =>
    (
      await POST({
        request: new Request('http://localhost/api/chat-models', {
          method: 'POST',
          body: JSON.stringify({ chat, choice, switchProfile })
        })
      } as Parameters<typeof POST>[0])
    ).json();
  const sessionOnly = { id: 'work', service: 'cli' as const, label: 'Temporary' };
  assert.ok(automatic.addConnection('tool', sessionOnly, 'pin'));
  const switched = await post(second.chat, { profile: other }, other);
  assert.deepEqual(switched.choice, { profile: other, mode: 'auto', autoProject: project });
  assert.equal(automatic.current(), false);
  const direct = await second.review(codex);
  assert.ok(direct && direct.current());
  assert.notEqual(direct.threadScope, automatic.threadScope);
  assert.equal(direct.connection('tool', sessionOnly, 'pin'), false);
  assert.equal(permitAsks().length, 0);
  const primary = await post(second.chat, null, profile);
  assert.equal(primary.choice.mode, 'auto');
  const returned = await second.review();
  assert.ok(returned && returned.current());
  assert.equal(direct.current(), false);
  const newChat = await import('../src/routes/api/chats/+server.ts');
  const createChoice = async (choice: unknown) => {
    const response = await newChat.POST({
      request: new Request('http://localhost/api/chats', {
        method: 'POST',
        body: JSON.stringify({ folder, choice })
      })
    } as Parameters<typeof newChat.POST>[0]);
    const { chat } = await response.json();
    return mem.getSetting('chat-model:' + chat.id);
  };
  assert.deepEqual(await createChoice({ profile: other }), {
    profile: other,
    mode: 'auto',
    autoProject: project
  });
  assert.deepEqual(await createChoice({ profile: other, mode: 'plan' }), {
    profile: other,
    mode: 'plan'
  });
  await saveDefaults(folder, { ...saved, choice: { profile: other, mode: 'auto' } });
  assert.equal((await folderDefaults(folder)).developer?.identity, saved.developer?.identity);
  assert.ok(grant.current());
  await saveDefaults(folder, { ...saved, connectors: false });
  const isolated = await create('local-only', false);
  const local = await isolated.review();
  assert.ok(local && local.current());
  assert.equal(local.addConnection('tool', sessionOnly, 'pin'), false);
  await saveDefaults(folder, saved);
  revision = 'b'.repeat(40);
  const rebased = await create('rebased');
  assert.ok((await rebased.review())?.current());
  const untrusted = await create('third');
  await mem.setSetting('linked-pulls:' + untrusted.chat, {
    pull: { kind: 'checkout', repo: 'demo/source', number: 1, sha: revision }
  });
  const pending = untrusted.review();
  for (let i = 0; i < 100 && !permitAsks().length; i++) await wait(10);
  const ask = permitAsks()[0];
  assert.ok(ask?.local?.nativeWork);
  assert.equal(ask.local.developer, undefined);
  assert.equal(answerPermit(ask.id, ask.code, true, undefined, undefined, 'always'), false);
  assert.ok(answerPermit(ask.id, ask.code, false));
  assert.equal(await pending, undefined);
  const { developerFolder } = await import('../src/lib/server/folder-defaults.ts');
  assert.equal((await developerFolder(second.chat, other, source))?.saved?.scope, 'folder');
  assert.equal(await developerFolder(second.chat, profile, join(home, 'other')), undefined);
  renameSync(common, common + '-old');
  mkdirSync(common);
  assert.equal((await developerFolder(second.chat, profile, source))?.saved, undefined);
  renameSync(common, common + '-new');
  renameSync(common + '-old', common);
  assert.ok(returned.current());
  await saveDefaults(folder, { project, isolated: true });
  assert.equal(grant.current(), false);
  assert.equal(returned.current(), false);
  await assert.rejects(() => saveDefaults(folder, saved));
  const { developerIdentity, folderKey } = await import('../src/lib/server/folder-defaults.ts');
  const legacy = {
    ...saved,
    developer: { identity: developerIdentity(folder, source, profile), connections: [] }
  };
  await mem.setSetting(folderKey(folder), legacy);
  assert.ok((await developerFolder(second.chat, profile, source))?.saved);
  assert.equal((await developerFolder(second.chat, other, source))?.saved, undefined);
  await assert.rejects(() => saveDefaults(folder, saved));
  await saveDefaults(folder, legacy, undefined, { connections: [] });
  assert.equal((await developerFolder(second.chat, other, source))?.saved?.scope, 'folder');
});

test('Direct checkout requires approval, follows the same project in children, and stops on revocation', async () => {
  const { createFolder, moveFolder, moveChats } = await import('../src/lib/server/chat-folders.ts');
  const { developerFolder, saveDefaults, folderView } =
    await import('../src/lib/server/folder-defaults.ts');
  const { prepareAutoProject, folderOffer, developerChoice } =
    await import('../src/lib/server/live/mode.ts');
  const home = realpathSync(process.env.UULI_SCAN_HOME!);
  const agent = { cli: 'claude' as const, profileDir: join(home, '.claude') };
  const profile = idOf(agent);
  const root = join(home, 'Projects');
  const project = '~/Projects';
  mkdirSync(join(root, 'demo', '.git'), { recursive: true });
  const folder = (await createFolder('Projects'))!.id;
  const child = (await createFolder('Mobile', folder))!.id;
  const leaf = (await createFolder('Tests', child))!.id;
  const direct = { project, choice: { profile, mode: 'auto' }, isolated: false, connectors: false };
  const signal = AbortSignal.timeout(10000);
  const approve = { connections: ['c'.repeat(64)] };
  const start = (chat: string) => prepareAutoProject(chat, 'Build the app', agent, project, signal);
  await saveDefaults(folder, direct);
  const old = (await createChat({ folder })).id;
  assert.equal(await start(old), undefined);
  await assert.rejects(() =>
    saveDefaults(folder, { ...direct, isolated: true }, undefined, approve)
  );
  const saved = await saveDefaults(folder, direct, undefined, approve);
  assert.ok(saved.developer);
  assert.equal((await folderView(leaf)).inherited?.project, project);
  const chat = (await createChat({ folder: leaf })).id;
  const grant = await developerFolder(chat, profile, root);
  assert.equal(grant?.saved?.identity, saved.developer.identity);
  assert.deepEqual(grant?.saved?.connections, []);
  assert.deepEqual(await mem.getSetting('chat-model:' + chat), {
    ...direct.choice,
    autoProject: project
  });
  const session = await start(chat);
  assert.ok(session?.directDeveloper);
  assert.equal(session.worktree, undefined);
  assert.equal(session.folder, root);
  assert.equal(session.connectors, false);
  const review = () =>
    offerNativeWork(
      {
        chat,
        agent,
        mode: 'auto',
        signal,
        write: { chat, session: sessionOf(chat), macCommand: {} }
      } as LiveTurn,
      signal,
      () => {}
    );
  const native = await review();
  assert.ok(native && native.current());
  assert.ok(native.threadScope);
  assert.equal(permitAsks().length, 0);
  const blocks: string[] = [];
  const check = (command: string) =>
    native.command(
      command,
      root + '/Build 1234/platform-96bc87403708',
      'Claude Code needs your review.',
      signal,
      'command',
      (reason) => blocks.push(reason)
    );
  const signingIn = check('cf auth login');
  const login = permitAsks()[0];
  assert.ok(login?.local?.nativeCommand);
  assert.equal(login.fields.find((item) => item.name === 'Command')?.value, 'cf auth login');
  assert.ok(answerPermit(login.id, login.code, false));
  assert.equal(await signingIn, false);
  assert.deepEqual(blocks, []);
  const example = check('cf --token=fixture');
  const card = permitAsks()[0];
  assert.ok(card?.local?.nativeCommand);
  assert.ok(answerPermit(card.id, card.code, false));
  assert.equal(await example, false);
  assert.equal(await check('cf auth login\u202e'), false);
  assert.equal(await check('x'.repeat(100000)), false);
  assert.equal(permitAsks().length, 0);
  assert.deepEqual(blocks, ['display', 'display']);
  assert.equal(sessionOf(chat, Date.parse(session.ends) + 86_400_000)?.id, session.id);
  await saveDefaults(folder, { ...saved, connectors: true });
  assert.ok(native.current());
  await saveDefaults(child, { inheritDeveloper: false });
  assert.equal(native.current(), false);
  assert.equal(await check('cf auth login'), false);
  assert.equal(blocks.at(-1), 'session');
  assert.equal(permitAsks().length, 0);
  assert.equal(sessionOf(chat), null);
  assert.equal(await start(chat), undefined);
  assert.equal((await folderView(leaf)).inherited, undefined);
  await saveDefaults(child, { project: '~/Projects/demo' });
  assert.equal(await start(chat), undefined);
  await saveDefaults(child, { choice: { profile, mode: 'ask' } });
  assert.equal(await start(chat), undefined);
  await saveDefaults(child, {});
  assert.ok(await start(chat));
  assert.ok(await moveFolder(child, null));
  assert.equal(sessionOf(chat), null);
  assert.equal(await start(chat), undefined);
  assert.ok(await moveFolder(child, folder));
  assert.ok(await start(chat));
  const worker = (await createChat({ folder: leaf, context: 'handoff:' + chat })).id;
  assert.ok(await start(worker));
  await assert.rejects(moveChats([worker], null), { status: 409 });
  assert.ok(sessionOf(worker));
  assert.ok(sessionOf(chat));
  assert.equal(await moveChats([chat], null), 2);
  assert.equal(sessionOf(worker), null);
  assert.equal(sessionOf(chat), null);
  const fresh = (await createChat({ folder: leaf })).id;
  await mem.setSetting('chat-model:' + fresh, { profile });
  assert.equal((await folderOffer(fresh, profile))?.isolated, false);
  assert.equal((await developerChoice(fresh, { profile }))?.choice.autoProject, project);
  mkdirSync(join(root, '.git'));
  const git = (await createChat({ folder })).id;
  assert.ok((await start(git))?.directDeveloper);
  renameSync(root, root + '-old');
  mkdirSync(root);
  assert.equal(sessionOf(git), null);
  assert.equal((await developerFolder(git, profile, root))?.saved, undefined);
  assert.equal(await start(git), undefined);
  await saveDefaults(folder, direct, undefined, approve);
  assert.ok(await start(git));
  await saveDefaults(folder, direct);
  assert.equal(sessionOf(git), null);
});

test('page complete filtered CLI output only within the original turn and binding', async () => {
  const { cliPage, nextCliPage } = await import('../src/lib/server/live/cli-setup.ts');
  const controller = new AbortController();
  const turn = { signal: controller.signal } as Parameters<typeof cliPage>[0];
  const secret = 'example-saved-value';
  const raw = JSON.stringify({
    tokenCount: 32,
    apiKey: 'other',
    rows: Array(1500).fill('blue sky'),
    message: secret
  });
  const clean = filteredOutput(raw, [secret]);
  assert.ok(clean.length > 12000);
  assert.equal(JSON.parse(clean).tokenCount, 32);
  assert.ok(!clean.includes(secret) && clean.includes('other'));
  let page = cliPage(turn, 'a', clean);
  let all = page.text;
  while (page.hint) {
    const id = page.hint.split('outputPage ')[1].split(' ')[0];
    assert.equal(nextCliPage(turn, 'b', id), undefined);
    assert.equal(nextCliPage({ ...turn }, 'a', id), undefined);
    page = nextCliPage(turn, 'a', id)!;
    assert.equal(nextCliPage(turn, 'a', id), undefined);
    all += page.text;
  }
  assert.equal(all, clean);
  const id = cliPage(turn, 'a', clean).hint.split('outputPage ')[1].split(' ')[0];
  controller.abort();
  assert.equal(nextCliPage(turn, 'a', id), undefined);
});

test('Codex reviews exact file, network and permission scopes and grants only this turn', async () => {
  const { codexReview } = await import('../src/lib/server/ai/provider-review.ts');
  const shown: string[] = [];
  const warnings: string[] = [];
  let live = true;
  const work = {
    folder: '/fixture',
    unavailable: (message: string) => warnings.push(message),
    current: () => live,
    command: async (request: string) => {
      shown.push(request);
      return true;
    }
  } as unknown as import('../src/lib/server/ai/native-work.ts').NativeWork;
  const signal = new AbortController().signal;
  const methodName = 'item/commandExecution/requestApproval';
  const git = {
    kind: 'command',
    command: 'git add fixture/package.json',
    cwd: work.folder,
    availableDecisions: ['accept', 'decline'],
    environmentId: 'local'
  };
  assert.deepEqual(await codexReview(methodName, git, work, signal), { decision: 'accept' });
  assert.deepEqual(shown.splice(0), [git.command]);
  for (const environmentId of ['remote', 'local-dev', '']) {
    assert.deepEqual(await codexReview(methodName, { ...git, environmentId }, work, signal), {
      decision: 'decline'
    });
  }
  const network = { host: 'registry.example', protocol: 'https' };
  assert.deepEqual(
    await codexReview(
      'item/commandExecution/requestApproval',
      { kind: 'command', networkApprovalContext: network },
      work,
      signal
    ),
    { decision: 'accept' }
  );
  assert.match(shown[0], /registry.example/);
  const files = 'item/fileChange/requestApproval';
  assert.deepEqual(await codexReview(files, {}, work, signal), { decision: 'decline' });
  assert.deepEqual(
    await codexReview(files, {}, work, signal, [
      { path: 'page.ts', kind: { type: 'update' }, diff: '+changed' }
    ]),
    { decision: 'accept' }
  );
  assert.match(shown[1], /page.ts/);
  const permissions = { network: { enabled: true }, fileSystem: { write: ['/fixture/output'] } };
  const method = 'item/permissions/requestApproval';
  assert.deepEqual(await codexReview(method, { permissions }, work, signal), {
    permissions,
    scope: 'turn'
  });
  assert.match(shown[2], /fixture/);
  const no = { permissions: {}, scope: 'turn' };
  assert.deepEqual(
    await codexReview(method, { permissions: { ...permissions, unknown: true } }, work, signal),
    no
  );
  assert.match(warnings.at(-1)!, /unknown/);
  assert.deepEqual(
    await codexReview(
      method,
      { permissions: { fileSystem: { extraPolicy: 'private value' } } },
      work,
      signal
    ),
    no
  );
  assert.match(warnings.at(-1)!, /fileSystem.extraPolicy/);
  assert.deepEqual(
    await codexReview(method, { permissions, environmentId: 'private value' }, work, signal),
    no
  );
  assert.match(warnings.at(-1)!, /environmentId/);
  assert.ok(!warnings.join('').includes('private value'));
  live = false;
  assert.deepEqual(await codexReview(method, { permissions }, work, signal), no);
  assert.equal(shown.length, 3);
});

test('session prefixes match only literal, known argv forms', async () => {
  const { commandPrefix, nativeApproval } = await import('#lib/server/ai/native-approval.ts');
  for (const command of [
    'git status; npm test',
    'git status $(pwd)',
    'git diff --ext-diff',
    'git status\nnpm test',
    'git status > result',
    'git status --help',
    'git log --format=%s',
    'cargo check --config=other',
    'git statusx'
  ]) {
    assert.equal(commandPrefix(command), undefined);
  }
  assert.equal(commandPrefix('git diff --stat --cached'), 'git diff');
  assert.equal(commandPrefix('cargo check --workspace'), 'cargo check');
  assert.equal(nativeApproval(['chat'], 'git status && pwd'), undefined);
  const grant = nativeApproval(['one'], 'git status')!;
  grant.choice.selected = 'prefix';
  grant.remember();
  assert.ok(nativeApproval(['one'], 'git status --short')!.allowed);
  assert.ok(!nativeApproval(['two'], 'git status --short')!.allowed);
});

test('durable provider sessions survive other chats but never cross a changed grant, checkpoint or profile', async () => {
  const { developerThread, threadKey } = await import('../src/lib/server/ai/developer-thread.ts');
  const id = '12345678-1234-4234-8234-123456789012';
  const open = (chat: string, scope: string, through?: string, current = () => true) =>
    developerThread(
      chat,
      [scope],
      through,
      'answered',
      'date\n\nhistory\n\nQuestion: verify',
      'history',
      current,
      () => {}
    );
  for (let n = 0; n < 11; n++) {
    const turn = await open('chat' + n, 'scope');
    assert.equal(turn.resume, undefined);
    turn.accept(id);
    await turn.finish();
  }
  for (let n = 0; n < 11; n++) {
    const turn = await open('chat' + n, 'scope', 'answered');
    assert.equal(turn.resume, id);
    assert.equal(turn.prompt, 'date\n\nQuestion: verify');
  }
  assert.equal((await open('chat0', 'different', 'answered')).resume, undefined);
  assert.equal((await open('chat0', 'scope', 'compacted')).resume, undefined);
  assert.equal((await open('chat0', 'scope', 'answered', () => false)).resume, undefined);
  assert.equal((await open('unrelated', 'scope', 'answered')).resume, undefined);
  const saved = await (await memory()).getSetting(threadKey('chat0'));
  assert.doesNotMatch(JSON.stringify(saved), /history|Question|verify/);
});

test('a trusted project can start in Plan, ask for review, then resume the same thread in Auto', async () => {
  const { createFolder } = await import('../src/lib/server/chat-folders.ts');
  const { saveDefaults } = await import('../src/lib/server/folder-defaults.ts');
  const { prepareAutoProject } = await import('../src/lib/server/live/mode.ts');
  const { developerThread, threadKey } = await import('../src/lib/server/ai/developer-thread.ts');
  const root = join(realpathSync(process.env.UULI_SCAN_HOME!), 'Blue');
  mkdirSync(root, { recursive: true });
  const agent = { cli: 'claude' as const };
  await mem.setSetting('access', {
    agent,
    liveReads: true,
    liveWrites: true,
    aiReadsText: true,
    folders: [],
    sources: {}
  });
  const profile = idOf(agent);
  const folder = (await createFolder('Blue'))!.id;
  await saveDefaults(
    folder,
    { project: '~/Blue', isolated: false, choice: { profile, mode: 'auto' } },
    undefined,
    { connections: [] }
  );
  const chat = (await createChat({ folder })).id;
  const signal = AbortSignal.timeout(10000);
  const uuid = '12345678-1234-4234-8234-123456789012';
  let reused = 0;
  let through: string | undefined;
  for (const mode of ['plan', 'ask', 'auto'] as const) {
    await mem.setSetting('chat-model:' + chat, { profile, mode });
    if (mode === 'plan')
      assert.ok(await prepareAutoProject(chat, 'Plan changes', agent, undefined, signal, 'plan'));
    if (mode === 'auto') assert.ok(setPreset(chat, sessionOf(chat)!.id, profile, mode));
    const session = sessionOf(chat)!;
    const native = await offerNativeWork(
      {
        chat,
        agent,
        mode,
        signal,
        ...(mode === 'plan' ? {} : { write: { chat, session, macCommand: {} } })
      } as LiveTurn,
      signal,
      () => {}
    );
    assert.ok(native && native.current() && native.durableScope);
    if (mode === 'plan') {
      assert.equal(await native.command('touch x', root, 'fixture', signal), false);
      assert.equal(sessionOf(chat)?.preset, undefined);
    }
    const thread = await developerThread(
      chat,
      [native.durableScope, agent.cli],
      through,
      mode,
      'full',
      '',
      native.current,
      () => reused++,
      { mode, rules: 'private fixture ' + mode, connections: mode === 'plan' ? [] : ['example'] }
    );
    assert.equal(thread.resume, through ? uuid : undefined);
    if (mode === 'ask') assert.match(thread.prompt, /CLI connections changed/);
    if (through) assert.match(thread.prompt, /guidance changed/);
    thread.accept(uuid);
    await thread.finish();
    if (mode === 'ask') {
      assert.equal(native.autoCommands?.(), false);
      assert.ok(setPreset(chat, session.id, profile, 'auto'));
      assert.equal(native.autoCommands?.(), true);
      assert.ok(native.current(), 'the original review process keeps its flags');
      assert.equal(native.reviewMode, 'ask');
      assert.ok(setPreset(chat, session.id, ''));
      assert.equal(native.autoCommands?.(), false);
      const pending = native.command('touch x', root, 'fixture', signal);
      const card = permitAsks()[0];
      assert.ok(card?.local?.nativeCommand);
      assert.ok(!card.fields.some((field) => field.name === 'Mode'));
      assert.ok(answerPermit(card.id, card.code, false));
      assert.equal(await pending, false);
    } else if (mode === 'auto') {
      assert.ok(setPreset(chat, session.id, ''));
      assert.equal(native.current(), false, 'a running native Auto grant ends on downgrade');
    }
    through = mode;
  }
  assert.equal(reused, 2);
  assert.doesNotMatch(
    JSON.stringify(await mem.getSetting(threadKey(chat))),
    /private fixture|example/
  );
  stopSession(chat);
});

test('Antigravity explains an interrupted read and Try again keeps the same research', async (t) => {
  const { useReactor } = await import('@uuli/models');
  useReactor(async () => null);
  t.after(() => useReactor(null));
  const { say, tryAgain } = await import('../src/lib/server/chats.ts');
  const { useCliRunner } = await import('../src/lib/server/ai/run.ts');
  const { createFolder } = await import('../src/lib/server/chat-folders.ts');
  const { saveDefaults } = await import('../src/lib/server/folder-defaults.ts');
  const { prepareAutoProject } = await import('../src/lib/server/live/mode.ts');
  const home = realpathSync(process.env.UULI_SCAN_HOME!);
  mkdirSync(join(home, 'Fern'), { recursive: true });
  // Tool discovery caches PATH before this test. Use a standard install location.
  const bin = join(home, '.local', 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'agy'), '', { mode: 0o700 });
  const profileDir = join(home, '.gemini', 'antigravity-cli');
  mkdirSync(profileDir, { recursive: true });
  writeFileSync(join(profileDir, 'settings.json'), '{}');
  const agent = { cli: 'agy' as const, profileDir };
  await mem.setSetting('access', {
    agent,
    liveReads: true,
    liveWrites: true,
    aiReadsText: true,
    folders: [],
    sources: {}
  });
  const profile = idOf(agent);
  const folder = (await createFolder('Fern'))!.id;
  await saveDefaults(
    folder,
    { project: '~/Fern', isolated: false, choice: { profile, mode: 'auto' } },
    undefined,
    { connections: [] }
  );

  const signal = AbortSignal.timeout(10000);
  const uuid = '12345678-1234-4234-8234-123456789012';

  for (const mode of ['plan', 'ask'] as const) {
    const chat = (await createChat({ folder })).id;
    await mem.setSetting('chat-model:' + chat, { profile, mode });
    const runs: import('../src/lib/server/ai/run.ts').CliRun[] = [];
    try {
      assert.ok(
        await prepareAutoProject(chat, 'Inspect the project', agent, undefined, signal, mode)
      );
      useCliRunner(async (run) => {
        runs.push(run);
        const denied = runs.length <= 2;
        const lines = [
          { event: 'init', conversation_id: uuid },
          ...(denied
            ? [
                {
                  event: 'step_update',
                  step_update: {
                    step_type: 'read_file',
                    state: 'ERROR',
                    step_index: 1,
                    error: 'permission check failed for read_file'
                  }
                }
              ]
            : []),
          {
            event: 'result',
            result: {
              status: denied ? 'CANCELED' : 'SUCCESS',
              response: runs.length === 3 ? 'Recovered' : ''
            }
          }
        ].map((e) => JSON.stringify(e));
        for (const line of lines) run.onLine?.(line);
        return { code: 0, stdout: lines.join('\n'), stderr: '', timedOut: false };
      });
      const { trace, withHistory } = await import('../src/lib/server/diagnostics.ts');
      const { openHistory } = await import('../src/lib/server/diagnostic-store.ts');
      const db = openHistory(join(home, 'diagnostics-' + mode));
      t.after(() => db.close());
      const failed = await withHistory(db, () => trace(() => say(chat, 'Inspect the project')));
      assert.ok(failed?.reply.failed, failed?.reply.text);
      assert.match(failed.reply.text, /Antigravity stopped/);
      assert.ok(failed.reply.trail?.diagnostic?.reference);
      const rows = db.read(0);
      assert.equal(
        rows.find((row) => row.event === 'chat.failed')?.reference,
        failed.reply.trail.diagnostic.reference
      );
      const ended = rows.find((row) => row.event === 'ai.ended');
      assert.ok(ended && 'reason' in ended.data);
      assert.equal(ended.data.reason, 'permission_denied');
      assert.equal(runs.length, 2);
      assert.match(String(runs[0].input), /uuli-local read_file, list_folder or search_files/);
      assert.ok(runs.every((r) => !r.args.includes('--dangerously-skip-permissions')));
      const retry = await tryAgain(chat, failed.reply.id);
      assert.ok(retry && retry !== 'busy');
      assert.equal(retry.reply.text, 'Recovered');
      assert.equal(runs[2].args[runs[2].args.indexOf('--conversation') + 1], uuid);
      const empty = await say(chat, 'Explain it');
      assert.match(empty?.reply.text ?? '', /ended this turn before writing a reply/);
    } finally {
      useCliRunner(null);
      stopSession(chat);
    }
  }
});
