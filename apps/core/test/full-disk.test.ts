// Full Disk Access is the Mac's permission, not a choice Uuli keeps: a grant or a take-back in
// System Settings counts at the next check, with no restart and no new pass through the access
// screen. The saved choice follows it, and a test keeps what it says.
import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { AccessChoice, DeepChoice } from '@uuli/contract';
import { useThrowawayHome } from './home.ts';

const dir = useThrowawayHome('full-disk', { scan: true, closeMemory: true });

const { memory } = await import('@uuli/memory');
const { keepDiskInStep, withDiskNow } = await import('#lib/server/full-disk.ts');

const screenTime = join(dir, 'home', 'Library/Application Support/Knowledge/knowledgeC.db');
const DEEP: DeepChoice = {
  documents: true,
  searches: true,
  aiPrompts: false,
  aiTurns: false,
  fullDisk: false,
  messages: true,
  calendar: true,
  mail: false,
  mailAttachments: false
};
const saved: AccessChoice = { sources: { apps: true }, folders: [], deep: DEEP, aiSeesList: true };

/** Runs `fn` as the Mac app outside a test, then puts the variables back. */
async function asTheApp<T>(fn: () => Promise<T> | T): Promise<T> {
  const was = { ctx: process.env.NODE_TEST_CONTEXT, app: process.env.UULI_APP };
  delete process.env.NODE_TEST_CONTEXT;
  process.env.UULI_APP = '1';
  try {
    return await fn();
  } finally {
    if (was.ctx === undefined) delete process.env.NODE_TEST_CONTEXT;
    else process.env.NODE_TEST_CONTEXT = was.ctx;
    if (was.app === undefined) delete process.env.UULI_APP;
    else process.env.UULI_APP = was.app;
  }
}

const grant = () => {
  mkdirSync(join(screenTime, '..'), { recursive: true });
  writeFileSync(screenTime, '');
};
const takeBack = () => rmSync(screenTime, { force: true });

test('a run reads Full Disk Access as the Mac has it now', async () => {
  takeBack();
  assert.equal(await asTheApp(() => withDiskNow(saved).deep?.fullDisk), false);
  grant();
  const now = await asTheApp(() => withDiskNow(saved));
  assert.equal(now.deep?.fullDisk, true);
  assert.equal(now.aiSeesList, true, 'every other choice stays');
  assert.equal(now.deep?.messages, true);
  assert.equal(saved.deep?.fullDisk, false, 'the choice given is not changed');
  takeBack();
});

test('a test keeps the Full Disk Access it says', () => {
  grant();
  assert.equal(withDiskNow(saved).deep?.fullDisk, false);
  takeBack();
});

test('a check keeps the saved choice in step, and changes nothing else', async () => {
  const mem = await memory();
  await mem.setSetting('access', saved);
  takeBack();
  assert.equal(await asTheApp(keepDiskInStep), false);
  grant();
  assert.equal(await asTheApp(keepDiskInStep), true);
  const after = await mem.getSetting<AccessChoice>('access');
  assert.equal(after?.deep?.fullDisk, true);
  assert.deepEqual({ ...after, deep: { ...after?.deep, fullDisk: false } }, saved);
  takeBack();
  assert.equal(await asTheApp(keepDiskInStep), false);
  assert.equal((await mem.getSetting<AccessChoice>('access'))?.deep?.fullDisk, false);
});

test('a check before any access choice saves none', async () => {
  const mem = await memory();
  await mem.setSetting('access', null);
  grant();
  assert.equal(await asTheApp(keepDiskInStep), true);
  assert.equal(await mem.getSetting<AccessChoice>('access'), null);
  takeBack();
});
