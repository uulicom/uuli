// Run from apps/core with node --experimental-test-module-mocks --test test/token-baseline.test.ts
// The catalog is a separate sizing scenario. Neither driver promises to inline it.
import assert from 'node:assert/strict';
import { after, mock, test } from 'node:test';
import type { AiRequest } from '../src/lib/server/ai/call.ts';
import type { Turn } from '../src/lib/server/ask.ts';
import { useThrowawayHome } from './home.ts';

const scratch = useThrowawayHome('token-baseline', { scan: true, tmp: true });
// The work session protects real AI folders. Keep fake driver work in the fixture.
const fs = await import('node:fs');
const { join, basename } = await import('node:path');
mock.module('node:fs', {
  exports: {
    ...fs,
    default: { ...fs.default },
    mkdtempSync: (prefix: string, options?: BufferEncoding) =>
      fs.mkdtempSync(basename(prefix) === 'uuli-ai-' ? join(scratch, 'driver-') : prefix, options)
  }
});
const home = process.env.UULI_SCAN_HOME!;
mock.module('#lib/server/homes.ts', {
  exports: { ...(await import('#lib/server/homes.ts')), readHome: () => home }
});
delete process.env.UULI_SCAN_HOME;
delete process.env.CLAUDE_CODE_OAUTH_TOKEN;
Object.assign(process.env, {
  TZ: 'America/Los_Angeles',
  UULI_APP: '1',
  VITE_UULI_DESKTOP_DEV: 'daily'
});

// Observe the final strings after callAi has assembled the rules and adapted
// the schema. Both driver factories stop here. The CLI runner is also fake.
type Envelope = { system: string; schema: string | null };
const envelopes: Envelope[] = [];
function capture(turn: Envelope) {
  envelopes.push({ system: turn.system, schema: turn.schema });
  return () => {
    throw new Error('Offline fixture cannot start a driver');
  };
}
mock.module('#lib/server/ai/codex-app.ts', {
  exports: { codexApp: capture, nativeCodexArgs: () => [], trustedCodexArgs: () => [] }
});
mock.module('#lib/server/ai/claude-sdk.ts', { exports: { claudeSdk: capture } });

const { codexStream } = await import('./fake-cli.ts');
const real = await import('#lib/server/ai/call.ts');
let current: AiRequest | undefined;
mock.module('#lib/server/ai/call.ts', {
  exports: {
    ...real,
    callAi: async (request: AiRequest) => {
      current = request;
      try {
        return await real.callAi(request);
      } finally {
        current = undefined;
      }
    }
  }
});
const { answerQuestion } = await import('#lib/server/ask.ts');
const { useCliRunner } = await import('#lib/server/ai/run.ts');
const { memory } = await import('@uuli/memory');
const { useEmbedder } = await import('@uuli/models');
const { ownAxes } = await import('./fake-embed.ts');
const { previewKey } = await import('#lib/server/ai/chat-driver.ts');
const { handleLocalMcp } = await import('#lib/server/live/server.ts');
const { compact } = await import('#lib/server/ai/compact.ts');
const { LIST_TOOLS_RULE, RULE_TOOLS_RULE } = await import('#lib/server/live/list-rule.ts');
const { CALENDAR_TOOLS_RULE } = await import('#lib/server/live/calendar-rule.ts');
const { SKILL_RULE } = await import('#lib/server/live/dev-tools.ts');
const { writeRuleFor } = await import('#lib/server/live/writes.ts');
const { TOOLS_RULE } = await import('#lib/server/agent-tools.ts');

after(() => {
  useCliRunner(null);
  useEmbedder(null);
  mock.restoreAll();
});

type Definition = { name: string; description: string; inputSchema: unknown };
async function catalog(live: NonNullable<AiRequest['live']>, topic?: string) {
  const response = await handleLocalMcp(
    new Request('http://localhost/mcp/local', {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + live.token,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'mcp-protocol-version': '2025-06-18'
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: topic ? 'tools/call' : 'tools/list',
        params: topic ? { name: 'capability_help', arguments: { topics: topic.split(',') } } : {}
      })
    })
  );
  assert.equal(response.status, 200);
  const { result } = await response.json();
  if (topic) {
    if (topic === 'list,privacy,list')
      assert.equal(
        result.content[0].text,
        'Uuli v1 list\n' + LIST_TOOLS_RULE + '\n\nUuli v1 privacy\n' + RULE_TOOLS_RULE
      );
    else assert.equal(result.isError, true);
    return [];
  }
  assert.ok(!result.nextCursor);
  return (result.tools as Definition[]).map(({ name, description, inputSchema }) => ({
    name,
    description,
    inputSchema
  }));
}

// Split the actual assembled string at exported rule boundaries, keeping
// separators with the preceding segment. Never print text or tool names.
function measure(request: AiRequest, envelope: Envelope, tools: Definition[]) {
  const { system, schema } = envelope;
  assert.ok(schema && system.startsWith(request.system.text));
  const starts = [
    ['base', 0],
    ['connections', system.indexOf(mode === 'original' ? TOOLS_RULE : compact.connections)],
    ['live', system.indexOf(real.LIVE_RULE)],
    ['skills', system.indexOf(mode === 'original' ? SKILL_RULE : compact.skills)],
    [
      'writes',
      system.indexOf(
        mode === 'original' ? writeRuleFor(request.live?.write?.drafts) : compact.writes
      )
    ],
    ['list', system.indexOf(mode === 'original' ? LIST_TOOLS_RULE : compact.list)],
    ['calendar', system.indexOf(mode === 'original' ? CALENDAR_TOOLS_RULE : compact.calendar)],
    ['privacy', system.indexOf(mode === 'original' ? RULE_TOOLS_RULE : compact.privacy)]
  ] as const;
  const present = starts.filter(([, offset]) => offset >= 0);
  const parts: Record<string, string> = {};
  for (const [i, [label, start]] of present.entries()) {
    const end = present[i + 1]?.[1] ?? system.length;
    assert.ok(end > start);
    parts[label] = system.slice(start, end);
  }
  const names = tools.map((tool) => tool.name);
  assert.equal(new Set(names).size, tools.length);
  assert.ok(tools.length > 0 && parts.live && parts.list && parts.privacy);
  const fields = {
    ...parts,
    system,
    prompt: request.prompt.text,
    schema,
    definitions: JSON.stringify(tools),
    names: JSON.stringify(names)
  };
  // A coarse common estimate only. No tokenizer or provider billing data.
  const bytes: Record<string, number> = {};
  const estimates: Record<string, number> = {};
  for (const [label, value] of Object.entries(fields)) {
    bytes[label] = Buffer.byteLength(value);
    estimates[label] = Math.ceil(value.length / 4);
  }
  return { tools: tools.length, bytes, estimates };
}

let mode = 'original';
test('offline chat sizes for both interactive drivers', async (t) => {
  useEmbedder(ownAxes());
  const db = await memory();
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-15T20:00:00Z') });
  const rows: ReturnType<typeof measure>[] = [];
  const catalogs = new Map<number, Definition[]>();
  useCliRunner(async (run) => {
    const request = current;
    const envelope = envelopes.shift();
    assert.ok(run.driver && request?.live && envelope);
    const tools = await catalog(request.live);
    const base = tools.filter((t) => t.name !== 'capability_help');
    const key = rows.length % 8;
    if (mode === 'original') catalogs.set(key, base);
    else assert.deepEqual(base, catalogs.get(key));
    assert.equal(tools.length - base.length, Number(mode === 'help'));
    if (mode === 'help') {
      await catalog(request.live, 'list,privacy,list');
      await catalog(request.live, 'list,unknown');
      if (!request.live.write) await catalog(request.live, 'writes');
    }
    // Optional private pipe to the synthetic comparison process. Never emit user context,
    // settings, paths, credentials, history or the fixture prompt to the console.
    if (process.env.UULI_PROBE_PIPE === '3' && key % 4 === 2) {
      const system = envelope.system.replaceAll(scratch, '/tmp/fixture');
      const packet = JSON.stringify({ mode, cli: run.cli, system, tools });
      assert.ok(
        !packet.includes('/Users/') &&
          !packet.includes('/var/folders/') &&
          !packet.includes(request.live.token)
      );
      fs.writeFileSync(3, packet + '\n');
    }
    rows.push(measure(request, envelope, tools));
    const value = { answer: 'Ready.', sources: [], permissions: [] };
    const events =
      run.cli === 'codex'
        ? codexStream({ text: JSON.stringify(value) })
        : [{ type: 'result', subtype: 'success', structured_output: value }];
    return {
      code: 0,
      timedOut: false,
      stderr: '',
      stdout: events.map((e) => JSON.stringify(e)).join('\n')
    };
  });
  Object.assign(process.env, { UULI_TOKEN_METRICS: '1', UULI_DIAGNOSTICS: '1' });
  for (mode of ['original', 'short', 'help']) {
    process.env.UULI_CLAUDE_PROMPT = process.env.UULI_CODEX_PROMPT = mode;
    for (const cli of ['codex', 'claude'] as const) {
      const driver = cli === 'codex' ? 'codex-app' : 'claude-sdk';
      const agent = { cli };
      for (const profile of ['basic', 'reads', 'full', 'history']) {
        const full = profile === 'full' || profile === 'history';
        const reads = profile !== 'basic';
        await db.setSetting('access', {
          agent,
          aiReadsText: true,
          folders: [],
          sources: { browser: reads },
          deep: { messages: reads, mail: reads, searches: reads, calendar: reads },
          liveReads: reads,
          liveWrites: full,
          liveCalendar: full,
          agentTools: full
        });
        await db.setSetting(previewKey(agent), { driver, profile: '', connectors: full });
        const history = Array.from({ length: profile === 'history' ? 20 : 0 }, (_, i): Turn =>
          i % 2
            ? { role: 'uuli', text: 'Yes, that fits.' }
            : { role: 'you', text: 'Does option ' + i + ' fit?' }
        );
        const count = rows.length;
        const result = await answerQuestion({
          question: 'What is on my list today?',
          chat: 'fixture',
          history
        });
        assert.equal(rows.length, count + 1);
        assert.ok(!result.failed);
        const row = rows[count];
        assert.equal(!!row.bytes.connections, full);
        assert.equal(!!row.bytes.writes, full);
        assert.equal(!!row.bytes.calendar, full && process.platform !== 'linux');
        if (profile === 'reads' || profile === 'full') assert.ok(row.tools > rows[count - 1].tools);
        if (profile === 'history') {
          assert.equal(row.bytes.definitions, rows[count - 1].bytes.definitions);
          assert.ok(row.bytes.prompt > rows[count - 1].bytes.prompt);
        }
        if (mode !== 'original') assert.ok(row.bytes.system < rows[count % 8].bytes.system);
        const { system, prompt, schema, definitions } = row.estimates;
        console.log(
          JSON.stringify({
            mode,
            driver,
            profile,
            ...row,
            system,
            prompt,
            schema,
            definitions,
            total: system + prompt + schema + definitions
          })
        );
      }
    }
  }
  assert.equal(rows.length, 24);
});
