// The debug log writes only on a debug-on copy of an invented person, never under test or in the
// app, and leaves a tool's result untouched when it does.
import { strict as assert } from 'node:assert';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  callVerdict,
  debugDir,
  heardVerdict,
  hearCalls,
  logAsides,
  logConnectedTools,
  sortKindOf
} from '../src/lib/server/ai/debug-log.ts';

const COPY = { UULI_HOME: '/x/uuli', UULI_SCAN_HOME: '/x/home', UULI_AI_DEBUG_DIR: '/x/debug' };

test('the debug folder is on only for a live scratch copy of an invented person', () => {
  assert.equal(debugDir(), null, 'never under node --test');
  assert.equal(debugDir(COPY), '/x/debug');
  assert.equal(debugDir({ ...COPY, UULI_APP: '1' }), null, 'never in the app');
  assert.equal(debugDir({ ...COPY, UULI_SCAN_HOME: '' }), null, 'never without an invented home');
  assert.equal(debugDir({ ...COPY, UULI_AI_DEBUG_DIR: '' }), null);
  assert.equal(debugDir({ ...COPY, UULI_SANDBOX: '1' }), null);
});

test('a sort is told apart by where it was asked', () => {
  assert.equal(sortKindOf('sort', undefined), 'sort-watch');
  assert.equal(sortKindOf('change', 'at add (/a/lib/server/watch/path.ts:10:3)'), 'sort-box');
  assert.equal(sortKindOf('change', 'at plan (/a/lib/server/organize/plan.ts:4:1)'), null);
  assert.equal(sortKindOf('chat', 'at add (/a/lib/server/watch/path.ts:10:3)'), null);
});

/** A stand-in for an MCP server: keeps each registered callback by name. */
function fakeServer() {
  const tools = new Map<string, (args: unknown) => Promise<unknown>>();
  return {
    tools,
    registerTool(name: string, _config: unknown, cb: (args: unknown) => Promise<unknown>) {
      tools.set(name, cb);
    }
  };
}

test('with the folder off, a server is left exactly as it was', () => {
  const server = fakeServer();
  const before = server.registerTool;
  hearCalls(server as never, () => ({ before: () => null, after: () => assert.fail('heard') }));
  logConnectedTools(server as never);
  assert.equal(server.registerTool, before);
});

test('with the folder on, each call is logged and its result returned untouched', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'uuli-debug-'));
  const saved = { ...process.env };
  try {
    delete process.env.NODE_TEST_CONTEXT;
    delete process.env.UULI_SANDBOX;
    delete process.env.UULI_APP;
    Object.assign(process.env, {
      UULI_HOME: join(dir, 'uuli'),
      UULI_SCAN_HOME: join(dir, 'home'),
      UULI_AI_DEBUG_DIR: join(dir, 'debug')
    });
    const simultaneous = fakeServer();
    const verdicts: Record<string, string | null> = {};
    hearCalls(simultaneous as never, (tool) => ({
      before: () => {},
      after: () => {
        verdicts[tool] = callVerdict()?.reason ?? null;
      }
    }));
    const otherCall = Promise.withResolvers<void>();
    simultaneous.registerTool('change_item', {}, async () => {
      heardVerdict({ act: 'offer', reason: 'others-read' });
      await otherCall.promise;
    });
    simultaneous.registerTool('add_item', {}, async () => {
      heardVerdict({ act: 'act', reason: 'asked' });
      otherCall.resolve();
    });
    await Promise.all([
      simultaneous.tools.get('change_item')!({}),
      simultaneous.tools.get('add_item')!({})
    ]);
    assert.deepEqual(verdicts, { change_item: 'others-read', add_item: 'asked' });

    const server = fakeServer();
    logConnectedTools(server as never);
    const result = { content: [{ type: 'text', text: 'Three open items.' }] };
    server.registerTool('list_items', {}, async () => result);
    server.registerTool('broken', {}, async () => {
      throw new Error('no list');
    });
    assert.equal(await server.tools.get('list_items')!({ filter: 'invented' }), result);
    await assert.rejects(server.tools.get('broken')!({}), /no list/);
    logAsides({ chat: 'c1', line: 'what is due', shown: [], held: [] });
    logAsides({
      chat: 'c1',
      line: 'what is due',
      shown: [{ text: 'One note' }],
      held: [{ text: 'Another', why: 'one note at most' }]
    });

    const file = join(dir, 'debug', 'tools.jsonl');
    assert.equal(statSync(file).mode & 0o777, 0o600);
    const lines = readFileSync(file, 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
    assert.deepEqual(
      lines.map((l) => [l.tool, l.outcome, l.args]),
      [
        ['list_items', 'read', { filter: 'invented' }],
        ['broken', 'failed', {}]
      ]
    );
    assert.equal(lines[0].text, 'Three open items.');
    const asides = readFileSync(join(dir, 'debug', 'asides.jsonl'), 'utf8')
      .trim()
      .split('\n');
    assert.equal(asides.length, 1, 'an answer with no notes writes no line');
    assert.equal(JSON.parse(asides[0]).held[0].why, 'one note at most');
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
    rmSync(dir, { recursive: true, force: true });
  }
});
