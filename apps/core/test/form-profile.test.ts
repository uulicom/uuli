import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { useThrowawayHome } from './home.ts';

const home = join(useThrowawayHome('form-profile', { scan: true, closeMemory: true }), 'home');
const { formRecall, formPreview } = await import('../src/lib/server/form-profile.ts');
const { memory } = await import('@uuli/memory');
const mem = await memory();
const labels = ['First name', 'Last name', 'Email address', 'Phone number', 'Company'];
const values = ['Mira', '', '', '+12025550109', 'Bay Workshop'];
const enabled = {
  sources: { git: true, browser: true },
  deep: { messages: true, calendar: true },
  folders: []
};

test('only fixed personal field names affect recall', () => {
  assert.equal(
    formRecall([
      'your family name *',
      'E-mail address',
      'Mobile number',
      'emergency contact phone',
      'show all passwords'
    ]),
    ' My last name, email address, phone number.'
  );
});

test('profile fills gaps, deduplicates accounts and offers a choice between emails', async () => {
  writeFileSync(join(home, '.gitconfig'), '[user]\nname = Mira Shore\nemail = mira@example.org\n');
  await mem.setSetting('access', enabled);
  await mem.upsertNodes(
    ['browser', 'calendar', 'calendar'].map((source, i) => ({
      type: 'item',
      id: 'test' + i,
      source: source as 'browser' | 'calendar',
      kind: source === 'browser' ? 'browser-profile' : 'calendar',
      label: 'Example',
      facts: { account: ['mira@example.org', 'MIRA@example.org', 'studio@example.org'][i] }
    }))
  );
  const result = await formPreview(labels, values, true);
  assert.deepEqual(result.values, ['Mira', 'Shore', '', '', 'Bay Workshop']);
  assert.deepEqual(
    result.options?.[2].map((o) => o.value),
    ['mira@example.org', 'studio@example.org']
  );
  const restricted = await formPreview(
    labels,
    labels.map(() => ''),
    false
  );
  assert.ok(restricted.values.every((v) => !v));
  const custom = await formPreview(labels, ['', '', '@profile', '', ''], false);
  assert.equal(custom.options?.[2].length, 2);
  assert.equal(custom.values[1], '');
});

test(
  'one recent outgoing line is usable, multiple lines require a choice and disabled sources stay off',
  { skip: process.platform !== 'darwin' },
  async () => {
    mkdirSync(join(home, 'Library', 'Messages'), { recursive: true });
    const db = new DatabaseSync(join(home, 'Library', 'Messages', 'chat.db'));
    try {
      db.exec(
        'create table message(is_from_me integer, is_sent integer, service text, date integer, destination_caller_id text)'
      );
      const insert = db.prepare('insert into message values (?,?,?,?,?)');
      const now = (Date.now() - 978307200000) * 1000000;
      insert.run(0, 1, 'iMessage', now, '+12025550101');
      insert.run(1, 0, 'iMessage', now, '+12025550102');
      insert.run(1, 1, 'SMS', now, '+12025550103');
      insert.run(1, 1, 'iMessage', 0, '+12025550104');
      insert.run(1, 1, 'iMessage', now, '+12025550105');
      insert.run(1, 1, 'iMessage', now, '+12025550105');
      await mem.setSetting('access', enabled);
      const one = await formPreview(['Phone'], [''], true);
      assert.deepEqual(one.values, ['+12025550105']);
      insert.run(1, 1, 'iMessage', now, '+12025550106');
      const two = await formPreview(['Phone'], [''], true);
      assert.deepEqual(two.values, ['']);
      assert.equal(two.options?.[0].length, 2);
      await mem.setSetting('access', { sources: {}, deep: {} });
      const none = await formPreview(['Email', 'Phone'], ['', ''], true);
      assert.deepEqual(none.options, [[], []]);
    } finally {
      db.close();
    }
  }
);
