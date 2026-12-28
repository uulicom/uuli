import assert from 'node:assert/strict';
import { test } from 'node:test';
import { useThrowawayHome } from './home.ts';

useThrowawayHome('github-star', { closeMemory: true });
const { memory } = await import('@uuli/memory');
const { starActions, starStatus } = await import('../src/lib/server/github-star.ts');
const { githubEnv } = await import('../src/lib/server/live/github-profile.ts');
const { POST } = await import('../src/routes/api/github-star/+server.ts');
const mem = await memory();
const account = 'orchard-labs';

test('Only six completed replies unlock a single idle prompt. No chat data leaves the device.', async () => {
  await mem.setSetting('access', { privateMode: false });
  await mem.db.query(
    `insert into chats(id,title,context) values ('a','Garden',null),('b','Worker','handoff:a')`
  );
  await mem.db.query(`insert into chat_messages(id,chat_id,role,text,failed,trail) values
 ('1','a','you','Help',false,null),
 ('2','a','uuli','Failed',true,null),
 ('3','a','uuli','Stopped',false,'{"stopped":true}'),
 ('4','b','uuli','Worker',false,null)`);
  await mem.db.query(`insert into chat_messages(id,chat_id,role,text)
 select 'reply-'||i, 'a','uuli','A fictional answer' from generate_series(1,5) i`);
  assert.equal((await starStatus()).eligible, false);
  const act = starActions();
  assert.equal((await act({ action: 'idle' })).ok, false);
  await mem.db.query(
    `insert into chat_messages(id,chat_id,role,text) values ('sixth','a','uuli','A reply')`
  );
  assert.equal((await starStatus()).eligible, true);
  assert.equal((await act({ action: 'idle' })).ok, true);
  assert.equal((await act({ action: 'idle' })).ok, false);
  assert.equal((await starStatus()).eligible, true);
  assert.equal((await mem.egress({ limit: 10 })).length, 0);
});

test('The route accepts only fixed actions and rejects attempts to change the target', async () => {
  for (const body of [
    { action: 'star', login: account },
    { action: 'accounts', repo: 'other/other' },
    { action: 'unstar' }
  ]) {
    const request = new Request('http://localhost/api/github-star', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body)
    });
    await assert.rejects(POST({ request } as Parameters<typeof POST>[0]), { status: 400 });
  }
});

test('The chosen account is checked before the fixed PUT. Mismatches, failures and stale choices cannot celebrate.', async () => {
  let identity = 'other';
  let lists = 0;
  let fail = true;
  const writes: string[][] = [];
  const act = starActions({
    enabled: () => true,
    logins: async () => {
      lists++;
      return [
        { login: account, active: false },
        { login: 'other', active: true }
      ];
    },
    signedInUser: async () => ({ login: identity, id: '1' }),
    forgeOutput: async (tool, args) => {
      assert.ok(githubEnv().GH_CONFIG_DIR);
      writes.push([tool, ...args]);
      if (fail) throw Error('private-error');
      return '';
    }
  });
  async function choose() {
    const result = await act({ action: 'accounts' });
    assert.ok(result.id);
    assert.deepEqual(result.accounts, [account, 'other']);
    return { action: 'star' as const, id: result.id, login: account };
  }
  await mem.setSetting('access', { privateMode: true });
  assert.equal((await act({ action: 'accounts' })).ok, false);
  assert.equal(lists, 0);
  await mem.setSetting('access', { privateMode: false });
  const first = await choose();
  assert.equal((await act({ ...first, login: 'unknown' })).ok, false);
  assert.equal((await act(first)).ok, false);
  identity = account;
  assert.equal((await act(first)).ok, false);
  assert.equal(writes.length, 0);
  const second = await choose();
  assert.deepEqual(await act(second), { ok: false });
  assert.equal(writes.length, 1);
  assert.equal((await starStatus()).eligible, true);
  fail = false;
  const last = await choose();
  const results = await Promise.all([act(last), act(last)]);
  assert.equal(results.filter((r) => r.ok).length, 1);
  assert.equal(writes.length, 2);
  assert.deepEqual(writes[1], [
    'gh',
    'api',
    '--hostname',
    'github.com',
    '--method',
    'PUT',
    'user/starred/uulicom/uuli',
    '--silent'
  ]);
  assert.equal(githubEnv().GH_CONFIG_DIR, undefined);
  assert.equal((await starStatus()).eligible, false);
  const rows = await mem.egress({ limit: 20 });
  assert.ok(rows.length >= 7);
  assert.ok(rows.every((r) => r.purpose === 'github-star' && r.to === 'GitHub'));
  assert.ok(!JSON.stringify(rows).includes(account));
});

test('Dismissal persists across surfaces, including a previously opened picker', async () => {
  await mem.setSetting('github-star-hidden', false);
  const act = starActions();
  await act({ action: 'dismiss' });
  assert.equal((await starStatus()).eligible, false);
  assert.equal((await starActions()({ action: 'accounts' })).ok, false);
});
