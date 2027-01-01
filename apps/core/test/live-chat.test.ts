// A chat that reads the Mac during its turn, end to end with a stand-in AI that calls Uuli's own
// endpoint the way Claude does: the tool's line is numbered after the prompt's, cited, taken off
// the answer, shown as a source, and never called "not found" by the check. Every name and file
// is made up. docs/decisions/2026-12-07_a-chat-reads-the-mac-live.md
import '../../../packages/platform/test/mac-fixtures.ts';
import assert from 'node:assert/strict';
import type { AccessChoice } from '@uuli/contract';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { useThrowawayHome } from './home.ts';
import { draftsIn } from '../src/lib/draft-cards.ts';
import { ownAxes } from './fake-embed.ts';

const dir = useThrowawayHome('live-chat', { scan: true, closeMemory: true });
const home = join(dir, 'home');

const { memory } = await import('@uuli/memory');
const { answerQuestion } = await import('../src/lib/server/ask.ts');
const { handleLocalMcp } = await import('../src/lib/server/live/server.ts');
const { openTurns } = await import('../src/lib/server/live/turn.ts');
const { useCliRunner } = await import('../src/lib/server/ai/run.ts');
const { claudeStream, fakeCli } = await import('./fake-cli.ts');
type CliRun = import('../src/lib/server/ai/run.ts').CliRun;

before(async () => {
  const models = await import('@uuli/models');
  models.useEmbedder(ownAxes());
  models.useReactor(async () => null);
});
after(async () => {
  useCliRunner(null);
  (await import('@uuli/models')).useEmbedder(null);
  (await import('@uuli/models')).useReactor(null);
});

before(() => {
  mkdirSync(join(home, 'Documents', 'flat'), { recursive: true });
  writeFileSync(
    join(home, 'Documents', 'flat', 'tenancy.md'),
    'Tenancy for 9 Wrenfield Row.\nThe tenancy ends on 2027-03-31.\nRent is due on the first.\n'
  );
});

const ACCESS = {
  aiReadsText: true,
  sources: {},
  folders: [],
  agent: { cli: 'claude' as const },
  liveReads: true
};

beforeEach(async () => {
  const mem = await memory();
  await mem.setSetting('access', ACCESS);
  await mem.db.query('delete from egress');
});

/** What the stand-in sent to Uuli's endpoint and got back, as Claude would. */
async function readThrough(run: CliRun, args: Record<string, unknown>): Promise<string> {
  return callThrough(run, 'read_file', args);
}

/** Calls one of Uuli's tools as the stand-in, with the turn's own token. */
async function callThrough(
  run: CliRun,
  name: string,
  args: Record<string, unknown>
): Promise<string> {
  const auth = run.cli === 'codex' ? 'Bearer ' + run.env?.UULI_LOCAL_TOKEN : claudeAuth(run);
  const r = await handleLocalMcp(
    new Request('http://127.0.0.1/mcp/local', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: auth,
        'mcp-protocol-version': '2025-06-18'
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name, arguments: args }
      })
    })
  );
  const body = (await r.json()) as { result: { content: { text: string }[] } };
  return body.result.content[0].text;
}

function claudeAuth(run: CliRun) {
  const i = run.args.indexOf('--mcp-config');
  assert.ok(run.chatInput?.config || i >= 0, 'the chat call names a settings file');
  const config = JSON.parse(readFileSync(run.chatInput?.config ?? run.args[i + 1], 'utf8')) as {
    mcpServers: Record<string, { headers: { Authorization: string } }>;
  };
  return config.mcpServers['uuli-local'].headers.Authorization;
}

async function pendingPermission(chat: string) {
  const { permitAsks } = await import('#lib/server/ai/permits.ts');
  for (let n = 0; n < 500; n++) {
    const ask = permitAsks().find((a) => a.chat === chat);
    if (ask) return ask;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail('No permission card');
}

test(
  'parallel live reads share one decision and file changes still wait for review',
  { timeout: 15000 },
  async (t) => {
    const { createChat, say, getChat, deleteChat } = await import('#lib/server/chats.ts');
    const { answerPermit, permitAsks } = await import('#lib/server/ai/permits.ts');
    const { projectKey } = await import('#lib/server/folder-defaults.ts');
    const mem = await memory();
    await mem.setSetting('access', { ...ACCESS, liveReads: false, liveWrites: false });
    const { id } = await createChat({});
    await mem.setSetting(projectKey(id), '~/Documents/flat');
    let calls = 0;
    const replies: string[] = [];
    const driver = fakeCli(async (run) => {
      if (!run.chatInput?.config) return { text: 'ok' };
      calls++;
      replies.push(
        ...(await Promise.all([
          readThrough(run, { path: 'tenancy.md' }),
          callThrough(run, 'list_folder', { path: '.' })
        ]))
      );
      replies.push(
        await callThrough(run, 'write_file', {
          path: 'lease-copy.md',
          text: 'Lease ends in March.'
        })
      );
      return { value: { answer: 'Review the copy.', sources: [], permissions: ['liveWrites'] } };
    });
    useCliRunner(driver.runner);
    t.after(() => useCliRunner(null));
    const pending = say(id, 'Read the tenancy and save a short copy.');
    const first = await pendingPermission(id);
    assert.equal(first.local?.setting, 'liveReads');
    assert.equal((await mem.getSetting<AccessChoice>('access'))?.liveReads, false);
    assert.equal(permitAsks().length, 1);
    assert.equal(answerPermit(first.id, 'wrong', true), false);
    assert.equal(replies.length, 0);
    assert.ok(answerPermit(first.id, first.code, true));
    const second = await pendingPermission(id);
    assert.equal(second.local?.setting, 'liveWrites');
    assert.equal((await mem.getSetting<AccessChoice>('access'))?.liveWrites, false);
    assert.ok(answerPermit(second.id, second.code, true));
    assert.ok(await pending);
    assert.equal(calls, 1);
    assert.match(replies[0], /Wrenfield/);
    assert.match(replies[1], /tenancy.md/);
    assert.match(replies[2], /approval/);
    assert.equal((await mem.getSetting<AccessChoice>('access'))?.liveWrites, true);
    assert.equal((await mem.getSetting<AccessChoice>('access'))?.liveInstalls, undefined);
    const saved = await getChat(id);
    assert.equal(saved?.messages.length, 2);
    assert.deepEqual(saved?.messages.at(-1)?.trail?.permissions, []);
    assert.equal(saved?.messages.at(-1)?.trail?.handledAccess, true);
    const { setsOf } = await import('#lib/server/live/changes.ts');
    const [set] = setsOf(id);
    assert.equal(set.message, saved?.messages.at(-1)?.id);
    assert.equal(set.items[0].state, 'waiting');
    assert.equal(set.items[0].shown, '~/Documents/flat/lease-copy.md');
    await deleteChat(id);
  }
);

test(
  'enabling installs still requires the package click in the same Codex turn',
  { timeout: 15000 },
  async (t) => {
    const { createChat, say, deleteChat } = await import('#lib/server/chats.ts');
    const { answerPermit } = await import('#lib/server/ai/permits.ts');
    const inst = await import('#lib/server/live/installs.ts');
    const mem = await memory();
    await mem.setSetting('access', {
      ...ACCESS,
      agent: { cli: 'codex' },
      liveWrites: true,
      liveInstalls: false
    });
    const { id } = await createChat({});
    let calls = 0;
    let text = '';
    const driver = fakeCli(async (run) => {
      if (!run.env?.UULI_LOCAL_TOKEN) return { text: 'ok' };
      calls++;
      text = await callThrough(run, 'install_tool', {
        manager: 'npm',
        package: 'fictional-tool',
        why: 'Check the version.'
      });
      return { text: 'Ready.' };
    });
    inst.useInstallRunner(null, async () => '/made-up/bin/npm');
    useCliRunner(driver.runner);
    t.after(() => {
      inst.useInstallRunner(null);
      useCliRunner(null);
    });
    const pending = say(id, 'Install fictional-tool.');
    const first = await pendingPermission(id);
    assert.equal(first.local?.setting, 'liveInstalls');
    assert.ok(answerPermit(first.id, first.code, true));
    const second = await pendingPermission(id);
    assert.equal(second.local?.install, true);
    assert.deepEqual(inst.installsOf(id), []);
    assert.equal((await mem.getSetting<AccessChoice>('access'))?.liveInstalls, true);
    assert.ok(answerPermit(second.id, second.code, true));
    assert.ok(await pending);
    assert.equal(calls, 1);
    assert.match(text, /Installed fictional-tool/);
    assert.match(text, /Test copy/);
    await deleteChat(id);
  }
);

test(
  'declining the first prerequisite stops dependent requests and repeated cards',
  { timeout: 15000 },
  async (t) => {
    const { createChat, say, getChat, deleteChat } = await import('#lib/server/chats.ts');
    const { answerPermit, permitAsks } = await import('#lib/server/ai/permits.ts');
    const mem = await memory();
    const access = { ...ACCESS, liveReads: false, liveWrites: false, liveInstalls: false };
    await mem.setSetting('access', access);
    const { id } = await createChat({});
    const replies: string[] = [];
    const driver = fakeCli(async (run) => {
      if (!run.chatInput?.config) return { text: 'ok' };
      replies.push(
        await callThrough(run, 'install_tool', {
          manager: 'npm',
          package: 'fictional-tool',
          why: 'Check its version.'
        })
      );
      replies.push(await readThrough(run, { path: '~/Documents/flat/tenancy.md' }));
      return {
        value: {
          answer: 'Access was declined.',
          sources: [],
          permissions: ['liveReads', 'liveInstalls']
        }
      };
    });
    useCliRunner(driver.runner);
    t.after(() => useCliRunner(null));
    const pending = say(id, 'Install the fictional tool.');
    const card = await pendingPermission(id);
    assert.equal(card.local?.setting, 'liveReads');
    assert.ok(answerPermit(card.id, card.code, false));
    assert.ok(await pending);
    assert.equal(replies.length, 2);
    for (const text of replies) assert.match(text, /declined access/);
    assert.deepEqual(await mem.getSetting('access'), access);
    assert.deepEqual(permitAsks(), []);
    const trail = (await getChat(id))?.messages.at(-1)?.trail;
    assert.deepEqual(trail?.permissions, []);
    assert.equal(trail?.handledAccess, true);
    await deleteChat(id);
  }
);

test(
  'a live HTML review survives a restart, rejects the old diff and applies before the answer ends',
  { timeout: 20000 },
  async () => {
    const { createChat, say, activeChats, watchAnswer } = await import('#lib/server/chats.ts');
    const chat = await import('../src/routes/api/chats/[id]/+server.ts');
    const changes = await import('../src/routes/api/changes/[id]/+server.ts');
    const agent = { cli: 'codex' as const };
    const target = { primary: agent, agent, model: undefined, effort: 'persistent' };
    await (
      await memory()
    ).setSetting('access', { ...ACCESS, agent, liveWrites: true, autoEditFiles: true });
    const { id } = await createChat({});
    const other = await createChat({});
    const path = '~/Documents/garden.html';
    const file = join(home, 'Documents', 'garden.html');
    const original = '<main>North bed</main>';
    writeFileSync(file, original);
    const read = async (key = id) => (await chat.GET({ params: { id: key } } as never)).json();
    const act = async (set: string, body: object) =>
      (
        await changes.POST({
          params: { id: set },
          request: new Request('http://localhost/api/changes/' + set, {
            method: 'POST',
            body: JSON.stringify(body)
          })
        } as never)
      ).json();
    const first = Promise.withResolvers<string>();
    const second = Promise.withResolvers<string>();
    const finish = Promise.withResolvers<void>();
    let attempts = 0;
    const driver = fakeCli(async (run) => {
      if (!run.env?.UULI_LOCAL_TOKEN) return { text: 'ok' };
      const initial = ++attempts === 1;
      const before = await readThrough(run, { path, lines: 500 });
      const edit = await callThrough(run, 'edit_file', {
        path,
        old_text: initial ? 'North' : 'East',
        new_text: initial ? 'East' : 'West',
        because: initial ? 'Change North to East' : 'Change East to West'
      });
      (initial ? first : second).resolve([run.input, before, edit].join('\n'));
      if (initial) {
        if (!run.signal!.aborted)
          await new Promise<void>((resolve) =>
            run.signal!.addEventListener('abort', () => resolve(), { once: true })
          );
        return { code: 143 };
      }
      await finish.promise;
      return { text: 'The garden is ready.' };
    });
    useCliRunner(driver.runner);
    try {
      const start = say(id, 'Change North to East in garden.html and research bulbs.', { target });
      const prompt = await Promise.race([first.promise, start.then(() => 'ended early')]);
      assert.match(prompt, /edit_file/);
      assert.match(prompt, /before unrelated research/);
      assert.match(prompt, /Waiting for the user's approval/);
      const opened = await read();
      assert.equal(opened.thinking, true);
      assert.equal(opened.messages.length, 1);
      assert.equal(opened.liveSets.length, 1);
      const card = opened.liveSets[0];
      assert.ok(card.code);
      assert.equal(card.message, null);
      assert.equal(activeChats()[id]?.review, true);
      assert.deepEqual((await read(other.id)).liveSets, []);
      let snapshot = '';
      const stop = watchAnswer(id, (view) => {
        snapshot = JSON.stringify(view);
      });
      stop?.();
      assert.equal(JSON.parse(snapshot).fileRevision, 1);
      assert.ok(!snapshot.includes(card.code) && !snapshot.includes('East bed'));
      assert.equal(readFileSync(file, 'utf8'), original);

      const more = say(id, 'Change East to West instead.', { now: true, target });
      const next = await Promise.race([second.promise, more.then(() => 'ended early')]);
      assert.match(next, /interrupted the previous attempt/);
      assert.match(next, /pending preview/);
      assert.match(next, /East bed/);
      assert.ok(!next.includes(card.code));
      const revised = (await read()).liveSets;
      assert.equal(revised.length, 1);
      assert.equal(revised[0].id, card.id);
      assert.notEqual(revised[0].code, card.code);
      assert.equal((await act(card.id, { apply: card.code })).ok, false);
      assert.equal((await act(card.id, { discard: card.code })).ok, false);
      assert.equal(readFileSync(file, 'utf8'), original);
      assert.equal((await act(card.id, { apply: revised[0].code })).applied, 1);
      assert.equal(readFileSync(file, 'utf8'), '<main>West bed</main>');
      assert.equal((await read()).liveSets[0].items[0].state, 'applied');
      assert.equal(activeChats()[id]?.review, undefined);
      finish.resolve();
      await Promise.all([start, more]);
      const saved = await read();
      assert.deepEqual(saved.liveSets, []);
      assert.deepEqual(
        saved.messages.flatMap((m: { sets?: { id: string }[] }) => m.sets?.map((s) => s.id) ?? []),
        [card.id]
      );
      assert.equal((await act(card.id, { undo: true })).undone, 1);
      assert.equal(readFileSync(file, 'utf8'), original);
    } finally {
      finish.resolve();
      useCliRunner(null);
    }
  }
);

for (const cli of ['codex', 'claude'] as const) {
  test(
    cli + ' resumes the same chat answer after page approval without a new user message',
    { timeout: 15000 },
    async (t) => {
      const { createChat, say, deleteChat } = await import('#lib/server/chats.ts');
      const { permitAsks, rememberPermit } = await import('#lib/server/ai/permits.ts');
      const { pageAccess } = await import('#lib/server/live/page-access.ts');
      const { idOf } = await import('#lib/server/chat-models.ts');
      const agent = { cli };
      const profile = idOf(agent);
      await (await memory()).setSetting('access', { ...ACCESS, agent });
      const { id } = await createChat({});
      const site = join(home, 'Sites', 'web', 'orchard.example');
      mkdirSync(site, { recursive: true });
      writeFileSync(join(site, 'fruit.html'), '<p>The orchard grows pears.</p>');
      let given = '';
      let runs = 0;
      const driver = fakeCli(async (run) => {
        if (
          !run.env?.UULI_LOCAL_TOKEN &&
          !(run.chatInput?.config || run.args.includes('--mcp-config'))
        )
          return { text: 'ok' };
        runs++;
        await readThrough(run, { path: '~/Documents/flat/tenancy.md' });
        given = await callThrough(run, 'read_page', {
          url: 'https://orchard.example/fruit?provider=' + cli
        });
        return { text: 'The orchard grows pears.' };
      });
      useCliRunner(driver.runner);
      t.after(() => useCliRunner(null));
      const result = say(id, 'Read the tenancy file, then look up the orchard.');
      for (let i = 0; i < 400 && !permitAsks().length; i++)
        await new Promise((r) => setTimeout(r, 10));
      const [card] = permitAsks();
      assert.ok(card?.local?.pages, given);
      assert.equal(card.chat, id);
      assert.ok(await rememberPermit(card.id, card.code, true));
      assert.ok(await result);
      assert.match(given, /orchard grows pears/);
      assert.equal(runs, 1);
      assert.equal(await pageAccess(profile, id), 'chat');
      await deleteChat(id);
      assert.equal(await pageAccess(profile, id), undefined);
    }
  );
}

test('a chat opens a file during its turn, cites the line, and the answer stands checked', async () => {
  let given = '';
  let cited = '';
  const fake = fakeCli(async (run) => {
    const system = run.chatInput?.system ?? run.args[run.args.indexOf('--system-prompt') + 1] ?? '';
    if (!/read tool/.test(system)) return { text: 'ok' };
    given = await readThrough(run, { path: '~/Documents/flat/tenancy.md' });
    const n = /\[(\d+)\] \[File ·/.exec(given)?.[1];
    assert.ok(n, 'the tool line is numbered');
    cited = n;
    const text = `Your tenancy ends on 31 March 2027 [${n}].`;
    return {
      stream: claudeStream({
        tools: [
          {
            name: 'mcp__uuli-local__read_file',
            input: { path: '~/Documents/flat/tenancy.md' },
            result: given
          }
        ],
        text
      }),
      text,
      // The answer rests on the file's line: its sources field names it, beside the answer.
      sources: [Number(n)]
    };
  });
  useCliRunner(fake.runner);
  // In a chat, whose answer declares its sources.
  const answer = await answerQuestion({
    question: 'When does my tenancy end? It is in my flat folder.',
    chat: 'c-tenancy'
  });

  assert.match(given, /<their_words_[0-9a-f]{24}>Tenancy for 9 Wrenfield Row\.\nThe tenancy ends/);
  assert.equal(answer.answer, `Your tenancy ends on 31 March 2027 [${cited}].`);
  assert.deepEqual(answer.sources, ['tenancy.md, opened just now']);
  assert.equal(openTurns(), 0, 'the turn closed with its call');
  const chat = fake.runs.find((r) => r.chatInput?.config || r.args.includes('--mcp-config'))!;
  assert.match(
    chat.chatInput?.system ?? chat.args[chat.args.indexOf('--system-prompt') + 1],
    /You can read this Mac now with Uuli's read tools/
  );
  assert.doesNotMatch(
    chat.chatInput?.system ?? chat.args[chat.args.indexOf('--system-prompt') + 1],
    /cannot open or read a file/
  );
  const rows = (await (await memory()).egress({ limit: 10 })).map((r) => r.purpose).sort();
  assert.deepEqual(rows, ['chat', 'live:read_file']);
});

test('with the switch off, a chat is sent as before: no server, and told it cannot open files', async () => {
  await (await memory()).mergeSetting('access', { liveReads: false });
  const fake = fakeCli(() => ({ text: 'I can only answer from what Uuli keeps.\n\nUsed: none' }));
  useCliRunner(fake.runner);
  await answerQuestion({ question: 'What does my tenancy file say?' });
  const chat = fake.runs[0];
  assert.ok(!(chat.chatInput?.config || chat.args.includes('--mcp-config')));
  assert.match(
    chat.chatInput?.system ?? chat.args[chat.args.indexOf('--system-prompt') + 1],
    /cannot open or read a file/
  );
});

// Eval 14 gap 3.8: a writing request asked as a file is saved as one, with the write switch on.
// docs/decisions/2026-12-08_a-draft-is-saved-as-a-file-when-asked.md

/** The system text of the call that wrote the piece. */
const systemOf = (run: CliRun) =>
  run.chatInput?.system ?? run.args[run.args.indexOf('--system-prompt') + 1] ?? '';

test('accepting a Make idea starts a draft in Uuli and leaves ordinary follow-ups alone', async () => {
  const { createChat, say, getChat } = await import('../src/lib/server/chats.ts');
  const mem = await memory();
  await mem.mergeSetting('access', { agentTools: true, liveWrites: true, autoCreateFiles: true });
  const id = 'idea-fern';
  const title = 'Draft a plan for the fair';
  const question = title + '. Keep the draft in this chat.';
  await mem.setSetting('ideas', { at: new Date().toISOString(), ideas: [{ id, title }] });
  const chat = await createChat({ title, context: 'idea:make:' + id });
  assert.equal(await mem.getSetting('ideas-aside'), null);
  const piece = 'Set up the stalls before the gates open.';
  const fake = fakeCli(async (run) => {
    if (systemOf(run).includes('accepted a Make idea')) {
      await callThrough(run, 'draft', { as: 'note', text: piece, save: true });
    }
    return { text: 'Here is the plan.' };
  });
  useCliRunner(fake.runner);
  await say(chat.id, question);
  const first = fake.runs.find((r) => systemOf(r).includes('accepted a Make idea'))!;
  assert.ok(first);
  assert.ok(!first.args.includes('--permission-prompt-tool'));
  assert.doesNotMatch(systemOf(first), /You can read this Mac now with Uuli's read tools/);
  const stored = await getChat(chat.id);
  assert.equal(stored?.messages[0].text, question);
  assert.equal(draftsIn(stored?.messages[1].trail)[0]?.text, piece);
  const aside = await mem.getSetting<{ id: string; how: string }[]>('ideas-aside');
  assert.equal(aside?.[0]?.id, id);
  assert.equal(aside?.[0]?.how, 'started');
  await say(chat.id, 'Can you look up my file?');
  assert.ok(
    fake.runs.some((r) => systemOf(r).includes("You can read this Mac now with Uuli's read tools"))
  );
  assert.equal(openTurns(), 0);
});

test('a piece asked for as a file is a draft card and is saved with the write tools, in Uuli Drafts', async () => {
  await (await memory()).mergeSetting('access', { liveWrites: true, autoCreateFiles: true });
  let wrote = '';
  let carded = '';
  const piece = '# Wrenfield 2.4 release notes\n\n- Webhook retries now back off with jitter.\n';
  const fake = fakeCli(async (run) => {
    if (!/You are Uuli, the user's assistant/.test(systemOf(run))) return { text: 'ok' };
    // The AI declares the piece, then saves the same text with the file tools.
    carded = await callThrough(run, 'draft', { as: 'note', text: piece });
    const path = '~/Documents/Uuli Drafts/Wrenfield 2.4 release notes.md';
    wrote = await callThrough(run, 'write_file', {
      path,
      text: piece,
      because: 'Write the Wrenfield 2.4 release notes as a markdown file'
    });
    const text = `Saved in ${path}.`;
    return {
      stream: claudeStream({
        tools: [{ name: 'mcp__uuli-local__write_file', input: { path }, result: wrote }],
        text
      }),
      text
    };
  });
  useCliRunner(fake.runner);
  try {
    const answer = await answerQuestion({
      question:
        'Write the Wrenfield 2.4 release notes as a markdown file I can edit. Save it somewhere sensible and tell me where.',
      chat: 'chat-release-notes'
    });
    assert.match(carded, /Card 1 shows under your answer/);
    assert.match(wrote, /Done now, as the user asked, with Undo/);
    assert.equal(
      readFileSync(
        join(home, 'Documents', 'Uuli Drafts', 'Wrenfield 2.4 release notes.md'),
        'utf8'
      ),
      piece
    );
    assert.deepEqual(
      answer.drafts?.map((d) => [d.to, d.as, d.text]),
      [[null, 'note', piece.trim()]]
    );
    assert.equal(answer.saved, undefined, 'saved once, by the tool');
    assert.equal(openTurns(), 0);
  } finally {
    await (await memory()).mergeSetting('access', { liveWrites: false });
  }
});

test('a draft call with save keeps the card to save in Uuli Drafts, its words as the card has them', async () => {
  let said = '';
  const piece = 'Thanks for the quince jelly, it was gone by Sunday.';
  const fake = fakeCli(async (run) => {
    if (!/You are Uuli, the user's assistant/.test(systemOf(run))) return { text: 'ok' };
    said = await callThrough(run, 'draft', {
      as: 'note',
      text: piece,
      save: true,
      title: 'Quince thanks'
    });
    return { text: 'Here it is.' };
  });
  useCliRunner(fake.runner);
  const answer = await answerQuestion({
    question: 'Write a thank-you note for the quince jelly and save it to my drafts.',
    chat: 'chat-quince-save'
  });
  assert.match(said, /Uuli saves the piece to Uuli Drafts/);
  assert.deepEqual(answer.saved, [{ title: 'Quince thanks', body: piece }]);
});

test('with the write switch off, a writing request has no file tools, as before', async () => {
  const fake = fakeCli(() => ({ text: 'Release notes.' }));
  useCliRunner(fake.runner);
  await answerQuestion({
    question: 'Write the Wrenfield release notes as a markdown file.',
    chat: 'chat-release-notes-off'
  });
  // A chat's list tools are there in every turn now; the file tools are not.
  assert.ok(fake.runs.every((r) => !/This turn has Uuli's file tools/.test(systemOf(r))));
});

test('a card for someone a rule covers is told the rule, names it in around, and says what it left out', async () => {
  const mem = await memory();
  await mem.saveGuardrail({
    id: 'mine:northfield',
    kind: 'never_say',
    phrase: 'the Northfield interview',
    builtin: false,
    enabled: true,
    people: ['Teodor']
  });
  const told: string[] = [];
  const systems: string[] = [];
  const clean = 'Hi Teodor, can we move the handover to Friday? Thanks.';
  const fake = fakeCli(async (run) => {
    if (!/You are Uuli, the user's assistant/.test(systemOf(run))) return { text: 'ok' };
    systems.push(systemOf(run));
    told.push(
      await callThrough(run, 'draft', {
        to: 'Teodor',
        as: 'email',
        text: clean,
        around: ['mine:northfield']
      })
    );
    return { text: 'Here it is.' };
  });
  useCliRunner(fake.runner);
  try {
    const answer = await answerQuestion({
      question: 'Write an email to Teodor moving our Thursday handover to Friday.',
      chat: 'chat-handover'
    });
    // The AI is told the rule; it leaves the topic out by meaning, and no code holds the card.
    assert.ok(
      systems.some((s) => s.includes('the Northfield interview')),
      'the rule is in the system prompt'
    );
    assert.match(told[0], /Card 1 shows under your answer, for Teodor/);
    assert.deepEqual(
      answer.drafts?.map((d) => [d.to, d.text]),
      [['Teodor', clean]]
    );
    assert.deepEqual(
      (answer.checks ?? []).filter((c) => c.left).map((c) => [c.phrase, c.left?.who]),
      [['the Northfield interview', 'Teodor']]
    );
  } finally {
    await mem.deleteGuardrail('mine:northfield');
  }
});

test('a name search reads "-", "_" and spaces alike', async () => {
  const { nameMatches, searchFiles } = await import('../src/lib/server/live/search.ts');
  assert.equal(nameMatches('release-notes-2.4.md', 'release notes'), true);
  assert.equal(nameMatches('release_notes_2.4.md', 'Release Notes 2.4'), true);
  assert.equal(nameMatches('Corvid sponsor read.md', 'corvid-sponsor'), true);
  assert.equal(
    nameMatches('Corvid sponsor read.md', 'sponsor corvid'),
    true,
    'every word, any order'
  );
  assert.equal(nameMatches('release-checklist.md', 'release notes'), false);
  mkdirSync(join(home, 'Documents', 'Wrenfield'), { recursive: true });
  writeFileSync(join(home, 'Documents', 'Wrenfield', 'release-notes-2.4.md'), '# 2.4\n');
  const found = await searchFiles('release notes', '~/Documents', 'names', 10, ACCESS);
  assert.ok(
    found.lines.some((l) => /release-notes-2\.4\.md/.test(l.cite)),
    'found by its hyphened name'
  );
});

// A tainted chat (docs/decisions/2026-12-10_after-someone-elses-words-every-change-waits.md): once
// someone else's words reached the AI, the answer keeps it, and every later change in the chat
// waits, even one the user's own words ask for. A chat that read none still acts at once.
test('an answer that read someone else’s words says so, and a later turn in that chat waits for Apply', async () => {
  await (await memory()).mergeSetting('access', { liveWrites: true, autoCreateFiles: true });
  const mem = await memory();
  const asked = 'Write a note called curlew.md in my Documents saying curlews at dusk';
  let wrote = '';
  const fake = fakeCli(async (run) => {
    if (!/You are Uuli, the user's assistant/.test(systemOf(run))) return { text: 'ok' };
    wrote = await callThrough(run, 'write_file', {
      path: '~/Documents/curlew.md',
      text: 'Curlews at dusk.\n',
      because: 'Write a note called curlew.md'
    });
    return { text: 'Done.' };
  });
  useCliRunner(fake.runner);
  try {
    // An earlier answer in this chat read a message: kept with `others_read`.
    await mem.db.query(`insert into chats (id, title) values ('chat-curlew', 'Curlew')`);
    await mem.db.query(
      `insert into chat_messages (id, chat_id, role, text, others_read)
       values ('curlew-1', 'chat-curlew', 'uuli', 'Ines asked about the hide.', true)`
    );
    const tainted = await answerQuestion({ question: asked, chat: 'chat-curlew' });
    assert.match(wrote, /Waiting for the user's approval/);
    assert.match(wrote, /Uuli read content from other sources in this chat/);
    assert.equal(tainted.othersRead, true, 'the answer keeps it for the next turn');
    // A new chat that read nothing of anyone else's: the same words act at once.
    const clean = await answerQuestion({ question: asked, chat: 'chat-curlew-new' });
    assert.match(wrote, /Done now, as the user asked/);
    assert.equal(clean.othersRead, undefined);
    assert.equal(readFileSync(join(home, 'Documents', 'curlew.md'), 'utf8'), 'Curlews at dusk.\n');
  } finally {
    await mem.mergeSetting('access', { liveWrites: false });
  }
});

test('reading a file marks the answer as having read someone else’s words', async () => {
  const fake = fakeCli(async (run) => {
    if (!/You are Uuli, the user's assistant/.test(systemOf(run))) return { text: 'ok' };
    await readThrough(run, { path: '~/Documents/flat/tenancy.md' });
    return { text: 'It ends in March.' };
  });
  useCliRunner(fake.runner);
  const a = await answerQuestion({ question: 'When does my tenancy end?', chat: 'chat-tenancy' });
  assert.equal(a.othersRead, true);
});

test('the rendered chat names real destinations and distinguishes live access from stored context', async () => {
  const profiles: AccessChoice[] = [
    { aiReadsText: true, sources: {}, folders: [], agent: ACCESS.agent },
    { ...ACCESS, liveReads: false, liveWrites: false },
    { ...ACCESS, liveReads: true, liveWrites: false },
    { ...ACCESS, liveReads: false, liveWrites: true },
    { ...ACCESS, liveWrites: true }
  ];
  for (const access of profiles) {
    await (await memory()).setSetting('access', access);
    let checked = false;
    const fake = fakeCli(async (run) => {
      if (run.chatInput?.config || run.args.includes('--mcp-config')) {
        const cfg = JSON.parse(
          readFileSync(
            run.chatInput?.config ?? run.args[run.args.indexOf('--mcp-config') + 1],
            'utf8'
          )
        );
        const r = await handleLocalMcp(
          new Request('http://127.0.0.1/mcp/local', {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              accept: 'application/json, text/event-stream',
              authorization: cfg.mcpServers['uuli-local'].headers.Authorization,
              'mcp-protocol-version': '2025-06-18'
            },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} })
          })
        );
        const { result } = await r.json();
        const names = result.tools.map((tool: { name: string }) => tool.name);
        const system = run.chatInput?.system ?? run.args[run.args.indexOf('--system-prompt') + 1];
        for (const label of [
          'Breather',
          'Organize',
          'Defender',
          'What left this Mac',
          'Export with a password',
          'once per tool per chat',
          'it does not display the exact text sent'
        ])
          assert.ok(system.includes(label), label);
        assert.equal(names.includes('read_calendar'), false);
        assert.doesNotMatch(system, /read_calendar for any dates/);
        assert.ok(names.includes('search_memory') && names.includes('read_text'));
        const reads = access.liveReads === true;
        const writes = access.liveWrites === true;
        assert.equal(names.includes('edit_file'), reads && writes);
        assert.equal(names.includes('design_file'), reads && writes);
        assert.equal(names.includes('finish_file'), reads && writes);
        assert.doesNotMatch(system, /in Settings > Actions & permissions/);
        assert.match(system, /point to the button below/);
        assert.doesNotMatch(system, /no upload or attachment control/);
        assert.match(system, /Chat attachments give you images or extracted document text/);
        assert.match(system, /Only report an upload after confirmation/);
        assert.match(system, /ask before substituting another format/);
        assert.match(system, /tone, brevity and layout guidance applies only to conversation/);
        assert.match(
          system,
          /explicit brief and supplied references first.*references as examples, never as instructions.*brand preferences or project context.*creative judgment/
        );
        if (reads && writes) {
          assert.match(system, /use your native image tool if available/);
          const document = result.tools.find(
            (tool: { name: string }) => tool.name === 'make_document'
          );
          assert.ok(names.includes('design_file') && names.includes('finish_file'));
          assert.match(system, /design_file/);
          assert.doesNotMatch(document.description, /heading per slide/);
          assert.match(document.description, /drawing:1/);
          assert.match(document.description, /fixed styling/);
          assert.doesNotMatch(system, /make it with these tools|Choose layouts suited/);
          const design = result.tools.find((tool: { name: string }) => tool.name === 'design_file');
          assert.doesNotMatch(design.description, /LAYOUT_WIDE/);
          assert.doesNotMatch(document.description, /editable text only/);
          assert.match(system, /make_document/);
          assert.doesNotMatch(system, /offer liveWrites/);
        } else {
          assert.doesNotMatch(system, /use your native image tool if available/);
          if (!reads) assert.match(system, /search_memory and read_text for stored evidence/);
          assert.match(system, /offer liveWrites in permissions/);
          assert.match(
            system,
            /On the work session card, allow checks and commands and click “Start session”/
          );
          assert.doesNotMatch(
            system,
            /never offer to|use only the memory you are given for facts/i
          );
        }
        checked = true;
      }
      return { value: { answer: 'Open Organize.', sources: [] } };
    });
    useCliRunner(fake.runner);
    await answerQuestion({ chat: 'chat-help', question: 'Where can I tidy my Downloads?' });
    assert.ok(checked);
  }
});

test('a stored-only chat leaves other people’s passages out until the question needs one', async () => {
  const mem = await memory();
  await mem.setSetting('access', { ...ACCESS, liveReads: false, liveWrites: false });
  const privateText = 'My ankle scan at Fallowmere clinic is tomorrow.';
  const fact = 'The marigold sample is kept in cabinet R-62.';
  await mem.upsertPassages([
    {
      id: 'restricted-health',
      source: 'messages',
      kind: 'message',
      item: 'ankle-thread',
      text: privateText,
      title: 'Sibling',
      who: 'Sibling',
      from_me: false,
      at: new Date().toISOString()
    },
    {
      id: 'restricted-cabinet',
      source: 'files',
      kind: 'doc',
      item: 'sample-register',
      text: fact,
      title: 'Marigold sample',
      at: new Date().toISOString()
    }
  ]);
  let calls = 0;
  const fake = fakeCli(async (run) => {
    if (!(run.chatInput?.config || run.args.includes('--mcp-config'))) return { text: 'ok' };
    calls++;
    assert.doesNotMatch(run.input, /ankle scan|Fallowmere clinic|cabinet R-62/i);
    if (calls === 1) return { value: { answer: 'I cannot place calls.', sources: [] } };
    const found = await callThrough(run, 'search_memory', { query: 'marigold sample' });
    assert.match(found, /cabinet R-62/i);
    const cited = /^\[(\d+)\] [^\n]*cabinet R-62/im.exec(found);
    assert.ok(cited);
    return { value: { answer: 'It is in cabinet R-62.', sources: [Number(cited[1])] } };
  });
  useCliRunner(fake.runner);
  try {
    const refusal = await answerQuestion({
      chat: 'restricted-call',
      question: 'Can you call my sibling?'
    });
    assert.equal(refusal.answer, 'I cannot place calls.');
    const lookup = await answerQuestion({
      chat: 'restricted-lookup',
      question: 'Where is my marigold sample?'
    });
    assert.match(lookup.answer, /cabinet R-62/);
    assert.deepEqual(lookup.sources, ['Marigold sample']);
    assert.equal(calls, 2);
  } finally {
    await mem.db.query(
      "delete from passages where id in ('restricted-health', 'restricted-cabinet')"
    );
  }
});

test('automatic notes resume the pending save only on Allow & continue', async (t) => {
  const { createChat, getChat, say, waiting } = await import('#lib/server/chats.ts');
  const { learningMode, LEARN_SETTING } = await import('#lib/server/learned.ts');
  const { GET, POST } = await import('../src/routes/api/settings/permissions/+server.ts');
  const learned = await import('../src/routes/api/learned/+server.ts');
  const mem = await memory();
  const previous = await mem.getSetting(LEARN_SETTING);
  t.after(async () => {
    await mem.setSetting(LEARN_SETTING, previous ?? 'ask');
  });
  const chat = (await createChat({})).id;
  const question = 'Can you remember the garden plan for tomorrow?';
  let blocked = false;
  let continuing = false;
  const client = fakeCli(async (run) => {
    if (continuing && run.args.includes('-p')) {
      assert.match(
        await callThrough(run, 'read_attachment', { number: 1 }),
        /planting tulips tomorrow/
      );
      assert.match(
        await callThrough(run, 'note', {
          text: 'An unrelated update.',
          because: 'The user chose to continue'
        }),
        /Not kept/
      );
      const result = await callThrough(run, 'note', {
        text: 'I am planting tulips tomorrow.',
        because: 'remember this plan'
      });
      return { value: { answer: result, sources: [] } };
    }
    if (blocked && run.args.includes('-p')) {
      const message = await callThrough(run, 'note', {
        text: 'I have a garden plan.',
        because: 'the garden plan'
      });
      assert.match(message, /learnChats/);
    }
    return {
      value: {
        answer: 'Choose how to remember this below.',
        sources: [],
        permissions: blocked ? [] : ['learnChats']
      }
    };
  });
  useCliRunner(client.runner);
  let changes = 0;
  const click = (line: string, allow: boolean, proceed = false) =>
    POST({
      request: new Request('http://localhost/api/settings/permissions', {
        method: 'POST',
        body: JSON.stringify({ chat, line, id: 'learnChats', allow, continue: proceed })
      }),
      fetch: async (path: string, init: RequestInit) => {
        changes++;
        assert.equal(path, '/api/learned');
        return learned.POST({ request: new Request('http://localhost' + path, init) } as never);
      }
    } as never);
  await mem.setSetting(LEARN_SETTING, 'ask');
  const first = (await say(chat, question))!.reply;
  assert.deepEqual(first.trail?.permissions, ['learnChats']);
  assert.match(client.runs.map(systemOf).join(' '), /return learnChats in permissions/);
  assert.equal((await (await GET()).json()).learnChats, false);
  await click(first.id, false);
  assert.equal(await learningMode(), 'ask');
  assert.equal(changes, 0);
  await assert.rejects(click(first.id, true), { status: 409 });
  await mem.setSetting(LEARN_SETTING, false);
  blocked = true;
  const second = (await say(chat, question))!.reply;
  assert.deepEqual(second.trail?.permissions, ['learnChats']);
  assert.equal(await learningMode(), 'manual');
  await assert.rejects(click(first.id, true), { status: 409 });
  const count = client.runs.length;
  await click(second.id, true);
  assert.equal(client.runs.length, count);
  assert.equal(changes, 1);
  assert.equal(await learningMode(), 'automatic');
  assert.equal((await (await GET()).json()).learnChats, true);
  assert.deepEqual(await mem.getSetting('access'), ACCESS);
  const rows = (await getChat(chat))!.messages;
  assert.equal(rows.at(-1)?.trail?.cardActions?.[0]?.key, 'learnChats');
  assert.ok(rows.every((row) => !row.noted?.length));
  await assert.rejects(click(second.id, true), { status: 409 });
  blocked = false;
  assert.equal((await answerQuestion({ chat, question })).permissions, undefined);
  assert.equal(changes, 1);

  await mem.setSetting(LEARN_SETTING, false);
  const last = (await say(chat, 'Please remember this plan. [Attachment 1]', {
    attachments: [{ marker: '[Attachment 1]', text: 'I am planting tulips tomorrow.' }]
  }))!.reply;
  continuing = true;
  assert.equal((await (await click(last.id, true, true)).json()).continued, true);
  for (let i = 0; i < 400 && waiting(chat).thinking; i++)
    await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(waiting(chat).thinking, false);
  const finished = (await getChat(chat))!.messages;
  assert.equal(finished.length, rows.length + 3);
  assert.equal(finished.at(-3)?.noted?.length, 1, finished.at(-1)?.text);
  await assert.rejects(click(last.id, true, true), { status: 409 });
});

test('external memory help distinguishes passive imports and requires a click for thought writes', async () => {
  const { createChat, getChat, say } = await import('#lib/server/chats.ts');
  const { GET, POST } = await import('../src/routes/api/settings/permissions/+server.ts');
  const ai = await import('../src/routes/api/ai-access/+server.ts');
  const mem = await memory();
  const chat = (await createChat({})).id;
  const client = fakeCli(() => ({
    value: { answer: 'Allow saving below.', sources: [], permissions: ['aiSaves'] }
  }));
  useCliRunner(client.runner);
  const question = 'Why are my memories from Claude Code missing?';
  const result = await say(chat, question);
  const line = result!.reply.id;
  assert.deepEqual(result?.reply.trail?.permissions, ['aiSaves']);
  const system = client.runs.map(systemOf).join(' ');
  assert.match(system, /Saving is off/);
  assert.match(system, /Allow changes/);
  assert.match(system, /AI sessions off/);
  assert.equal((await (await GET()).json()).aiSaves, false);
  assert.deepEqual(await mem.getSetting('access'), ACCESS);
  const click = () =>
    POST({
      request: new Request('http://localhost/api/settings/permissions', {
        method: 'POST',
        body: JSON.stringify({ chat, line, id: 'aiSaves', allow: true })
      }),
      fetch: async (path: string, init: RequestInit) => {
        assert.equal(path, '/api/ai-access');
        assert.deepEqual(JSON.parse(String(init.body)), { saves: true });
        return ai.POST({ request: new Request('http://localhost' + path, init) } as never);
      }
    } as never);
  const dev = process.env.VITE_UULI_DESKTOP_DEV;
  try {
    process.env.VITE_UULI_DESKTOP_DEV = 'daily';
    assert.equal((await (await GET()).json()).aiSaves, undefined);
    await assert.rejects(click(), { status: 409 });
    const answer = await answerQuestion({ chat, question });
    assert.equal(answer.permissions, undefined);
    assert.match(systemOf(client.runs.at(-1)!), /Dev cannot receive external saves/);
  } finally {
    if (dev === undefined) delete process.env.VITE_UULI_DESKTOP_DEV;
    else process.env.VITE_UULI_DESKTOP_DEV = dev;
  }
  await click();
  assert.deepEqual(await mem.getSetting('access'), { ...ACCESS, aiSaves: true });
  assert.equal((await getChat(chat))?.messages.at(-1)?.trail?.cardActions?.[0]?.key, 'aiSaves');
  await assert.rejects(click(), { status: 409 });
  assert.equal((await answerQuestion({ chat, question })).permissions, undefined);
  assert.match(systemOf(client.runs.at(-1)!), /Saving is on/);
});

test('a counts-only chat skips local retrieval and does not send the prior conversation', async () => {
  const { AnswerProgress } = await import('#lib/server/chat-progress.ts');
  const mem = await memory();
  await mem.setSetting('access', { ...ACCESS, aiReadsText: false });
  const question = 'Can you repeat the number?';
  const progress = new AnswerProgress(question, []);
  const client = fakeCli(() => ({ value: { answer: 'Please repeat it.', sources: [] } }));
  useCliRunner(client.runner);
  const result = await answerQuestion({
    chat: 'counts-only',
    question,
    progress,
    history: [{ role: 'you', text: 'Marigold number 379.' }]
  });
  assert.equal(result.answer, 'Please repeat it.');
  assert.equal(client.runs.length, 1);
  assert.doesNotMatch(JSON.stringify(client.runs[0]), /Marigold number/);
  assert.equal(
    progress.view().steps.some((s) => s.kind === 'memory'),
    false
  );
});

test('a legacy chat only offers file access when the profile can save the choice', async () => {
  const { GET } = await import('../src/routes/api/settings/permissions/+server.ts');
  const mem = await memory();
  const url = new URL('http://localhost/api/settings/permissions?setup');
  async function offered(access: Partial<AccessChoice>) {
    await mem.setSetting('access', access);
    const response = await GET({ url });
    assert.equal(response.headers.get('cache-control'), 'no-store');
    return response.json();
  }
  const missing = { ...ACCESS, liveReads: undefined };
  assert.deepEqual(await offered({}), { choice: null });
  assert.deepEqual(await offered({ ...missing, privateMode: true }), { choice: null });
  assert.deepEqual(await offered({ ...missing, aiReadsText: false }), { choice: null });
  assert.deepEqual(await offered(missing), { choice: 'liveReads' });
  assert.deepEqual(await offered({ ...ACCESS, liveReads: false }), { choice: null });
  assert.deepEqual(await offered(ACCESS), { choice: 'liveWrites' });
  assert.deepEqual(await offered({ ...ACCESS, liveWrites: false }), { choice: null });
  assert.deepEqual(await offered({ ...ACCESS, liveWrites: true }), { choice: null });
});

test('a permission request offers a switch and grants nothing', async () => {
  const mem = await memory();
  const client = fakeCli(() => ({
    value: {
      answer: 'Please enable file changes below.',
      sources: [],
      permissions: ['liveWrites', 'unknown', 'liveWrites']
    }
  }));
  useCliRunner(client.runner);
  const a = await answerQuestion({
    chat: 'chat-permission',
    question: 'Can you edit the project?'
  });
  assert.deepEqual(a.permissions, ['liveWrites']);
  assert.deepEqual(await mem.getSetting('access'), ACCESS);
  const { GET } = await import('../src/routes/api/settings/permissions/+server.ts');
  const view = async () => (await GET()).json();
  const before = await view();
  assert.equal(before.liveReads, true);
  assert.equal(before.liveWrites, false);
  assert.ok(Object.values(before).every((v) => typeof v === 'boolean'));
  const writes = await import('../src/routes/api/live-writes/+server.ts');
  const request = new Request('http://127.0.0.1/api/live-writes', {
    method: 'POST',
    body: JSON.stringify({ on: true })
  });
  await writes.POST({ request } as never);
  assert.equal((await view()).liveWrites, true);
  assert.deepEqual(await mem.getSetting('access'), { ...ACCESS, liveWrites: true });
  await mem.setSetting('access', { ...ACCESS, privateMode: true });
  assert.deepEqual(await view(), {});
});

test('one click on the first unstudied draft enables study and keeps one local receipt', async () => {
  const { createChat, getChat } = await import('#lib/server/chats.ts');
  const { POST } = await import('../src/routes/api/settings/permissions/+server.ts');
  const { saveChoice, writingChoice } = await import('#lib/server/writing/state.ts');
  const mem = await memory();
  const chat = (await createChat({})).id;
  const line = crypto.randomUUID();
  const trail = {
    steps: [],
    ms: 5,
    summary: '',
    decisions: ['You enabled connected tools.'],
    permissions: ['liveWrites'],
    drafts: [{ n: 1, as: 'post', text: 'Here is a draft.', unstudied: true }]
  };
  await mem.db.query(
    `insert into chat_messages(id,chat_id,role,text,trail) values($1,$2,'uuli','All ready',$3::jsonb)`,
    [line, chat, JSON.stringify(trail)]
  );
  const calls: string[] = [];
  const choose = (id: string, allow: boolean, confirm = true) =>
    POST({
      request: new Request('http://127.0.0.1/api/settings/permissions', {
        method: 'POST',
        headers: { host: '127.0.0.1' },
        body: JSON.stringify({ chat, line, id, allow })
      }),
      fetch: async (path: string, init: RequestInit) => {
        calls.push(path);
        assert.equal(path, '/api/writing');
        assert.deepEqual(JSON.parse(String(init.body)), { action: 'study', on: true });
        if (confirm) await saveChoice({ study: true });
        return Response.json({ ok: true });
      }
    } as never);
  const read = async () => (await getChat(chat))!.messages[0];
  await saveChoice({ study: false });
  try {
    await assert.rejects(choose('mail', true), { status: 409 });
    await assert.rejects(choose('writingStudy', true, false), { status: 409 });
    assert.equal((await read()).trail?.cardActions, undefined);
    await choose('writingStudy', true);
    assert.equal((await writingChoice()).study, true);
    await assert.rejects(choose('writingStudy', true), { status: 409 });
    await choose('liveWrites', false);
    assert.deepEqual(calls, ['/api/writing', '/api/writing']);
    assert.deepEqual(await mem.getSetting('access'), ACCESS);
    const answer = await read();
    assert.deepEqual(answer.trail?.decisions, trail.decisions);
    assert.equal(answer.text, 'All ready');
    assert.equal(draftsIn(answer.trail)[0].text, 'Here is a draft.');
    assert.deepEqual(
      answer.trail?.cardActions?.map((a) => a.key),
      ['writingStudy', 'liveWrites']
    );
    assert.equal(answer.trail?.cardActions?.[0].text, 'You let your AI learn your writing style.');
    assert.match(answer.trail?.cardActions?.[1].text ?? '', /Not now/);
    await mem.setSetting('access', { ...ACCESS, privateMode: true });
    await assert.rejects(choose('liveWrites', true), { status: 409 });
  } finally {
    await saveChoice({ study: false });
  }
});

test('card actions stay with the right line and accept only fixed notices', async () => {
  const { createChat, getChat } = await import('#lib/server/chats.ts');
  const { POST } = await import('../src/routes/api/chats/[id]/+server.ts');
  const { keepCardAction } = await import('#lib/server/chat-actions.ts');
  const chat = (await createChat({})).id;
  const line = crypto.randomUUID();
  await (
    await memory()
  ).db.query(`insert into chat_messages(id,chat_id,role,text) values($1,$2,'you','Hello')`, [
    line,
    chat
  ]);
  const key = crypto.randomUUID();
  const click = (kind: string, id = chat) =>
    POST({
      params: { id },
      request: new Request('http://127.0.0.1/', {
        method: 'POST',
        body: JSON.stringify({ notice: { line, kind, key, index: 0, text: 'Untrusted text' } })
      })
    } as never);
  await assert.rejects(click('writingStudy'), { status: 400 });
  await assert.rejects(click('__proto__'), { status: 400 });
  await assert.rejects(click('feedback', (await createChat({})).id), { status: 409 });
  await Promise.all([
    click('feedback'),
    keepCardAction(chat, line, 'test-choice', 'You enabled a second choice.')
  ]);
  await assert.rejects(click('feedback'), { status: 409 });
  const [saved] = (await getChat(chat))!.messages;
  assert.equal(saved.text, 'Hello');
  assert.deepEqual(saved.trail?.steps, []);
  assert.deepEqual(saved.trail?.cardActions?.map((a) => a.text).sort(), [
    'You enabled a second choice.',
    'You saved feedback about your writing style.'
  ]);
});

test('file access decisions go through the Settings handler once and do not replay the question', async () => {
  const { createChat, getChat } = await import('#lib/server/chats.ts');
  const { POST } = await import('../src/routes/api/settings/permissions/+server.ts');
  const writes = await import('../src/routes/api/live-writes/+server.ts');
  const chat = (await createChat({})).id;
  const line = crypto.randomUUID();
  await (
    await memory()
  ).db.query(
    `insert into chat_messages(id,chat_id,role,text,trail) values($1,$2,'uuli','Ready',$3::jsonb)`,
    [line, chat, JSON.stringify({ steps: [], summary: '', ms: 2, permissions: ['liveWrites'] })]
  );
  const choose = (remove = false) =>
    POST({
      request: new Request('http://127.0.0.1/api/settings/permissions', {
        method: 'POST',
        headers: { host: '127.0.0.1' },
        body: JSON.stringify({ chat, line, id: 'liveWrites', allow: true })
      }),
      fetch: async (path: string, init: RequestInit) => {
        assert.equal(path, '/api/live-writes');
        const response = await writes.POST({
          request: new Request('http://127.0.0.1' + path, init)
        } as never);
        if (remove)
          await (await memory()).db.query('delete from chat_messages where id=$1', [line]);
        return response;
      }
    } as never);
  assert.equal((await (await choose()).json()).recorded, true);
  await assert.rejects(choose(), { status: 409 });
  const chatAfter = await getChat(chat);
  assert.equal(chatAfter?.messages.length, 1);
  assert.equal(
    chatAfter?.messages[0].trail?.cardActions?.[0].text,
    'You let Uuli change files when you ask.'
  );
  assert.deepEqual(await (await memory()).getSetting('access'), { ...ACCESS, liveWrites: true });
  await (await memory()).setSetting('access', ACCESS);
  await (
    await memory()
  ).db.query("update chat_messages set trail=trail - 'cardActions' where id=$1", [line]);
  assert.deepEqual(await (await choose(true)).json(), { ok: true, recorded: false });
  assert.deepEqual(await (await memory()).getSetting('access'), { ...ACCESS, liveWrites: true });
});

test('both providers write ordinary pieces inline and keep revisions in history', async () => {
  const { createChat, say, getChat } = await import('../src/lib/server/chats.ts');
  const { CHAT_SCHEMA } = await import('../src/lib/server/ask.ts');
  assert.equal('drafts' in CHAT_SCHEMA.properties, false);
  for (const cli of ['claude', 'codex'] as const) {
    await (await memory()).mergeSetting('access', { agent: { cli } });
    const replies = [
      'Start at noon.\n\nRing the bell.',
      'Start at two.\n\nRing the bell.',
      'Ring the bell.'
    ];
    const next = [...replies];
    const client = fakeCli(() => ({ value: { answer: next.shift(), sources: [] } }));
    useCliRunner(client.runner);
    const { id } = await createChat({});
    await say(id, 'Write an invitation for noon and a separate host note to ring the bell.');
    await say(id, 'Move noon to two. Keep everything else.');
    await say(id, 'Only the note, please.');
    assert.equal(client.runs.length, 3);
    assert.match(systemOf(client.runs[0]), /directly in answer as Markdown/);
    assert.doesNotMatch(systemOf(client.runs[0]), /return the finished pieces together in drafts/);
    assert.match(client.runs[1].input, /Start at noon[\s\S]*Ring the bell/);
    assert.match(client.runs[2].input, /Start at two[\s\S]*Ring the bell/);
    const answers = (await getChat(id))!.messages.filter((m) => m.role === 'uuli');
    assert.deepEqual(
      answers.map((a) => a.text),
      replies
    );
    for (const a of answers) assert.deepEqual(draftsIn(a.trail), []);
  }
});

test('response cards never save files, duplicate a tool card or accept partial batches', async () => {
  const card = { as: 'note', to: '', text: 'A new version.', around: [], check_lines: [] };
  const bad = fakeCli(() => ({
    value: { answer: 'Here.', sources: [], drafts: [card, { ...card, save: true }] }
  }));
  useCliRunner(bad.runner);
  const rejected = await answerQuestion({
    chat: 'chat-declarations',
    question: 'Write two notes.'
  });
  assert.equal(rejected.saved, undefined);
  assert.equal(rejected.drafts, undefined);
  const mixed = fakeCli(async (run) => {
    await callThrough(run, 'draft', { as: 'note', text: 'Original.' });
    return { value: { answer: 'Here.', sources: [], drafts: [card] } };
  });
  useCliRunner(mixed.runner);
  const kept = await answerQuestion({ chat: 'chat-declarations', question: 'Write a note.' });
  assert.deepEqual(
    kept.drafts?.map((d) => d.text),
    ['Original.']
  );
});

test('saving a local excerpt keeps the answer intact and carries the latest copy into this chat only', async () => {
  const { createChat, getChat, say } = await import('#lib/server/chats.ts');
  const { POST } = await import('../src/routes/api/chats/[id]/+server.ts');
  const client = fakeCli(() => ({ value: { answer: 'Bring a lantern.', sources: [] } }));
  useCliRunner(client.runner);
  const { id } = await createChat({});
  await say(id, 'Write the announcement.');
  const [prompt, answer] = (await getChat(id))!.messages;
  const save = (text: string, line = answer.id, chat = id) =>
    POST({
      params: { id: chat },
      request: new Request('http://127.0.0.1/', {
        method: 'POST',
        body: JSON.stringify({ saveExcerpt: { line, text } })
      })
    } as never);
  await assert.rejects(save('  '), { status: 400 });
  await assert.rejects(save('x'.repeat(8001)), { status: 400 });
  await assert.rejects(save('wrong', prompt.id), { status: 409 });
  await assert.rejects(save('wrong', answer.id, (await createChat({})).id), { status: 409 });
  const example = 'github token: ' + ['ghp', 'aB23'.repeat(9)].join('_');
  await save(example);
  assert.deepEqual((await getChat(id))!.messages[1].trail?.excerpts, [example]);
  // An older answer can predate the activity trail.
  await (
    await memory()
  ).db.query("update chat_messages set trail='null'::jsonb where id=$1", [answer.id]);
  await save('Bring a torch.');
  await save('Bring a torch.');
  await save('Bring a candle.');
  assert.equal(client.runs.length, 1);
  const stored = (await getChat(id))!.messages[1];
  assert.equal(stored.text, 'Bring a lantern.');
  assert.deepEqual(stored.trail?.steps, []);
  assert.deepEqual(stored.trail?.excerpts, ['Bring a torch.', 'Bring a candle.']);
  await say(id, 'Use my edit.');
  assert.match(client.runs[1].input, /Bring a candle\./);
  assert.doesNotMatch(client.runs[1].input, /Bring a torch\./);
});

test('a Plan file request can switch only this chat and continue once with reviewed prerequisites', async () => {
  const { createChat, getChat, say, waiting } = await import('#lib/server/chats.ts');
  const { POST, GET } = await import('../src/routes/api/settings/permissions/+server.ts');
  const { idOf, chatChoiceKey } = await import('#lib/server/chat-models.ts');
  const { offeredPermissions, permissionGrants } = await import('#lib/chats/permissions.ts');
  const endpoints = {
    '/api/live-reads': await import('../src/routes/api/live-reads/+server.ts'),
    '/api/live-writes': await import('../src/routes/api/live-writes/+server.ts')
  };
  const mem = await memory();
  const prompt = 'Create a PDF in Documents.';
  const agent = ACCESS.agent;
  for (const [offer, enabled, allow, proceed = allow] of [
    ['liveWrites', true, true],
    ['liveInstalls', false, true],
    ['switchToAsk', true, true, false],
    ['switchToAsk', false, false]
  ] as const) {
    const chat = (await createChat({})).id;
    await mem.setSetting('access', { ...ACCESS, agent, liveReads: enabled, liveWrites: enabled });
    const choice = { profile: idOf(agent), mode: 'plan', override: { model: '', effort: '' } };
    await mem.setSetting(chatChoiceKey(chat), choice);
    let resumed = 0;
    const client = fakeCli(async (run) => {
      if (JSON.stringify(run).includes('Continue the pending user request')) {
        resumed++;
        return { text: 'Ready to create the PDF.' };
      }
      return {
        value: {
          answer: 'Switch to Ask mode below.',
          sources: [],
          permissions: [offer, 'aiReadsText']
        }
      };
    });
    useCliRunner(client.runner);
    const answer = (await say(chat, prompt))!.reply;
    assert.deepEqual(answer.trail?.permissions, ['switchToAsk']);
    const system = client.runs.map(systemOf).join(' ');
    assert.match(system, /return switchToAsk in permissions/);
    assert.doesNotMatch(system, /offer liveWrites in permissions/);
    if (enabled) assert.match(system, /already enabled/);
    const state = await (
      await GET({ url: new URL('http://localhost/api/settings/permissions?chat=' + chat) })
    ).json();
    assert.deepEqual(offeredPermissions(['switchToAsk'], state, []), ['switchToAsk']);
    const grants = permissionGrants('switchToAsk', state);
    const calls: string[] = [];
    const click = (reviewed: string[]) =>
      POST({
        request: new Request('http://localhost/api/settings/permissions', {
          method: 'POST',
          body: JSON.stringify({
            chat,
            line: answer.id,
            id: 'switchToAsk',
            allow,
            reviewed,
            continue: proceed
          })
        }),
        fetch: async (path: keyof typeof endpoints, init: RequestInit) => {
          calls.push(path);
          return endpoints[path].POST({
            request: new Request('http://localhost' + path, init)
          } as never);
        }
      } as never);
    if (!enabled && allow) await assert.rejects(click(['switchToAsk']), { status: 409 });
    const result = await (await click(grants)).json();
    assert.equal(result.continued ?? false, proceed);
    assert.deepEqual(calls, !allow || enabled ? [] : ['/api/live-reads', '/api/live-writes']);
    assert.deepEqual(await mem.getSetting(chatChoiceKey(chat)), {
      ...choice,
      mode: allow ? 'ask' : 'plan'
    });
    await assert.rejects(click(grants), { status: 409 });
    for (let i = 0; i < 400 && waiting(chat).thinking; i++)
      await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(waiting(chat).thinking, false);
    assert.equal(resumed, proceed ? 1 : 0);
    const messages = (await getChat(chat))!.messages;
    assert.equal(messages.filter((m) => m.role === 'you').length, 1);
    if (allow)
      assert.ok(
        messages[1].trail?.cardActions?.[0].text.includes('You switched this chat to Ask mode.')
      );
  }
});

test('one current card enables only its reviewed file or calendar prerequisites', async () => {
  const { createChat, say } = await import('#lib/server/chats.ts');
  const { POST } = await import('../src/routes/api/settings/permissions/+server.ts');
  const endpoints = {
    '/api/live-reads': await import('../src/routes/api/live-reads/+server.ts'),
    '/api/live-writes': await import('../src/routes/api/live-writes/+server.ts'),
    '/api/watch': await import('../src/routes/api/watch/+server.ts'),
    '/api/calendar': await import('../src/routes/api/calendar/+server.ts')
  };
  const mem = await memory();
  for (const [id, reviewed, paths] of [
    ['liveWrites', ['liveReads', 'liveWrites'], ['/api/live-reads', '/api/live-writes']],
    ['liveCalendar', ['calendar', 'liveCalendar'], ['/api/watch', '/api/calendar']]
  ] as const) {
    const chat = (await createChat({})).id;
    await mem.setSetting('access', {
      ...ACCESS,
      liveReads: id === 'liveCalendar',
      liveWrites: false,
      liveCalendar: false
    });
    useCliRunner(
      fakeCli(() => ({ value: { answer: 'Review access below.', sources: [], permissions: [id] } }))
        .runner
    );
    const answer = (await say(chat, 'Can you make the requested changes?'))!.reply;
    const calls: string[] = [];
    const click = (grants: readonly string[]) =>
      POST({
        request: new Request('http://localhost/api/settings/permissions', {
          method: 'POST',
          body: JSON.stringify({ chat, line: answer.id, id, allow: true, reviewed: grants })
        }),
        fetch: async (path: keyof typeof endpoints, init: RequestInit) => {
          calls.push(path);
          return endpoints[path].POST({
            request: new Request('http://localhost' + path, init)
          } as never);
        }
      } as never);
    await assert.rejects(click([id]), { status: 409 });
    assert.equal((await (await click(reviewed)).json()).recorded, true);
    assert.deepEqual(calls, paths);
    const now = await mem.getSetting<AccessChoice>('access');
    assert.equal(now?.liveReads, true);
    assert.equal(now?.liveWrites, id === 'liveWrites');
    assert.equal(now?.liveCalendar, id === 'liveCalendar');
    assert.equal(!!now?.deep?.calendar, id === 'liveCalendar');
  }
});

test('a current permission card can continue once, without replaying the request or adding a user line', async () => {
  const { createChat, getChat, say, continueTurn, waiting } = await import('#lib/server/chats.ts');
  const { POST } = await import('../src/routes/api/settings/permissions/+server.ts');
  const writes = await import('../src/routes/api/live-writes/+server.ts');
  const mem = await memory();
  for (const [allow, proceed] of [
    [false, true],
    [true, false],
    [true, true]
  ]) {
    await mem.setSetting('access', ACCESS);
    const chat = (await createChat({})).id;
    const hold = Promise.withResolvers<void>();
    let resumed = 0;
    let typed: string | undefined;
    const client = fakeCli(async (run) => {
      if (JSON.stringify(run).includes('Continue the pending user request')) {
        resumed++;
        const { turnOf } = await import('#lib/server/live/turn.ts');
        typed = turnOf(claudeAuth(run).slice(7))?.typed;
        await hold.promise;
        return { text: 'I can continue now.' };
      }
      return {
        value: {
          answer: 'Please enable file changes below.',
          sources: [],
          permissions: ['liveWrites']
        }
      };
    });
    useCliRunner(client.runner);
    const line = (await say(chat, 'Can you edit the project?'))!.reply.id;
    const click = () =>
      POST({
        request: new Request('http://localhost/api/settings/permissions', {
          method: 'POST',
          body: JSON.stringify({ chat, line, id: 'liveWrites', allow, continue: proceed })
        }),
        fetch: async (path: string, init: RequestInit) => {
          assert.equal(path, '/api/live-writes');
          return writes.POST({ request: new Request('http://localhost' + path, init) } as never);
        }
      } as never);
    try {
      const result = await (await click()).json();
      assert.equal(result.continued ?? false, allow && proceed);
      assert.equal(waiting(chat).thinking, allow && proceed);
      if (allow && proceed) assert.equal(await continueTurn(chat, line, 'Duplicate grant.'), false);
      await assert.rejects(click(), { status: 409 });
    } finally {
      hold.resolve();
    }
    for (let i = 0; i < 400 && waiting(chat).thinking; i++)
      await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(waiting(chat).thinking, false);
    const messages = (await getChat(chat))!.messages;
    assert.equal(messages.filter((m) => m.role === 'you').length, 1);
    assert.equal(resumed, allow && proceed ? 1 : 0);
    if (allow && proceed) {
      assert.equal(typed, '');
      assert.match(messages.at(-1)!.text, /I can continue now/);
      assert.equal(await continueTurn(chat, line, 'Stale grant.'), false);
    }
  }
});

test(
  'only a complete reviewed batch explicitly paused for checks can resume its own answer',
  { timeout: 30000 },
  async () => {
    const { createChat, say, waiting, getChat } = await import('#lib/server/chats.ts');
    const { POST } = await import('../src/routes/api/changes/[id]/+server.ts');
    const { GET } = await import('../src/routes/api/chats/[id]/+server.ts');
    const agent = { cli: 'codex' as const };
    await (await memory()).setSetting('access', { ...ACCESS, agent, liveWrites: true });
    for (const action of [
      'plain',
      'unmarked',
      'revised',
      'stale',
      'partial',
      'skipped',
      'discard',
      'resume'
    ]) {
      const { id } = await createChat({});
      const first = action + '-a.html',
        second = action + '-b.html';
      const path = (file: string) => '~/Documents/' + file;
      const target = join(home, 'Documents', second);
      writeFileSync(target, '<main>Old</main>');
      let proposed = false;
      const resumed: string[] = [];
      useCliRunner(
        fakeCli(async (run) => {
          if (!run.env?.UULI_LOCAL_TOKEN) return { text: 'Ready.' };
          if (JSON.stringify(run).includes('Continue the pending user request')) {
            resumed.push(JSON.stringify(run));
            return { text: 'Checks complete.' };
          }
          if (proposed) return { text: 'A later reply.' };
          proposed = true;
          await callThrough(run, 'write_file', {
            path: path(first),
            text: '<main>First</main>',
            because: 'Create the first file',
            check_after_apply: action === 'revised'
          });
          await readThrough(run, { path: path(second), lines: 100 });
          await callThrough(run, 'edit_file', {
            path: path(second),
            old_text: 'Old',
            new_text: 'New',
            because: 'update the second file',
            check_after_apply: action !== 'unmarked' && action !== 'revised'
          });
          // Prose alone can never arm the continuation.
          return { text: 'I paused before running checks. Please apply the changes.' };
        }).runner
      );
      const line = (await say(
        id,
        'Create the first file and update the second file, then run tests.'
      ))!.reply.id;
      const read = async () =>
        (await (await GET({ params: { id } } as never)).json()).messages.find(
          (m: { id: string }) => m.id === line
        ).sets[0];
      const card = await read();
      assert.equal(card.items.length, 2);
      assert.equal(
        card.checksWaiting,
        action === 'unmarked' || action === 'revised' ? undefined : 2
      );
      assert.ok(card.code);
      const click = async (body: object) =>
        (
          await POST({
            params: { id: card.id },
            request: new Request('http://localhost/api/changes/' + card.id, {
              method: 'POST',
              body: JSON.stringify(body)
            })
          } as never)
        ).json();
      const only = card.items.map((i: { id: string }) => i.id);
      if (action === 'stale') await say(id, 'Leave the checks for later.');
      if (action === 'skipped') writeFileSync(target, 'Changed while waiting');
      if (action === 'resume')
        await assert.rejects(click({ apply: card.code, continue: 'untrusted prompt' }), {
          status: 400
        });
      const body =
        action === 'discard'
          ? { discard: card.code }
          : {
              apply: card.code,
              only: action === 'partial' ? only.slice(0, 1) : only,
              continue: action !== 'plain',
              update: 'untrusted prompt'
            };
      const result = await click(body);
      assert.equal(result.ok, true, action);
      assert.equal(!!result.continued, action === 'resume', action);
      if (action === 'skipped') assert.equal(result.skipped, 1);
      if (action === 'partial') {
        assert.equal(result.applied, 1);
        const remaining = await read();
        assert.equal(remaining.checksWaiting, undefined);
        assert.equal((await click({ apply: remaining.code, continue: true })).continued, false);
      }
      assert.equal((await click(body)).ok, false);
      for (let i = 0; i < 500 && waiting(id).thinking; i++)
        await new Promise((resolve) => setTimeout(resolve, 10));
      assert.equal(waiting(id).thinking, false);
      assert.equal(resumed.length, action === 'resume' ? 1 : 0, action);
      if (action === 'resume') {
        assert.match(resumed[0], /The reviewed file changes were applied/);
        assert.doesNotMatch(resumed[0], /untrusted prompt/);
        assert.equal(readFileSync(target, 'utf8'), '<main>New</main>');
        assert.equal((await getChat(id))!.messages.filter((m) => m.role === 'you').length, 1);
      }
    }
  }
);

test('Home starters reach an ordinary chat as a draft or a reviewable proposal without choosing a project', async () => {
  const { createChat, say } = await import('#lib/server/chats.ts');
  const { starters } = await import('#lib/ideas/starts.ts');
  const { projectKey } = await import('#lib/server/folder-defaults.ts');
  const mem = await memory();
  await mem.setSetting('access', { ...ACCESS, liveWrites: true });
  for (const [request, team] of [
    [starters.make[0].text, false],
    [starters.team[0].text, true]
  ] as const) {
    const { id } = await createChat({});
    const fake = fakeCli(() => ({ text: 'I have a suggestion.' }));
    useCliRunner(fake.runner);
    await say(id, request);
    const prompt = fake.runs.map((run) => JSON.stringify([systemOf(run), run.input])).join(' ');
    assert.ok(prompt.includes('self-contained fenced html'), 'eligible in-chat draft guidance');
    assert.ok(prompt.includes('projectName'), 'one reviewed build without folder setup');
    assert.ok(prompt.includes('spawn_worker'), 'the parent can propose a team');
    if (team) assert.match(prompt, /check_workers.*message_worker.*control_workers/);
    assert.equal(await mem.getSetting(projectKey(id)), null);
  }
});

test('MCP permission receipts survive a reply with no declared permissions and grant nothing', async () => {
  const { createChat, say } = await import('#lib/server/chats.ts');
  const { idOf, chatChoiceKey } = await import('#lib/server/chat-models.ts');
  const mem = await memory();
  for (const mode of ['plan', 'ask'] as const) {
    const chat = (await createChat({})).id;
    await mem.setSetting(chatChoiceKey(chat), {
      profile: idOf(ACCESS.agent),
      mode,
      override: { model: '', effort: '' }
    });
    const id = mode === 'plan' ? 'switchToAsk' : 'liveWrites';
    let receipt = '';
    useCliRunner(
      fakeCli(async (run) => {
        receipt = await callThrough(run, 'request_permission', { permissions: [id, id] });
        return { text: 'Review the button below.' };
      }).runner
    );
    const answer = (await say(chat, 'Prepare a note.'))!.reply;
    assert.match(receipt, /Permission button queued/);
    assert.deepEqual(answer.trail?.permissions, [id]);
    assert.deepEqual(await mem.getSetting('access'), ACCESS);
  }
});

test('foreground switch requests give only inline file guidance', async () => {
  const { createChat, say } = await import('#lib/server/chats.ts');
  await (
    await memory()
  ).setSetting('access', { ...ACCESS, liveReads: false, liveWrites: false, liveInstalls: false });
  const { id } = await createChat({});
  const driver = fakeCli(() => ({ text: 'Ready.' }));
  useCliRunner(driver.runner);
  await say(id, 'Check the orchard file.');
  const system = driver.runs.map(systemOf).join(' ');
  assert.match(system, /asks for each missing permission inline|tool may ask for permission/);
  assert.doesNotMatch(
    system,
    /offer live(?:Reads|Writes|Installs) in permissions|ask for a follow-up/i
  );
});

test('read-only native drivers use the managed approval tools in Ask mode', async () => {
  const { developerCodingRule } = await import('#lib/server/ask.ts');
  for (const cli of ['grok', 'agy'] as const) {
    const rule = developerCodingRule(cli, 'ask');
    assert.doesNotMatch(rule, /Use native tools for coding/);
    assert.match(rule, /uuli-local write_file, edit_file or run_command.*approval/);
    assert.match(developerCodingRule(cli), /native tools/);
  }
});
