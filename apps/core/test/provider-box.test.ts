import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { useThrowawayHome } from './home.ts';
import { codexBox, claudeBox } from '../src/lib/server/ai/run.ts';
import { callEnv } from '../src/lib/server/agent-env.ts';

const root = realpathSync(useThrowawayHome('provider-box'));
test('a provider does not inherit unrelated credentials or process overrides', () => {
  const key = 'UULI_TEST_UNRELATED';
  process.env[key] = 'invented';
  try {
    for (const cli of ['claude', 'codex', 'grok'] as const)
      assert.equal(callEnv({ cli }, '/usr/bin')[key], undefined);
  } finally {
    delete process.env[key];
  }
});

test(
  'Codex can stat the Users directory for Node startup without listing it or inspecting other homes',
  { skip: process.platform !== 'darwin' },
  () => {
    const home = join(root, 'login');
    const box = codexBox(home, join(home, '.codex'), join(root, 'uuli-ai-startup'));
    const run = (...args: string[]) =>
      spawnSync('/usr/bin/sandbox-exec', [...box, ...args], {
        stdio: ['ignore', 'ignore', 'pipe'],
        encoding: 'utf8'
      });
    const parent = run('/usr/bin/stat', '-f', '%HT', '/Users');
    assert.equal(parent.status, 0, parent.stderr);
    assert.notEqual(run('/bin/ls', '-A', '/Users').status, 0);
    assert.notEqual(run('/usr/bin/stat', '-f', '%HT', '/Users/Shared').status, 0);
  }
);

test(
  'the Mac provider box reads the call but leaves other home files private',
  { skip: process.platform !== 'darwin' },
  () => {
    const home = join(root, 'login');
    const folder = join(root, 'uuli-ai-fixture');
    const profile = join(home, '.codex');
    mkdirSync(folder);
    mkdirSync(profile);
    const read = (file: string) =>
      spawnSync('/usr/bin/sandbox-exec', [...codexBox(home, profile, folder), '/bin/cat', file], {
        encoding: 'utf8'
      });
    const visible = join(folder, 'in');
    const privateFile = join(home, 'note');
    writeFileSync(visible, 'sample');
    writeFileSync(privateFile, 'personal');
    const result = read(visible);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, 'sample');
    const refused = read(privateFile);
    assert.notEqual(refused.status, 0);
    assert.equal(refused.stdout, '');
  }
);

test(
  'prompt subprocesses cannot read session history or rewrite provider startup settings',
  { skip: process.platform !== 'darwin' },
  () => {
    const home = join(root, 'login');
    for (const [name, box, config] of [
      ['claude', claudeBox, 'settings.json'],
      ['codex', codexBox, 'config.toml']
    ] as const) {
      const folder = join(root, 'uuli-ai-' + name);
      const profile = join(home, '.' + name);
      mkdirSync(folder, { recursive: true });
      mkdirSync(profile, { recursive: true });
      const history = join(profile, 'history.jsonl');
      const settings = join(profile, config);
      writeFileSync(history, 'synthetic chat');
      writeFileSync(settings, 'fixture');
      const run = (...cmd: string[]) =>
        spawnSync('/usr/bin/sandbox-exec', [...box(home, profile, folder), ...cmd], {
          encoding: 'utf8'
        });
      assert.equal(run('/bin/cat', settings).stdout, 'fixture');
      assert.notEqual(run('/bin/cat', history).status, 0);
      assert.notEqual(run('/usr/bin/touch', settings).status, 0);
      assert.equal(run('/usr/bin/touch', join(folder, 'output')).status, 0);
    }
  }
);
