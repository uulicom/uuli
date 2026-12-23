import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { useSecretStore, type SecretStore } from '@uuli/platform';
import {
  CredentialTooLarge,
  readWindowsVault,
  removeWindowsVault,
  saveWindowsVault
} from '../src/lib/server/connections/windows-vault.ts';

const key = { service: 'ai.uuli.connection', account: randomUUID(), label: 'Fictional account' };
const small = JSON.stringify({ values: { token: 'example' } });
const large = JSON.stringify({ values: { token: 'garden 🌿'.repeat(720) } });
function fixture() {
  const entries = new Map<string, string>();
  const storage: SecretStore = {
    async read(id) {
      return entries.get(id.account) ?? null;
    },
    async save(id, value) {
      assert.equal(id.service, key.service);
      assert.ok(Buffer.byteLength(value) <= 2560);
      entries.set(id.account, value);
      return true;
    },
    async delete(id) {
      return entries.delete(id.account);
    }
  };
  useSecretStore(storage);
  return { entries, storage };
}

test('long Windows sign-ins survive refresh, shrink to one entry and delete only this account', async (t) => {
  t.after(() => useSecretStore(null));
  const { entries } = fixture();
  const other = { ...key, account: randomUUID() };
  await saveWindowsVault(other, small);
  await saveWindowsVault(key, large);
  assert.equal(await readWindowsVault(key), large);
  const refreshed = large.replace('garden', 'French café');
  await saveWindowsVault(key, refreshed);
  assert.equal(await readWindowsVault(key), refreshed);
  await saveWindowsVault(key, small);
  assert.equal(entries.size, 2);
  assert.equal(entries.get(key.account), small);
  entries.set(key.account + '.b.26', 'interrupted update');
  await removeWindowsVault(key);
  assert.equal(entries.size, 1);
  assert.equal(await readWindowsVault(other), small);
  assert.equal(await readWindowsVault(key), null);
});

test('a failed Windows refresh or oversized account leaves the previous login intact', async (t) => {
  t.after(() => useSecretStore(null));
  const { entries, storage } = fixture();
  await saveWindowsVault(key, large);
  const kept = new Map(entries);
  const put = storage.save;
  for (const refuse of [key.account + '.b.1', key.account]) {
    storage.save = async (id, value) => (id.account === refuse ? false : put(id, value));
    await assert.rejects(saveWindowsVault(key, large.replace('garden', 'pond')), /Could not store/);
    assert.deepEqual(entries, kept);
    assert.equal(await readWindowsVault(key), large);
  }
  await assert.rejects(saveWindowsVault(key, large.repeat(10)), CredentialTooLarge);
  assert.deepEqual(entries, kept);
});

test('a late Windows error after switching the credential keeps the entire new login', async (t) => {
  t.after(() => useSecretStore(null));
  const { entries, storage } = fixture();
  await saveWindowsVault(key, large);
  const previous = [...entries.keys()].filter((account) => account !== key.account);
  const save = storage.save;
  storage.save = async (id, value) => {
    await save(id, value);
    return id.account !== key.account;
  };
  const refreshed = large.replace('garden', 'pond');
  await saveWindowsVault(key, refreshed);
  assert.equal(await readWindowsVault(key), refreshed);
  assert.ok(previous.every((account) => !entries.has(account)));
  await removeWindowsVault(key);
  assert.equal(entries.size, 0);
});

test('a missing or mismatched credential part fails closed without exposing text', async (t) => {
  t.after(() => useSecretStore(null));
  const { entries } = fixture();
  await saveWindowsVault(key, large);
  const part = key.account + '.a.1';
  entries.set(part, 'wrong revision:fictional-credential');
  await assert.rejects(readWindowsVault(key), { message: 'Incomplete sign-in' });
  entries.delete(part);
  await assert.rejects(readWindowsVault(key), { message: 'Incomplete sign-in' });
  await removeWindowsVault(key);
  assert.equal(entries.size, 0);
});
