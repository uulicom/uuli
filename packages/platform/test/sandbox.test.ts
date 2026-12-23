// The sandbox: a test, the eval or a hand-check server runs on a real Mac but never touches the
// person's own things. Every process start here is caught and sent to a program that does not
// exist, so even a broken refusal runs nothing: no `security`, no `id`. The core's sandbox test
// proves the same refusals in a process started with only the setting, outside node --test.
import { test, mock, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { ChildProcess } from 'node:child_process';
import dns from 'node:dns';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

/** What Node's own `ChildProcess.prototype.spawn` is given: the program and its whole argv. */
interface Start {
  file: string;
  args: string[];
}

// Every process Node starts (spawn, execFile, exec, fork) goes through this one method, which the
// public types leave out.
const proto = ChildProcess.prototype as unknown as {
  spawn(this: ChildProcess, start: Start): unknown;
};
const MISSING = '/nonexistent/uuli-sandbox-test';

/** Records each program the test starts, and starts a missing one in its place. */
function catchStarts(t: TestContext): string[] {
  const started: string[] = [];
  const real = proto.spawn;
  t.mock.method(proto, 'spawn', function (this: ChildProcess, start: Start) {
    started.push(start.file);
    const out = real.call(this, { ...start, file: MISSING, args: [MISSING] });
    // The missing program never reads its stdin, so a write to it fails; that is expected here.
    this.stdin?.on('error', () => {});
    return out;
  });
  return started;
}

test('node --test alone turns the sandbox on', async () => {
  const { isSandboxed } = await import('../src/sandbox.ts');
  assert.equal(isSandboxed({ NODE_TEST_CONTEXT: 'child-v8' }), true);
  assert.equal(isSandboxed(), true, 'this file runs under node --test');
});

test('an explicit sandbox setting turns the sandbox on outside node --test', async () => {
  const { isSandboxed } = await import('../src/sandbox.ts');
  assert.equal(isSandboxed({ UULI_SANDBOX: '1' }), true);
});

test('any other value of the setting, or none, leaves the sandbox off', async () => {
  const { isSandboxed } = await import('../src/sandbox.ts');
  assert.equal(isSandboxed({}), false);
  for (const value of ['0', 'true', ''])
    assert.equal(isSandboxed({ UULI_SANDBOX: value }), false, `UULI_SANDBOX=${value}`);
});

test('in a sandbox secrets are kept in memory and the system keychain is never run', async (t) => {
  const started = catchStarts(t);
  const { deleteSecret, readSecret, saveSecret, secretStore, useSecretStore } =
    await import('../src/index.ts');
  const { memorySecrets } = await import('../src/index.ts');
  useSecretStore(memorySecrets(), 'ai.uuli.project.dev');
  assert.notEqual(secretStore({ service: 'ai.uuli.project.dev', account: 'example' }), null);
  useSecretStore(null);
  const id = { service: 'ai.uuli.sandbox-test', account: 'sandbox' };
  assert.notEqual(secretStore(), null, 'a store in place of the keychain');
  assert.equal(await saveSecret({ ...id, label: 'Sandbox test' }, 'kept'), true);
  assert.equal(await readSecret(id), 'kept');
  assert.equal(await deleteSecret(id), true);
  assert.equal(await readSecret(id), null);
  assert.deepEqual(started, [], 'no process started');
});

test("in a sandbox the account's full name is never read", async (t) => {
  const started = catchStarts(t);
  const { accountFullName, isUnavailable } = await import('../src/index.ts');
  const name = await accountFullName();
  assert.ok(isUnavailable(name), `answered ${JSON.stringify(name)}`);
  assert.deepEqual(started, [], 'no process started');
});

test('in a sandbox a request to any host but this Mac is refused before it leaves', async (t) => {
  const looked: string[] = [];
  // Node's fetch looks a name up through this function; it answers "not found" and sends nothing.
  t.mock.method(dns, 'lookup', (host: string, ...rest: unknown[]) => {
    looked.push(host);
    const done = rest.at(-1) as (err: Error) => void;
    done(Object.assign(new Error(`not looked up: ${host}`), { code: 'ENOTFOUND' }));
  });
  await import('../src/index.ts');
  await assert.rejects(fetch('http://uuli-probe.invalid/'), /no request leaves this computer/);
  assert.deepEqual(looked, [], 'no name looked up');
});

test('in a sandbox a request to this Mac still answers', async (t) => {
  await import('../src/index.ts');
  const server = createServer((_req, res) => res.end('here'));
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => server.close());
  const { port } = server.address() as AddressInfo;
  const res = await fetch(`http://127.0.0.1:${port}/`);
  assert.equal(await res.text(), 'here');
});

test('a secret goes to the keychain on stdin, never on the command line', async (t) => {
  // Windows writes through the native API. A process mock cannot intercept that call.
  if (process.platform !== 'darwin' && process.platform !== 'linux')
    return t.skip('Only the command line keyrings use stdin');
  const linux = process.platform === 'linux';
  // Outside a sandbox `saveSecret` reaches the system keychain. Every process start is caught,
  // and `runAction` is a stand-in that records what it was given, so nothing real is run.
  catchStarts(t);
  // This test exercises the macOS security CLI. Never let a host-specific
  // native store handle the synthetic slot while the sandbox is disabled.
  const platform = await import('../src/os.ts');
  mock.module('../src/os.ts', { exports: { ...platform, os: 'darwin' } });
  mock.module('../src/actions/secrets-windows.ts', {
    exports: { saveSecret: () => assert.fail('no native credential write in a CLI test') }
  });
  const calls: { file: string; args: string[]; input?: string }[] = [];
  mock.module('../src/actions/run.ts', {
    exports: {
      runAction: async (file: string, args: string[], opts: { input?: string } = {}) => {
        calls.push({ file, args, input: opts.input });
        return { ok: true, stdout: '', stderr: '', code: 0, timedOut: false };
      }
    }
  });
  t.after(() => mock.restoreAll());
  // A copy of the module of its own, so it takes the stand-in and starts with no store set.
  // TypeScript cannot follow a query string, so the copy is typed from the module itself.
  const fresh = '../src/actions/secrets.ts?stdin';
  const { saveSecret } = (await import(fresh)) as typeof import('../src/actions/secrets.ts');
  // The sandbox is read from the environment at each call: off for these saves, then back.
  const saved = { ...process.env };
  delete process.env.NODE_TEST_CONTEXT;
  delete process.env.UULI_SANDBOX;
  try {
    const id = { service: 'ai.uuli.sandbox-test', account: 'fictional', label: 'Uuli test' };
    assert.equal(await saveSecret(id, 'k-test'), true);
    if (linux) {
      // secret-tool reads a raw value from the pipe. Empty and NUL-containing values are invalid.
      assert.equal(await saveSecret(id, ''), false);
      assert.equal(await saveSecret(id, 'k\0test'), false);
    } else {
      // security -i has a command line limit, including the quoted and escaped value.
      assert.equal(await saveSecret(id, '"'.repeat(2048)), false);
      assert.equal(await saveSecret(id, 'é'.repeat(2048)), false);
      assert.equal(await saveSecret(id, 'x'.repeat(4070)), false);
    }
  } finally {
    Object.assign(process.env, saved);
  }
  assert.equal(calls.length, 1, 'one keychain call');
  const [call] = calls;
  assert.equal(call.file, linux ? '/usr/bin/secret-tool' : '/usr/bin/security');
  assert.ok(!call.args.some((a) => a.includes('k-test')), `argv: ${JSON.stringify(call.args)}`);
  if (linux) assert.equal(call.input, 'k-test');
  else assert.match(call.input ?? '', /-w "k-test"/);
});
