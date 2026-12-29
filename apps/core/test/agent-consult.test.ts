import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { fakeCli, codexStream } from './fake-cli.ts';
import type { DriverHost } from '../src/lib/server/ai/chat-driver.ts';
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
const { getChat, listChats, withIdleChat, tryAgain } = await import('../src/lib/server/chats.ts');
const mem = await memory();
const access = {
  agent: { cli: 'codex' as const, profileDir },
  sources: {},
  folders: [],
  aiReadsText: true
};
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
  assert.match(
    fake.runs[0].input,
    /Never edit, run commands, download, publish or launch servers in this chat/
  );
  assert.doesNotMatch(fake.runs[0].input, /Do hands-on work directly/);
  assert.doesNotMatch(fake.runs[0].input, /never share this history/);
  assert.equal((await mem.egress({ limit: 1 }))[0].tools, false);
  const message = await last();
  assert.equal(message.trail?.guest?.name, 'Leo');
  assert.deepEqual((await listChats()).find((c) => c.id === 'star')?.guestIds, [
    'builtin-architect'
  ]);
  await assert.rejects(post(invite), { status: 409 });
  await post({ ...invite, action: 'message', recent: false, after: message.id, brief: 'Why?' });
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
  assert.doesNotMatch(
    fake.runs.at(-1)!.input,
    /never share this history|Start with approval requests/
  );
  await post({ action: 'revoke', to: invite.to });
  await suggest('again', 'architect');
  assert.equal(fake.runs.length, count + 2);
  await mem.setSetting('access', { ...access, privateMode: true });
  await assert.rejects(post({ ...invite, after: 'again' }), { status: 403 });
  assert.equal(fake.runs.length, count + 2);
});

test('mentions request only matching excerpts from the current chat and post each reply', async () => {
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
      recent: false,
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
      rows
        .slice(-2)
        .map((m) => m.trail?.guest?.id)
        .sort(),
      request.recipients.slice().sort()
    );
    assert.ok(rows.slice(-2).every((m) => m.trail?.guest?.excerpts === 1 && m.text === 'Red.'));
    await assert.rejects(post(request, 'ordinary'), { status: 409 });
  } finally {
    useCliRunner(fake.runner);
  }
});

test('inline addressing matches a whole name, slug or role, anywhere in a draft', async () => {
  const { atCursor, recipients, routing } = await import('../src/lib/chats/mentions.ts');
  const { starterAgents } = await import('../src/lib/server/workflows/builtins.ts');
  const agents = starterAgents([{ cli: 'codex', mode: 'plan' }], 'now');
  assert.deepEqual(atCursor('Please @Scout help', 10, 10), { start: 7, end: 13, query: 'sc' });
  assert.equal(atCursor('contact@example', 10, 10), undefined);
  assert.equal(atCursor('Hi @Leo', 4, 5), undefined);
  assert.deepEqual(
    recipients('Please @Reviewer @Leo @PM, check @Leonard.', agents).map((t) => t.agent.id),
    ['builtin-reviewer', 'builtin-architect', 'builtin-pm']
  );
  const route = (text: string) => routing(text, recipients(text, agents)).map((a) => a.name);
  assert.deepEqual(route(' @Byte what about @Leo?'), ['Byte']);
  assert.deepEqual(route('@Leo @Byte thoughts?'), ['Leo', 'Byte']);
  assert.deepEqual(route('Have @Leo plan and @Byte build.'), []);
  assert.equal(recipients('@Leo', [...agents, { ...agents[0], name: 'Leo' }]).length, 0);
});

test(
  'one bounded round by default, visible question and replies in completion order',
  { timeout: 12000 },
  async () => {
    await mem.db.exec(`insert into chats(id,title) values('park','Park');
  insert into chat_messages(id,chat_id,role,text,trail) values('summary','park','uuli','Summary','{"compaction":{"text":"Green map"}}');
  insert into chat_messages(id,chat_id,role,text) values ('large','park','you','Map legend '||repeat('x',8000)||'beyond-limit');
  insert into chat_messages(id,chat_id,role,text,failed) values ('bad','park','uuli','skip-failed',true)`);
    const wait = Promise.withResolvers<void>();
    const fast = Promise.withResolvers<void>();
    const runner = fakeCli(async (run) => {
      if (run.input.includes('Scout')) await wait.promise;
      const text = 'Green map';
      return run.driver ? { stream: codexStream({ text }) } : { text };
    });
    useCliRunner(runner.runner);
    try {
      const events: string[] = [];
      const running = consult(
        'park',
        {
          action: 'mention',
          after: 'bad',
          folder: '',
          revision,
          brief: 'What color?',

          recipients: ['builtin-reviewer', 'builtin-architect']
        },
        new AbortController().signal,
        (e) => {
          events.push(e.guest ?? 'you');
          if (e.guest === 'builtin-architect') fast.resolve();
        }
      );
      await fast.promise;
      assert.deepEqual(events, ['you', 'builtin-architect']);
      assert.deepEqual(
        (await getChat('park'))!.messages.slice(-2).map((m) => m.text),
        ['What color?', 'Green map']
      );
      wait.resolve();
      await running;
      assert.equal(runner.runs.length, 2);
      for (const r of runner.runs) {
        assert.match(r.input, /Green map/);
        assert.match(r.input, /Map legend/);
        assert.doesNotMatch(r.input, /beyond-limit|skip-failed|opal elsewhere/);
      }
    } finally {
      wait.resolve();
      useCliRunner(fake.runner);
    }
  }
);
test('repeated directives preserve prose and failed guests have complete trails', async () => {
  const guest = async (text: string) => {
    const first = (await getChat('park'))!.messages.at(-1)!;
    let n = 0;
    useCliRunner(
      fakeCli((run) => {
        if (!text) throw Error('offline');
        const value = ++n === 1 ? '@search-chat map' : text;
        return run.driver ? { stream: codexStream({ text: value }) } : { text: value };
      }).runner
    );
    await consult(
      'park',
      {
        action: 'mention',
        after: first.id,
        folder: '',
        revision,
        brief: 'Why?',
        recipients: ['builtin-architect']
      },
      new AbortController().signal
    );
    return (await getChat('park'))!.messages.at(-1)!;
  };
  try {
    assert.equal((await guest('@search-chat map\nKeep green.')).text, 'Keep green.');
    assert.match((await guest('@search-chat map')).text, /more context/);
    const failed = await guest('');
    assert.ok(failed.failed);
    assert.equal(failed.trail?.guest?.name, 'Leo');
    assert.deepEqual(failed.trail?.steps, []);
    assert.equal(failed.trail?.summary, '');
    assert.equal(typeof failed.trail?.ms, 'number');
    assert.equal(await tryAgain('park', failed.id), null);
    assert.equal((await getChat('park'))!.messages.at(-1)?.id, failed.id);
  } finally {
    useCliRunner(fake.runner);
  }
});

test('a first mention names a new chat and respects an existing title', async () => {
  for (const [id, title] of [
    ['seedling', 'New chat'],
    ['garden', 'Planting plans']
  ]) {
    await mem.db.query('insert into chats(id,title) values ($1,$2)', [id, title]);
    const brief = '@Leo Which seeds should we start?';
    await consult(
      id,
      {
        action: 'mention',
        after: null,
        folder: '',
        recipients: ['builtin-architect'],
        brief,
        revision
      },
      new AbortController().signal
    );
    assert.equal((await getChat(id))?.chat.title, title === 'New chat' ? brief : title);
  }
});

test('stream acknowledges the message and identifies the finished guest without returning chat content', async () => {
  const after = (await getChat('park'))!.messages.at(-1)!.id;
  const response = await POST({
    params: { id: 'park' },
    request: new Request('http://localhost/api/chats/park/participants', {
      method: 'POST',
      headers: { accept: 'application/x-ndjson' },
      body: JSON.stringify({
        action: 'mention',
        folder: '',
        after,
        revision,
        recipients: ['builtin-architect'],
        recent: false,
        brief: 'What next?'
      })
    })
  } as Parameters<typeof POST>[0]);
  const rows = (await response.text())
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  const [question, answer] = (await getChat('park'))!.messages.slice(-2);
  assert.deepEqual(rows, [
    { saved: question.id },
    { saved: answer.id, guest: 'builtin-architect' },
    { done: true }
  ]);
  assert.doesNotMatch(fake.runs.at(-1)!.input, /Green map|Map legend/);
});

test('a joined builder sees project evidence and can only propose work for review', async () => {
  const { createFolder } = await import('#lib/server/chat-folders.ts');
  const { handleLocalMcp } = await import('#lib/server/live/server.ts');
  const { permitAsks } = await import('#lib/server/ai/permits.ts');
  const { answerHandoff } = await import('#lib/server/workflows/proposals.ts');
  const folder = (await createFolder('Studio'))!.id;
  mkdirSync(join(home, 'studio'));
  writeFileSync(join(home, 'studio', 'index.ts'), 'const painting = "kingfisher";');
  const enabled = { ...access, liveReads: true, liveWrites: true };
  await mem.setSetting('access', enabled);
  await mem.setSetting('folder-defaults:' + folder, { project: '~/studio' });
  await mem.db.query(
    `insert into chats(id,folder_id,context,title) values ('gallery',$1,'agent:builtin-pm','Gallery'),('art',$1,'handoff:gallery','Review')`,
    [folder]
  );
  await mem.db.query(
    `insert into workflow_runs(id,parent_chat_id,folder_id,title,status,stages)
    values ('gallery-run','gallery',$1,'Artwork','waiting_gate','[{"id":"stage","name":"Review"}]')`,
    [folder]
  );
  await mem.db
    .exec(`insert into workflow_tasks(id,run_id,stage_id,agent_id,child_chat_id,title,brief,target,workspace,status,receipt)
    values ('art','gallery-run','stage','scout','art','Review','private worker brief','{}','{}','completed',
    '{"branch":"feature/art","findings":[{"severity":"blocking","summary":"Missing frame"}]}')`);
  const team = await (
    await GET({
      url: new URL('http://localhost/api/agents?library&folder=' + folder)
    } as Parameters<typeof GET>[0])
  ).json();
  let failure: unknown;
  let calls = 0;
  const runner = fakeCli(async (run) => {
    try {
      calls++;
      const rpc = async (name?: string, args: object = {}, scope = 'other') => {
        const result = await handleLocalMcp(
          new Request('http://127.0.0.1/mcp/local?scope=' + scope, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              accept: 'application/json, text/event-stream',
              authorization: 'Bearer ' + run.env?.UULI_LOCAL_TOKEN,
              'mcp-protocol-version': '2025-06-18'
            },
            body: JSON.stringify({
              jsonrpc: '2.0',
              id: 1,
              method: name ? 'tools/call' : 'tools/list',
              params: name ? { name, arguments: args } : {}
            })
          })
        );
        assert.equal(result.status, 200);
        return result.json();
      };
      const names = (await rpc()).result.tools.map((t: { name: string }) => t.name).sort();
      const reads = ['handoff_status', 'list_folder', 'read_file', 'repo_history', 'search_files'];
      assert.deepEqual(names, calls === 1 ? [...reads, 'spawn_worker'].sort() : reads);
      assert.equal((await rpc(undefined, {}, 'lookups')).result?.tools?.length ?? 0, 0);
      assert.match(run.input, /Missing frame/);
      assert.doesNotMatch(run.input, /private worker brief/);
      assert.match(JSON.stringify(await rpc('read_file', { path: 'index.ts' })), /kingfisher/);
      assert.match(JSON.stringify(await rpc('handoff_status')), /feature\/art/);
      const denied = await rpc('run_command', { command: 'echo unexpected' });
      assert.ok(denied.error || denied.result?.isError, JSON.stringify(denied));
      if (calls === 1) {
        const proposal = rpc('spawn_worker', {
          label: 'Frame',
          task: 'Add the frame.'
        });
        for (let i = 0; i < 150 && !permitAsks().length; i++)
          await new Promise((resolve) => setTimeout(resolve, 10));
        const card = permitAsks()[0];
        assert.ok(card?.chats);
        assert.equal(card.chats.tasks[0].agentId, 'builtin-builder');
        const { result } = await proposal;
        assert.equal(result._meta['uuli/outcome'], 'waiting');
        assert.match(result.content[0].text, /"status":"awaiting_approval"/);
        assert.equal(await answerHandoff(card.id, card.code, false), 'declined');
      } else {
        await mem.setSetting('access', access);
        assert.doesNotMatch(
          JSON.stringify(await rpc('read_file', { path: 'index.ts' })),
          /kingfisher/
        );
      }
    } catch (e) {
      failure = e;
    }
    return { text: 'Done reviewing.' };
  });
  useCliRunner(runner.runner);
  try {
    const base = { folder, revision: team.teamRevision, brief: 'Please fix the frame.' };
    await consult(
      'gallery',
      { ...base, action: 'mention', after: null, recipients: ['builtin-builder'] },
      new AbortController().signal
    );
    if (failure) throw failure;
    const answer = (await getChat('gallery'))!.messages.at(-1)!;
    assert.match(answer.text, /cancelled the handoff/);
    await consult(
      'gallery',
      { ...base, action: 'invite', to: 'builtin-reviewer', after: answer.id },
      new AbortController().signal
    );
    if (failure) throw failure;
    assert.equal(calls, 2);
    assert.deepEqual(
      (await listChats()).filter((c) => c.context === 'handoff:gallery').map((c) => c.id),
      ['art']
    );
  } finally {
    await mem.setSetting('access', access);
    useCliRunner(fake.runner);
  }
});

test('chat deletion removes only its recorded Codex rollout in the matching profile', async () => {
  const { createChat, deleteChat } = await import('#lib/server/chats.ts');
  const { developerThread, threadKey } = await import('#lib/server/ai/developer-thread.ts');
  const { idOf } = await import('#lib/server/chat-models.ts');
  const { PassThrough } = await import('node:stream');
  const id = '12345678-1234-4234-8234-123456789012';
  const profile = idOf(access.agent);
  const foreign = '12345678-1234-4234-8234-123456789013';
  await mem.setSetting('access', access);
  const { id: chat } = await createChat({});
  const open = () =>
    developerThread(
      chat,
      ['scope'],
      'answer',
      'answer',
      'ask',
      '',
      () => true,
      () => {},
      { mode: 'auto', codexProfile: profile }
    );
  const link = await open();
  assert.ok(await link.recordCodex!(id));
  assert.equal((await open()).resume, undefined);
  link.accept(id);
  await link.finish();
  assert.equal((await open()).resume, id);
  assert.ok((await open()).unarchive);
  let calls = 0;
  const deleted: string[] = [];
  let failure: unknown;
  const finished = Promise.withResolvers<void>();
  try {
    useCliRunner(async (run) => {
      calls++;
      try {
        assert.equal(run.input, '');
        assert.equal(run.agent.profileDir, profileDir);
        const stdin = new PassThrough(),
          stdout = new PassThrough();
        stdin.on('data', (data) => {
          const { id: seq, method, params } = JSON.parse(String(data));
          if (method === 'initialized') return;
          if (method === 'thread/delete') deleted.push(params.threadId);
          const result =
            method === 'thread/read'
              ? {
                  thread: {
                    id: params.threadId,
                    originator: params.threadId === foreign ? 'codex' : 'uuli_dev',
                    threadSource: 'uuli'
                  }
                }
              : {};
          stdout.write(JSON.stringify({ id: seq, result }) + '\n');
        });
        await run.driver!({
          start: (() => ({ stdin, stdout })) as unknown as DriverHost['start'],
          env: {},
          executable: 'codex',
          signal: new AbortController().signal,
          emit: () => {}
        });
      } catch (e) {
        failure = e;
      } finally {
        if (calls >= 2) finished.resolve();
      }
      throw Error('Codex unavailable');
    });
    for (const value of [
      { id },
      { id, profile, cli: 'claude' },
      { id: 'bad', profile, cli: 'codex' },
      { id: foreign, profile, cli: 'codex' }
    ]) {
      const other = await createChat({});
      await mem.setSetting(threadKey(other.id), value);
      await deleteChat(other.id);
    }
    await deleteChat(chat);
    await Promise.race([
      finished.promise,
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error('No cleanup request')), 2500).unref()
      )
    ]);
    if (failure) throw failure;
    assert.deepEqual(deleted, [id]);
    assert.equal(calls, 2);
    assert.ok(!(await mem.getSetting(threadKey(chat))));
    assert.ok(!(await getChat(chat)));
  } finally {
    useCliRunner(fake.runner);
  }
});
