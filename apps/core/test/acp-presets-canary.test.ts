// Tests for the declarative ACP preset manifest and the standalone ACP canary smoke runner.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
  ACP_PRESETS,
  ACP_PRESET_IDS,
  presetById,
  presetCategory,
  presetIcon,
  presetLoginPaths,
  presetRefreshPaths,
  presetSignInCommand,
  presetTier
} from '#lib/server/ai/acp/presets.ts';
import { aiEvents } from '#lib/server/diagnostic-ai.ts';

const execFileAsync = promisify(execFile);
const canaryScript = realpathSync(
  fileURLToPath(new URL('../../../scripts/acp-canary.mjs', import.meta.url))
);

test('ACP preset manifests are unique, complete and aligned with closed diagnostic categories', () => {
  const seen = new Set<string>();
  const validCategories = new Set(aiEvents['acp.failure'].shape.agent.options);
  for (const preset of ACP_PRESETS) {
    assert.ok(!seen.has(preset.id), `duplicate preset ${preset.id}`);
    seen.add(preset.id);
    assert.ok(preset.label.length > 0);
    assert.ok(validCategories.has(preset.category), `invalid category ${preset.category}`);
    assert.ok(['verified', 'community', 'experimental'].includes(preset.tier));
    assert.equal(presetById(preset.id), preset);
    assert.equal(presetCategory(preset.id), preset.category);
    assert.equal(presetTier(preset.id), preset.tier);
    assert.equal(presetIcon(preset.id), preset.icon);
    assert.equal(presetSignInCommand(preset.id), preset.signInCommand ?? null);
    for (const os of ['darwin', 'linux', 'win32'] as const) {
      assert.ok(Array.isArray(preset.args(os)));
      assert.ok(Array.isArray(preset.loginPaths(os)));
      assert.ok(Array.isArray(preset.refreshPaths(os)));
    }
  }
  assert.equal(ACP_PRESET_IDS.length, ACP_PRESETS.length);
  assert.equal(presetCategory('unknown'), 'acp-other');
  assert.equal(presetIcon('unknown'), 'plug');
  assert.equal(presetTier('goose'), 'community');
  assert.equal(presetTier('codex-acp'), 'community');
  assert.equal(presetTier('claude-agent-acp'), 'community');
  assert.deepEqual(presetLoginPaths('goose', 'darwin'), ['.config/goose']);
  assert.deepEqual(presetRefreshPaths('unknown', 'darwin'), []);
  assert.equal(presetRefreshPaths('gemini', 'darwin')[0]?.path, '.gemini/oauth_creds.json');
  assert.equal(presetRefreshPaths('codex-acp', 'darwin')[0]?.path, '.codex/auth.json');
  assert.equal(
    presetRefreshPaths('kiro-cli', 'darwin')[0]?.path,
    'Library/Application Support/kiro-cli/data.sqlite3'
  );
});

test(
  'acp-canary.mjs verifies HTTP and POSIX stdio MCP handshakes against mock ACP agents without leaking secrets',
  { skip: process.platform === 'win32' },
  async (t) => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'uuli-canary-test-')));
    t.after(() => rmSync(dir, { recursive: true, force: true }));

    // 1. Mock HTTP-capable ACP CLI with noisy startup banner.
    const httpMock = join(dir, 'mock-http-acp.mjs');
    writeFileSync(
      httpMock,
      `
import { createInterface } from 'node:readline';
process.stdout.write('canary-secret-banner-do-not-print\\r\\n');
const rl = createInterface({ input: process.stdin });
rl.on('line', async (line) => {
  const f = JSON.parse(line);
  if (f.method === 'initialize') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: f.id,
      result: {
        protocolVersion: 1,
        agentInfo: { version: '4.2.0' },
        agentCapabilities: { mcpCapabilities: { http: true }, promptCapabilities: { image: true } }
      }
    }) + '\\n');
  } else if (f.method === 'session/new') {
    const srv = f.params.mcpServers[0];
    await fetch(srv.url, {
      method: 'POST',
      headers: { authorization: srv.headers[0].value, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} })
    });
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: f.id,
      result: { sessionId: 'http-sess', models: { availableModels: [{ modelId: 'm1' }, { modelId: 'm2' }] } }
    }) + '\\n');
  }
});
`,
      { mode: 0o700 }
    );

    const httpRun = await execFileAsync(process.execPath, [
      canaryScript,
      '--json',
      '--strict',
      '--binary',
      process.execPath,
      '--args',
      httpMock
    ]);
    assert.ok(!httpRun.stdout.includes('canary-secret-banner'));
    const httpReport = JSON.parse(httpRun.stdout);
    assert.equal(httpReport.rows.length, 1);
    assert.equal(httpReport.rows[0].status, 'pass');
    assert.equal(httpReport.rows[0].transport, 'http');
    assert.equal(httpReport.rows[0].httpVerified, true);
    assert.equal(httpReport.rows[0].startupNoise, true);
    assert.equal(httpReport.rows[0].version, '4.2.0');
    assert.equal(httpReport.rows[0].modelCount, 2);

    // 2. Mock stdio-only ACP CLI connecting through Uuli's stdio-helper.mjs.
    const stdioMock = join(dir, 'mock-stdio-acp.mjs');
    writeFileSync(
      stdioMock,
      `
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
const rl = createInterface({ input: process.stdin });
rl.on('line', async (line) => {
  const f = JSON.parse(line);
  if (f.method === 'initialize') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: f.id,
      result: {
        protocolVersion: 1,
        agentInfo: { version: '1.0.0' },
        agentCapabilities: { mcpCapabilities: { http: false } }
      }
    }) + '\\n');
  } else if (f.method === 'session/new') {
    const srv = f.params.mcpServers[0];
    const child = spawn(srv.command, srv.args, { stdio: ['pipe', 'pipe', 'ignore'] });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }) + '\\n');
    await new Promise((resolve) => {
      let buf = '';
      child.stdout.on('data', (d) => {
        buf += d.toString('utf8');
        if (buf.includes('\\n')) resolve();
      });
    });
    child.kill();
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: f.id,
      result: { sessionId: 'stdio-sess' }
    }) + '\\n');
  }
});
`,
      { mode: 0o700 }
    );

    const stdioRun = await execFileAsync(process.execPath, [
      canaryScript,
      '--json',
      '--strict',
      '--binary',
      process.execPath,
      '--args',
      stdioMock
    ]);
    const stdioReport = JSON.parse(stdioRun.stdout);
    assert.equal(stdioReport.rows[0].status, 'pass');
    assert.equal(stdioReport.rows[0].transport, 'stdio');
    assert.equal(stdioReport.rows[0].stdioVerified, true);
    assert.equal(stdioReport.summary.status, 'passed');

    // 3. Sentinel env var and real HOME profile file must be inaccessible to probed CLIs.
    const fakeRealHome = realpathSync(mkdtempSync(join(tmpdir(), 'uuli-canary-realhome-')));
    t.after(() => rmSync(fakeRealHome, { recursive: true, force: true }));
    const sentinelFile = join(fakeRealHome, 'private-profile.txt');
    writeFileSync(sentinelFile, 'top-secret-profile-data', { mode: 0o600 });

    const isolationMock = join(dir, 'mock-isolation-acp.mjs');
    writeFileSync(
      isolationMock,
      `
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
const rl = createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const f = JSON.parse(line);
  if (f.method === 'initialize') {
    const sawEnv = Boolean(process.env.CANARY_SENTINEL_SECRET);
    const sameHome = process.env.HOME === ${JSON.stringify(fakeRealHome)};
    let sawRealProfile = false;
    try {
      readFileSync(${JSON.stringify(sentinelFile)}, 'utf8');
      sawRealProfile = true;
    } catch {
      // Expected on sandboxed macOS; disposable HOME also prevents discovery.
    }
    const leaked = sawEnv || sameHome || (process.platform === 'darwin' && sawRealProfile);
    if (leaked) {
      process.stdout.write(JSON.stringify({
        jsonrpc: '2.0',
        id: f.id,
        error: { code: -32603, message: 'isolation failed' }
      }) + '\\n');
      return;
    }
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: f.id,
      result: { protocolVersion: 1, agentCapabilities: {} }
    }) + '\\n');
  } else if (f.method === 'session/new') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: f.id,
      result: { sessionId: 'isolated-ok' }
    }) + '\\n');
  }
});
`,
      { mode: 0o700 }
    );
    const isolatedRun = await execFileAsync(
      process.execPath,
      [canaryScript, '--json', '--strict', '--binary', process.execPath, '--args', isolationMock],
      {
        env: {
          ...process.env,
          HOME: fakeRealHome,
          CANARY_SENTINEL_SECRET: 'do-not-leak-secret'
        }
      }
    );
    const isolatedReport = JSON.parse(isolatedRun.stdout);
    assert.equal(isolatedReport.rows[0].status, 'pass');
    assert.ok(!isolatedRun.stdout.includes('do-not-leak-secret'));
    assert.ok(!isolatedRun.stdout.includes('top-secret-profile-data'));

    // 4. Failing mock must exit non-zero under --strict.
    const failingMock = join(dir, 'mock-failing-acp.mjs');
    writeFileSync(
      failingMock,
      `
import { createInterface } from 'node:readline';
const rl = createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const f = JSON.parse(line);
  process.stdout.write(JSON.stringify({
    jsonrpc: '2.0',
    id: f.id,
    error: { code: -32603, message: 'broken agent' }
  }) + '\\n');
});
`,
      { mode: 0o700 }
    );
    let strictFailed = false;
    try {
      await execFileAsync(process.execPath, [
        canaryScript,
        '--json',
        '--strict',
        '--binary',
        process.execPath,
        '--args',
        failingMock
      ]);
    } catch (err) {
      strictFailed = true;
      const out = JSON.parse((err as { stdout: string }).stdout);
      assert.equal(out.summary.status, 'failed');
      assert.equal(out.summary.failed, 1);
    }
    assert.equal(strictFailed, true);

    // 5. Zero-install run reports "Not tested" explicitly.
    const emptyJsonRun = await execFileAsync(
      process.execPath,
      [canaryScript, '--json', '--strict'],
      {
        env: { ...process.env, PATH: '' }
      }
    );
    const emptyJson = JSON.parse(emptyJsonRun.stdout);
    assert.deepEqual(emptyJson.summary, {
      tested: 0,
      passed: 0,
      failed: 0,
      status: 'not_tested'
    });
    const emptyMdRun = await execFileAsync(
      process.execPath,
      [canaryScript, '--markdown', '--strict'],
      { env: { ...process.env, PATH: '' } }
    );
    assert.match(emptyMdRun.stdout, /Not tested/);
  }
);
