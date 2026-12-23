// Whole AI sessions read for a chat (src/sessions/transcripts.ts): found by walking known folders,
// never through a link, paged both ways without losing or repeating a character, whatever the size.
// Every session is invented.
import assert from 'node:assert/strict';
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { zstdCompressSync } from 'node:zlib';
import {
  findIn,
  folderOf,
  listTranscripts,
  RECORD_BYTES,
  readBackward,
  readForward,
  type Entry,
  type Transcript
} from '../src/sessions/transcripts.ts';

const home = mkdtempSync(join(tmpdir(), 'uuli-transcripts-'));
after(() => rmSync(home, { recursive: true, force: true }));
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const put = (path: string, text: string | Buffer) => {
  const file = join(home, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  return file;
};
const rows = (...j: unknown[]) => j.map((x) => JSON.stringify(x) + '\n').join('');
const claude = (role: 'user' | 'assistant', content: unknown, more = {}) => ({
  type: role,
  timestamp: '2026-12-20T10:00:00.000Z',
  cwd: '/Users/ada/code/kiln',
  message: { role, content },
  ...more
});
const codex = (payload: unknown, type = 'response_item') => ({
  type,
  timestamp: '2026-12-20T11:00:00.000Z',
  payload
});
const CODEX = rows(
  codex(
    { id: uuid(2), cwd: '/Users/ada/code/loom', base_instructions: 'hidden setup' },
    'session_meta'
  ),
  codex({
    type: 'message',
    role: 'developer',
    content: [{ type: 'input_text', text: 'hidden rules' }]
  }),
  codex({
    type: 'message',
    role: 'user',
    content: [{ type: 'input_text', text: 'Fix the shuttle' }]
  }),
  codex({ type: 'user_message', message: 'Fix the shuttle' }, 'event_msg'),
  codex({ type: 'reasoning', summary: [], encrypted_content: 'zzz' }),
  codex({ type: 'function_call', name: 'shell', arguments: '{"command":"npm test"}' }),
  codex({ type: 'function_call_output', output: '2 failed' }),
  codex({
    type: 'message',
    role: 'assistant',
    content: [{ type: 'output_text', text: 'Two tests fail.' }]
  })
);
let all: Transcript[] = [];
const get = (id: string) => all.find((t) => t.id === id)!;
const told = (e: Entry[]) => e.map((x) => [x.who, x.text]);

before(async () => {
  put(
    `.claude/projects/-Users-ada-code-kiln/${uuid(1)}.jsonl`,
    rows(
      claude('user', '<system-reminder>notes</system-reminder>'),
      claude('user', 'Why does the kiln login fail?'),
      claude('assistant', [
        { type: 'thinking', thinking: 'hidden' },
        { type: 'text', text: 'The cookie expires early.' },
        { type: 'tool_use', name: 'Bash', input: { command: 'curl localhost' } }
      ]),
      claude('user', [
        {
          type: 'tool_result',
          content: [
            { type: 'text', text: '401' },
            { type: 'image', source: { data: 'A'.repeat(9000) } }
          ]
        }
      ])
    )
  );
  put(
    `.claude/projects/-Users-ada-code-kiln/${uuid(1)}/subagents/agent-a1b2c3.jsonl`,
    rows(claude('user', 'Look at cookies'))
  );
  put(
    `.claude-work/projects/-Users-ada-code-glaze/${uuid(3)}.jsonl`,
    rows(claude('user', 'Other profile'))
  );
  put(`.codex/sessions/2026/12/20/rollout-2026-12-20T11-00-00-${uuid(2)}.jsonl`, CODEX);
  put(
    `.codex/archived_sessions/rollout-2026-12-01T11-00-00-${uuid(4)}.jsonl.zst`,
    zstdCompressSync(Buffer.from(CODEX))
  );
  const grok = (sessionUpdate: string, more: object) => ({
    timestamp: 1_797_000_000,
    params: { update: { sessionUpdate, ...more } }
  });
  put(
    `.grok/sessions/${encodeURIComponent('/Users/ada/code/warp')}/${uuid(5)}/updates.jsonl`,
    rows(
      grok('user_message_chunk', { content: { type: 'text', text: 'Hello' } }),
      grok('agent_message_chunk', { content: { type: 'text', text: 'The spin' } }),
      grok('agent_message_chunk', { content: { type: 'text', text: 'dle is loose.' } }),
      grok('tool_call', { title: 'Read', rawInput: { path: 'a.ts' } })
    )
  );
  put(
    `.cursor/projects/kiln/agent-transcripts/${uuid(6)}/${uuid(6)}.jsonl`,
    rows({ role: 'user', message: { content: [{ type: 'text', text: 'Cursor line' }] } })
  );
  put(
    `.gemini/antigravity-cli/brain/${uuid(7)}/.system_generated/logs/transcript.jsonl`,
    rows(
      { type: 'USER_INPUT', content: 'Agy line' },
      {
        type: 'PLANNER_RESPONSE',
        thinking: 'hidden',
        content: 'Planned',
        tool_calls: [{ name: 'view', args: { path: 'b' } }]
      }
    )
  );
  // Logins, history and AI memory beside the sessions.
  for (const p of [
    '.codex/auth.json',
    '.claude/.credentials.json',
    '.claude/history.jsonl',
    '.claude/projects/-Users-ada-code-kiln/memory/notes.jsonl',
    `.grok/sessions/x/${uuid(8)}/chat_history.jsonl`
  ])
    put(p, rows(claude('user', 'PRIVATE')));
  if (process.platform !== 'win32') {
    const outside = put('elsewhere/out.jsonl', rows(claude('user', 'OUTSIDE')));
    symlinkSync(outside, join(home, `.claude/projects/-Users-ada-code-kiln/${uuid(9)}.jsonl`));
    symlinkSync(join(home, 'elsewhere'), join(home, '.claude/projects/linked'));
  }
  all = await listTranscripts(home);
});

test('finds sessions of every app and profile, and nothing beside them', () => {
  assert.deepEqual(all.map((t) => `${t.app}:${t.id}`).sort(), [
    'agy:' + uuid(7),
    'claude:' + uuid(1),
    'claude:' + uuid(3),
    'claude:agent-a1b2c3',
    'codex:' + uuid(2),
    'codex:' + uuid(4),
    'cursor:' + uuid(6),
    'grok:' + uuid(5)
  ]);
  assert.equal(get('agent-a1b2c3').parent, uuid(1));
});

const listed = async (id: string, opts = {}) =>
  (await listTranscripts(home, opts)).find((t) => t.id === id);

test('finds a second profile of any app, one kept elsewhere, and one that is a link', async () => {
  const line = rows(claude('user', 'Hi'));
  put(`.grok-work/sessions/warp/${uuid(30)}/updates.jsonl`, line);
  put(`.cursor-work/projects/kiln/agent-transcripts/${uuid(31)}.jsonl`, line);
  put(
    `.gemini/antigravity-cli-work/brain/${uuid(32)}/.system_generated/logs/transcript.jsonl`,
    line
  );
  for (const n of [30, 31, 32]) assert.ok(await listed(uuid(n)), String(n));

  put(`work/client/projects/kiln/${uuid(33)}.jsonl`, line);
  const profiles = [{ app: 'claude' as const, dir: join(home, 'work/client') }];
  assert.equal(await listed(uuid(33)), undefined);
  assert.ok(await listed(uuid(33), { profiles }));

  if (process.platform === 'win32') return;
  put(`dotfiles/claude/projects/kiln/${uuid(34)}.jsonl`, line);
  symlinkSync(
    join(home, 'elsewhere/out.jsonl'),
    join(home, `dotfiles/claude/projects/kiln/${uuid(35)}.jsonl`)
  );
  symlinkSync(join(home, 'dotfiles/claude'), join(home, '.claude-linked'));
  assert.equal(await listed(uuid(34)), undefined);
  const found = await listed(uuid(34), { links: true });
  assert.equal((await readBackward(found!, null, 100)).entries[0].text, 'Hi');
  assert.equal(await listed(uuid(35), { links: true }), undefined);
});

test(
  'a folder swapped for a link after the list is not read',
  { skip: process.platform === 'win32' },
  async () => {
    const line = rows(claude('user', 'Hi'));
    put(`.claude/projects/swap/${uuid(36)}.jsonl`, line);
    put(`other/${uuid(36)}.jsonl`, rows(claude('user', 'OUTSIDE')));
    const t = (await listed(uuid(36)))!;
    renameSync(join(home, '.claude/projects/swap'), join(home, 'was-swap'));
    symlinkSync(join(home, 'other'), join(home, '.claude/projects/swap'));
    await assert.rejects(readBackward(t, null, 100), /session moved/);
    rmSync(join(home, '.claude/projects/swap'));
  }
);

test('a long key is given as written, and many long tokens do not hold the thread', async () => {
  const key = 'Zm9v'.repeat(1_500);
  put(`.claude/projects/kiln/${uuid(37)}.jsonl`, rows(claude('assistant', `key-data: ${key}`)));
  const page = await readForward((await listed(uuid(37)))!, { byte: 0, skip: 0 }, 10_000);
  assert.equal(page.entries[0].text, `key-data: ${key}`);
  const tokens = ('a1'.repeat(999) + 'b ').repeat(2_000);
  put(`.claude/projects/kiln/${uuid(38)}.jsonl`, rows(claude('assistant', tokens)));
  const from = performance.now();
  await readForward((await listed(uuid(38)))!, { byte: 0, skip: 0 }, 100);
  assert.ok(performance.now() - from < 2_000);
});

test('a search finds words the file writes as escapes, and counts what it could not open', async () => {
  const path = String.raw`C:\Users\ana\kiln`;
  const escaped = JSON.stringify(claude('user', 'x=>y=>z && café'))
    .replaceAll('>', '\\u003e')
    .replaceAll('&', '\\u0026')
    .replaceAll('é', '\\u00e9');
  const big = JSON.stringify(claude('user', 'b '.repeat(RECORD_BYTES / 2 + 10)));
  put(
    `.claude/projects/kiln/${uuid(39)}.jsonl`,
    rows(claude('user', `Open ${path}`)) + escaped + '\n' + big + '\n'
  );
  const t = (await listed(uuid(39)))!;
  for (const word of [path.toLowerCase(), 'x=>y=>z', '&&', 'café']) {
    const hits = await findIn(t, [word]);
    assert.equal(hits.all, true, word);
    assert.equal(hits.tooLarge, 1);
  }
});

test('gives words, calls and output; leaves out reasoning, settings and picture data', async () => {
  const page = await readForward(get(uuid(1)), { byte: 0, skip: 0 }, 10_000);
  assert.deepEqual(told(page.entries), [
    ['app', '<system-reminder>notes</system-reminder>'],
    ['user', 'Why does the kiln login fail?'],
    ['ai', 'The cookie expires early.'],
    ['call', 'command: curl localhost'],
    ['output', '401\n[an image]']
  ]);
  const grok = await readForward(get(uuid(5)), { byte: 0, skip: 0 }, 10_000);
  assert.deepEqual(told(grok.entries), [
    ['user', 'Hello'],
    ['ai', 'The spindle is loose.'],
    ['call', 'path: a.ts']
  ]);
  const agy = await readForward(get(uuid(7)), { byte: 0, skip: 0 }, 10_000);
  assert.deepEqual(told(agy.entries), [
    ['user', 'Agy line'],
    ['ai', 'Planned'],
    ['call', 'path: b']
  ]);
  assert.equal((await readBackward(get(uuid(6)), null, 10_000)).entries[0].text, 'Cursor line');
});

test('a compressed session reads, pages and searches as a plain one does', async () => {
  const plain = await readBackward(get(uuid(2)), null, 10_000);
  const packed = await readBackward(get(uuid(4)), null, 10_000);
  assert.deepEqual(told(packed.entries), told(plain.entries));
  assert.deepEqual(told(plain.entries), [
    ['user', 'Fix the shuttle'],
    ['call', 'command: npm test'],
    ['output', '2 failed'],
    ['ai', 'Two tests fail.']
  ]);
  const last = plain.entries.at(-1)!;
  assert.deepEqual((await readForward(get(uuid(4)), { byte: last.start, skip: 0 }, 99)).entries, [
    last
  ]);
  assert.equal((await findIn(get(uuid(4)), ['shuttle', 'fail'])).all, true);
  assert.equal(await folderOf(get(uuid(4))), '/Users/ada/code/loom');
});

describe('paging', () => {
  test('both ways give every character once, across long parts and any page size', async () => {
    const said = Array.from({ length: 60 }, (_, i) => `${i}:` + 'é🧵x'.repeat((i * 37) % 400));
    put(
      `.claude/projects/-Users-ada-code-kiln/${uuid(20)}.jsonl`,
      rows(...said.map((s, i) => claude(i % 2 ? 'assistant' : 'user', s)))
    );
    const t = (await listTranscripts(home)).find((x) => x.id === uuid(20))!;
    const whole = said.join('');
    for (const size of [97, 1_000, 50_000]) {
      let text = '';
      let from: { byte: number; skip: number } | undefined = { byte: 0, skip: 0 };
      while (from) {
        const p = await readForward(t, from, size);
        text += p.entries.map((e) => e.text).join('');
        from = p.next;
      }
      assert.equal(text, whole, `forward ${size}`);
      text = '';
      let to: { byte: number; skip: number } | null | undefined = null;
      while (to !== undefined) {
        const p = await readBackward(t, to, size);
        text = p.entries.map((e) => e.text).join('') + text;
        to = p.before;
      }
      assert.equal(text, whole, `backward ${size}`);
    }
  });

  test('many-part records, empty calls and joined pieces come once, both ways, with labels', async () => {
    const turns = Array.from({ length: 40 }, (_, i) =>
      claude('assistant', [
        { type: 'text', text: `say${i} ` + 'w'.repeat(i * 9) },
        { type: 'tool_use', name: `t${i}`, input: {} },
        { type: 'tool_use', name: `u${i}`, input: { path: `p${i}` } }
      ])
    );
    put(`.claude/projects/kiln/${uuid(23)}.jsonl`, rows(...turns));
    const chunks = Array.from({ length: 300 }, (_, i) => ({
      params: {
        update: {
          sessionUpdate: i % 50 ? 'agent_message_chunk' : 'user_message_chunk',
          content: { type: 'text', text: `piece${i} ` }
        }
      }
    }));
    put(`.grok/sessions/warp/${uuid(24)}/updates.jsonl`, rows(...chunks));
    const label = () => 60;
    for (const n of [23, 24]) {
      const t = (await listed(uuid(n)))!;
      // A call cut by a page is named on both, so its name counts where its text begins.
      const named = (x: Entry) => (!x.text || x.text.startsWith('path') ? (x.tool ?? '') : '');
      const flat = (e: Entry[]) => e.map((x) => named(x) + x.text).join('');
      const whole = flat((await readForward(t, { byte: 0, skip: 0 }, 1_000_000)).entries);
      assert.match(whole, n === 23 ? /t39/ : /piece299/);
      for (const size of [130, 997, 9_000]) {
        let text = '';
        let from: { byte: number; skip: number } | undefined = { byte: 0, skip: 0 };
        while (from) {
          const p = await readForward(t, from, size, { label });
          text += flat(p.entries);
          from = p.next;
        }
        assert.equal(text, whole, `forward ${n} ${size}`);
        text = '';
        let to: { byte: number; skip: number } | null | undefined = null;
        while (to !== undefined) {
          const p = await readBackward(t, to, size, { label });
          text = flat(p.entries) + text;
          to = p.before;
        }
        assert.equal(text, whole, `backward ${n} ${size}`);
      }
    }
  });

  test('paging back names a huge record, in the middle or last, and gets past it', async () => {
    const huge = (mb: number) => JSON.stringify(claude('user', 'b '.repeat(mb * 512 * 1024)));
    const first = rows(claude('user', 'First'));
    const bodies = [
      first + huge(40) + '\n' + rows(claude('assistant', 'Last')),
      first + huge(70) + '\n',
      first + huge(70)
    ];
    for (const [i, body] of bodies.entries()) {
      put(`.claude/projects/kiln/${uuid(25)}.jsonl`, body);
      const t = (await listed(uuid(25)))!;
      const seen: string[] = [];
      let to: { byte: number; skip: number } | null | undefined = null;
      for (let n = 0; to !== undefined && n < 6; n++) {
        const p = await readBackward(t, to, 40);
        seen.unshift(...p.entries.map((e) => e.text));
        to = p.before;
      }
      assert.equal(to, undefined, String(i));
      assert.equal(seen[0], 'First');
      assert.match(
        seen.slice(1).join(''),
        /^\[One record of \d+\.\d MB, too large to open\](Last)?$/
      );
    }
  });

  test('refuses a place inside a record', async () => {
    assert.equal((await readForward(get(uuid(1)), { byte: 5, skip: 0 }, 100)).badPlace, true);
    assert.equal((await readBackward(get(uuid(1)), { byte: 5, skip: 0 }, 100)).badPlace, true);
  });

  test('a line still being written waits for its end', async () => {
    const file = put(
      `.claude/projects/-Users-ada-code-kiln/${uuid(21)}.jsonl`,
      rows(claude('user', 'Done'))
    );
    const line = JSON.stringify(claude('assistant', 'Late'));
    appendFileSync(file, line.slice(0, 40));
    const t = (await listTranscripts(home)).find((x) => x.id === uuid(21))!;
    assert.deepEqual(told((await readBackward(t, null, 100)).entries), [['user', 'Done']]);
    appendFileSync(file, line.slice(40) + '\n');
    assert.deepEqual(told((await readBackward(t, null, 100)).entries), [
      ['user', 'Done'],
      ['ai', 'Late']
    ]);
  });

  test('a record too large to hold is named, and what follows it is read', async () => {
    const big = JSON.stringify(claude('user', 'b '.repeat(RECORD_BYTES / 2 + 10))) + '\n';
    put(
      `.claude/projects/-Users-ada-code-kiln/${uuid(22)}.jsonl`,
      big + rows(claude('assistant', 'After it'))
    );
    const t = (await listTranscripts(home)).find((x) => x.id === uuid(22))!;
    const p = await readForward(t, { byte: 0, skip: 0 }, 1_000);
    assert.match(p.entries[0].text, /^\[One record of 32\.0 MB, too large to open\]$/);
    assert.equal(p.entries[1].text, 'After it');
    assert.equal((await readBackward(t, null, 48)).entries.at(-1)!.text, 'After it');
  });
});

test('a search says where to go on when time runs out, and Stop ends it', async () => {
  const hits = await findIn(get(uuid(1)), ['kiln'], { until: performance.now() - 1 });
  assert.deepEqual(hits.next, { byte: 0, skip: 0 });
  await assert.rejects(findIn(get(uuid(1)), ['kiln'], { signal: AbortSignal.abort() }), {
    name: 'AbortError'
  });
});
