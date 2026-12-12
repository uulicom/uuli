import { test } from 'node:test';
import assert from 'node:assert/strict';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { accountEnv } from '../src/agents-detect.ts';

const base = { CLAUDE_CONFIG_DIR: '/set/by/someone', CODEX_HOME: '/set/too', HOME: homedir() };

test("this Mac's default profile answers for its own login", () => {
  const dir = join(homedir(), '.claude');
  const env = accountEnv('claude', dir, true, '/bin', homedir(), base);
  assert.equal(env.CLAUDE_CONFIG_DIR, undefined);
  assert.equal(env.HOME, homedir());
});

test("an invented person's home answers for its own profile, never this Mac's login", () => {
  const home = '/tmp/persona/home';
  const claude = accountEnv('claude', join(home, '.claude'), true, '/bin', home, base);
  assert.equal(claude.CLAUDE_CONFIG_DIR, join(home, '.claude'));
  assert.equal(claude.HOME, home);
  const codex = accountEnv('codex', join(home, '.codex'), true, '/bin', home, base);
  assert.equal(codex.CODEX_HOME, join(home, '.codex'));
  assert.equal(codex.HOME, home);
});
