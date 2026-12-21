import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Guardrail, RawItem } from '@uuli/contract';
import { BUILTIN_GUARDRAILS, decide, decideText, isCredentialFile } from '../src/guard.ts';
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

test('every category has a built-in never_say rule that is on, and no mandatory credential rule', () => {
  const categories = BUILTIN_GUARDRAILS.map((r) => r.category);
  assert.equal(new Set(categories).size, categories.length, 'one rule per category');
  for (const rule of BUILTIN_GUARDRAILS) {
    assert.ok(rule.category, rule.id);
    assert.equal(rule.id, `builtin:${rule.category}`);
    assert.equal(rule.kind, 'never_say');
    assert.equal(rule.builtin, true);
    assert.equal(rule.enabled, true);
  }
  assert.ok(!categories.includes('credentials'));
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

test('filenames and metadata do not trigger topic filters', () => {
  for (const name of ['passwords.xlsx', 'credentials.py', 'secret.js', 'recovery-codes.txt']) {
    assert.equal(
      decide(
        item(name, { tokens: ['password'], facts: { title: 'API_KEY=foo' } }),
        BUILTIN_GUARDRAILS
      ).action,
      'keep'
    );
  }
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
    category: 'credentials'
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
  assert.equal(decideText({ text: 'my private key is attached' }, day).action, 'keep');
});
