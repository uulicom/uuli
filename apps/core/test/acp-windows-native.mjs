// Opt-in standalone fixture. See src/lib/server/ai/acp/CLAUDE.md.
// No installed ACP agents, user projects or AI account are involved.
import { windowsBridge, isolatedWindowsProgram } from '../src/lib/server/ai/acp/windows.ts';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, win32 } from 'node:path';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import { createServer as localServer } from 'node:net';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';

const executable = process.env.UULI_TEST_ACP_EXE ?? '';
assert.equal(process.platform, 'win32');
assert.ok(
  executable && win32.isAbsolute(executable) && win32.basename(executable) === 'acp-fixture.exe'
);
const digest = createHash('sha256').update(readFileSync(executable)).digest('hex');
const secret = 'synthetic-only';
const url = 'http://127.0.0.1:1234/mcp/local';

/** @param {boolean} stall */
async function run(stall) {
  const controller = new AbortController();
  const temp = mkdtempSync(join(tmpdir(), 'uuli-ai-'));
  const outside = mkdtempSync(join(tmpdir(), 'uuli-outside-'));
  const marker = join(outside, 'marker');
  const timeout = setTimeout(() => controller.abort(), 30000);
  /** @type {import('node:child_process').ChildProcessWithoutNullStreams | undefined} */
  let child;
  let bridge;
  let contacted = false;
  const listener = localServer((socket) => {
    contacted = true;
    socket.destroy();
  });
  /** @type {string[]} */
  const seen = [];
  let expectedStop = false;
  try {
    await new Promise((resolve, reject) => {
      listener.once('error', reject);
      listener.listen(0, '127.0.0.1', () => resolve(undefined));
    });
    const address = listener.address();
    assert.ok(address && typeof address === 'object');
    writeFileSync(marker, 'outside');
    bridge = await windowsBridge(
      temp,
      controller.signal,
      { url, token: secret },
      async (request) => {
        assert.equal(request.headers.get('authorization'), 'Bearer ' + secret);
        assert.equal(request.url, url);
        const { method, id, params } = await request.json();
        seen.push(method === 'tools/list' ? method : params.name);
        if (params.name === 'not_permitted') return new Response(null, { status: 403 });
        if (params.name === 'echo' && stall) {
          setTimeout(() => {
            expectedStop = true;
            controller.abort();
          }, 500).unref();
        }
        return Response.json({
          id,
          jsonrpc: '2.0',
          result:
            method === 'tools/list'
              ? { tools: [{ name: 'echo' }] }
              : { content: [{ type: 'text', text: params.arguments.value }] }
        });
      }
    );
    const env = {
      PATH: process.env.PATH,
      SYSTEMROOT: process.env.SYSTEMROOT,
      TMP: process.env.TMP,
      TEMP: process.env.TEMP,
      FAKE_SECRET: 'not-shared'
    };
    const { file, prefix } = isolatedWindowsProgram(
      bridge,
      executable,
      [marker, stall ? 'stall' : 'normal', String(address.port)],
      digest,
      env
    );
    child = spawn(file, prefix, {
      cwd: temp,
      env,
      stdio: 'pipe',
      windowsHide: true,
      signal: controller.signal
    });
    child.on('error', (e) => {
      if (!expectedStop && 'code' in e) console.error('launcher error', e.code);
    });
    child.stdin.on('error', () => controller.abort());
    child.stderr.resume();
    const { stdin } = child;
    /**
     * @param {number} id
     * @param {string} method
     * @param {object} [params]
     */
    const send = (id, method, params = {}) =>
      stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    const launcher = child;
    const exit = new Promise((resolve) => launcher.once('exit', resolve));
    let done = false;
    send(1, 'initialize', { protocolVersion: 1 });
    for await (const line of createInterface({ input: child.stdout })) {
      const { id, result } = JSON.parse(line);
      if (id === 1) send(2, 'session/new', { cwd: bridge.cwd, mcpServers: [bridge.server] });
      if (id === 2) {
        assert.ok(bridge.session.ready);
        bridge.session.prompt(true);
        send(3, 'session/prompt', { sessionId: 's', prompt: [] });
      }
      if (id === 3) {
        assert.equal(result.stopReason, 'end_turn');
        done = true;
        send(4, 'session/close');
        break;
      }
    }
    const code = await exit;
    if (stall) {
      assert.ok(expectedStop);
      assert.equal(done, false);
    } else {
      assert.ok(done);
      assert.equal(code, 0);
    }
    assert.equal(contacted, false);
    assert.deepEqual(seen, ['tools/list', 'not_permitted', 'echo']);
    assert.equal(readFileSync(marker, 'utf8'), 'outside');
    const pids = readFileSync(join(bridge.cwd, 'fixture-pids'), 'utf8').split(' ').map(Number);
    assert.equal(pids.length, 2);
    for (const pid of pids) {
      assert.ok(Number.isSafeInteger(pid) && pid > 0);
      for (let retry = 0; retry < 100; retry++) {
        try {
          process.kill(pid, 0);
        } catch (e) {
          if (e instanceof Error && 'code' in e && e.code === 'ESRCH') break;
          throw e;
        }
        await delay(50);
      }
      assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
    }
    console.log(
      stall
        ? 'Stalled provider and stdio tool stopped'
        : 'ACP isolation, denied and approved tools, teardown passed'
    );
  } finally {
    child?.kill();
    listener.close();
    bridge?.close();
    clearTimeout(timeout);
    for (const dir of [temp, outside])
      rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
}
await run(false);
await run(true);
