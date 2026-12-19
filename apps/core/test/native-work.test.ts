import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { mkdirSync, renameSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { useThrowawayHome } from './home.ts';
import type { LiveTurn } from '../src/lib/server/live/turn.ts';

useThrowawayHome('native', { scan: true });
const mac = await import('../src/lib/server/live/mac-command.ts');
mock.module('../src/lib/server/live/mac-command.ts', {
  exports: { ...mac, macCommandsAvailable: () => true }
});
mock.module('../src/lib/server/live/github.ts', {
  exports: { signedInUser: async () => ({ login: 'meadow', id: '17' }) }
});
const { memory } = await import('@uuli/memory');
const { createChat } = await import('../src/lib/server/chats.ts');
const { idOf } = await import('../src/lib/server/chat-models.ts');
const { permitAsks, answerPermit } = await import('../src/lib/server/ai/permits.ts');
const { sessionOf, setPreset, setCommandsFine, startSession, stopSession } =
  await import('../src/lib/server/live/session.ts');
const { offerNativeWork, binding } = await import('../src/lib/server/ai/native-work.ts');
const { filteredOutput } = await import('../src/lib/server/live/cli-output.ts');
const mem = await memory();

for (const cli of ['codex', 'claude'] as const)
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
      const dir = join(process.env.UULI_SCAN_HOME!, 'tools-' + cli);
      mkdirSync(join(dir, '.git'), { recursive: true });
      const start = () => {
        const s = startSession(chat, '~/tools-' + cli, { folders: [] });
        assert.ok(s.ok);
        return s.session.id;
      };
      const id = start();
      const controller = new AbortController();
      const signal = controller.signal;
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
      const respond = async (yes: boolean) => {
        const result = review();
        for (let i = 0; i < 100 && !permitAsks().length; i++) await wait(10);
        const card = permitAsks()[0];
        assert.ok(card?.local?.nativeWork);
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
      assert.equal(grant.githubDirectory, undefined);
      const { githubKey } = await import('../src/lib/server/live/github-profile.ts');
      await mem.setSetting(githubKey(folder), 'other');
      assert.equal(await review(), undefined);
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
test('connected results retain useful fields and remove saved values and token fields', () => {
  const value = 'synthetic value';
  const output = filteredOutput(
    JSON.stringify({
      projects: ['Studio'],
      nested: { token: 'hide-this', id: value },
      other: Buffer.from(value).toString('base64')
    }),
    [value]
  );
  assert.match(output, /Studio/);
  assert.doesNotMatch(output, /hide-this|synthetic|c3ludGhldGlj/);
  assert.equal(filteredOutput('partial'.repeat(5000), [value]), '[private]');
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
  assert.doesNotMatch(args.join(' '), /GH_TOKEN|GITHUB_TOKEN/);
});
