import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { fakeCli, codexStream } from './fake-cli.ts';
import { useThrowawayHome } from './home.ts';

useThrowawayHome('guest-consult', { scan: true, tmp: true });
const home = process.env.UULI_SCAN_HOME!;
const bin = join(home, 'bin');
const profileDir = join(home, '.codex');
mkdirSync(bin);
mkdirSync(profileDir);
writeFileSync(join(bin, 'codex'), '', { mode: 0o700 });
writeFileSync(join(profileDir, 'config.toml'), 'model = "example"');
process.env.PATH = bin + delimiter + process.env.PATH;
process.env.UULI_APP = '1';
process.env.VITE_UULI_DESKTOP_DEV = 'daily';
const { useCliRunner } = await import('../src/lib/server/ai/run.ts');
const { memory } = await import('@uuli/memory');
const { GET } = await import('../src/routes/api/agents/+server.ts');
const { POST } = await import('../src/routes/api/chats/[id]/participants/+server.ts');
const { consult, proposedQuestion } = await import('../src/lib/server/workflows/consult.ts');
const { getChat, listChats, withIdleChat } = await import('../src/lib/server/chats.ts');
const mem = await memory();
const access = { agent: { cli: 'codex', profileDir }, sources: {}, folders: [], aiReadsText: true };
await mem.setSetting('access', access);
await mem.db.exec(
  "insert into chats(id,context,title) values ('star','agent:builtin-pm','Star'),('ordinary',null,'Plain'); insert into chat_messages(id,chat_id,role,text) values ('start','star','uuli','never share this history')"
);
const fake = fakeCli((run) =>
  run.driver
    ? { stream: codexStream({ text: 'Start with approval requests.' }) }
    : { text: 'Start with approval requests.' }
);
useCliRunner(fake.runner);
after(() => useCliRunner(null));
const post = (body: unknown, id = 'star') =>
  POST({
    params: { id },
    request: new Request('http://localhost/api/chats/' + id + '/participants', {
      method: 'POST',
      body: JSON.stringify(body)
    })
  } as Parameters<typeof POST>[0]);
const revision = (
  await (
    await GET({ url: new URL('http://localhost/api/agents?library') } as Parameters<typeof GET>[0])
  ).json()
).teamRevision;
const invite = {
  action: 'invite',
  after: 'start',
  to: 'builtin-architect',
  brief: 'How do we group alerts?',
  folder: '',
  revision
};
const last = async () => (await getChat('star'))!.messages.at(-1)!;
const suggest = async (id: string, slug: string) => {
  const trail = { invitation: { slug, brief: 'Try a digest?' }, steps: [], ms: 0, summary: '' };
  await mem.db.query(
    "insert into chat_messages(id,chat_id,role,text,trail,created_at) select $1,'star','uuli','Ask for feedback',$2::jsonb,greatest(clock_timestamp(),max(created_at)+interval '1 microsecond') from chat_messages where chat_id='star'",
    [id, JSON.stringify(trail)]
  );
  await consult('star', { action: 'automatic', after: id }, new AbortController().signal);
};
test('only a final self-contained proposal is recognized, and a model cannot grant access', async () => {
  assert.equal(proposedQuestion('```text\n@ask architect Example'), undefined);
  assert.equal(proposedQuestion('Explain @ask architect Hi'), undefined);
  assert.equal(proposedQuestion('@ask architect Hi\nexample'), undefined);
  assert.deepEqual(proposedQuestion('Check this.\n@ask architect How?'), {
    answer: 'Check this.',
    invitation: { slug: 'architect', brief: 'How?' }
  });
  await assert.rejects(post({ action: 'automatic', after: 'start' }), { status: 400 });
  await assert.rejects(post({ ...invite, action: 'message' }), { status: 409 });
  await assert.rejects(post({ ...invite, revision: 'stale' }), { status: 409 });
  await assert.rejects(post({ ...invite, to: 'builtin-pm' }), { status: 409 });
  await assert.rejects(post(invite, 'ordinary'), { status: 404 });
  await withIdleChat('star', async () => {
    await assert.rejects(post(invite), { status: 409 });
  });
  assert.equal(fake.runs.length, 0);
});
test('one-off joins are attributed and scoped to the brief; followups stay with their recipient', async () => {
  await post(invite);
  assert.equal(fake.runs.length, 1);
  assert.match(fake.runs[0].input, /How do we group alerts/);
  assert.match(fake.runs[0].input, /Leo/);
  assert.doesNotMatch(fake.runs[0].input, /never share this history/);
  assert.equal((await mem.egress({ limit: 1 }))[0].tools, false);
  const message = await last();
  assert.equal(message.trail?.guest?.name, 'Leo');
  assert.deepEqual((await listChats()).find((c) => c.id === 'star')?.guestIds, [
    'builtin-architect'
  ]);
  await assert.rejects(post(invite), { status: 409 });
  await post({ ...invite, action: 'message', after: message.id, brief: 'Why?' });
  assert.doesNotMatch(fake.runs.at(-1)!.input, /Start with approval requests/);
  assert.doesNotMatch(fake.runs.at(-1)!.input, /never share this history/);
  await suggest('ask-once', 'architect');
  assert.equal(fake.runs.length, 2);
  await post({ action: 'decline', after: 'ask-once' });
  assert.equal((await last()).trail?.invitation, undefined);
});
test('remembered approval is scoped by pair, chat and current configuration and can be revoked', async () => {
  const count = fake.runs.length;
  await post({ ...invite, after: (await last()).id, always: true });
  await suggest('other', 'builder');
  assert.equal(fake.runs.length, count + 1);
  await suggest('allow', 'architect');
  assert.equal(fake.runs.length, count + 2);
  assert.equal((await last()).trail?.guest?.automatic, true);
  await post({ action: 'revoke', to: invite.to });
  await suggest('again', 'architect');
  assert.equal(fake.runs.length, count + 2);
  await mem.setSetting('access', { ...access, privateMode: true });
  await assert.rejects(post({ ...invite, after: 'again' }), { status: 403 });
  assert.equal(fake.runs.length, count + 2);
});

test('mentions request only matching excerpts from the current chat and post in order', async () => {
  await mem.setSetting('access', access);
  await mem.db.exec(
    "insert into chat_messages(id,chat_id,role,text) values ('opal','ordinary','you','The opal label is red.'),('other-opal','star','you','opal elsewhere')"
  );
  const search = fakeCli((run) => {
    const text = run.input.includes('The opal label') ? 'Red.' : '@search-chat opal';
    return run.driver ? { stream: codexStream({ text }) } : { text };
  });
  useCliRunner(search.runner);
  try {
    const request = {
      action: 'mention',
      after: 'opal',
      folder: '',
      revision,
      brief: '@Reviewer @Architect check the label.',
      recipients: ['builtin-reviewer', 'builtin-architect']
    };
    await assert.rejects(post({ ...request, recipients: [invite.to, invite.to] }, 'ordinary'), {
      status: 409
    });
    await post(request, 'ordinary');
    assert.equal(search.runs.length, 4);
    for (const r of search.runs) assert.doesNotMatch(r.input, /opal elsewhere|never share/);
    assert.equal(search.runs.filter((r) => r.input.includes('The opal label')).length, 2);
    const rows = (await getChat('ordinary'))!.messages;
    assert.equal(rows.length, 4);
    assert.deepEqual(
      rows.slice(-2).map((m) => m.trail?.guest?.id),
      request.recipients
    );
    assert.ok(rows.slice(-2).every((m) => m.trail?.guest?.excerpts === 1 && m.text === 'Red.'));
    await assert.rejects(post(request, 'ordinary'), { status: 409 });
  } finally {
    useCliRunner(fake.runner);
  }
});

test('inline addressing matches a whole name, slug or role, anywhere in a draft', async () => {
  const { atCursor, recipients } = await import('../src/lib/chats/mentions.ts');
  const { starterAgents } = await import('../src/lib/server/workflows/builtins.ts');
  const agents = starterAgents([{ cli: 'codex', mode: 'plan' }], 'now');
  assert.deepEqual(atCursor('Please @Scout help', 10, 10), { start: 7, end: 13, query: 'sc' });
  assert.equal(atCursor('contact@example', 10, 10), undefined);
  assert.equal(atCursor('Hi @Leo', 4, 5), undefined);
  assert.deepEqual(
    recipients('Please @Reviewer @Leo @PM, check @Leonard.', agents).map((t) => t.agent.id),
    ['builtin-reviewer', 'builtin-architect', 'builtin-pm']
  );
  assert.equal(recipients('@Leo', [...agents, { ...agents[0], name: 'Leo' }]).length, 0);
});
