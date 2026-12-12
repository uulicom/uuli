// A key file is judged by the funnel's one rule, with its size, wherever a chat reaches a file
// (docs/decisions/2026-12-09_a-keynote-deck-is-not-a-key.md). A ".key" under 16 KB is a key and is
// refused; one of 16 KB or more is a Keynote deck, listed, found and moved like any file. Every
// other key name is refused at any size, as before. Every file here is made up.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { before, test } from 'node:test';
import { useThrowawayHome } from './home.ts';

const dir = useThrowawayHome('key-file', { scan: true, closeMemory: true });
const home = join(dir, 'home');

const { check } = await import('../src/lib/server/live/scope.ts');
const { listFolder } = await import('../src/lib/server/live/files.ts');
const { searchFiles } = await import('../src/lib/server/live/search.ts');

const ACCESS = { sources: {}, folders: [], agent: { cli: 'claude' as const }, liveReads: true };
const KEY_RULE_BYTES = 16 * 1024;

/** The key and secrets names of the funnel's own credential test. */
const KEY_NAMES = [
  'AuthKey_ABC123.p8',
  'server.pem',
  'id_rsa',
  'id_ed25519.pub',
  'prod.env.local',
  'github-recovery-codes.txt',
  'Backup Codes.pdf',
  'aws_credentials.csv',
  'passwords.xlsx',
  'tiny.key'
];

/** A small seeded random source, so a failure names a case that runs again the same. */
function rng(seed: number) {
  let a = seed >>> 0;
  return (n: number) => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * n);
  };
}

const why = (p: string, bytes?: number) => {
  const c = check(p, ACCESS, bytes);
  return c.ok ? 'ok' : c.why;
};

before(() => {
  mkdirSync(join(home, 'Keys'), { recursive: true });
  mkdirSync(join(home, 'Decks'), { recursive: true });
  for (const name of KEY_NAMES) writeFileSync(join(home, 'Keys', name), 'x'.repeat(400));
  writeFileSync(join(home, 'Decks', 'Orchard talk v3.key'), Buffer.alloc(2_000_000, 1));
  writeFileSync(join(home, 'Decks', 'notes.md'), 'Pitch notes\n');
});

test('every key name of the funnel’s test is refused, at 400 bytes and at 2 MB', () => {
  for (const name of KEY_NAMES) assert.equal(why(`~/Keys/${name}`), 'secret', name);
  for (const name of KEY_NAMES.filter((n) => !n.endsWith('.key'))) {
    writeFileSync(join(home, 'Keys', name), Buffer.alloc(2_000_000, 1));
    assert.equal(why(`~/Keys/${name}`), 'secret', `${name} at 2 MB`);
  }
});

test('for any size, a .key is refused exactly when the rule calls it a key', () => {
  const r = rng(20261209);
  for (let i = 0; i < 60; i++) {
    const size = i === 0 ? KEY_RULE_BYTES - 1 : i === 1 ? KEY_RULE_BYTES : r(4 * KEY_RULE_BYTES);
    const name = `deck-${i}.key`;
    writeFileSync(join(home, 'Decks', name), Buffer.alloc(size, 1));
    assert.equal(why(`~/Decks/${name}`), size < KEY_RULE_BYTES ? 'secret' : 'ok', `${size} bytes`);
    // A new place is judged by the size of the file on its way there, as a move gives it.
    assert.equal(
      why(`~/Moved/${name}`, size),
      size < KEY_RULE_BYTES ? 'secret' : 'ok',
      `moved, ${size} bytes`
    );
  }
  // A new place with no size given is judged as a key, as before.
  assert.equal(why('~/Moved/unknown.key'), 'secret');
});

test('a Keynote deck is listed and found; a key beside it is not', async () => {
  writeFileSync(join(home, 'Decks', 'signing.key'), 'x'.repeat(300));
  const listed = await listFolder('~/Decks', 1, ACCESS);
  const text = JSON.stringify(listed);
  assert.match(text, /Orchard talk v3\.key/);
  assert.doesNotMatch(text, /signing\.key/);
  const found = await searchFiles('orchard', '~/Decks', 'names', 10, ACCESS);
  assert.match(JSON.stringify(found), /Orchard talk v3\.key/);
});
