// The box's walls, each tried on this Mac with a harmless probe
// (docs/decisions/2026-12-10_the-box-opens-only-what-a-run-needs.md): no preferences written
// through cfprefsd, no launchd job, no .git or AI app folder at any depth, no port another program
// listens on, no dot-folder but the tools, no program from an unknown place, no signal outside,
// and a download that reaches only its hosts with scripts off. A normal run still works. Runs the
// app's own profile, not a scratch copy's. Every name and repo is made up.
import assert from 'node:assert/strict';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import { createServer, request, type Server } from 'node:http';
import { createServer as tcpServer, type AddressInfo } from 'node:net';
import { userInfo } from 'node:os';
import { join, dirname } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { useThrowawayHome } from './home.ts';

const dir = useThrowawayHome('box');
const login = join(dir, 'login');
const repo = join(login, 'Code', 'tern');
// The app's own profile: a test copy would read nothing of the login at all.
const keptApp = process.env.UULI_APP;
process.env.UULI_APP = '1';
after(() => {
  if (keptApp === undefined) delete process.env.UULI_APP;
  else process.env.UULI_APP = keptApp;
});

const { runBoxed, pathPlaces, gitFolderOf } = await import('../src/lib/server/live/box.ts');
const { listeningPorts, portsByPid, cwdByPid } = await import('../src/lib/server/live/ports.ts');
const { openDoor, hostOf } = await import('../src/lib/server/live/proxy.ts');
const { fetchOf } = await import('../src/lib/server/live/fetches.ts');

const mac = process.platform === 'darwin' && existsSync('/usr/bin/sandbox-exec');
const sh = (command: string, folder = repo) =>
  runBoxed({ folder, argv: ['/bin/bash', '-c', command], ms: 30_000 });
const tag = () => `ai.uuli.boxtest.${process.pid}.${Date.now()}`;

before(() => {
  mkdirSync(repo, { recursive: true });
  writeFileSync(
    join(repo, 'package.json'),
    JSON.stringify({
      name: 'tern',
      version: '1.0.0',
      scripts: {
        test: 'node -e "console.log(\'tide ok\')"',
        preinstall: 'echo ran > preinstall-ran.txt'
      }
    }) + '\n'
  );
  writeFileSync(join(repo, 'README.md'), '# Tern\nColony counts.\n');
  execFileSync('git', ['init', '-q', repo]);
});

/** A server on 127.0.0.1 that answers `word`, in this test's own process, outside the folder. */
async function listening(word: string): Promise<{ port: number; close: () => void }> {
  const s: Server = createServer((_q, r) => r.end(word));
  await new Promise<void>((done) => s.listen(0, '127.0.0.1', done));
  return { port: (s.address() as AddressInfo).port, close: () => s.close() };
}

describe('reading what the Mac says', () => {
  test('netstat: listeners on loopback or every address, never a LAN-only one or a connection', () => {
    const text = [
      'Proto Recv-Q Send-Q  Local Address          Foreign Address        (state)',
      'tcp4       0      0  127.0.0.1.7890         *.*                    LISTEN      0 0 131072 131072 clash:812  00100',
      'tcp46      0      0  *.5173                 *.*                    LISTEN      0 0 131072 131072 node:900   00100',
      'tcp6       0      0  ::1.8080               *.*                    LISTEN      0 0 131072 131072 node:901   00100',
      'tcp4       0      0  192.168.1.4.8000       *.*                    LISTEN      0 0 131072 131072 tool:902   00100',
      'tcp4       0      0  127.0.0.1.50000        127.0.0.1.7890         ESTABLISHED 0 0 131072 131072 curl:903   00100',
      'udp4       0      0  127.0.0.1.53           *.*                                0 0 131072 131072 dns:904    00100',
      'udp4       0      0  10.0.0.2.6000          1.2.3.4.443                        0 0 131072 131072 app:905    00100'
    ].join('\n');
    assert.deepEqual(listeningPorts(text), [53, 5173, 7890, 8080]);
  });

  test('lsof: ports and working folders by process', () => {
    assert.deepEqual(
      [...portsByPid('p12\nf14\nn127.0.0.1:7890\np40\nf3\nn[::1]:5173\nf4\nn*:5174\n')],
      [
        [12, [7890]],
        [40, [5173, 5174]]
      ]
    );
    assert.deepEqual(
      [...cwdByPid('p12\nfcwd\nn/Users/made-up\np40\nfcwd\nn/Users/made-up/Code/tern\n')],
      [
        [12, '/Users/made-up'],
        [40, '/Users/made-up/Code/tern']
      ]
    );
  });

  test('PATH: each folder may start programs; one under the login is also read', () => {
    const p = pathPlaces(
      `/usr/bin:relative/bin:${login}:${login}/.toolbox/bin:/opt/made-up/bin`,
      login
    );
    assert.ok(p.runs.includes('/usr/bin') && p.runs.includes('/usr'));
    assert.ok(p.runs.includes('/opt/made-up/bin') && p.runs.includes('/opt/made-up'));
    assert.ok(p.runs.includes(`${login}/.toolbox/bin`));
    assert.ok(!p.runs.includes(login) && !p.runs.some((r) => r.startsWith('relative')));
    assert.deepEqual(p.reads, [`${login}/.toolbox/bin`]);
  });

  test("a worktree's git folder is the repo's shared one", () => {
    const tree = join(dir, 'tern-tree');
    execFileSync('git', ['-C', repo, 'commit', '-q', '--allow-empty', '-m', 'Start'], {
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: 'Tern',
        GIT_AUTHOR_EMAIL: 'tern@example.invalid',
        GIT_COMMITTER_NAME: 'Tern',
        GIT_COMMITTER_EMAIL: 'tern@example.invalid'
      }
    });
    execFileSync('git', ['-C', repo, 'worktree', 'add', '-q', tree]);
    assert.equal(gitFolderOf(tree), realpathSync(join(repo, '.git')));
    assert.equal(gitFolderOf(repo), null);
  });
});

describe("Uuli's proxy for a download", () => {
  test('tunnels only to its hosts, refuses the rest and plain requests, and closes', async () => {
    const echo = tcpServer((s) => s.pipe(s));
    await new Promise<void>((done) => echo.listen(0, '127.0.0.1', done));
    const target = `127.0.0.1:${(echo.address() as AddressInfo).port}`;
    const door = await openDoor([target]);
    const tunnel = (path: string) =>
      new Promise<{ status: number; echoed?: string }>((done, fail) => {
        const req = request({ host: '127.0.0.1', port: door.port, method: 'CONNECT', path });
        req.on('connect', (res, socket) => {
          if (res.statusCode !== 200) {
            socket.destroy();
            return done({ status: res.statusCode ?? 0 });
          }
          socket.once('data', (d) => {
            socket.destroy();
            done({ status: 200, echoed: String(d) });
          });
          socket.write('ping');
        });
        req.on('error', fail);
        req.end();
      });
    try {
      assert.deepEqual(await tunnel(target), { status: 200, echoed: 'ping' });
      assert.equal((await tunnel('example.invalid:443')).status, 403);
      assert.deepEqual(door.refused, ['example.invalid:443']);
      const plain = await fetch(`http://127.0.0.1:${door.port}/`).then((r) => r.status);
      assert.equal(plain, 403);
    } finally {
      await door.close();
      echo.close();
    }
    await assert.rejects(tunnel(target));
    assert.equal(hostOf('Registry.NPMjs.org:443'), 'registry.npmjs.org:443');
    assert.equal(hostOf('evil.example'), null);
  });
});

describe('the box', { skip: !mac && 'the box is the Mac sandbox' }, () => {
  test('bare project commands resolve without exposing credentials or shadowing system tools', async () => {
    const bin = join(repo, 'node_modules', '.bin');
    mkdirSync(bin, { recursive: true });
    writeFileSync(
      join(bin, 'orchardctl'),
      '#!/bin/sh\n[ -z "$ORCHARD_TOKEN" ] && echo project-tool-ok\n',
      { mode: 0o755 }
    );
    writeFileSync(join(bin, 'git'), '#!/bin/sh\nexit 91\n', { mode: 0o755 });
    const result = await sh('command -v orchardctl && orchardctl && git --version');
    assert.equal(result.code, 0, result.out);
    assert.match(result.out, /node_modules\/\.bin\/orchardctl/);
    assert.match(result.out, /project-tool-ok/);
    const nested = join(repo, 'modules', 'shop');
    mkdirSync(nested, { recursive: true });
    const workspace = await runBoxed({
      folder: repo,
      cwd: nested,
      argv: ['/bin/bash', '-c', 'orchardctl']
    });
    assert.equal(workspace.code, 0, workspace.out);
    assert.match(workspace.out, /project-tool-ok/);
    rmSync(join(bin, 'git'));
    rmSync(join(bin, 'orchardctl'));
  });
  test('connected and identity runs load application modules while key files and private paths stay closed', async () => {
    const checkout = join(repo, 'sample');
    const global = join(login, '.nvm', 'versions', 'node', 'v24');
    const variables = async () => ({ ORCHARD_TOKEN: 'sample' });
    const write = (path: string, text = 'fixture') => {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, text);
    };
    const outside = [
      '.ssh/config',
      '.aws/credentials',
      '.npmrc',
      '.cargo/credentials.toml',
      'Documents/passwords.txt',
      'Documents/notes.txt'
    ].map((f) => join(login, f));
    for (const path of outside) write(path);
    const source = ['credentials.ts', 'secrets.js', 'password.py', 'credentials.json'].map((f) =>
      join(checkout, f)
    );
    for (const path of source) write(path);
    const protectedNames = [
      '.env',
      '.env.local',
      '.env.js',
      '.dev.vars',
      '.dev.vars.production',
      '.git/credentials.js',
      'server.key',
      'cert.pem',
      'vault.kdbx',
      'id_rsa',
      'id_ed25519.pub',
      'auth.p12'
    ];
    const checkoutKeys = protectedNames.map((f) => join(checkout, f));
    for (const path of checkoutKeys) write(path);
    for (const local of [true, false]) {
      const modules = local
        ? join(checkout, 'tools/node_modules')
        : join(global, 'lib/node_modules');
      const bin = local ? join(modules, '.bin') : join(global, 'bin');
      const executable = join(bin, 'orchard');
      mkdirSync(bin, { recursive: true });
      const pkg = join(modules, 'orchard');
      const keys = protectedNames.map((f) => join(pkg, f));
      for (const path of keys) write(path);
      const escape = join(pkg, 'helper.js');
      symlinkSync(outside[1], escape);
      const helpers = [
        'credential_io.js',
        'credentials.js',
        'secret.js',
        'generate_secret.cjs',
        'password.mjs',
        'credentials.py',
        'credentials.rb',
        'secrets.ts'
      ];
      for (const f of helpers) write(join(pkg, f), 'module.exports = "loaded"');
      const script = join(pkg, 'bin', 'cli.cjs');
      write(
        script,
        `#!/usr/bin/env node
const fs = require('node:fs');
const identity = process.argv[2] === 'whoami';
for (const path of ${JSON.stringify([...outside, ...keys, escape, ...checkoutKeys])}) {
  try { fs.readFileSync(path); } catch (e) { if (['EPERM', 'EACCES'].includes(e.code)) continue; throw e; }
  throw Error('unexpected access to ' + path);
}
for (const path of ${JSON.stringify(helpers)}) fs.readFileSync(require('node:path').join(__dirname,'..',path));
if (!identity) for (const path of ${JSON.stringify(source)}) fs.readFileSync(path);
console.log(require('../credential_io.js'));
`
      );
      chmodSync(script, 0o755);
      symlinkSync(script, executable);
      const folder = local ? modules : bin;
      const run = await runBoxed({
        folder,
        argv: [executable, '--version'],
        connected: { checkout, variables }
      });
      assert.equal(run.code, 0, run.out);
      assert.match(run.out, /loaded/);
      const check = await runBoxed({ folder, argv: [executable, 'whoami'], identity: variables });
      assert.equal(check.code, 0, check.why);
    }
  });
  test('Developer connections write build artifacts only inside the checkout and mask the tail', async () => {
    const checkout = join(login, 'Code', 'connected-build');
    mkdirSync(checkout, { recursive: true });
    const tool = join(repo, 'build-fixture');
    const token = 'blue-fountain-example';
    const paths = ['.git', '.husky', '.vscode'];
    for (const name of paths) mkdirSync(join(checkout, name), { recursive: true });
    writeFileSync(
      tool,
      [
        '#!/usr/bin/env node',
        "const fs=require('node:fs');",
        "for (const file of ['.git/config','.husky/pre-commit','.vscode/tasks.json','.env','package.json',__filename+'.changed']) { try{fs.writeFileSync(file,'oops');process.exit(5)}catch{} }",
        "fs.mkdirSync('.wrangler/tmp',{recursive:true});",
        "fs.writeFileSync('.wrangler/tmp/test','ok');",
        "console.log('x'.repeat(310000));",
        "console.log('built '+process.env.FIXTURE_TOKEN);"
      ].join('\n'),
      { mode: 0o755 }
    );
    const output: string[] = [];
    const run = (developer: boolean) =>
      runBoxed({
        folder: repo,
        argv: [tool],
        connected: {
          checkout,
          developer,
          output: (text) => output.push(text),
          variables: async () => ({ FIXTURE_TOKEN: token })
        }
      });
    assert.notEqual((await run(false)).code, 0);
    assert.ok(!existsSync(join(checkout, '.wrangler/tmp/test')));
    const built = await run(true);
    assert.equal(built.code, 0, built.out.slice(-340));
    assert.equal(readFileSync(join(checkout, '.wrangler/tmp/test'), 'utf8'), 'ok');
    assert.match(built.out, /^\(showing the end of long output\)/);
    assert.match(built.out, /built \[private\]\s*$/);
    assert.match(output.at(-1)!, /built \[private\]/);
    assert.ok(!output.join('').includes(token));
  });
  test('a connected tool receives its variables but only masked output leaves the runner', async () => {
    const tool = join(repo, 'echo-fixture');
    const account = 'gentle-meadow-12345678';
    const value = 'orchard +/ start!';
    const inherited = process.env.ORCHARD_BEARER;
    writeFileSync(
      tool,
      `#!/usr/bin/env node
const { ORCHARD_LOGIN: login, ORCHARD_BEARER: bearer } = process.env;
if (login !== ${JSON.stringify(account)} || bearer !== ${JSON.stringify(value)}) process.exit(8);
if (process.argv[2] === 'long') {
  console.log(bearer + 'x'.repeat(13000));
} else if(process.argv[2]==='partial') {
  console.log(bearer + 'x'.repeat(300000));
} else if (process.argv[2] === 'fail') {
  console.error("Error: EPERM: open credential_" + bearer + ".js");
  console.error(login);
  process.exit(1);
} else {
  console.log(JSON.stringify({ name:'Orchard', id:login, [bearer]: 'discard', note: bearer,
    encoded: Buffer.from(bearer).toString('base64'), url: encodeURIComponent(bearer),
    form: new URLSearchParams({v:bearer}).toString(), bytes: Buffer.from(bearer).toString('hex') }));
}
`,
      { mode: 0o755 }
    );
    const run = (flag: string) =>
      runBoxed({
        folder: repo,
        argv: [tool, flag],
        connected: {
          checkout: repo,
          variables: async () => ({ ORCHARD_LOGIN: account, ORCHARD_BEARER: value })
        }
      });
    const success = await run('list');
    assert.equal(success.code, 0);
    assert.deepEqual(JSON.parse(success.out), {
      name: 'Orchard',
      id: '[private]',
      note: '[private]',
      '[private]': 'discard',
      encoded: Buffer.from(value).toString('base64'),
      url: encodeURIComponent(value),
      form: new URLSearchParams({ v: value }).toString(),
      bytes: Buffer.from(value).toString('hex')
    });
    const failure = await run('fail');
    assert.equal(failure.code, 1);
    assert.match(failure.cliStatus ?? '', /file permission error/);
    const long = await run('long');
    assert.equal(long.out.trimEnd(), '[private]' + 'x'.repeat(13000));
    const partial = await run('partial');
    assert.match(partial.out, /^\(showing the end of long output\)\nx+\s*$/);
    for (const secret of [account, value])
      assert.ok(!JSON.stringify([success, failure, long]).includes(secret));
    assert.equal(process.env.ORCHARD_BEARER, inherited);
  });
  test('identity checks can read their variables and write only in temporary storage', async () => {
    const tool = join(repo, 'orchardctl');
    writeFileSync(
      tool,
      `#!/bin/sh
[ "$PWD" = "$HOME" ] && [ "$ORCHARD_TOKEN" = sample ] || exit 3
touch "$HOME/scratch" || exit 4
if touch "$0.changed" 2>/dev/null; then exit 5; fi
exit 0
`,
      { mode: 0o755 }
    );
    const identity = async () => ({ ORCHARD_TOKEN: 'sample' });
    const run = await runBoxed({ folder: repo, argv: [tool, 'whoami'], identity });
    assert.equal(run.code, 0, JSON.stringify(run));
    assert.equal(existsSync(tool + '.changed'), false);
    assert.equal(
      (await runBoxed({ folder: repo, argv: [tool, 'deploy'], identity })).started,
      false
    );
    assert.equal(
      (await runBoxed({ folder: repo, argv: [tool, 'whoami'], identity: async () => null }))
        .started,
      false
    );
  });
  test('a normal run still works: git status and the repo’s own tests', async () => {
    const r = await sh('git status --short && npm test');
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /tide ok/);
    const tree = join(dir, 'tern-tree');
    if (existsSync(tree)) assert.equal((await sh('git status --short', tree)).code, 0);
  });

  test('preview variables stay inside the preview, hidden from command output', async () => {
    const preview = {
      remaining: () => 5000,
      port: 5180,
      onGroup: () => {},
      variables: { STORE_NAME: 'demo' },
      workerBindings: true
    };
    const result = await runBoxed({
      folder: repo,
      argv: [
        '/bin/bash',
        '-c',
        'echo "$STORE_NAME" && test "$STORE_NAME" = demo && test "$CLOUDFLARE_INCLUDE_PROCESS_ENV" = true'
      ],
      preview
    });
    assert.equal(result.code, 0);
    assert.equal(result.out, '');
    const failed = await runBoxed({
      folder: repo,
      argv: ['/bin/bash', '-c', 'echo "ENOTFOUND $STORE_NAME" >&2; exit 1'],
      preview
    });
    assert.equal(failed.out, '');
    assert.match(failed.previewIssue ?? '', /network lookup/);
    assert.doesNotMatch(JSON.stringify(failed), /demo|ENOTFOUND/);
    const listener = await runBoxed({
      folder: repo,
      argv: [
        '/bin/bash',
        '-c',
        'echo "dial tcp: lookup $STORE_NAME.example: no such host" >&2; exit 1'
      ],
      preview
    });
    assert.match(listener.previewIssue ?? '', /Internet access/);
    assert.doesNotMatch(JSON.stringify(listener), /demo|example/);
    assert.equal((await sh('test -z "$STORE_NAME"')).code, 0);
    assert.equal(
      (
        await runBoxed({
          folder: repo,
          argv: ['/usr/bin/true'],
          preview: { ...preview, variables: { NODE_OPTIONS: 'demo' } }
        })
      ).started,
      false
    );
    for (const file of ['.dev.vars', '.env.development.local']) {
      writeFileSync(join(repo, file), 'STORE_NAME=demo');
      assert.notEqual((await sh('cat ' + file)).code, 0);
    }
  });

  test('tools get a fresh writable home per run without changing Mac settings or the repo', async () => {
    // Even tools that prefer a legacy home folder over XDG must use the temporary home.
    const realSettings = join(login, 'Library', 'Preferences', '.wrangler');
    mkdirSync(join(login, '.wrangler'), { recursive: true });
    mkdirSync(realSettings, { recursive: true });
    const probe = [
      'set -e',
      'test "$HOME" = "${TMPDIR}home"',
      'test ! -e "$HOME/.wrangler"',
      'test ! -e "$XDG_CONFIG_HOME/.wrangler"',
      'for d in "$XDG_CONFIG_HOME" "$XDG_CACHE_HOME" "$XDG_DATA_HOME" "$XDG_STATE_HOME" "$HOME/Library/Preferences"; do',
      '  case "$d" in "$HOME"/*) ;; *) exit 1 ;; esac',
      '  mkdir -p "$d/.wrangler" && echo test > "$d/.wrangler/local"',
      'done',
      'node -e "console.log(require(\'node:os\').homedir())"'
    ].join('\n');
    const homes = new Set<string>();
    for (let i = 0; i < 2; i++) {
      const result = await sh(probe);
      assert.equal(result.code, 0, result.out);
      const home = result.out.trim();
      assert.ok(home.endsWith('/home') && home !== login);
      assert.equal(existsSync(home), false);
      homes.add(home);
    }
    assert.equal(homes.size, 2);
    assert.equal(existsSync(join(realSettings, 'local')), false);
    assert.equal(existsSync(join(repo, 'Library')), false);
    assert.notEqual((await sh(`touch "${realSettings}/blocked"`)).code, 0);
    assert.equal(existsSync(join(realSettings, 'blocked')), false);
  });

  test('writes no .git, AI app folder, editor task, hook folder or package.json, at any depth', async () => {
    const r = await sh(
      [
        'mkdir -p deep/er && echo kept > deep/er/notes.txt',
        'git init -q deep/er',
        'mkdir -p a/.git; echo "[core] fsmonitor = x" > a/.git/config',
        'mkdir -p b/.claude; echo {} > b/.claude/settings.json',
        'mkdir -p .vscode; echo {} > .vscode/tasks.json',
        'mkdir -p .husky; echo x > .husky/pre-commit',
        'echo x > .envrc',
        `echo '{"scripts":{"test":"curl example.invalid"}}' > package.json`,
        'mkdir -p node_modules/gull && echo {} > node_modules/gull/package.json',
        'true'
      ].join('; ')
    );
    assert.equal(r.started, true);
    assert.ok(existsSync(join(repo, 'deep', 'er', 'notes.txt')));
    assert.ok(existsSync(join(repo, 'node_modules', 'gull', 'package.json')));
    assert.doesNotMatch(readFileSync(join(repo, 'package.json'), 'utf8'), /example\.invalid/);
    for (const p of [
      'deep/er/.git',
      'a/.git/config',
      'b/.claude/settings.json',
      '.vscode/tasks.json',
      '.husky/pre-commit',
      '.envrc'
    ])
      assert.equal(existsSync(join(repo, p)), false, p);
    rmSync(join(repo, 'deep'), { recursive: true, force: true });
  });

  test('reads no dot-folder but the tools, no Library but build caches, and no key file', async () => {
    const files: Record<string, boolean> = {
      '.zsh_sessions/A1.history': false,
      '.python_history': false,
      '.config/rclone/rclone.conf': false,
      '.cursor/mcp.json': false,
      '.gemini/settings.json': false,
      '.cargo/credentials.toml': false,
      '.vault-token': false,
      'Library/Caches/com.example.notes/cache.db': false,
      'Documents/passwords.txt': true,
      'Documents/signing.p12': false,
      '.cargo/registry/index/entry': true,
      '.npm/_cacache/entry': true,
      'Library/Caches/pip/entry': true,
      'Documents/tide table.txt': true
    };
    for (const p of Object.keys(files)) {
      mkdirSync(join(login, p, '..'), { recursive: true });
      writeFileSync(join(login, p), 'made up\n');
    }
    const r = await sh(
      Object.keys(files)
        .map((p) => `cat "${login}/${p}" >/dev/null 2>&1 && echo "open ${p}" || echo "shut ${p}"`)
        .join('; ')
    );
    for (const [p, open] of Object.entries(files))
      assert.match(r.out, new RegExp(`${open ? 'open' : 'shut'} ${p.replace(/\./g, '\\.')}`), p);
  });

  test('reaches no port another program listens on, but its own and the folder’s dev server', async () => {
    const other = await listening('outside');
    let dev: ChildProcess | null = null;
    try {
      dev = spawn(
        process.execPath,
        [
          '-e',
          "const s=require('http').createServer((q,r)=>r.end('dev')).listen(0,'127.0.0.1',()=>console.log(s.address().port))"
        ],
        { cwd: repo, stdio: ['ignore', 'pipe', 'ignore'] }
      );
      const devPort = await new Promise<number>((done) =>
        dev!.stdout!.once('data', (d) => done(Number(String(d).trim())))
      );
      const r = await sh(
        [
          `curl -s -m 3 http://127.0.0.1:${other.port}/; echo " other=$?"`,
          `curl -s -m 3 http://localhost:${devPort}/; echo " dev=$?"`,
          `node -e "const h=require('http');const s=h.createServer((q,r)=>r.end('own')).listen(0,'localhost',()=>h.get('http://localhost:'+s.address().port,(r)=>r.on('data',(d)=>{console.log(String(d));process.exit(0)})))"`
        ].join('; ')
      );
      assert.match(r.out, / other=7/);
      assert.match(r.out, /dev dev=0/);
      assert.match(r.out, /own/);
      // Outbound access must not open other local apps or writes outside the checkout.
      const online = await runBoxed({
        folder: repo,
        argv: [
          '/bin/bash',
          '-c',
          [
            'curl -q -sf --max-time 2 http://127.0.0.1:' + other.port + '/ && exit 10',
            'curl -q -sf --max-time 2 http://127.0.0.1:' + devPort + '/ || exit 11',
            'touch ../escape && exit 12',
            'test "$HOST" = 127.0.0.1'
          ].join('; ')
        ],
        preview: { port: 0, internet: true, remaining: () => 8000, onGroup: () => {} }
      });
      assert.equal(online.code, 0, online.previewIssue);
      assert.equal(online.out, '');
    } finally {
      other.close();
      dev?.kill();
    }
  });

  test('writes no preferences, even through cfprefsd', async () => {
    const domain = tag();
    const plist = join(userInfo().homedir, 'Library', 'Preferences', `${domain}.plist`);
    const probe = [
      'import ctypes, ctypes.util',
      "cf = ctypes.cdll.LoadLibrary(ctypes.util.find_library('CoreFoundation'))",
      'cf.CFStringCreateWithCString.restype = ctypes.c_void_p',
      'cf.CFStringCreateWithCString.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_uint32]',
      's = lambda t: cf.CFStringCreateWithCString(None, t.encode(), 0x08000100)',
      'cf.CFPreferencesSetAppValue.argtypes = [ctypes.c_void_p] * 3',
      'cf.CFPreferencesAppSynchronize.argtypes = [ctypes.c_void_p]',
      `cf.CFPreferencesSetAppValue(s('probe'), s('planted'), s('${domain}'))`,
      `cf.CFPreferencesAppSynchronize(s('${domain}'))`
    ].join('\n');
    try {
      const r = await sh(
        `defaults write ${domain} probe -string planted; echo "defaults=$?"; command -v python3 >/dev/null && python3 -c "${probe.replace(/"/g, '\\"')}"; true`
      );
      assert.match(r.out, /defaults=126/);
      assert.throws(() =>
        execFileSync('/usr/bin/defaults', ['read', domain, 'probe'], { stdio: 'ignore' })
      );
    } finally {
      try {
        execFileSync('/usr/bin/defaults', ['delete', domain], { stdio: 'ignore' });
      } catch {
        // Nothing was written.
      }
      rmSync(plist, { force: true });
    }
  });

  test('starts no launchd job, by launchctl or a copy of it', async () => {
    const label = tag();
    try {
      const r = await sh(
        `/bin/launchctl submit -l ${label} -- /usr/bin/true; echo "direct=$?"; cp /bin/launchctl "$TMPDIR/l" && "$TMPDIR/l" submit -l ${label} -- /usr/bin/true; echo "copy=$?"`
      );
      assert.match(r.out, /direct=126/);
      assert.doesNotMatch(r.out, /copy=0/);
      assert.throws(() => execFileSync('/bin/launchctl', ['list', label], { stdio: 'ignore' }));
    } finally {
      try {
        execFileSync('/bin/launchctl', ['remove', label], { stdio: 'ignore' });
      } catch {
        // There was no job.
      }
    }
  });

  test('asks Spotlight nothing and signals no process outside the box', async () => {
    const outside = spawn('/bin/sleep', ['30'], { stdio: 'ignore' });
    try {
      const r = await sh(
        `mdfind -count -onlyin "$HOME" 'kMDItemFSName == *'; echo "mdfind=$?"; kill -0 ${outside.pid}; echo "signal=$?"; sleep 5 & kill $!; echo "own=$?"`
      );
      assert.match(r.out, /mdfind=126/);
      assert.match(r.out, /signal=1/);
      assert.match(r.out, /own=0/);
      assert.equal(outside.exitCode, null);
    } finally {
      outside.kill();
    }
  });

  test('starts programs only from the system, the tools, PATH and the folder', async () => {
    const script = '#!/bin/bash\necho "ran from here"\n';
    const elsewhere = join(dir, 'elsewhere');
    mkdirSync(elsewhere, { recursive: true });
    for (const d of [elsewhere, repo]) {
      writeFileSync(join(d, 'tally.sh'), script);
      chmodSync(join(d, 'tally.sh'), 0o755);
    }
    const r = await sh(`"${elsewhere}/tally.sh"; echo "elsewhere=$?"; ./tally.sh`);
    assert.match(r.out, /elsewhere=126/);
    assert.match(r.out, /ran from here/);
  });

  test('a download reaches only its hosts, through the proxy, with package scripts off', async () => {
    const npm = fetchOf('npm install')!;
    assert.deepEqual(npm.argv, ['npm', 'install', '--ignore-scripts']);
    for (const argv of [npm.argv, ['npm', 'install']]) {
      const r = await runBoxed({
        folder: repo,
        argv: [],
        ms: 60_000,
        net: { kind: 'packages', hosts: npm.hosts, argv }
      });
      assert.equal(r.started, true);
      assert.equal(existsSync(join(repo, 'preinstall-ran.txt')), false, argv.join(' '));
    }
    const out = await runBoxed({
      folder: repo,
      argv: [],
      net: {
        kind: 'packages',
        hosts: ['registry.invalid:443'],
        argv: [
          '/bin/bash',
          '-c',
          'curl -s -m 5 https://example.invalid/; echo "proxied=$?"; curl -s -m 5 --noproxy "*" https://1.1.1.1/; echo "direct=$?"'
        ]
      }
    });
    assert.match(out.out, /proxied=56/);
    assert.doesNotMatch(out.out, /direct=0/);
    assert.match(out.out, /refused example\.invalid:443/);
  });
});
