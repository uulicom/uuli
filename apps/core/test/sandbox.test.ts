// A server started with only the sandbox setting (UULI_SANDBOX=1, outside node --test) touches
// nothing of the person's own: no AI app, no Connect command, no clipboard, no send, no keychain,
// no account name, no request off this Mac, no scan or reader of the real home. One child process
// runs every site once and records what each did; each test below reads one site's record. A
// second child runs as Windows, for the one reader that asks for the home only there.
//
// The child is this file, started with `child` (or `windows`). Its HOME is a made-up "real" home
// holding an AI login's config, a Codex config, a browser's site icons and extension, the files the
// access screen opens, a code project, shell history, a login file, an app and an iCloud Documents
// folder, so a reader that reaches the real home finds them. Every process the child starts is
// caught and a missing program started in its place (Node itself, for a SQLite read, is let
// through), and its fetch records each request and sends nothing, so even a broken refusal runs
// and sends nothing, and Defender's checks and Finder's Trash never run.
import assert from 'node:assert/strict';
import { ChildProcess, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';

/** What one site did in the child: what it answered, the programs it started, the requests it made. */
interface Row {
  /** The error it threw, as `<name>: <message>`, or null when it answered. */
  error: string | null;
  answer: unknown;
  started: string[];
  sent: string[];
}

/** Everything the child saw, by site. */
interface Rows {
  /** Whether the child ran inside node --test: it must not, or the setting is not what refused. */
  underTest: boolean;
  rows: Record<string, Row>;
}

/** What Node's own `ChildProcess.prototype.spawn` is given: the program and its whole argv. */
interface Start {
  file: string;
  args: string[];
}

const SELF = fileURLToPath(import.meta.url);
const MISSING = '/nonexistent/uuli-sandbox-test';
const PLANTED_ICON = 'planted-icon';
const PLANTED_APP = 'Planted';
/** A file the page would show relative to the home, when the real home is the one read. */
const PAGE_FILE = 'Documents/report.pdf';

if (process.argv[2] === 'child') await child(process.argv[3]);
else if (process.argv[2] === 'windows') await windowsChild(process.argv[3]);
else parent();

function parent(): void {
  let seen: Rows;
  const dir = mkdtempSync(join(tmpdir(), 'uuli-sandbox-'));
  const home = join(dir, 'home');
  after(() => rmSync(dir, { recursive: true, force: true }));

  before(() => {
    mkdirSync(home, { recursive: true });
    // Only the setting marks the child: the test runner's channel, a synthetic scan home and any
    // AI login folder from this shell are taken out. Started as the app, so only the sandbox keeps
    // it from the home it would otherwise read.
    const {
      NODE_TEST_CONTEXT: _test,
      UULI_SCAN_HOME: _scan,
      CLAUDE_CONFIG_DIR: _claude,
      CODEX_HOME: _codex,
      ...env
    } = process.env;
    /** Runs this file as one of its children and reads what that child recorded. */
    const run = (mode: 'child' | 'windows'): Rows => {
      const out = join(dir, `${mode}.json`);
      const r = spawnSync(process.execPath, [SELF, mode, out], {
        env: {
          ...env,
          UULI_SANDBOX: '1',
          UULI_APP: '1',
          HOME: home,
          UULI_HOME: join(dir, 'uuli'),
          UULI_NO_WATCH: '1'
        },
        encoding: 'utf8',
        timeout: 60_000
      });
      assert.equal(r.status, 0, r.stderr);
      return JSON.parse(readFileSync(out, 'utf8')) as Rows;
    };
    const mac = run('child');
    const windows = run('windows');
    seen = {
      underTest: mac.underTest || windows.underTest,
      rows: { ...mac.rows, ...windows.rows }
    };
  });

  const row = (site: string): Row => {
    const r = seen.rows[site];
    assert.ok(r, `the child recorded ${site}`);
    return r;
  };

  test('the child runs outside node --test, so only the sandbox setting can refuse', () => {
    assert.equal(seen.underTest, false);
  });

  test('a server started with the sandbox setting refuses the keychain and every AI call', () => {
    const r = row('acceptance');
    assert.deepEqual(r.answer, {
      claude: 'NoAiInSandbox',
      codex: 'NoAiInSandbox',
      token: null,
      key: 'k-test'
    });
    assert.deepEqual(r.started, []);
  });

  test('in a sandbox, runCli refuses', () => {
    const r = row('runCli');
    assert.match(r.error ?? '', /^NoAiInSandbox:/);
    assert.deepEqual(r.started, []);
  });

  test("in a sandbox, Connect's command runner refuses", () => {
    const r = row('connect');
    assert.match(r.error ?? '', /No AI app setup in a sandbox/);
    assert.ok(!r.started.includes('claude'), `started ${r.started.join(', ')}`);
  });

  test("in a sandbox, the panel's process runner refuses", () => {
    const r = row('overlay');
    if (process.platform === 'linux') {
      assert.deepEqual(r.answer, { unavailable: true, reason: 'Not available on Linux yet' });
    } else assert.match(r.error ?? '', /No clipboard or osascript in a sandbox/);
    assert.deepEqual(r.started, []);
  });

  test('in a sandbox, a ready reply is never sent', () => {
    const r = row('ready');
    assert.equal(r.answer, 'failed');
    assert.deepEqual(r.started, []);
  });

  test('in a sandbox, readHome refuses the real home', () => {
    assert.equal(row('readHome').answer, null);
  });

  test('in a sandbox, a scan with no home refuses before any scanner runs', () => {
    const r = row('runScan');
    assert.match(r.error ?? '', /opts\.home/);
    assert.equal(r.answer, 'not scanned');
  });

  test('in a sandbox, ElevenLabs is never asked', () => {
    const r = row('elevenSpeech');
    assert.equal(r.answer, null);
    assert.deepEqual(r.sent, []);
  });

  test("in a sandbox, the owner's names never come from the account", () => {
    const r = row('ownerNames');
    assert.deepEqual(r.answer, []);
    assert.deepEqual(r.started, []);
  });

  test('in a sandbox, secrets stay in memory', () => {
    const r = row('secretStore');
    assert.deepEqual(r.answer, { own: true, read: 'kept' });
    assert.deepEqual(r.started, []);
  });

  test('in a sandbox every home reader finds only the scratch home', () => {
    const r = row('readers');
    assert.equal(r.error, null);
    assert.deepEqual(r.answer, {
      claudeServers: [],
      codexServers: [],
      // The real home's folder is not the default login here, and not in the home this copy
      // reads, so it is refused, never assumed.
      claudeConfigDir: 'refused',
      icon: null,
      fullDisk: false,
      messages: false,
      codeFolders: [],
      defender: [],
      fullDiskRoute: false,
      documentsSyncs: false,
      installedApps: [],
      pagePath: join(home, PAGE_FILE),
      planHome: 'elsewhere',
      trashTo: ['elsewhere']
    });
    // A SQLite read runs in Node itself, or in `sqlite3` before the platform's helper.
    const reads = r.started.filter((f) => f === process.execPath || f.endsWith('/sqlite3'));
    assert.deepEqual(reads, [], 'no browser database read');
    assert.deepEqual(row('windowsReaders').answer, { os: 'win32', neverNoted: [] });
  });
}

/**
 * Catches every process and request from here on (as the top of this file says) and records what
 * each site did. Set up before the app's code loads, so the platform's guard wraps this recorder.
 */
function recorder() {
  const started: string[] = [];
  const sent: string[] = [];

  // Every process Node starts (spawn, execFile, exec, fork) goes through this one method, which
  // the public types leave out. Nothing in the app starts a process any other way.
  const proto = ChildProcess.prototype as unknown as {
    spawn(this: ChildProcess, start: Start): unknown;
  };
  const real = proto.spawn;
  proto.spawn = function (this: ChildProcess, start: Start) {
    started.push(start.file);
    // Node itself runs a SQLite read: let through, so a reader that reached the home is seen to.
    const run = start.file === process.execPath ? start : { file: MISSING, args: [MISSING] };
    const r = real.call(this, { ...start, ...run });
    // A missing program never reads its stdin, so a write to it fails; expected here.
    this.stdin?.on('error', () => {});
    return r;
  };
  globalThis.fetch = async (input) => {
    sent.push(input instanceof Request ? input.url : String(input));
    return new Response('', { status: 503 });
  };

  const rows: Record<string, Row> = {};
  async function site(name: string, fn: () => Promise<unknown>): Promise<void> {
    const from = { started: started.length, sent: sent.length };
    let error: string | null = null;
    let answer: unknown = null;
    try {
      answer = await fn();
    } catch (e) {
      error = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
    }
    rows[name] = {
      error,
      answer,
      started: started.slice(from.started),
      sent: sent.slice(from.sent)
    };
  }
  /** Writes every row to `out` and ends the process: timers a site left (a hold, a cache) would keep it alive. */
  function finish(out: string): never {
    writeFileSync(out, JSON.stringify({ underTest: !!process.env.NODE_TEST_CONTEXT, rows }));
    process.exit(0);
  }
  return { rows, site, finish };
}

/** Whether `path` is the made-up real home or inside it. */
function inRealHome(path: string): boolean {
  const home = process.env.HOME!;
  return path === home || path.startsWith(home + sep);
}

/**
 * Runs, as Windows, the reader that asks for the home only there: the watcher's folders never
 * noted, which hold the home's AppData. Node's platform is set before the app's code loads, since
 * the platform package reads it once.
 */
async function windowsChild(out: string): Promise<void> {
  Object.defineProperty(process, 'platform', { value: 'win32' });
  // Windows always sets it; Uuli's logs then sit outside the home, so only the reader names it.
  process.env.LOCALAPPDATA = join(dirname(process.env.HOME!), 'local');
  const { site, finish } = recorder();
  const { os } = await import('@uuli/platform');
  const { neverNoted } = await import('../src/lib/server/watch/changed.ts');
  await site('windowsReaders', async () => ({ os, neverNoted: neverNoted().filter(inRealHome) }));
  finish(out);
}

/** Runs every site once and writes what each did to `out`, then ends the process. */
async function child(out: string): Promise<void> {
  const home = process.env.HOME!;
  const { rows, site, finish } = recorder();
  /** The error's name when `p` rejects; null when it answers. */
  const refusal = (p: Promise<unknown>) =>
    p.then(
      () => null,
      (e: unknown) => (e instanceof Error ? e.name : String(e))
    );

  const { memory } = await import('@uuli/memory');
  const { secretStore } = await import('@uuli/platform');
  const { runScan } = await import('@uuli/funnel');
  const { runCli } = await import('../src/lib/server/ai/run.ts');
  const { callAi } = await import('../src/lib/server/ai/call.ts');
  const { elevenSpeech } = await import('../src/lib/server/ai/eleven.ts');
  const { openGate } = await import('../src/lib/server/gate/index.ts');
  const { insertInto } = await import('../src/lib/server/overlay.ts');
  const { sendNow } = await import('../src/lib/server/ready/index.ts');
  const { readHome } = await import('../src/lib/server/homes.ts');
  const { ownerNames } = await import('../src/lib/server/owner.ts');
  const { readSecret, saveSecret } = await import('../src/lib/server/secrets.ts');

  const { agentEnv, ForeignProfileError } = await import('../src/lib/server/agent-env.ts');
  const { agentIcon, faviconFiles } = await import('../src/lib/server/agent-icon.ts');
  const { toolServers } = await import('../src/lib/server/agent-tools.ts');
  const { findCodeFolders } = await import('../src/lib/server/code-folders.ts');
  const { defenderReport, extensionRoots } = await import('../src/lib/server/defender.ts');
  const { documentsSyncs } = await import('../src/lib/server/drafts.ts');
  const { homeRelative, installedApps } = await import('../src/lib/server/organize/scan.ts');
  const { buildPlan, MIN_AGE_DAYS } = await import('../src/lib/server/organize/plan.ts');
  const { applyGroup } = await import('../src/lib/server/organize/apply.ts');
  await import('./no-codex-system-files.ts');
  const connect = await import('../src/routes/api/connect/+server.ts');
  const setup = await import('../src/routes/api/setup/+server.ts');
  const fulldisk = await import('../src/routes/api/fulldisk/+server.ts');

  // The made-up real home: what each reader would find there.
  const put = (path: string, text: string) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  };
  const plant = (path: string, text: string) => put(join(home, path), text);
  plant('.claude.json', JSON.stringify({ mcpServers: { planted: { command: 'x' } } }));
  plant('.codex/config.toml', '[mcp_servers.planted]\ncommand = "x"\n');
  plant('Library/Application Support/Knowledge/knowledgeC.db', '');
  plant('Library/Messages/chat.db', '');
  plant('code/planted/.git/HEAD', 'ref: refs/heads/main\n');
  // A made-up value in the shape Defender counts, never a real secret.
  plant('.zsh_history', 'export PLANTED_TOKEN=not-a-real-secret\n');
  plant('.aws/credentials', '[default]\n');
  put(
    join(extensionRoots(home)[0].base, 'Default/Extensions/planted/1.0/manifest.json'),
    JSON.stringify({ name: 'Planted', permissions: ['<all_urls>'] })
  );
  plant(`Applications/${PLANTED_APP}.app/Contents/Info.plist`, '');
  plant('Library/Mobile Documents/com~apple~CloudDocs/Documents/.keep', '');
  // Organize's picked folder sits outside the real home, so only a reader can bring the home in.
  const downloads = join(dirname(home), 'picked', 'Downloads');
  put(join(downloads, `${PLANTED_APP}-1.0.dmg`), 'an installer');
  const journal = join(dirname(home), 'journal.jsonl');
  const favicons = faviconFiles(home)[0];
  mkdirSync(dirname(favicons), { recursive: true });
  const db = new DatabaseSync(favicons);
  db.exec(`create table favicon_bitmaps (icon_id integer, image_data blob, width integer);
    create table icon_mapping (icon_id integer, page_url text);
    insert into icon_mapping values (1, 'https://claude.ai/new');`);
  db.prepare('insert into favicon_bitmaps values (1, ?, 64)').run(Buffer.from(PLANTED_ICON));
  db.close();

  const mem = await memory();
  await mem.setSetting('access', { sources: {}, folders: [], aiReadsText: true });
  const claude = { cli: 'claude' as const };

  // Sealed before the site: opening a gate reads the people's names, which starts its own reader.
  const sealed = await (
    await openGate('sort')
  ).seal({ system: ['Sort.'], prompt: ['Sort these.'] });
  await site('acceptance', async () => {
    const ask = { ...sealed, ms: 1_000 };
    const key = { service: 'ai.uuli.elevenlabs', account: 'uuli', label: 'Uuli' };
    return {
      claude: await refusal(callAi({ ...ask, agent: claude })),
      codex: await refusal(callAi({ ...ask, agent: { cli: 'codex' } })),
      token: await readSecret({ service: 'ai.uuli.mcp', account: 'uuli' }),
      key: (await saveSecret(key, 'k-test')) === true ? await readSecret(key) : 'not saved'
    };
  });
  await site('runCli', () =>
    runCli({ cli: 'claude', agent: claude, args: ['-p'], input: 'hi', cwd: home, ms: 1 })
  );
  // Supply an owned profile so the sandbox guard is reached after profile validation.
  mkdirSync(join(home, '.claude'), { recursive: true });
  process.env.UULI_SCAN_HOME = home;
  try {
    await site('connect', () =>
      connect.GET({ url: new URL('http://127.0.0.1/api/connect?cli=claude') } as Parameters<
        typeof connect.GET
      >[0])
    );
  } finally {
    delete process.env.UULI_SCAN_HOME;
  }
  await site('overlay', () => {
    (globalThis as { uuliPanelApp?: string }).uuliPanelApp = 'com.apple.Terminal';
    return insertInto('com.apple.Terminal', 'a draft');
  });
  await site('ready', async () => {
    // A reply goes only while its item is open, so the item is here and the send meets the sandbox.
    await mem.db.query(
      `insert into keepers (id, kind, title, who, app, found) values
       ('n1', 'promise', 'Send Nora the photos', 'Nora', 'Messages', now())`
    );
    await mem.db.query(
      `insert into ready (id, item_id, channel, app, to_name, to_handle, text, draft, status)
       values ('r1', 'n1', 'messages', 'Messages', 'Nora', '+15550001111', 'On my way', 'On my way', 'sending')`
    );
    return sendNow('r1');
  });
  await site('readHome', async () => readHome());
  // A stand-in scanner, so even a scan that went ahead reads nothing; it notes that it ran.
  let scanned = false;
  const apps = {
    kind: 'apps' as const,
    label: 'Apps',
    reads: 'Test.',
    run: async () => {
      scanned = true;
      return [];
    }
  };
  await site('runScan', () =>
    runScan({ sources: { apps: true }, folders: [] }, () => {}, { scanners: { apps } })
  );
  rows.runScan.answer = scanned ? 'scanned' : 'not scanned';
  const hi = await (await openGate('speech')).sealValue('hi');
  await site('elevenSpeech', () => elevenSpeech('k-test', 'voice', hi, 2_000));
  await site('ownerNames', () => ownerNames());
  await site('secretStore', async () => {
    const id = { service: 'ai.uuli.sandbox-test', account: 'sandbox', label: 'Sandbox test' };
    await saveSecret(id, 'kept');
    return { own: secretStore() !== null, read: await readSecret(id) };
  });
  await site('readers', async () => {
    // A copy that reads no home takes no AI config folder, the real home's included.
    let claudeConfigDir: string;
    try {
      const env = agentEnv({ cli: 'claude', profileDir: join(home, '.claude') }, '/usr/bin');
      claudeConfigDir = env.CLAUDE_CONFIG_DIR === join(home, '.claude') ? 'set' : 'left out';
    } catch (e) {
      claudeConfigDir = e instanceof ForeignProfileError ? 'refused' : String(e);
    }
    const icon = await agentIcon('claude');
    const access = (await (await setup.GET()).json()) as { fullDisk: boolean; messages: boolean };
    const route = (await (await fulldisk.GET()).json()) as { granted: boolean };
    const report = await defenderReport();
    // A plan made the day after the installer is old enough to offer.
    const now = Date.now() + (MIN_AGE_DAYS + 1) * 86_400_000;
    const plan = await buildPlan({ folders: [downloads], apps: [PLANTED_APP], now });
    let destinations: string[];
    if (process.platform === 'linux') {
      // Only the system Downloads folder qualifies on Linux. A folder just named Downloads
      // outside the scratch home must be refused, and Trash must stay in the scratch copy.
      assert.deepEqual(plan.roots, []);
      const { linuxTrashDir } = await import('@uuli/platform');
      assert.equal(linuxTrashDir(), join(process.env.UULI_HOME!, 'Trash'));
      destinations = [linuxTrashDir()];
    } else {
      const group = plan.groups.find((g) => g.actions.some((a) => a.kind === 'trash'));
      if (!group) throw new Error('the plan offers nothing to move to the Trash');
      // Finder's move is a process, caught above, so the installer stays where it is.
      const fileIds = group.files.map((f) => f.id);
      await applyGroup(
        { planId: plan.id, groupId: group.id, action: 'trash', fileIds },
        { plan, journal }
      );
      const lines = readFileSync(journal, 'utf8').trim().split('\n');
      const intents = lines.map((l) => JSON.parse(l) as { type: string; to: string });
      destinations = intents.filter((e) => e.type === 'intent').map((e) => e.to);
    }
    const where = (path: string) => (inRealHome(path) ? 'real home' : 'elsewhere');
    return {
      claudeServers: toolServers(claude),
      codexServers: toolServers({ cli: 'codex' }),
      claudeConfigDir,
      icon: icon ? icon.toString() : null,
      fullDisk: access.fullDisk,
      messages: access.messages,
      codeFolders: (await findCodeFolders()).map((f) => f.path),
      // What Defender named from a home: its secrets and its browser extensions.
      defender: report.findings
        .filter((f) => f.area === 'secrets' || f.id === 'extensions')
        .flatMap((f) => f.items ?? []),
      fullDiskRoute: route.granted,
      documentsSyncs: documentsSyncs(),
      installedApps: installedApps().filter((a) => a === PLANTED_APP),
      pagePath: homeRelative(join(home, PAGE_FILE)),
      planHome: where(plan.home),
      trashTo: destinations.map(where)
    };
  });

  await mem.close();
  finish(out);
}
