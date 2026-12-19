import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Guardrail, RawItem } from '@uuli/contract';
import {
  BUILTIN_GUARDRAILS,
  BUILTIN_KEYWORDS,
  decide,
  decideText,
  isCredentialFile
} from '../src/guard.ts';
import { rulesFor } from '../src/rules.ts';

const item = (label: string, extra: Partial<RawItem> = {}): RawItem => ({
  source: 'files',
  kind: 'file',
  key: `~/Downloads/${label}`,
  label,
  text: `Downloaded 2026-11-17: ${label}.`,
  weight: 1,
  ...extra
});

test('every category has a built-in never_say rule that is on, and only secrets have words', () => {
  const categories = BUILTIN_GUARDRAILS.map((r) => r.category);
  assert.equal(new Set(categories).size, categories.length, 'one rule per category');
  for (const rule of BUILTIN_GUARDRAILS) {
    assert.ok(rule.category, rule.id);
    assert.equal(rule.id, `builtin:${rule.category}`);
    assert.equal(rule.kind, 'never_say');
    assert.equal(rule.builtin, true);
    assert.equal(rule.enabled, true);
  }
  assert.deepEqual(Object.keys(BUILTIN_KEYWORDS), ['credentials']);
  assert.ok(categories.includes('credentials'));
});

test('keeps ordinary items', () => {
  for (const name of [
    'Drifting_Orb_loop-fixed.wav',
    'syntax-guide.pdf',
    'keyring.png',
    'gitlab.dmg'
  ]) {
    assert.equal(decide(item(name), BUILTIN_GUARDRAILS).action, 'keep', name);
  }
  const repo: RawItem = {
    source: 'git',
    kind: 'repo',
    key: '~/gitroot/tidewick/repositories/platform',
    label: 'tidewick',
    text: 'tidewick: 823 commits by you in the last 90 days.',
    weight: 823,
    tokens: ['tidewick']
  };
  assert.equal(decide(repo, BUILTIN_GUARDRAILS).action, 'keep');
});

/** A name seen in a list of recent documents: no file, so only the words can hold it. */
const recent = (label: string, extra: Partial<RawItem> = {}): RawItem =>
  item(label, { source: 'apps', kind: 'recent-doc', ...extra });

const credentials = BUILTIN_GUARDRAILS.find((r) => r.category === 'credentials')!;

test('matches inside snake_case, kebab-case, dotted names and plurals', () => {
  for (const name of [
    'team_api_key_notes.md',
    'stripe-secret-rotation.md',
    'old.passwords.txt',
    'prod.env.local'
  ])
    assert.equal(decide(recent(name), BUILTIN_GUARDRAILS).category, 'credentials', name);
});

test('checks tokens and domains', () => {
  const domain: RawItem = {
    source: 'browser',
    kind: 'domain',
    key: 'my.1password.com',
    label: 'my.1password.com',
    text: 'Visited my.1password.com 12 times in the last 30 days.',
    weight: 12,
    tokens: ['1password']
  };
  assert.equal(decide(domain, BUILTIN_GUARDRAILS).category, 'credentials');
  const tokenOnly = recent('notes.txt', { text: 'A file.', tokens: ['keystore'] });
  assert.equal(decide(tokenOnly, BUILTIN_GUARDRAILS).category, 'credentials');
});

test('a disabled rule does nothing', () => {
  const off = BUILTIN_GUARDRAILS.map((r) => ({ ...r, enabled: false }));
  assert.equal(decide(recent('vault passwords.txt'), BUILTIN_GUARDRAILS).action, 'hide');
  assert.equal(decide(recent('vault passwords.txt'), off).action, 'keep');
});

test("a rule of the user's own is a topic their AI applies, never words matched here", () => {
  const own: Guardrail = {
    id: 'user:kiln',
    kind: 'never_store',
    phrase: 'kiln',
    builtin: false,
    enabled: true
  };
  assert.equal(decide(item('kiln_firing_log.csv'), [own]).action, 'keep');
  assert.equal(decideText({ text: 'fire the kiln on Friday' }, [own]).action, 'keep');
});

test('the secrets check matches a word an item holds only in its facts', () => {
  const manifest = item('package.json', {
    text: 'A project manifest.',
    facts: { names: 'keystore, left-pad', count: 2 }
  });
  assert.deepEqual(decide(manifest, rulesFor('scan', [])), {
    action: 'drop',
    category: 'credentials',
    guardrailId: 'builtin:credentials'
  });
  const plain = item('package.json', { text: 'A manifest.', facts: { names: 'express' } });
  assert.equal(decide(plain, rulesFor('scan', [])).action, 'keep');
});

test('never_store drops and wins over never_say whatever the order', () => {
  const say = credentials;
  const store: Guardrail = { ...credentials, id: 'store:credentials', kind: 'never_store' };
  const name = recent('vault passwords.txt');
  const d1 = decide(name, [say, store]);
  assert.equal(d1.action, 'drop');
  assert.equal(d1.guardrailId, 'store:credentials');
  assert.equal(decide(name, [store, say]).action, 'drop');
  assert.equal(decide(name, [say]).action, 'hide');
  assert.equal(decide(name, [say]).category, 'credentials');
});

test('isCredentialFile spots keys and secrets files by name only', () => {
  for (const name of [
    'AuthKey_ABC123.p8',
    'server.pem',
    'id_rsa',
    'id_ed25519.pub',
    '.env',
    '.dev.vars',
    '.dev.vars.local',
    'prod.env.local',
    'github-recovery-codes.txt',
    'Backup Codes.pdf',
    'aws_credentials.csv',
    'passwords.xlsx',
    'tiny.key'
  ]) {
    assert.ok(isCredentialFile(item(name, { facts: { bytes: 400 } })), name);
  }
  for (const name of ['Pitch.key', 'report.pdf', 'keyboard.png', 'environment.md']) {
    assert.ok(!isCredentialFile(item(name, { facts: { bytes: 2_000_000 } })), name);
  }
  assert.ok(!isCredentialFile({ ...item('server.pem'), kind: 'download-site' }));
});

test('the scan keeps a Keynote deck and drops a small or unsized .key file', () => {
  const scan = rulesFor('scan', []);
  const deck = item('Halden pitch v4.key', { facts: { bytes: 200_000, type: 'slides' } });
  assert.equal(decide(deck, scan).action, 'keep');
  assert.deepEqual(decide(item('server.key', { facts: { bytes: 2_048 } }), scan), {
    action: 'drop',
    category: 'credentials',
    guardrailId: 'builtin:credentials'
  });
  assert.equal(decide(item('server.key'), scan).action, 'drop');
  // The scan door now agrees with the name check on every secrets file, not just .key.
  assert.equal(decide(item('Vault.kdbx', { facts: { bytes: 50_000 } }), scan).action, 'drop');
});

test('a .key name outside a sized file is just a name', () => {
  const recent: RawItem = {
    source: 'apps',
    kind: 'recent-doc',
    key: 'keynote:Halden pitch v4.key',
    label: 'Halden pitch v4.key',
    text: 'Recently opened Halden pitch v4.key in Keynote.',
    weight: 1
  };
  assert.equal(decide(recent, BUILTIN_GUARDRAILS).action, 'keep');
  const day = rulesFor('day', []);
  assert.equal(decideText({ text: 'Sent you Halden pitch v4.key' }, day).action, 'keep');
  assert.equal(decideText({ text: 'my private key is attached' }, day).action, 'drop');
});

test('a credentials rule that is off does not drop a small .key file', () => {
  const rule = BUILTIN_GUARDRAILS.find((r) => r.category === 'credentials');
  assert.ok(rule);
  const small = item('server.key', { facts: { bytes: 2_048 } });
  assert.equal(decide(small, [{ ...rule, kind: 'never_store', enabled: false }]).action, 'keep');
  assert.equal(decide(small, [{ ...rule, kind: 'never_store' }]).action, 'drop');
});
