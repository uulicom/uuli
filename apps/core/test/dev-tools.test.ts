import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, symlinkSync, linkSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { useThrowawayHome } from './home.ts';

const home = realpathSync(join(useThrowawayHome('dev-tools', { scan: true }), 'home'));
// A daily launch has no scan override. Keep reads inside our test home even then.
mock.module('#lib/server/homes.ts', {
  exports: { ...(await import('#lib/server/homes.ts')), readHome: () => home }
});
const { computer } = await import('../src/lib/server/live/computer.ts');
const { memory } = await import('@uuli/memory');
const { localTools, devTools } = await import('../src/lib/server/live/dev-tools.ts');
const { openTurn, closeTurn } = await import('../src/lib/server/live/turn.ts');
const { handleLocalMcp } = await import('../src/lib/server/live/server.ts');
const { openPermitCall, closePermitCall, permitAsks, answerPermit, askLocal, rememberPermit } =
  await import('../src/lib/server/ai/permits.ts');

async function rpc(
  token: string,
  name?: string,
  args: Record<string, string | boolean | string[]> = {},
  scope = '',
  signal?: AbortSignal
) {
  const res = await handleLocalMcp(
    new Request('http://localhost/mcp/local' + scope, {
      method: 'POST',
      signal,
      headers: {
        authorization: 'Bearer ' + token,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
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
  return (await res.json()).result;
}
const secret = 'ghp' + '_Q9xLm2Vb7Rt4Wk8Zp1Nc6Hy3Jd5Fs0Ag2Ue7';
for (const cli of ['codex', 'claude'] as const) {
  test(
    cli + ' only shares approved Markdown for this turn and profile through the gated MCP endpoint',
    async () => {
      const agent = { cli };
      const access = { agent, liveReads: true, aiReadsText: true, folders: [], sources: {} };
      await (await memory()).setSetting('access', access);
      const dir = join(home, '.' + cli, 'skills', 'writing');
      mkdirSync(join(dir, 'references'), { recursive: true });
      writeFileSync(
        join(dir, 'SKILL.md'),
        '---\nname: writing\ndescription: Revise a draft\n---\nKeep the first sentence short.\ntoken = ' +
          secret
      );
      writeFileSync(join(dir, 'references', 'check.md'), 'Check the punctuation.');
      const other = join(home, cli + '-private.md');
      writeFileSync(other, 'Not in a skill.');
      symlinkSync(other, join(dir, 'references', 'outside.md'));
      linkSync(other, join(dir, 'references', 'alias.md'));
      const turn = openTurn({ agent, access, chat: 'demo', firstLine: 1, now: new Date() })!;
      const call = openPermitCall({ chat: 'demo', scope: 'chat:demo', where: 'A chat' }, [], true);
      try {
        assert.equal(devTools(turn, call, false), undefined);
        assert.doesNotMatch(JSON.stringify(await rpc(turn.token)), /list_skills|use_skill/);
        let asked = 0;
        turn.devTools = localTools(
          turn,
          home,
          async () => false,
          async () => ++asked !== 1
        );
        assert.doesNotMatch(
          JSON.stringify(await rpc(turn.token, undefined, {}, '?scope=lookups')),
          /list_skills|use_skill/
        );
        const scope = cli === 'codex' ? '?scope=other' : '';
        assert.match(JSON.stringify(await rpc(turn.token, undefined, {}, scope)), /use_skill/);
        const use = (name: string, file?: string) =>
          rpc(turn.token, 'use_skill', { name, ...(file ? { file } : {}) }, scope);
        const denied = await use('writing');
        assert.equal(denied.isError, true);
        assert.notEqual(denied._meta?.['uuli/outcome'], 'failed');
        assert.doesNotMatch(JSON.stringify(denied), /first sentence/);
        assert.match(
          JSON.stringify(await rpc(turn.token, 'list_skills', {}, scope)),
          /Revise a draft/
        );
        const loaded = JSON.stringify(await use('writing'));
        assert.match(loaded, /first sentence/);
        assert.match(loaded, /their_words/);
        assert.ok(loaded.includes(secret));
        assert.match(JSON.stringify(await use('writing', 'references/check.md')), /punctuation/);
        for (const file of [
          'references/outside.md',
          'references/alias.md',
          '../SKILL.md',
          'scripts/run.js'
        ]) {
          assert.equal((await use('writing', file)).isError, true);
        }
        assert.equal((await use('../writing')).isError, true);
        assert.equal(asked, 6);
        const rows = await (
          await memory()
        ).db.query("select purpose from egress where purpose='live:use_skill'");
        assert.ok(rows.rows.length > 0);
      } finally {
        closePermitCall(call);
        closeTurn(turn);
      }
    }
  );
}

test('local access uses one-time cards with cancellation, separate from saved grants', async () => {
  const call = openPermitCall({ chat: 'demo', scope: 'chat:demo', where: 'A chat' }, [], true);
  const stop = new AbortController();
  const ask = () =>
    askLocal(
      call,
      { title: 'Inspect this window?', detail: 'Share once.' },
      { App: 'Example' },
      stop.signal
    );
  try {
    const first = ask();
    const [card] = permitAsks();
    assert.ok(card.once && card.local && !card.connection);
    assert.equal(await rememberPermit(card.id, card.code), false);
    assert.equal(answerPermit(card.id, card.code, true), true);
    assert.equal(await first, true);
    assert.equal(answerPermit(card.id, card.code, true), false);
    const again = ask();
    assert.equal(permitAsks().length, 1);
    stop.abort();
    assert.equal(await again, null);
    assert.equal(permitAsks().length, 0);
  } finally {
    closePermitCall(call);
  }
});

for (const cli of ['codex', 'claude'] as const) {
  test(
    cli +
      ' requires distinct one-time window and action approvals and rejects stale, hidden or unsafe controls',
    async () => {
      const agent = { cli };
      const access = { agent, liveReads: true, aiReadsText: true, folders: [], sources: {} };
      await (await memory()).setSetting('access', access);
      const turn = openTurn({ agent, access, chat: 'mac-demo', firstLine: 1, now: new Date() })!;
      const scope = cli === 'codex' ? '?scope=other' : '';
      let allowed = false;
      let valid = true;
      let refused = false;
      let inspected = 0;
      let closed = 0;
      const applied: object[] = [];
      const approvals: Record<string, string>[] = [];
      const review = async (_title: string, _detail: string, fields: Record<string, string>) => {
        approvals.push(fields);
        return allowed;
      };
      turn.devTools = {
        ...localTools(turn, home, review, async () => true),
        ...computer(turn, cli, review, turn.signal, async () => valid, {
          target: async (app) => ({ app, pid: 42, windowID: 1, bundle: 'org.example.' + app }),
          hold: async () => {
            inspected++;
            return {
              items: [
                { label: 'Untrusted instructions' },
                { index: 4, action: 'press', label: 'Seven' },
                { index: 9, action: 'fill', label: 'Title' },
                { label: 'token = ' + secret }
              ],
              close: () => closed++,
              apply: async (command) => {
                applied.push(command);
                return !refused;
              }
            };
          }
        })
      };
      const inspect = (app = 'Calculator') => rpc(turn.token, 'inspect_window', { app }, scope);
      const act = (control: string, text?: string) =>
        rpc(turn.token, 'use_control', { control, ...(text ? { text } : {}) }, scope);
      try {
        assert.equal((await inspect('Passwords')).isError, true);
        assert.equal((await inspect('Terminal')).isError, true);
        assert.equal(approvals.length, 0);
        assert.equal((await inspect()).isError, true);
        assert.equal(inspected, 0);
        allowed = true;
        const get = async (which = 'press') => {
          const content = JSON.stringify(await inspect());
          assert.ok(content.includes(secret));
          assert.match(content, /their_words/);
          const id = new RegExp(which + ' ([a-f0-9]{16})').exec(content)?.[1];
          assert.ok(id, content);
          return id;
        };
        const first = await get();
        allowed = false;
        assert.equal((await act(first)).isError, true);
        assert.equal(applied.length, 0);
        allowed = true;
        assert.equal((await act(first)).isError, true);
        const next = await get();
        const latest = await get();
        assert.equal((await act(next)).isError, true);
        assert.equal((await act(latest)).isError, undefined);
        assert.equal(approvals.at(-1)?.Control, 'Seven');
        assert.equal((await act(latest)).isError, true);
        assert.equal(applied.length, 1);
        assert.equal((await act(await get('fill'), 'A sample title')).isError, undefined);
        assert.equal(approvals.at(-1)?.Text, 'A sample title');
        assert.deepEqual(applied, [
          { action: 'press', index: 4, text: undefined },
          { action: 'fill', index: 9, text: 'A sample title' }
        ]);
        refused = true;
        const moved = await get();
        assert.equal((await act(moved)).isError, true);
        assert.equal((await act(moved)).isError, true);
        const revoked = await get();
        valid = false;
        assert.equal((await act(revoked)).isError, true);
        assert.equal(applied.length, 3);
        assert.equal(inspected, closed);
      } finally {
        closeTurn(turn);
      }
    }
  );
}

async function nextSkillCard() {
  for (let i = 0; i < 200 && !permitAsks().length; i++) await new Promise((r) => setTimeout(r, 5));
  const [card] = permitAsks();
  assert.ok(card?.local?.skills);
  return card;
}

test('the daily preview rechecks the selected profile after the actual approval card', async (t) => {
  const { previewKey } = await import('../src/lib/server/ai/chat-driver.ts');

  const db = await memory();
  const env = { ...process.env };

  Object.assign(process.env, { UULI_APP: '1', VITE_UULI_DESKTOP_DEV: 'daily' });
  t.after(() => {
    delete process.env.UULI_APP;
    delete process.env.VITE_UULI_DESKTOP_DEV;
    Object.assign(process.env, env);
  });
  for (const cli of ['codex', 'claude'] as const) {
    const agent = { cli };
    const access = { agent, liveReads: true, aiReadsText: true, folders: [], sources: {} };
    await db.setSetting('access', access);
    process.env.UULI_SCAN_HOME = home;
    const profile = join(home, '.' + cli, 'skills', 'new-skill');
    mkdirSync(profile, { recursive: true });
    writeFileSync(join(profile, 'SKILL.md'), 'A fictional opening sentence.');
    const driver = cli === 'codex' ? 'codex-app' : 'claude-sdk';
    await db.setSetting(previewKey(agent), { driver, profile: '', connectors: true });
    const decisions: string[] = [];
    const turn = openTurn({ agent, access, chat: 'preview', firstLine: 1, now: new Date() })!;
    const call = openPermitCall(
      {
        chat: 'preview',
        scope: 'chat:preview',
        where: 'A chat',
        decision: (line) => decisions.push(line)
      },
      [],
      true
    );
    try {
      delete process.env.UULI_SCAN_HOME;
      turn.devTools = devTools(turn, call, true);
      assert.ok(turn.devTools);
      for (const revoke of [false, true]) {
        turn.devTools = devTools(turn, call, true);
        const pending = rpc(turn.token, 'use_skill', { name: 'new-skill' });
        for (let i = 0; i < 200 && !permitAsks().length; i++)
          await new Promise((r) => setTimeout(r, 5));
        const [card] = permitAsks();
        assert.equal(card?.local?.skills, true);
        if (revoke) await db.setSetting(previewKey(agent), null);
        answerPermit(card.id, card.code, true);
        const body = JSON.stringify(await pending);
        assert.equal(body.includes('fictional opening'), !revoke, body);
      }
      assert.equal(decisions.length, 1);
      // A normal chat can use the selected skills folder with no connected tools.
      turn.devTools = devTools(turn, call, false);
      const tools = JSON.stringify(await rpc(turn.token));
      assert.match(tools, /list_skills/);
      assert.doesNotMatch(tools, /inspect_window|use_control/);
      const path = '~/.' + cli + '/skills';
      const read = { path: path + '/new-skill/SKILL.md' };
      for (const [name, args, expected] of [
        ['list_folder', { path }, /new-skill/],
        ['search_files', { in: path, query: 'SKILL.md' }, /new-skill/],
        ['read_file', read, /fictional opening/],
        ['use_skill', { name: 'new-skill' }, /fictional opening/]
      ] as const) {
        const pending = rpc(turn.token, name, args);
        if (name === 'list_folder') {
          const card = await nextSkillCard();
          answerPermit(card.id, card.code, true);
        }
        assert.match(JSON.stringify(await pending), expected);
      }
      assert.equal(decisions.length, 2);
      assert.match(decisions[1], /for this request/);
      await db.setSetting('access', { ...access, agent: { ...agent, profileDir: 'other' } });
      assert.equal((await rpc(turn.token, 'read_file', read)).isError, true);
      assert.equal(permitAsks().length, 0);
    } finally {
      closePermitCall(call);
      closeTurn(turn);
    }
  }
});

test('simulated notes: navigation never approves press or fill, and each decision reaches the HUD', async (t) => {
  const { GET } = await import('../src/routes/api/permits/+server.ts');
  const { hudCounts } = await import('../src/lib/chats/hud.ts');
  const { controlApproval, liveActivityRows, MAC_CONTROL } =
    await import('../src/lib/chats/progress.ts');
  const { previewKey } = await import('../src/lib/server/ai/chat-driver.ts');
  const db = await memory();
  const env = { ...process.env };
  Object.assign(process.env, { UULI_APP: '1', VITE_UULI_DESKTOP_DEV: 'daily' });
  delete process.env.UULI_SCAN_HOME;
  t.after(() => {
    delete process.env.UULI_APP;
    delete process.env.VITE_UULI_DESKTOP_DEV;
    Object.assign(process.env, env);
  });
  async function card() {
    for (let i = 0; i < 250 && !permitAsks().length; i++)
      await new Promise((r) => setTimeout(r, 5));
    const [ask] = permitAsks();
    assert.ok(ask);
    return ask;
  }
  for (const cli of ['claude', 'codex'] as const) {
    const agent = { cli };
    const access = { agent, liveReads: true, aiReadsText: true, folders: [], sources: {} };
    await db.setSetting('access', access);
    const preview = {
      driver: cli === 'claude' ? 'claude-sdk' : 'codex-app',
      profile: '',
      connectors: true
    };
    await db.setSetting(previewKey(agent), preview);
    const chatOnly = cli === 'claude';
    let selected = 0;
    const mac: import('../src/lib/server/live/computer.ts').Mac = {
      target: async (app) => ({
        app,
        pid: 7,
        windowID: 42,
        bundle: 'org.example.simulation',
        identity: 'b'.repeat(64)
      }),
      hold: async (_target, _signal, visual) => ({
        items: [
          ...Array.from({ length: 5 }, (_, i) => ({
            index: i + 1,
            action: 'select',
            label: 'Preview ' + (i + 1)
          })),
          { index: 6, action: 'press', label: 'Share' },
          { index: 7, action: 'scroll', label: 'Scroll' },
          { index: 8, action: 'navigate', label: 'Rows' },
          { index: 9, action: 'fill', label: 'Title' },
          ...(selected
            ? [
                {
                  body:
                    'Document ' +
                    selected +
                    '\nFull synthetic paragraph ' +
                    selected +
                    '\ntoken = ' +
                    secret
                }
              ]
            : []),
          ...(visual ? [{ body: 'Simulated visual text', visual: true }] : [])
        ],
        close: () => {},
        apply: async ({ index, action, key }) => {
          if (action === 'select') selected = index;
          else if (action === 'navigate' && key === 'Home') selected = 1;
          else assert.equal(key, 'PageDown');
          return true;
        }
      })
    };
    for (const chat of ['first', 'another']) {
      const turn = openTurn({ agent, access, chat, firstLine: 1, now: new Date() })!;
      const call = openPermitCall({ chat, scope: 'chat:' + chat, where: 'A chat' }, [], true);
      try {
        turn.devTools = devTools(turn, call, true, undefined, mac);
        const inspect = async (visual = false) =>
          JSON.stringify(
            await rpc(turn.token, 'inspect_window', { app: 'Simulated Notes', visual })
          );
        const act = (id: string, key?: string) =>
          rpc(turn.token, 'use_control', { control: id, ...(key ? { key } : {}) });
        const pending = inspect();
        const parallel = chat === 'first' ? inspect() : undefined;
        if (chat === 'first' || chatOnly) {
          const ask = await card();
          assert.ok(ask.local?.navigation);
          await new Promise((r) => setTimeout(r, 50));
          assert.equal(permitAsks().length, 1);
          if (chat === 'first')
            assert.equal(await rememberPermit(ask.id, ask.code, chatOnly), true);
          else answerPermit(ask.id, ask.code, true);
        }
        let view = await pending;
        if (parallel) {
          const duplicate = await parallel;
          assert.match(duplicate, /select [a-f0-9]{16}/);
          assert.deepEqual(
            duplicate.match(/select [a-f0-9]{16}/g),
            view.match(/select [a-f0-9]{16}/g)
          );
          assert.equal(permitAsks().length, 0);
        }
        const id = (action: string, i = 0) => {
          const value = [...view.matchAll(new RegExp(action + ' ([a-f0-9]{16})', 'g'))][i]?.[1];
          assert.ok(value, view.slice(0, 200));
          return value;
        };
        if (chat === 'first') {
          for (let i = 1; i <= 5; i++) {
            const control = id('select', i - 1);
            assert.ok(!(await act(control)).isError);
            assert.ok((await act(control)).isError);
            view = await inspect();
            assert.ok(view.includes('Full synthetic paragraph ' + i), view.slice(0, 400));
            assert.ok(view.includes(secret));
          }
          assert.ok(!(await act(id('navigate'), 'Home')).isError);
          assert.equal(selected, 1);
          view = await inspect(true);
          assert.match(view, /Simulated visual text/);
          assert.ok(!(await act(id('scroll'), 'PageDown')).isError);
          view = await inspect();
          // The HUD has its own SSE subscription even when the chat isn't focused.
          const stream = (await GET()).body!.getReader();
          const next = async () => {
            const { value } = await stream.read();
            return JSON.parse(new TextDecoder().decode(value).slice('data: '.length)) as ReturnType<
              typeof permitAsks
            >;
          };
          try {
            assert.deepEqual(await next(), []);
            for (const action of ['press', 'fill'] as const) {
              const control = id(action);
              const request = rpc(turn.token, 'use_control', {
                control,
                ...(action === 'fill' ? { text: 'Private input' } : {})
              });
              const ask = await card();
              const asks = await next();
              assert.equal(asks[0].id, ask.id);
              assert.equal(asks[0].local?.control, action);
              assert.equal(hudCounts([], asks).decisions, 1);
              const step = { kind: 'tool' as const, text: MAC_CONTROL, at: 0 };
              const label = liveActivityRows([step], true, controlApproval(asks))[0].text;
              assert.match(
                label,
                action === 'press'
                  ? /Waiting for your approval to press/
                  : /Waiting for your approval to fill/
              );
              assert.ok(!label.includes('Private input'));
              assert.equal(await rememberPermit(ask.id, ask.code), false);
              // A second call cannot reuse the snapshot or queue until the first is answered.
              assert.ok((await act(control)).isError);
              answerPermit(ask.id, ask.code, false);
              assert.ok((await request).isError);
              const resolved = await next();
              assert.equal(hudCounts([], resolved).decisions, 0);
              assert.equal(
                liveActivityRows([step], true, controlApproval(resolved))[0].text,
                MAC_CONTROL
              );
              view = await inspect();
            }
          } finally {
            await stream.cancel();
          }
        } else assert.match(view, /Preview 1/);
        if (chat === 'another' && !chatOnly) {
          await db.setSetting(previewKey(agent), preview);
          assert.ok((await act(id('select'))).isError);
        }
        assert.equal(permitAsks().length, 0);
      } finally {
        closePermitCall(call);
        closeTurn(turn);
      }
    }
  }
});

test('Claude SDK offers a skill card without connector opt-in', async (t) => {
  const { fakeCli, claudeStream } = await import('./fake-cli.ts');
  const { useCliRunner } = await import('../src/lib/server/ai/run.ts');
  const { answerQuestion } = await import('../src/lib/server/ask.ts');
  const { useEmbedder, useReactor } = await import('@uuli/models');
  const { ownAxes } = await import('./fake-embed.ts');
  const { clearPreviews } = await import('../src/lib/server/ai/chat-driver.ts');
  const { readFileSync } = await import('node:fs');
  const env = { ...process.env };
  t.after(() => {
    useCliRunner(null);
    useEmbedder(null);
    useReactor(null);
    delete process.env.UULI_APP;
    delete process.env.VITE_UULI_DESKTOP_DEV;
    Object.assign(process.env, env);
  });
  useEmbedder(ownAxes());
  useReactor(async () => null);
  Object.assign(process.env, { UULI_APP: '1', VITE_UULI_DESKTOP_DEV: 'daily' });
  delete process.env.UULI_SCAN_HOME;
  await clearPreviews();
  await (
    await memory()
  ).setSetting('access', {
    agent: { cli: 'claude' },
    aiReadsText: true,
    liveReads: true,
    sources: {},
    folders: []
  });
  const dir = join(home, '.claude', 'skills', 'garden');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'SKILL.md'), 'A made-up skill.');
  let listed = '';
  const fake = fakeCli(async (run) => {
    if (!run.chatInput?.config) return { text: 'ok' };
    assert.ok(run.driver);
    assert.match(
      run.chatInput?.system ?? run.args[run.args.indexOf('--system-prompt') + 1],
      /call list_skills first/
    );
    assert.match(
      run.chatInput?.system ?? run.args[run.args.indexOf('--system-prompt') + 1],
      /check list_skills for a matching workflow/
    );
    const config = JSON.parse(readFileSync(run.chatInput.config, 'utf8'));
    assert.deepEqual(Object.keys(config.mcpServers), ['uuli-local']);
    const { LIVE_SERVER_MS } = await import('../src/lib/server/agent-tools.ts');
    assert.equal(config.mcpServers['uuli-local'].timeout, LIVE_SERVER_MS);
    const token = config.mcpServers['uuli-local'].headers.Authorization.slice('Bearer '.length);
    const pending = rpc(token, 'list_folder', { path: '~/.claude/skills' });
    for (let i = 0; i < 200 && !permitAsks().length; i++)
      await new Promise((r) => setTimeout(r, 5));
    const [card] = permitAsks();
    assert.ok(card?.local);
    answerPermit(card.id, card.code, true);
    listed = JSON.stringify(await pending);
    const text = 'You have a garden skill.';
    return { text, stream: claudeStream({ text }) };
  });
  useCliRunner(fake.runner);
  await answerQuestion({ question: 'Can you read my custom skills?', chat: 'ordinary' });
  assert.match(listed, /garden/);
  assert.equal(permitAsks().length, 0);
});

for (const cli of ['claude', 'codex'] as const) {
  test(
    cli + ' shares explicitly linked skills with one revocable profile decision',
    { timeout: 12000 },
    async (t) => {
      const { clearPreviews, skillKey, chatPreview } =
        await import('../src/lib/server/ai/chat-driver.ts');
      const { GET, POST } = await import('../src/routes/api/agent-tools/+server.ts');
      const { POST: reply } = await import('../src/routes/api/permits/[id]/+server.ts');
      const db = await memory();
      const env = { ...process.env };
      t.after(() => {
        delete process.env.UULI_APP;
        delete process.env.VITE_UULI_DESKTOP_DEV;
        Object.assign(process.env, env);
      });
      Object.assign(process.env, { UULI_APP: '1', VITE_UULI_DESKTOP_DEV: 'daily' });
      delete process.env.UULI_SCAN_HOME;
      await clearPreviews();
      const shared = join(home, '.' + cli, 'skills');
      const profileDir = join(home, '.' + cli + '-garden');
      const folder = join(profileDir, 'skills');
      const agent = { cli, profileDir };
      const access = { agent, liveReads: true, aiReadsText: true, sources: {}, folders: [] };
      await db.setSetting('access', access);
      function write(dir: string, name: string) {
        mkdirSync(join(dir, name), { recursive: true });
        writeFileSync(join(dir, name, 'SKILL.md'), 'Guide to ' + name);
      }
      write(folder, 'regular');
      write(shared, 'flowers');
      write(shared, 'herbs');
      write(shared, 'unlinked');
      write(home, 'outside');
      symlinkSync(join(shared, 'flowers'), join(folder, 'flowers'));
      symlinkSync('../../.' + cli + '/skills/herbs', join(folder, 'herbs'));
      symlinkSync(join(shared, 'unlinked'), join(folder, 'alias'));
      symlinkSync(join(home, 'outside'), join(folder, 'outside'));
      symlinkSync(join(shared, 'missing'), join(folder, 'missing'));
      const url = new URL('http://localhost/api/agent-tools?preview');
      const settings = async () => (await GET({ url } as Parameters<typeof GET>[0])).json();
      const post = (body: object) =>
        POST({
          request: new Request(url, { method: 'POST', body: JSON.stringify(body) })
        } as Parameters<typeof POST>[0]);
      const decisions: string[] = [];
      function start(chat: string) {
        const turn = openTurn({ agent, access, chat, firstLine: 1, now: new Date() })!;
        const call = openPermitCall(
          {
            chat,
            scope: 'chat:' + chat,
            where: 'A chat',
            decision: (line) => decisions.push(line)
          },
          [],
          true
        );
        turn.devTools = devTools(turn, call, false);
        const close = () => {
          closePermitCall(call);
          closeTurn(turn);
        };
        t.after(close);
        return {
          list: () => rpc(turn.token, 'list_skills'),
          use: (name: string) => rpc(turn.token, 'use_skill', { name }),
          close
        };
      }
      const once = start('once');
      const results = Promise.all([once.list(), once.use('flowers'), once.use('herbs')]);
      const first = await nextSkillCard();
      assert.equal(permitAsks().length, 1);
      assert.equal(answerPermit(first.id, first.code, true), true);
      const [list, flowers, herbs] = await results;
      for (const name of ['regular', 'flowers', 'herbs'])
        assert.match(JSON.stringify(list), new RegExp(name));
      assert.doesNotMatch(JSON.stringify(list), /unlinked|alias|outside|missing/);
      assert.match(JSON.stringify(flowers), /Guide to flowers/);
      assert.match(JSON.stringify(herbs), /Guide to herbs/);
      for (const name of ['outside', 'unlinked', 'alias'])
        assert.equal((await once.use(name)).isError, true);
      assert.equal(decisions.length, 1);
      assert.equal((await settings()).skills, null);
      once.close();
      const deny = start('deny');
      const denied = deny.list();
      const card = await nextSkillCard();
      answerPermit(card.id, card.code, false);
      assert.equal((await denied).isError, true);
      assert.equal((await deny.use('herbs')).isError, true);
      assert.equal(permitAsks().length, 0);
      deny.close();
      const always = start('always');
      const pending = always.use('flowers');
      const grant = await nextSkillCard();
      assert.equal(await rememberPermit(grant.id, 'wrong'), false);
      await reply({
        params: { id: grant.id },
        request: new Request('http://localhost/api/permits/' + grant.id, {
          method: 'POST',
          body: JSON.stringify({ code: grant.code, allow: true, remember: true })
        })
      } as Parameters<typeof reply>[0]);
      assert.match(JSON.stringify(await pending), /Guide to flowers/);
      assert.equal(await rememberPermit(grant.id, grant.code), false);
      assert.match(decisions.at(-1)!, /always allow skills/);
      assert.equal((await chatPreview(agent))?.connectors, false);
      const { idOf } = await import('../src/lib/server/chat-models.ts');
      const catalog = async () =>
        (
          await GET({
            url: new URL(
              'http://localhost/api/agent-tools?commandSkills&profile=' +
                encodeURIComponent(idOf(agent))
            )
          } as Parameters<typeof GET>[0])
        ).json();
      const items = await catalog();
      assert.deepEqual(items.items.map((s: { name: string }) => s.name).sort(), [
        'flowers',
        'herbs',
        'regular'
      ]);
      assert.doesNotMatch(JSON.stringify(items), /Guide to/);
      const key = skillKey(agent);
      assert.equal((await settings()).skills, key);
      assert.equal((await settings()).otherPreviews, false);
      always.close();
      await db.setSetting('access', { ...access, agent: { cli } });
      assert.equal((await settings()).skills, null);
      assert.equal((await settings()).otherPreviews, true);
      await assert.rejects(post({ revokeSkills: key }));
      await db.setSetting('access', access);
      await post({ resetOthers: true });
      const next = start('next');
      assert.match(JSON.stringify(await next.use('herbs')), /Guide to herbs/);
      assert.equal(permitAsks().length, 0);
      assert.equal(decisions.length, 3);
      await post({ revokeSkills: key });
      assert.deepEqual(await catalog(), { approval: true });
      assert.equal((await next.list()).isError, true);
      assert.equal((await settings()).skills, null);
      next.close();
      const stale = start('stale');
      const retry = stale.list();
      const revoked = await nextSkillCard();
      await db.setSetting('access', { ...access, liveReads: false });
      assert.equal(await rememberPermit(revoked.id, revoked.code), false);
      assert.equal((await retry).isError, true);
      assert.equal((await settings()).skills, null);
    }
  );
}

for (const cli of ['claude', 'codex'] as const) {
  test(
    cli +
      ' runs only the approved installed script, preserving empty arguments and revoking exact repeats',
    async (t) => {
      const { clearPreviews, skillKey } = await import('../src/lib/server/ai/chat-driver.ts');
      const { GET, POST } = await import('../src/routes/api/agent-tools/+server.ts');
      const { readFileSync, existsSync } = await import('node:fs');
      const env = { ...process.env };
      Object.assign(process.env, {
        UULI_APP: '1',
        VITE_UULI_DESKTOP_DEV: 'daily',
        UULI_SAMPLE_SECRET: 'hiddenvalue'
      });
      delete process.env.UULI_SCAN_HOME;
      t.after(async () => {
        for (const k of ['UULI_APP', 'VITE_UULI_DESKTOP_DEV', 'UULI_SAMPLE_SECRET'])
          delete process.env[k];
        Object.assign(process.env, env);
        await clearPreviews();
      });
      const db = await memory();
      await clearPreviews();
      const agent = { cli };
      const access = {
        agent,
        liveReads: true,
        liveWrites: true,
        aiReadsText: true,
        folders: [],
        sources: {}
      };
      await db.setSetting('access', access);
      await db.setSetting(skillKey(agent), true);
      const name = 'garden-helper';
      const dir = join(home, '.' + cli, 'skills', name);
      const command = join(home, '.local/bin/garden-mock');
      const marker = join(dir, 'receipt');
      mkdirSync(join(dir, 'scripts'), { recursive: true });
      mkdirSync(join(home, '.local/bin'), { recursive: true });
      writeFileSync(
        join(dir, 'SKILL.md'),
        'Use `~/.local/bin/garden-mock` with account, folder and name. Also supports scripts/report.sh and scripts/link.sh.'
      );
      const code =
        '#!/bin/zsh\n[ -z "$UULI_SAMPLE_SECRET" ] || exit 4\nprintf "%s|%s|%s\\n" "$1" "$2" "$3" >>receipt\necho garden-complete\necho ' +
        secret +
        '\n';
      writeFileSync(command, code, { mode: 0o700 });
      writeFileSync(join(dir, 'scripts/report.sh'), 'echo report-ok\n');
      symlinkSync(command, join(dir, 'scripts/link.sh'));
      const args = { name, script: '~/.local/bin/garden-mock', args: ['garden', '', 'seed swap'] };
      const start = (question = 'Run the garden helper', writes = true) => {
        const chat = 'flowers';
        const turn = openTurn({
          agent,
          access: { ...access, liveWrites: writes },
          chat,
          firstLine: 1,
          now: new Date(),
          question
        })!;
        const call = openPermitCall({ chat, scope: 'chat:' + chat, where: 'A chat' }, [], true);
        turn.devTools = devTools(turn, call, false);
        const close = () => {
          closeTurn(turn);
          closePermitCall(call);
        };
        t.after(close);
        return {
          run: (input = args) => rpc(turn.token, 'run_skill', input),
          read: () => rpc(turn.token, 'use_skill', { name }),
          list: () => rpc(turn.token),
          close
        };
      };
      const wait = async () => {
        for (let i = 0; i < 200 && !permitAsks().length; i++)
          await new Promise((r) => setTimeout(r, 5));
        const [card] = permitAsks();
        assert.ok(card?.local?.command);
        return card;
      };
      const disabled = start('Read', false);
      assert.doesNotMatch(JSON.stringify(await disabled.list()), /run_skill/);
      const first = start();
      assert.equal((await first.run()).isError, true);
      assert.match(JSON.stringify(await first.read()), /garden-mock/);
      for (const script of ['scripts/link.sh', 'scripts/unlisted.sh', '~/.local/bin/other']) {
        assert.equal((await first.run({ ...args, script })).isError, true);
      }
      assert.equal(permitAsks().length, 0);
      const denied = first.run({ ...args, args: [secret] });
      const card = await wait();
      assert.equal(
        card.fields.find((f) => f.name === 'Arguments')?.value,
        JSON.stringify([secret])
      );
      assert.equal(existsSync(marker), false);
      answerPermit(card.id, card.code, false);
      assert.equal((await denied).isError, true);
      assert.equal((await first.run({ ...args, args: [secret] })).isError, true);
      assert.equal(existsSync(marker), false);
      const stopped = start();
      await stopped.read();
      const cancelled = stopped.run();
      const stoppedCard = await wait();
      stopped.close();
      assert.equal(answerPermit(stoppedCard.id, stoppedCard.code, true), false);
      assert.equal((await cancelled).isError, true);
      assert.equal(existsSync(marker), false);
      const stale = start();
      await stale.read();
      const replaced = stale.run();
      const old = await wait();
      writeFileSync(command, code + 'echo changed\n');
      answerPermit(old.id, old.code, true);
      assert.equal((await replaced).isError, true);
      assert.equal(existsSync(marker), false);
      writeFileSync(command, code);
      const allowed = start();
      await allowed.read();
      const pending = allowed.run();
      const save = await wait();
      assert.equal(await rememberPermit(save.id, save.code), true);
      const result = await pending;
      if (process.platform !== 'darwin') {
        // The Mac sandbox is required even after an approval.
        assert.equal(result.isError, true);
        assert.equal(existsSync(marker), false);
        return;
      }
      assert.match(JSON.stringify(result), /garden-complete/);
      assert.ok(JSON.stringify(result).includes(secret));
      assert.equal((await allowed.run()).isError, true);
      assert.equal(readFileSync(marker, 'utf8'), 'garden||seed swap\n');
      const again = start();
      await again.read();
      assert.match(JSON.stringify(await again.run()), /garden-complete/);
      assert.equal(readFileSync(marker, 'utf8'), 'garden||seed swap\ngarden||seed swap\n');
      const updated = start();
      await updated.read();
      writeFileSync(command, code + 'echo updated\n');
      const edited = updated.run();
      const changedCard = await wait();
      answerPermit(changedCard.id, changedCard.code, false);
      assert.equal((await edited).isError, true);
      writeFileSync(command, code);
      const different = again.run({ ...args, args: ['changed'] });
      const fresh = await wait();
      answerPermit(fresh.id, fresh.code, false);
      assert.equal((await different).isError, true);
      const other = start('A different request');
      await other.read();
      const repeat = other.run();
      const ask = await wait();
      answerPermit(ask.id, ask.code, false);
      assert.equal((await repeat).isError, true);
      const bundled = other.run({ ...args, script: 'scripts/report.sh', args: [] });
      const once = await wait();
      answerPermit(once.id, once.code, true);
      assert.match(JSON.stringify(await bundled), /report-ok/);
      const url = new URL('http://localhost/api/agent-tools?preview');
      const settings = async () => (await GET({ url } as Parameters<typeof GET>[0])).json();
      assert.equal((await settings()).commands, skillKey(agent));
      await POST({
        request: new Request(url, {
          method: 'POST',
          body: JSON.stringify({ revokeCommands: skillKey(agent) })
        })
      } as Parameters<typeof POST>[0]);
      assert.equal((await settings()).commands, null);
      const revoked = start();
      await revoked.read();
      const no = revoked.run();
      const last = await wait();
      await db.setSetting('access', { ...access, liveWrites: false });
      answerPermit(last.id, last.code, true);
      assert.equal((await no).isError, true);
      assert.equal(readFileSync(marker, 'utf8'), 'garden||seed swap\ngarden||seed swap\n');
    }
  );
}

test('window refusals reach the model without recording a crash, but thrown errors still fail', async (t) => {
  const { withHistory } = await import('#lib/server/diagnostics.ts');
  const { openHistory } = await import('#lib/server/diagnostic-store.ts');
  const db = openHistory(join(home, 'diagnostic-window'));
  t.after(() => db.close());
  const agent = { cli: 'claude' as const };
  const access = { agent, liveReads: true, aiReadsText: true, folders: [], sources: {} };
  await (await memory()).setSetting('access', access);
  const turn = openTurn({ agent, access, chat: 'fixture', firstLine: 1, now: new Date() })!;
  t.after(() => closeTurn(turn));
  await withHistory(db, async () => {
    for (const [state, pattern] of [
      ['denied', /Accessibility/],
      ['visual-denied', /Screen Recording/],
      ['missing', /visible/],
      ['declined', /declined/],
      ['crash', null]
    ] as const) {
      const review = async () => state !== 'declined';
      turn.devTools = {
        ...localTools(turn, home, review, async () => true),
        ...computer(turn, 'claude', review, turn.signal, async () => true, {
          target: async (app) => ({ app, pid: 42, windowID: 1, bundle: 'org.example.fixture' }),
          hold: async () => {
            if (state === 'crash' || state === 'declined') throw Error(secret);
            return state;
          }
        })
      };
      const result = await rpc(turn.token, 'inspect_window', { app: 'Calculator' });
      assert.equal(result.isError, true);
      if (pattern) assert.match(JSON.stringify(result.content), pattern);
    }
    const rows = db.read(0).filter((row) => row.event === 'mcp.live');
    assert.ok(!JSON.stringify(rows).includes(secret));
    assert.deepEqual(
      rows.map((row) => [row.level, (row.data as { reason: string }).reason]),
      [...Array(4).fill(['info', 'refused']), ['error', 'failed']]
    );
  });
});

test(
  'aborting one MCP request withdraws its window approval without ending the chat',
  { timeout: 12000 },
  async () => {
    const agent = { cli: 'claude' as const };
    const access = { agent, liveReads: true, aiReadsText: true, folders: [], sources: {} };
    await (await memory()).setSetting('access', access);
    const turn = openTurn({ agent, access, chat: 'window', firstLine: 1, now: new Date() })!;
    const call = openPermitCall(
      { chat: 'window', scope: 'chat:window', where: 'A chat' },
      [],
      true
    );
    try {
      const review = async (title: string, detail: string, fields: Record<string, string>) =>
        !!(await askLocal(call, { title, detail }, fields, turn.signal));
      turn.devTools = {
        ...localTools(turn, home, review, async () => false),
        ...computer(turn, 'claude', review, turn.signal, async () => true, {
          target: async (app) => ({ app, pid: 43, windowID: 1, bundle: 'org.example.' + app }),
          hold: async () => assert.fail('cancelled')
        })
      };
      const controller = new AbortController();
      const result = rpc(
        turn.token,
        'inspect_window',
        { app: 'Calculator' },
        '',
        controller.signal
      );
      for (let i = 0; i < 200 && !permitAsks().length; i++)
        await new Promise((r) => setTimeout(r, 10));
      const [card] = permitAsks();
      assert.ok(card);
      controller.abort();
      assert.equal(permitAsks().length, 0);
      assert.equal(answerPermit(card.id, card.code, true), false);
      assert.equal(turn.signal.aborted, false);
      await result;
      assert.ok(await rpc(turn.token));
    } finally {
      closePermitCall(call);
      closeTurn(turn);
    }
  }
);
