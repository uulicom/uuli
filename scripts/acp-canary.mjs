#!/usr/bin/env node
// Pre-release and nightly ACP real-CLI canary smoke runner.
// Probes installed ACP CLIs in an isolated disposable profile with an allowlisted
// environment (and macOS sandbox-exec isolation), zero user data, and a closed scorecard.
import { spawn } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import {
  accessSync,
  chmodSync,
  constants,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { delimiter, dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HELPER_SCRIPT = realpathSync(
  fileURLToPath(new URL('../apps/core/src/lib/server/ai/acp/stdio-helper.mjs', import.meta.url))
);
const HELPER_NODE = realpathSync(process.execPath);

const PRESETS = [
  {
    id: 'agy',
    label: 'Antigravity',
    tier: 'verified',
    args: () => [
      'acp',
      '--stdio',
      '--process-per-session',
      '--disable-telemetry',
      '--include-default-customizations=false',
      '--sandbox'
    ]
  },
  { id: 'opencode', label: 'OpenCode', tier: 'verified', args: () => ['acp'] },
  { id: 'cursor-agent', label: 'Cursor', tier: 'verified', args: () => ['acp'] },
  { id: 'gemini', label: 'Gemini CLI', tier: 'verified', args: () => ['--acp'] },
  {
    id: 'kiro-cli',
    label: 'Kiro',
    tier: 'verified',
    args: (os) => (os === 'darwin' ? ['acp', '--agent-engine', 'v2'] : ['acp'])
  },
  {
    id: 'muse',
    label: 'Muse Code',
    tier: 'verified',
    args: () => [
      'acp',
      '--no-session-log',
      '--disable-shell',
      '--disable-write',
      '--trust-workspace',
      '--contributor-mode',
      'off',
      '-c',
      'telemetry.enabled=false',
      '-c',
      'tools.web_search.mode="off"',
      '-c',
      'tools.web_fetch.enabled=false'
    ]
  },
  { id: 'pi', label: 'Pi', tier: 'verified', args: () => ['acp'] },
  { id: 'goose', label: 'Goose', tier: 'community', args: () => ['acp'] },
  { id: 'codex-acp', label: 'Codex ACP', tier: 'community', args: () => [] },
  { id: 'claude-agent-acp', label: 'Claude ACP', tier: 'community', args: () => [] }
];

function parseCli(argv) {
  const opts = {
    presets: null,
    binary: null,
    args: [],
    timeoutMs: 25_000,
    json: false,
    markdown: false,
    strict: false
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') opts.json = true;
    else if (a === '--markdown') opts.markdown = true;
    else if (a === '--strict') opts.strict = true;
    else if (a === '--preset' && argv[i + 1]) {
      opts.presets = argv[++i]
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    } else if (a === '--binary' && argv[i + 1]) {
      opts.binary = argv[++i];
    } else if (a === '--args' && argv[i + 1]) {
      opts.args = argv[++i]
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    } else if (a === '--timeout' && argv[i + 1]) {
      const n = Number(argv[++i]);
      if (Number.isFinite(n) && n >= 1000 && n <= 120_000) opts.timeoutMs = n;
    }
  }
  return opts;
}

function findInPath(cmd) {
  const dirs = (process.env.PATH ?? '').split(delimiter).filter((d) => isAbsolute(d));
  const ext = process.platform === 'win32' ? '.exe' : '';
  for (const dir of dirs) {
    const full = join(dir, cmd + ext);
    try {
      accessSync(full, constants.X_OK);
      return realpathSync(full);
    } catch {
      // Not present in this directory.
    }
  }
  return null;
}

function isAuthError(err) {
  if (!err || typeof err !== 'object') return false;
  if (err.code === -32000) return true;
  const text = [err.message, err.data?.message, err.data?.reason]
    .filter((v) => typeof v === 'string')
    .join(' ');
  return /\b(?:unauthenticated|unauthorized|not logged in|login required|sign in|authentication required|auth(?:entication)? failed|invalid api key|missing api key|no credentials|token expired)\b/i.test(
    text
  );
}

function sanitizeVersion(value) {
  if (typeof value !== 'string') return '';
  return /^v?\d+(?:\.\d+){1,4}(?:[+-][a-z\d.-]+)?$/i.test(value) && value.length <= 64 ? value : '';
}

function countModels(session) {
  const options = Array.isArray(session?.configOptions) ? session.configOptions : [];
  const cfg = options.find((o) => o && o.category === 'model' && o.type === 'select');
  const raw = cfg ? cfg.options : session?.models?.availableModels;
  if (!Array.isArray(raw)) return 0;
  return raw.flatMap((o) => (Array.isArray(o?.options) ? o.options : [o])).length;
}

function handleProbeMcp(message, markReady) {
  if (!message || typeof message !== 'object' || message.jsonrpc !== '2.0') return null;
  if (message.id === undefined) return null;
  if (message.method === 'initialize') {
    const v = message.params?.protocolVersion;
    return {
      jsonrpc: '2.0',
      id: message.id,
      result: {
        protocolVersion:
          typeof v === 'string' &&
          ['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25'].includes(v)
            ? v
            : '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'uuli-local', version: '1' }
      }
    };
  }
  if (message.method === 'ping') return { jsonrpc: '2.0', id: message.id, result: {} };
  if (message.method === 'tools/list') {
    markReady();
    return { jsonrpc: '2.0', id: message.id, result: { tools: [] } };
  }
  return {
    jsonrpc: '2.0',
    id: message.id,
    error: { code: -32600, message: 'Probe only' }
  };
}

async function startHttpProbe() {
  const token = randomBytes(24).toString('hex');
  const expected = Buffer.from('Bearer ' + token);
  let ready = false;
  const server = createHttpServer((req, res) => {
    if (req.method !== 'POST' || req.url !== '/mcp/probe') {
      res.writeHead(404).end();
      return;
    }
    const auth = Buffer.from(req.headers.authorization ?? '');
    if (auth.length !== expected.length || !timingSafeEqual(auth, expected)) {
      res.writeHead(401).end();
      return;
    }
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      try {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        const reply = handleProbeMcp(body, () => {
          ready = true;
        });
        if (!reply) {
          res.writeHead(202).end();
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(reply));
      } catch {
        res.writeHead(400).end();
      }
    });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address();
  return {
    get ready() {
      return ready;
    },
    mcpServer: {
      type: 'http',
      name: 'uuli-local',
      url: `http://127.0.0.1:${addr.port}/mcp/probe`,
      headers: [{ name: 'Authorization', value: 'Bearer ' + token }]
    },
    close: () => server.close()
  };
}

async function startPosixStdioProbe() {
  if (process.platform === 'win32') return null;
  const sockDir = realpathSync(mkdtempSync(join('/tmp', 'uuli-c-')));
  chmodSync(sockDir, 0o700);
  const sockPath = join(sockDir, 'm.sock');
  const tokPath = join(sockDir, 'm.tok');
  const token = randomBytes(32).toString('hex');
  writeFileSync(tokPath, token, { mode: 0o600 });
  let ready = false;
  const clients = new Set();
  const server = createNetServer((socket) => {
    clients.add(socket);
    let authed = false;
    let buf = '';
    socket.setEncoding('utf8');
    socket.on('close', () => clients.delete(socket));
    socket.on('error', () => socket.destroy());
    socket.on('data', (chunk) => {
      buf += chunk;
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx).replace(/\r$/, '');
        buf = buf.slice(idx + 1);
        if (!authed) {
          if (
            !/^[a-f0-9]{64}$/.test(line) ||
            !timingSafeEqual(Buffer.from(line), Buffer.from(token))
          )
            return socket.destroy();
          authed = true;
          continue;
        }
        try {
          const msg = JSON.parse(line);
          const reply = handleProbeMcp(msg, () => {
            ready = true;
          });
          if (reply && !socket.destroyed) socket.write(JSON.stringify(reply) + '\n');
        } catch {
          return socket.destroy();
        }
      }
    });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(sockPath, () => {
      try {
        chmodSync(sockPath, 0o600);
      } catch {
        // Ignore on filesystems without chmod on sockets.
      }
      resolve();
    });
  });
  return {
    sockDir,
    get ready() {
      return ready;
    },
    mcpServer: {
      name: 'uuli-local',
      command: HELPER_NODE,
      args: [HELPER_SCRIPT, sockPath],
      env: []
    },
    close: () => {
      for (const s of clients) s.destroy();
      server.close();
      rmSync(sockDir, { recursive: true, force: true });
    }
  };
}

function allowlistedEnv(scratch) {
  const home = join(scratch, 'home');
  const config = join(scratch, 'config');
  const cache = join(scratch, 'cache');
  const data = join(scratch, 'data');
  for (const dir of [home, config, cache, data]) mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (process.platform === 'win32') {
    return {
      USERPROFILE: home,
      HOME: home,
      TEMP: scratch,
      TMP: scratch,
      APPDATA: config,
      LOCALAPPDATA: data,
      PATH: process.env.SystemRoot
        ? `${process.env.SystemRoot}\\System32;${process.env.SystemRoot}`
        : '',
      SystemRoot: process.env.SystemRoot ?? ''
    };
  }
  return {
    HOME: home,
    TMPDIR: scratch,
    XDG_CONFIG_HOME: config,
    XDG_CACHE_HOME: cache,
    XDG_DATA_HOME: data,
    PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
    LANG: process.env.LANG ?? 'C.UTF-8',
    TERM: 'dumb'
  };
}

function isolatedCommand(binary, args, scratch, stdioProbe) {
  const target = realpathSync(binary);
  if (process.platform !== 'darwin') {
    return { file: target, args };
  }
  const realHome = realpathSync(homedir());
  const readTargets = [target, HELPER_SCRIPT];
  const resolvedArgs = [...args];
  if (resolvedArgs[0] && isAbsolute(resolvedArgs[0]) && /\.[cm]?js$/i.test(resolvedArgs[0])) {
    try {
      const script = realpathSync(resolvedArgs[0]);
      resolvedArgs[0] = script;
      readTargets.push(script);
    } catch {
      // Leave unresolved paths rejected by sandbox.
    }
  }
  const constraints = [
    '(version 1)',
    '(allow default)',
    '(deny process-exec file-write*)',
    '(deny file-read* (subpath "/Users") (subpath "/Volumes") (subpath "/private/tmp") (subpath "/private/var/folders") (subpath (param "REAL_HOME")))',
    '(allow file-write* file-read* (subpath (param "PRIVATE")) (literal "/dev/null"))',
    '(allow process-exec file-read* (literal (param "PROGRAM")))',
    '(allow process-exec file-read* (literal (param "BRIDGE_NODE")))'
  ];
  const params = [
    '-D',
    'REAL_HOME=' + realHome,
    '-D',
    'PRIVATE=' + scratch,
    '-D',
    'PROGRAM=' + target,
    '-D',
    'BRIDGE_NODE=' + HELPER_NODE
  ];
  const meta = new Set(['/Users']);
  for (const p of [target, HELPER_NODE, ...readTargets]) {
    let dir = dirname(p);
    while (dir && dir !== '/' && dir !== '.') {
      meta.add(dir);
      const next = dirname(dir);
      if (next === dir) break;
      dir = next;
    }
  }
  let metaIdx = 0;
  for (const dir of meta) {
    const key = 'META' + metaIdx++;
    params.push('-D', key + '=' + dir);
    constraints.push(`(allow file-read-metadata (literal (param "${key}")))`);
  }
  for (const [i, file] of readTargets.entries()) {
    const key = 'READ' + i;
    params.push('-D', key + '=' + file);
    constraints.push(`(allow file-read* (literal (param "${key}")))`);
  }
  if (stdioProbe?.sockDir) {
    params.push('-D', 'BRIDGE_SOCK=' + stdioProbe.sockDir);
    constraints.push('(allow file-write* file-read* (subpath (param "BRIDGE_SOCK")))');
  }
  return {
    file: '/usr/bin/sandbox-exec',
    args: [...params, '-p', constraints.join('\n'), target, ...resolvedArgs]
  };
}

async function probeTarget({ id, label, tier, binary, args, timeoutMs }) {
  const started = performance.now();
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'uuli-acp-canary-')));
  chmodSync(scratch, 0o700);
  const httpProbe = await startHttpProbe();
  const stdioProbe = await startPosixStdioProbe();
  let stage = 'start';
  let sawStartupNoise = false;
  let version = '';
  let protocolVersion = null;
  let images = false;
  let modelCount = 0;
  let transport = 'none';
  let httpVerified = false;
  let stdioVerified = false;
  let status = 'failed';
  let child = null;

  try {
    const env = allowlistedEnv(scratch);
    const launch = isolatedCommand(binary, args, scratch, stdioProbe);
    child = spawn(launch.file, launch.args, {
      cwd: scratch,
      env,
      stdio: ['pipe', 'pipe', 'ignore']
    });

    let pending = '';
    let receivedFrame = false;
    let nextId = 0;
    let waiting = null;

    const killChild = () => {
      if (child && !child.killed) {
        try {
          child.kill('SIGTERM');
        } catch {
          // Already exited.
        }
      }
    };

    const timer = setTimeout(() => {
      if (waiting) {
        const w = waiting;
        waiting = null;
        w.reject(new Error('timeout'));
      }
      killChild();
    }, timeoutMs);

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      pending += chunk;
      let idx;
      while ((idx = pending.indexOf('\n')) >= 0) {
        const line = pending.slice(0, idx).replace(/\r$/, '');
        pending = pending.slice(idx + 1);
        if (!line.trim()) continue;
        let frame = null;
        try {
          frame = JSON.parse(line);
        } catch {
          if (!receivedFrame) {
            sawStartupNoise = true;
            continue;
          }
          killChild();
          return;
        }
        if (!frame || typeof frame !== 'object' || frame.jsonrpc !== '2.0') {
          if (!receivedFrame) {
            sawStartupNoise = true;
            continue;
          }
          killChild();
          return;
        }
        receivedFrame = true;
        if (frame.method) {
          if ('id' in frame && child.stdin.writable) {
            child.stdin.write(
              JSON.stringify({
                jsonrpc: '2.0',
                id: frame.id,
                error: { code: -32601, message: 'No tools during canary probe' }
              }) + '\n'
            );
          }
          continue;
        }
        if (waiting && waiting.id === frame.id) {
          const w = waiting;
          waiting = null;
          if (frame.error) {
            if (isAuthError(frame.error)) stage = 'auth';
            w.reject(new Error('rpc-error'));
          } else {
            w.resolve(frame.result ?? {});
          }
        }
      }
    });

    child.once('exit', () => {
      if (waiting) {
        const w = waiting;
        waiting = null;
        w.reject(new Error('exit'));
      }
    });
    child.once('error', () => {
      if (waiting) {
        const w = waiting;
        waiting = null;
        w.reject(new Error('spawn'));
      }
    });

    const request = (method, params) =>
      new Promise((resolve, reject) => {
        const reqId = ++nextId;
        waiting = { id: reqId, resolve, reject };
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: reqId, method, params }) + '\n');
      });

    try {
      stage = 'initialize';
      const init = await request('initialize', {
        protocolVersion: 1,
        clientCapabilities: {},
        clientInfo: { name: 'Uuli-Canary', version: '1' }
      });
      protocolVersion = typeof init.protocolVersion === 'number' ? init.protocolVersion : null;
      if (protocolVersion !== 1) throw new Error('protocol-mismatch');
      version = sanitizeVersion(init.agentInfo?.version);
      const caps = init.agentCapabilities ?? {};
      images = caps.promptCapabilities?.image === true;
      const advertisesHttp = caps.mcpCapabilities?.http === true;

      stage = 'session';
      const mcpServers = advertisesHttp
        ? [httpProbe.mcpServer]
        : stdioProbe
          ? [stdioProbe.mcpServer]
          : [];
      const session = await request('session/new', { cwd: scratch, mcpServers });
      if (typeof session.sessionId !== 'string' || !session.sessionId)
        throw new Error('missing-session');
      modelCount = countModels(session);
      httpVerified = httpProbe.ready;
      stdioVerified = stdioProbe?.ready === true;
      transport = advertisesHttp ? 'http' : stdioVerified ? 'stdio' : 'none';
      status = 'pass';
    } catch (err) {
      if (err instanceof Error && err.message === 'timeout') status = 'timeout';
      else if (stage === 'auth') status = 'auth_required';
      else status = `failed_${stage}`;
    } finally {
      clearTimeout(timer);
      killChild();
    }
  } finally {
    httpProbe.close();
    stdioProbe?.close();
    rmSync(scratch, { recursive: true, force: true });
  }

  return {
    preset: id,
    label,
    tier,
    installed: true,
    os: process.platform,
    status,
    version,
    protocolVersion,
    transport,
    httpVerified,
    stdioVerified,
    images,
    modelCount,
    startupNoise: sawStartupNoise,
    ms: Math.round(performance.now() - started)
  };
}

function summarize(rows) {
  const installed = rows.filter((r) => r.installed);
  const passed = installed.filter((r) => r.status === 'pass').length;
  const failed = installed.length - passed;
  const status = installed.length === 0 ? 'not_tested' : failed > 0 ? 'failed' : 'passed';
  return { tested: installed.length, passed, failed, status };
}

function renderMarkdown(rows, summary) {
  const statusLine =
    summary.status === 'not_tested'
      ? '**Status: Not tested** (0 installed ACP CLIs found on this runner)'
      : summary.status === 'failed'
        ? `**Status: Failed** (${summary.passed}/${summary.tested} installed ACP CLIs passed)`
        : `**Status: Passed** (${summary.passed}/${summary.tested} installed ACP CLIs passed)`;
  const header = [
    '### ACP Canary Scorecard',
    '',
    statusLine,
    '',
    '| Agent | Tier | Installed | Status | Transport | Verified MCP | Version | Models | Noise | Time |',
    '| --- | --- | --- | --- | --- | --- | --- | ---: | --- | ---: |'
  ];
  const body = rows.map((r) => {
    const verified =
      r.transport === 'http'
        ? r.httpVerified
          ? 'yes'
          : 'advertised'
        : r.transport === 'stdio'
          ? r.stdioVerified
            ? 'yes'
            : 'no'
          : 'no';
    return `| ${r.label} (\`${r.preset}\`) | ${r.tier} | ${r.installed ? 'yes' : 'no'} | ${r.status} | ${r.transport} | ${verified} | ${r.version || 'n/a'} | ${r.modelCount} | ${r.startupNoise ? 'yes' : 'no'} | ${r.ms} ms |`;
  });
  return [...header, ...body].join('\n');
}

async function main() {
  const opts = parseCli(process.argv.slice(2));
  const rows = [];

  if (opts.binary) {
    rows.push(
      await probeTarget({
        id: 'custom',
        label: 'Custom ACP',
        tier: 'experimental',
        binary: opts.binary,
        args: opts.args,
        timeoutMs: opts.timeoutMs
      })
    );
  } else {
    const selected = opts.presets ? PRESETS.filter((p) => opts.presets.includes(p.id)) : PRESETS;
    for (const preset of selected) {
      const binary = findInPath(preset.id);
      if (!binary) {
        rows.push({
          preset: preset.id,
          label: preset.label,
          tier: preset.tier,
          installed: false,
          os: process.platform,
          status: 'not_installed',
          version: '',
          protocolVersion: null,
          transport: 'none',
          httpVerified: false,
          stdioVerified: false,
          images: false,
          modelCount: 0,
          startupNoise: false,
          ms: 0
        });
        continue;
      }
      rows.push(
        await probeTarget({
          id: preset.id,
          label: preset.label,
          tier: preset.tier,
          binary,
          args: preset.args(process.platform),
          timeoutMs: opts.timeoutMs
        })
      );
    }
  }

  const summary = summarize(rows);

  if (opts.json) {
    process.stdout.write(JSON.stringify({ os: process.platform, summary, rows }, null, 2) + '\n');
  } else if (opts.markdown) {
    process.stdout.write(renderMarkdown(rows, summary) + '\n');
  } else {
    for (const r of rows) {
      process.stdout.write(
        `${r.preset.padEnd(18)} ${r.status.padEnd(15)} transport=${r.transport.padEnd(5)} models=${String(r.modelCount).padEnd(3)} ${r.ms}ms\n`
      );
    }
    if (summary.status === 'not_tested') {
      process.stdout.write('Not tested (0 installed ACP CLIs found)\n');
    }
  }

  if (opts.strict && summary.failed > 0) {
    process.exit(1);
  }
}

await main();
