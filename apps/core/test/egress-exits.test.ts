import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, posix, sep } from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';
import type { EgressStart, Reveal } from '@uuli/contract';
import type { EgressAnswer } from '../src/lib/api.ts';
import { emptyMemory, useThrowawayHome } from './home.ts';
import { parse } from 'svelte/compiler';
import ts from 'typescript';
import { ownAxes } from './fake-embed.ts';
import { call as mcp } from './mcp-call.ts';

useThrowawayHome('egress-exits');

// A stand-in for the embedding model: each new text gets its own direction.
const fakeEmbedder = ownAxes();

const { memory } = await import('@uuli/memory');
const { NOT_RECORDED } = await import('../src/lib/server/mcp.ts');
const { elevenSpeech, elevenVoiceList } = await import('../src/lib/server/ai/eleven.ts');
const { openGate } = await import('../src/lib/server/gate/index.ts');
const { GET } = await import('../src/routes/api/egress/+server.ts');
/** Words sealed by the speech exit's gate, as the voice sends them. */
const toSay = async (words: string) => (await openGate('speech')).sealValue(words);
before(async () => (await import('@uuli/models')).useEmbedder(fakeEmbedder));

describe('every way out writes its ledger row first', () => {
  const realFetch = globalThis.fetch;
  beforeEach(async () => {
    globalThis.fetch = realFetch;
    await (await memory()).db.query('delete from egress');
  });
  after(() => (globalThis.fetch = realFetch));

  /** The ledger, oldest first. */
  async function rows() {
    return (await (await memory()).egress({ limit: 50 })).reverse();
  }

  /** Runs `fn` while no ledger row can be written, as a failing disk would leave it. */
  async function withoutLedger(fn: () => Promise<void>) {
    const db = (await memory()).db;
    await db.query('alter table egress rename to egress_away');
    try {
      await fn();
    } finally {
      await db.query('alter table egress_away rename to egress');
    }
  }

  test('model downloads send no memory and need a ledger row before transfer', async () => {
    const { recordModelDownload } = await import('../src/lib/server/model-packs.ts');
    const url = 'https://models.uuli.com/search/v1.tar.gz';
    await recordModelDownload(url, async () => {
      const [row] = await rows();
      assert.equal(row.purpose, 'models');
      assert.equal(row.to, 'models.uuli.com');
      assert.equal(row.pieces, 0);
      assert.equal(row.ok, null);
    });
    assert.equal((await rows())[0].ok, true);
    await withoutLedger(async () => {
      await assert.rejects(
        recordModelDownload(url, async () => assert.fail()),
        /record/
      );
    });
  });

  /** Replaces `fetch` for one test, keeping each request it was given. */
  function stubFetch(reply: (url: string, init: RequestInit) => Promise<Response>) {
    const asked: { url: string; init: RequestInit }[] = [];
    globalThis.fetch = (async (url: string | URL | Request, init: RequestInit = {}) => {
      asked.push({ url: String(url), init });
      return reply(String(url), init);
    }) as typeof fetch;
    return asked;
  }

  test('every MCP answer is recorded, sized as the text the AI was given', async () => {
    const mem = await memory();
    const vectors = await fakeEmbedder(['Tern Sketchbook']);
    await mem.upsertNodes([
      {
        id: 'app:tern',
        type: 'item',
        kind: 'app',
        label: 'Tern Sketchbook',
        text: 'a drawing app they open most mornings',
        bucket: 'projects',
        weight: 20,
        embedding: vectors[0]
      }
    ]);
    await mem.saveReveal('r1', 'run1', {
      headline: 'Someone who sketches seabirds before work.',
      name: 'Robin',
      observations: [],
      questions: [],
      withheld: [],
      createdAt: '2026-11-01T00:00:00.000Z'
    } as unknown as Reveal);
    // Its headline as the reveal builds it: a claim per sentence (the truth layer).
    const { formHeadline } = await import('../src/lib/server/truth/formed.ts');
    await formHeadline({ headline: 'Someone who sketches seabirds before work.' });

    const whoAmI = await mcp('who_am_i');
    const buckets = await mcp('list_buckets');
    assert.match(whoAmI, /seabirds/, 'who_am_i answered from recall');
    assert.match(buckets, /Tern Sketchbook/, 'list_buckets answered with the node');

    const r = await rows();
    assert.deepEqual(
      r.map((x) => [x.purpose, x.to, x.bytes, x.ok]),
      [
        ['mcp:who_am_i', 'mcp', Buffer.byteLength(whoAmI), true],
        ['mcp:list_buckets', 'mcp', Buffer.byteLength(buckets), true]
      ]
    );
    assert.ok((r[0].pieces ?? 0) > 0, 'who_am_i records how many lines recall drew');
    assert.equal(r[1].pieces, null, 'list_buckets draws nothing from recall');
  });

  test('an MCP answer whose row cannot be written is not given', async () => {
    await withoutLedger(async () => {
      assert.equal(await mcp('list_buckets'), NOT_RECORDED);
    });
    assert.deepEqual(await rows(), []);
  });

  test('spoken words are recorded by their size, and the key never reaches a row', async () => {
    const asked = stubFetch(async () => new Response(new Uint8Array([1, 2, 3]), { status: 200 }));
    const audio = await elevenSpeech('key-abc', 'v1', await toSay('Hello there'));
    assert.deepEqual(audio, Buffer.from([1, 2, 3]));
    assert.equal(asked.length, 1);
    assert.equal((asked[0].init.headers as Record<string, string>)['xi-api-key'], 'key-abc');

    const r = await rows();
    assert.deepEqual(
      r.map((x) => [x.purpose, x.to, x.bytes, x.ok]),
      [['speech', 'elevenlabs', 11, true]]
    );
    for (const row of r) assert.doesNotMatch(JSON.stringify(row), /key-abc/);
  });

  test(
    'a speech request that hangs ends on its time limit and reads as not answered',
    { timeout: 5000 },
    async () => {
      stubFetch(
        (_url, init) =>
          new Promise((_resolve, reject) =>
            init.signal?.addEventListener('abort', () => reject(init.signal?.reason))
          )
      );
      assert.equal(await elevenSpeech('key-abc', 'v1', await toSay('Hello there'), 50), null);
      const r = await rows();
      assert.deepEqual(
        r.map((x) => [x.purpose, x.ok]),
        [['speech', false]]
      );
    }
  );

  test('the voice list is recorded with nothing sent, and a refusal reads as not answered', async () => {
    stubFetch(async () =>
      Response.json({
        voices: [
          { voice_id: 'v9', name: 'Marlow', category: 'premade', labels: { accent: 'warm' } }
        ]
      })
    );
    assert.deepEqual(await elevenVoiceList('key-abc'), [
      { id: 'v9', name: 'Marlow', category: 'premade', description: 'warm', preview: null }
    ]);
    stubFetch(async () => new Response('no', { status: 401 }));
    assert.equal(await elevenVoiceList('key-abc'), null);

    assert.deepEqual(
      (await rows()).map((x) => [x.purpose, x.to, x.bytes, x.ok]),
      [
        ['voice-list', 'elevenlabs', 0, true],
        ['voice-list', 'elevenlabs', 0, false]
      ]
    );
  });

  test('nothing goes to ElevenLabs when its row cannot be written', async () => {
    const asked = stubFetch(async () => new Response(new Uint8Array([1]), { status: 200 }));
    const words = await toSay('Hello there');
    await withoutLedger(async () => {
      assert.equal(await elevenSpeech('key-abc', 'v1', words), null);
    });
    assert.equal(asked.length, 0);
  });
});

describe('the ledger route Settings reads', () => {
  // "What left this Mac": the route Settings reads the ledger from, over a throwaway memory holding
  // 60 made-up requests three hours apart.
  before(emptyMemory);

  const HOUR = 3_600_000;
  const start = (over: Partial<EgressStart>): EgressStart => ({
    purpose: 'sort',
    to: 'claude',
    profile: null,
    model: null,
    tools: false,
    bytes: 1000,
    withheld: [],
    pieces: null,
    ...over
  });

  /** Newest first: a chat, Uuli's MCP answer, speech, then sorting, each 3 hours before the last. */
  const SEEDED = [
    start({ purpose: 'chat', tools: true, withheld: [{ category: 'money', count: 2 }] }),
    start({ purpose: 'mcp:who_am_i', to: 'mcp' }),
    start({ purpose: 'speech', to: 'elevenlabs' }),
    ...Array.from({ length: 57 }, () => start({}))
  ];
  const ids: string[] = [];

  before(async () => {
    const mem = await memory();
    const now = Date.now();
    for (const [i, row] of SEEDED.entries()) {
      const id = await mem.startEgress(row);
      // The ledger writes `at` as the time it is called; the fixture spreads the rows out.
      await mem.db.query('update egress set at = $2 where id = $1', [
        id,
        new Date(now - 60_000 - i * 3 * HOUR).toISOString()
      ]);
      ids.push(id);
    }
  });

  async function page(query = ''): Promise<EgressAnswer> {
    const url = new URL(`http://127.0.0.1/api/egress${query}`);
    return (await (await GET({ url } as Parameters<typeof GET>[0])).json()) as EgressAnswer;
  }

  test('the ledger lists 50 requests newest first, with what each was for and where it went', async () => {
    const first = await page();
    assert.equal(first.keepDays, 90);
    assert.deepEqual(
      first.rows.map((r) => r.id),
      ids.slice(0, 50)
    );
    assert.equal(first.rows[0].label, 'A chat you started');
    assert.equal(first.rows[0].toLabel, 'To Claude, default login');
    assert.deepEqual(first.rows[0].withheld, [{ category: 'money', count: 2 }]);
    assert.equal(first.rows[1].toLabel, 'To an AI you connected');
    assert.equal(first.rows[2].toLabel, 'To ElevenLabs');
  });

  test('the week sums only the requests of the last 7 days', async () => {
    const { week } = await page();
    // Rows 0 to 55 are under 168 hours old; 56 to 59 are older.
    assert.equal(
      week.reduce((n, w) => n + w.calls, 0),
      56
    );
    assert.deepEqual(
      week.find((w) => w.to === 'claude'),
      { to: 'claude', calls: 54, bytes: 54_000, tokens: 0, withheld: 2 }
    );
  });

  test('the next page starts after the last row shown and holds the other 10', async () => {
    const first = await page();
    const next = await page(`?before=${encodeURIComponent(first.rows[49].id)}`);
    assert.deepEqual(
      next.rows.map((r) => r.id),
      ids.slice(50)
    );
  });

  test('a before that names no row gives an empty page', async () => {
    const { rows } = await page('?before=yesterday');
    assert.deepEqual(rows, []);
  });
});

describe('what may start a process or fetch', () => {
  // Nothing reaches an AI or the internet outside the one path. A prompt reaches the user's AI app
  // only through callAi (`ai/call.ts`), which writes its ledger row first and runs the app through
  // `ai/run.ts`. A request to an outside address is made only under `lib/server/ai/`. An ability
  // sees only the contract. The guard reads the code's structure (import declarations and calls,
  // from TypeScript's parser), so a comment or a string that mentions `spawn(` never trips it, and
  // an import written another way never slips past.
  //
  // Its limit: a command passed as a value cannot be read. Each function that starts a process
  // from a command it is handed is listed below with what it runs, so a new one fails until it is
  // added. A call to a listed one with `claude` or `codex` written out counts as an AI-app start,
  // whether it calls it by its own name, an import or a re-export (`runFile` from @uuli/funnel).
  // A listed one passed on as a value and called from there is not seen.
  const ROOT = join(import.meta.dirname, '..', '..', '..');
  const APP_SRC = 'apps/core/src';
  const AI_DIR = `${APP_SRC}/lib/server/ai/`;
  const RUN = `${AI_DIR}run.ts`;
  const ABILITIES_DIR = `${APP_SRC}/lib/server/abilities/`;
  const ABILITY_RUNNER = `${ABILITIES_DIR}run.ts`;
  const HOOKS = `${APP_SRC}/hooks.server.ts`;
  const EVAL = 'apps/core/scripts/eval.ts';
  const CONNECT = 'apps/core/src/routes/api/connect/+server.ts';
  const SSH = 'packages/platform/src/ssh.ts';
  const SQLITE = 'packages/platform/src/sqlite.ts';
  const TOOLS = 'packages/platform/src/tools.ts';
  const SUPERVISED = 'packages/platform/src/supervised.ts';
  const PROJECT_APPS = 'packages/platform/src/project-apps.ts';
  const GROUPED = 'packages/platform/src/grouped.ts';

  /**
   * Every file that may start a process, and why. None but `ai/run.ts` starts an AI app with a
   * prompt; a new file that starts a process joins this list with its reason, or the guard fails.
   */
  const PROCESS_FILES: Record<string, string> = {
    'apps/core/src/lib/server/ai/provider-install.ts':
      'On an explicit Mac install request, sh or bash reads the verified provider installer from stdin',
    'packages/platform/src/path-list.ts':
      'Outside the desktop and sandbox, the login shell prints PATH using a fixed command',
    'packages/models/src/background.ts':
      'runs one local search and classification process with no inherited environment',
    'packages/models/src/speech.ts':
      'runs the local speech recognizer in the same Node with no inherited environment',
    'packages/models/src/decision.ts':
      'Dev runs its fixed offline decision worker with Node and no inherited environment',
    'packages/models/src/runtime.ts':
      'extracts only pinned data archives with the system tar program',
    'apps/core/src/lib/server/overlay.ts': 'pastes a draft into the app the user came from',
    'apps/core/src/lib/server/screen/look.ts':
      "runs uuli-screen for the pill's picture or a held text field on this Mac. In development, swiftc builds it once",
    'apps/core/src/lib/server/live/preview-inspect.ts':
      'Runs the fixed offscreen WebKit helper with one JSON request over stdin. Dev compiles it with swiftc.',
    'apps/core/src/lib/server/live/calendar-store.ts':
      "runs the app's own calendar helper (uuli-calendar, EventKit) for one change the user asked for",
    'packages/platform/src/exec.ts':
      "the platform's one runner for system tools (`run`), which never starts a Mac path on Windows",
    [SSH]: 'System OpenSSH to a reviewed alias or its host-key probe, gated in ssh-transport',
    [SQLITE]: "reads another app's SQLite database in a short-lived Node process of its own",
    [TOOLS]:
      "starts a user's tool by name (`spawnTool`), finding a Windows `.cmd` shim: the AI runner and Connect",
    [SUPERVISED]:
      "starts a long-running helper under a watchdog that stops it when Uuli ends: Uuli's own Postgres",
    [PROJECT_APPS]:
      'Opens a known worktree destination on user click or enters the fixed desktop sandbox helper.',
    [GROUPED]:
      "runs one program in a process group of its own, ended whole at its time limit: a work session's check or command, in the box"
  };

  /**
   * Every place a process starts whose command, written out, is `claude` or `codex`, as
   * `file#function`, and why it carries no prompt. It starts through child_process or through a
   * function in VARIABLE_COMMANDS. The runner takes the command as a value, so it sits in
   * VARIABLE_COMMANDS only.
   */
  const AI_APP_STARTS: Record<string, string> = {
    [`${EVAL}#judgeRun`]: "`claude --version`, kept with a judged run's verdicts",
    'apps/core/src/routes/api/connect/+server.ts#POST':
      "`claude mcp` remove and add through its own run for Uuli's MCP server"
  };

  /** Every file that imports the runner, and why. Only callAi gives it a prompt. */
  const RUNNER_IMPORTERS: Record<string, string> = {
    [`${AI_DIR}model-refresh.ts`]: 'A recorded provider metadata request with no prompt or tools',
    [`${AI_DIR}acp/connect.ts`]:
      'A user-confirmed ACP handshake under the ledger, without a prompt',
    [`${AI_DIR}call.ts`]: 'callAi: writes the ledger row, then sends the prompt',
    'apps/core/src/lib/server/agent-tools.ts':
      "reads the AI app's own help (`--help`, `features list`) for its flags, with no prompt"
  };

  /**
   * Every function that starts a process from a command it is handed, as `file#function`, and what
   * it runs. None but the runner gives `claude` or `codex` a prompt.
   */
  const VARIABLE_COMMANDS: Record<string, string> = {
    'apps/core/src/lib/server/ai/provider-install.ts#launchVerifiedInstaller':
      'On an explicit Mac install request, sh or bash reads the verified provider installer from stdin',
    'packages/platform/src/path-list.ts#loginPath':
      'Outside the desktop and sandbox, the login shell prints PATH using a fixed command',
    'apps/core/src/lib/server/live/mac-command.ts#prepareMacCommand':
      'One reviewed Mac command, or one user-approved absolute tool path and exact arguments with a scoped Keychain token',
    'packages/models/src/background.ts#start':
      'only the bundled model worker, private IPC and no command-line arguments',
    'packages/models/src/speech.ts#start':
      'only the bundled speech worker, local audio over IPC and no command-line arguments',
    'packages/models/src/runtime.ts#install':
      'only system tar from Windows System32 or /usr/bin, fixed arguments to extract a verified model archive into staging',
    'packages/models/src/decision.ts#start':
      'this same Node, running only decision-worker.ts with no arguments to classify a spoken app request in Dev',
    [`${RUN}#spawnCli`]: "the runner (runCli): the user's AI app, with the prompt callAi hands it",
    'apps/core/src/lib/server/agent-icon.ts#run': "defaults and sips, for an AI app's icon",
    'apps/core/src/lib/server/defender.ts#run': "Defender's read-only checks (codesign, csrutil)",
    'apps/core/src/lib/server/overlay.ts#run':
      "pbcopy, pbpaste and osascript, to paste a draft; lsappinfo, to check the app is still in front before the pill's paste",
    'apps/core/src/lib/server/people.ts#run': 'qlmanage and sips, to crop faces from Photos',
    'apps/core/src/routes/api/connect/+server.ts#run':
      "Sign-in status and Uuli MCP registration for Claude, Codex and Grok, plus a tools/list probe through Uuli's Node bridge",
    'apps/core/src/routes/api/setup/+server.ts#run': 'osascript and open, for the permission panes',
    'packages/platform/src/exec.ts#run':
      "the system tools every package runs (the scanners', the actions'), and the AI apps' `auth status`, `login status` and `--version`",
    [`${SSH}#openSSH`]: 'Fixed system ssh or ssh-keyscan, no local shell',
    [`${SQLITE}#inChild`]: 'this same Node, to run one SQLite query in a process of its own',
    [`${TOOLS}#spawnTool`]:
      "a user's tool by name: the AI runner's app and Connect's `mcp` commands",
    [`${PROJECT_APPS}#openProjectApp`]:
      'One installed terminal or editor from the platform allowlist with a validated worktree argument.',
    [`${PROJECT_APPS}#startProjectBox`]:
      'Only the trusted desktop helper with its fixed isolation switch. The script is data for the isolated child.',
    [`${GROUPED}#runGrouped`]:
      "the Mac's sandbox-exec for work sessions or the fixed interpreter for an approved skill script",
    'apps/core/src/lib/server/live/skill-run.ts#execute':
      'a private copy of an installed script named by a skill, with separate approval for its bytes and literal arguments',
    'apps/core/src/lib/server/live/commit.ts#local':
      'Only the fixed Git installation on Windows or Linux, with local worktree arguments, hooks off and network protocols disabled',
    'apps/core/src/lib/server/live/github.ts#output':
      'Fixed installations of Git and the approved code host CLI for reviewed requests and status checks, with no user-supplied shell input',
    'apps/core/src/lib/server/live/worktree.ts#git':
      'Apple Git inside sandbox-exec, with fixed local worktree and verification arguments on a start click',
    'apps/core/src/lib/server/live/dev-server.ts#supervise':
      'A managed preview runs a checked command in its worktree sandbox or a specifically approved native launch with the user’s Mac permissions',
    'apps/core/src/lib/server/live/box.ts#refreshPreviewSource':
      'The Mac worker preview sandbox runs system rsync with fixed local arguments from its read-only checkout to its disposable project',
    'apps/core/src/lib/server/live/box.ts#runBoxed':
      "a work session's check or shell command, inside sandbox-exec with a profile made for its folder",
    'apps/core/src/lib/server/screen/look.ts#startEditor':
      'the same fixed uuli-screen helper holds a field for dictation or form confirmation, with two JSON requests on stdin and a three-minute timeout',
    'apps/core/src/lib/server/screen/look.ts#runHelper':
      "the app's own uuli-screen helper at its fixed path in the app's resources (in development, the copy built from this checkout), with one JSON request on stdin (docs/decisions/2026-12-11_the-pill-sees-the-window-when-you-ask.md)",
    'apps/core/src/lib/server/live/preview-inspect.ts#run':
      'Runs the fixed offscreen WebKit helper with one JSON request over stdin. Dev compiles it with swiftc.',
    'apps/core/src/lib/server/live/calendar-store.ts#runHelper':
      "the app's own uuli-calendar helper at its fixed path in the app's resources, with one JSON request on stdin (docs/decisions/2026-12-08_uuli-changes-your-calendar-when-you-ask.md)",
    'apps/core/src/lib/server/live/installs.ts#realRun':
      'a tool install or uninstall the user said yes to: brew, npm, pipx, python3 -m pip or uv with fixed arguments and a package name checked for shape (docs/decisions/2026-12-07_uuli-installs-tools-with-a-yes.md)',
    [`${SUPERVISED}#startSupervised`]:
      "this same Node as the watchdog, which runs Uuli's own Postgres server (`postgres`) and nothing else",
    'apps/core/scripts/trace-persona.ts#runPersona':
      "this repo's persona build and a persona script's own child under node (the eval, facts-vs-words, the traces), sandboxed but for a judged eval, which reaches the AI only through callAi"
  };

  const PROCESS_MODULES = new Set(['node:child_process', 'child_process']);
  /** The child_process functions that start a process. */
  const PROCESS_STARTERS = new Set([
    'exec',
    'execSync',
    'execFile',
    'execFileSync',
    'spawn',
    'spawnSync',
    'fork'
  ]);

  /** One module a file reads: its name when written as a literal, and which of its names it takes. */
  interface ModuleRef {
    module: string | null;
    /** `all` for a namespace, default or dynamic import, which can reach every export. */
    names: string[] | 'all';
    line: number;
  }

  /** A call to a child_process function that starts a process. */
  interface ProcessStart {
    line: number;
    /** `file#function`: the named function the call is written in. */
    site: string;
    /** Written out and naming `claude` or `codex`, written out naming another program, or a value. */
    command: 'ai-app' | 'written' | 'value';
  }

  /** A call, not to child_process, whose command written out runs `claude` or `codex`. */
  interface AiAppCall {
    /** `file#function`: the named function the call is written in. */
    site: string;
    /** The name called, or for `ns.name(...)` the namespace. */
    callee: string;
    /** For `ns.name(...)`, the name; otherwise null. */
    member: string | null;
  }

  /** One name a file exports: the name it reads as, and its own name or its name in `from`. */
  interface ExportedName {
    /** `*` for `export * from`. */
    name: string;
    local: string;
    /** The module it is passed on from, as written, or null for the file's own. */
    from: string | null;
  }

  interface FileFacts {
    refs: ModuleRef[];
    /** Each local name a file imports: the module as written and its name there (`*`, a namespace). */
    imports: Map<string, { module: string; name: string }>;
    exports: ExportedName[];
    aiAppCalls: AiAppCall[];
    /** Every `fetch` call: its line, and the literal text its address starts with, or null. */
    fetches: { line: number; address: string | null }[];
    starts: ProcessStart[];
    /**
     * Every named call whose command (its first argument) is a value, not written out: one to a
     * listed function hands it a command, which makes the calling function a starter too.
     */
    valueCalls: { site: string; callee: string; member: string | null }[];
    /** Lines where a child_process function is used other than by a direct call. */
    passedOn: number[];
  }

  /** The literal text a node holds, or null when it is computed. A template keeps its head. */
  function literalText(node: ts.Node | undefined): string | null {
    if (!node) return null;
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
    if (ts.isTemplateExpression(node)) return node.head.text;
    return null;
  }

  function isFetch(callee: ts.Expression): boolean {
    if (ts.isIdentifier(callee)) return callee.text === 'fetch';
    return ts.isPropertyAccessExpression(callee) && callee.name.text === 'fetch';
  }

  /**
   * The names an import takes: none for a bare import, `all` for a namespace or a default import
   * (a default export can carry every other export with it).
   */
  function importedNames(clause: ts.ImportClause | undefined): string[] | 'all' {
    if (!clause) return [];
    const bindings = clause.namedBindings;
    if (clause.name || (bindings && ts.isNamespaceImport(bindings))) return 'all';
    return (bindings?.elements ?? []).map((e) => (e.propertyName ?? e.name).text);
  }

  /** Each local name an import gives, and its name in the module: `default`, or `*` for a namespace. */
  function importBindings(clause: ts.ImportClause | undefined): [string, string][] {
    const out: [string, string][] = clause?.name ? [[clause.name.text, 'default']] : [];
    const bindings = clause?.namedBindings;
    if (bindings && ts.isNamespaceImport(bindings)) out.push([bindings.name.text, '*']);
    if (bindings && ts.isNamedImports(bindings))
      for (const e of bindings.elements) out.push([e.name.text, (e.propertyName ?? e.name).text]);
    return out;
  }

  /**
   * Each local name a file gives a child_process export by a named import, and that export. A call
   * is a process start only through these names, so a function of the file's own that is also
   * called `spawn` is not one.
   */
  function processBindings(source: ts.SourceFile): Map<string, string> {
    const names = new Map<string, string>();
    for (const s of source.statements) {
      if (!ts.isImportDeclaration(s) || !PROCESS_MODULES.has(literalText(s.moduleSpecifier) ?? ''))
        continue;
      const bindings = s.importClause?.namedBindings;
      if (bindings && ts.isNamedImports(bindings))
        for (const e of bindings.elements) names.set(e.name.text, (e.propertyName ?? e.name).text);
    }
    return names;
  }

  /** The named function a node is written in, through any callback it sits inside. */
  function enclosingFunction(node: ts.Node): string {
    for (let n = node.parent; n; n = n.parent) {
      if ((ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n)) && n.name)
        return n.name.getText();
      const fn = ts.isArrowFunction(n) || ts.isFunctionExpression(n);
      if (fn && ts.isVariableDeclaration(n.parent) && ts.isIdentifier(n.parent.name))
        return n.parent.name.text;
    }
    return '(top level)';
  }

  /**
   * Whether a written command or argument runs `claude` or `codex`: a word whose last path part
   * is the app, so `/usr/bin/env claude` and `sh -c 'codex exec'` count too.
   */
  function runsAiApp(texts: string[]): boolean {
    return texts.some((t) =>
      t.split(/[\s'"`;&|()]+/).some((word) => /^(claude|codex)$/.test(word.split('/').pop() ?? ''))
    );
  }

  /** How a process start names its program: written out (and which), or a value. */
  function commandOf(call: ts.CallExpression): ProcessStart['command'] {
    const [command, args] = call.arguments;
    if (!command || !ts.isStringLiteralLike(command)) return 'value';
    const written = [command.text];
    if (args && ts.isArrayLiteralExpression(args))
      for (const a of args.elements) written.push(literalText(a) ?? '');
    return runsAiApp(written) ? 'ai-app' : 'written';
  }

  /**
   * The names a statement exports: `export function`, `export const`, `export { ... }` with or
   * without `from`, and `export * from`. `export * as ns from` is not followed.
   */
  function exportedNames(node: ts.Node): ExportedName[] {
    if (ts.isExportDeclaration(node)) {
      const from = node.moduleSpecifier ? literalText(node.moduleSpecifier) : null;
      const clause = node.exportClause;
      if (!clause) return from ? [{ name: '*', local: '*', from }] : [];
      if (!ts.isNamedExports(clause)) return [];
      return clause.elements.map((e) => ({
        name: e.name.text,
        local: (e.propertyName ?? e.name).text,
        from
      }));
    }
    const modifiers = ts.canHaveModifiers(node) ? ts.getModifiers(node) : undefined;
    if (!modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) return [];
    const asDefault = modifiers.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword);
    const locals =
      ts.isFunctionDeclaration(node) && node.name
        ? [node.name.text]
        : ts.isVariableStatement(node)
          ? node.declarationList.declarations.flatMap((d) =>
              ts.isIdentifier(d.name) ? [d.name.text] : []
            )
          : [];
    return locals.map((local) => ({ name: asDefault ? 'default' : local, local, from: null }));
  }

  /** Whether an identifier is a use of a name, not a property name or an import's own name. */
  function isUse(node: ts.Identifier): boolean {
    const p = node.parent;
    if (ts.isImportSpecifier(p) || ts.isTypeQueryNode(p)) return false;
    return !((ts.isPropertyAccessExpression(p) || ts.isPropertyAssignment(p)) && p.name === node);
  }

  /** What one script reads, fetches and starts. `firstLine` places a Svelte script in its file. */
  function scriptFacts(file: string, code: string, firstLine: number, into: FileFacts): void {
    const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const lineOf = (node: ts.Node) =>
      firstLine + source.getLineAndCharacterOfPosition(node.getStart(source)).line;
    // Only the functions that start a process: the `ChildProcess` class, a type or a stand-in that
    // never starts, is not one.
    const processNames = new Map(
      [...processBindings(source)].filter(([, name]) => PROCESS_STARTERS.has(name))
    );
    const visit = (node: ts.Node): void => {
      into.exports.push(...exportedNames(node));
      if (ts.isImportDeclaration(node)) {
        const module = literalText(node.moduleSpecifier);
        const clause = node.importClause;
        into.refs.push({ module, names: importedNames(clause), line: lineOf(node) });
        if (module)
          for (const [local, name] of importBindings(clause))
            into.imports.set(local, { module, name });
      } else if (ts.isExportDeclaration(node) && node.moduleSpecifier) {
        const module = literalText(node.moduleSpecifier);
        const clause = node.exportClause;
        const names =
          clause && ts.isNamedExports(clause)
            ? clause.elements.map((e) => (e.propertyName ?? e.name).text)
            : 'all';
        into.refs.push({ module, names, line: lineOf(node) });
        // A re-export hands child_process on to files the guard reads as not starting one.
        if (module && PROCESS_MODULES.has(module)) into.passedOn.push(lineOf(node));
      } else if (
        ts.isImportEqualsDeclaration(node) &&
        ts.isExternalModuleReference(node.moduleReference)
      ) {
        const module = literalText(node.moduleReference.expression);
        into.refs.push({ module, names: 'all', line: lineOf(node) });
      } else if (ts.isCallExpression(node)) {
        const callee = node.expression;
        const loads =
          callee.kind === ts.SyntaxKind.ImportKeyword ||
          (ts.isIdentifier(callee) && callee.text === 'require');
        if (loads) {
          const module = ts.isStringLiteralLike(node.arguments[0]) ? node.arguments[0].text : null;
          into.refs.push({ module, names: 'all', line: lineOf(node) });
        }
        if (isFetch(callee))
          into.fetches.push({ line: lineOf(node), address: literalText(node.arguments[0]) });
        const site = `${file}#${enclosingFunction(node)}`;
        const started = ts.isIdentifier(callee) ? processNames.get(callee.text) : undefined;
        if (started && PROCESS_STARTERS.has(started))
          into.starts.push({ line: lineOf(node), site, command: commandOf(node) });
        else if (commandOf(node) === 'value' && node.arguments.length > 0) {
          if (ts.isIdentifier(callee))
            into.valueCalls.push({ site, callee: callee.text, member: null });
          else if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression))
            into.valueCalls.push({
              site,
              callee: callee.expression.text,
              member: callee.name.text
            });
        } else if (commandOf(node) === 'ai-app') {
          // Kept for every named call; only one that reaches a listed function counts, once
          // every file's exports are known.
          if (ts.isIdentifier(callee))
            into.aiAppCalls.push({ site, callee: callee.text, member: null });
          else if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression))
            into.aiAppCalls.push({
              site,
              callee: callee.expression.text,
              member: callee.name.text
            });
        }
      } else if (ts.isIdentifier(node) && processNames.has(node.text) && isUse(node)) {
        const call = node.parent;
        if (!ts.isCallExpression(call) || call.expression !== node)
          into.passedOn.push(lineOf(node));
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }

  /** A Svelte file's scripts, each read by the same walker as a `.ts` file. */
  function svelteFacts(file: string, code: string, into: FileFacts): void {
    const ast = parse(code, { modern: true });
    for (const script of [ast.module, ast.instance]) {
      if (!script) continue;
      // Svelte's parser gives every node its offsets in the file; the ESTree type does not declare them.
      const { start, end } = script.content as unknown as { start: number; end: number };
      const firstLine = code.slice(0, start).split('\n').length - 1;
      scriptFacts(file, code.slice(start, end), firstLine, into);
    }
  }

  // Use the same slash-separated identifiers as the reviewed lists and module imports on every OS.
  function sourceFiles(dir: string): string[] {
    return readdirSync(join(ROOT, dir), { recursive: true, encoding: 'utf8' })
      .map((f) => posix.join(dir, f.replaceAll(sep, '/')))
      .filter((f) => /\.(ts|svelte)$/.test(f) && !/\.test\.ts$/.test(f) && !/\/test\//.test(f));
  }

  function factsOf(paths: string[]): Map<string, FileFacts> {
    const out = new Map<string, FileFacts>();
    for (const file of paths) {
      const code = readFileSync(join(ROOT, file), 'utf8');
      const f: FileFacts = {
        refs: [],
        imports: new Map(),
        exports: [],
        aiAppCalls: [],
        fetches: [],
        starts: [],
        valueCalls: [],
        passedOn: []
      };
      if (file.endsWith('.svelte')) svelteFacts(file, code, f);
      else scriptFacts(file, code, 0, f);
      out.set(file, f);
    }
    return out;
  }

  const packageSources = readdirSync(join(ROOT, 'packages')).flatMap((p) => {
    try {
      return sourceFiles(`packages/${p}/src`);
    } catch {
      return []; // A package with no src folder has no source for the app.
    }
  });
  /** The app's and the packages' own files: what the app runs. */
  const facts = factsOf([...sourceFiles(APP_SRC), ...packageSources].sort());
  /**
   * Those files and the app's developer tools (scripts, and evals when there are any). The tools
   * never ship, so the per-file process list above leaves them out, but a tool can still send a
   * prompt or reach an outside address, so the checks of AI apps, the runner and outside requests
   * read them too.
   */
  const everyFile = new Map([
    ...facts,
    ...factsOf(
      ['apps/core/scripts', 'apps/core/evals']
        .filter((dir) => existsSync(join(ROOT, dir)))
        .flatMap(sourceFiles)
        .sort()
    )
  ]);

  /** Each place that matches, as `file:line`, one per line, for a failure that names them. */
  const sites = (pick: (f: FileFacts) => number[], from: Map<string, FileFacts> = facts) =>
    [...from].flatMap(([file, f]) => pick(f).map((line) => `${file}:${line + 1}`));

  const processRefs = (f: FileFacts) =>
    f.refs.filter((r) => r.module && PROCESS_MODULES.has(r.module));

  /** A file's repo path without its extension: what a module specifier resolves to. */
  const moduleOf = (file: string) => file.replace(/\.(ts|js)$/, '');

  /** Each workspace package's name, and the module its package.json exports as `.`. */
  const PACKAGE_ENTRIES = new Map(
    readdirSync(join(ROOT, 'packages')).flatMap((dir) => {
      const manifest = join(ROOT, 'packages', dir, 'package.json');
      if (!existsSync(manifest)) return [];
      const pkg = JSON.parse(readFileSync(manifest, 'utf8')) as {
        name: string;
        exports?: Record<string, string>;
      };
      const main = pkg.exports?.['.'];
      return main ? [[pkg.name, moduleOf(posix.join('packages', dir, main))] as const] : [];
    })
  );

  /**
   * The repo path, without its extension, that a module specifier names in this repo (the app's
   * own, a relative path, or a workspace package by name), or null.
   */
  function repoModule(file: string, spec: string): string | null {
    const entry = PACKAGE_ENTRIES.get(spec);
    if (entry) return entry;
    const local = spec.replace(/^[#$]lib\//, `${APP_SRC}/lib/`);
    if (local.startsWith('.')) return moduleOf(posix.join(posix.dirname(file), local));
    return local.startsWith(`${APP_SRC}/`) ? moduleOf(local) : null;
  }

  /** The sorted `file#function` sites of every process start whose command is of one kind. */
  const startSites = (command: ProcessStart['command']) =>
    [
      ...new Set(
        [...everyFile.values()].flatMap((f) =>
          f.starts.filter((s) => s.command === command).map((s) => s.site)
        )
      )
    ].sort();

  /**
   * Each module's names for a function in VARIABLE_COMMANDS: its own export of one, then every
   * name that passes one on (`export { run as runFile } from`, `export * from`), followed until
   * no name is new.
   */
  function wrapperNames(
    seeds: string[] = Object.keys(VARIABLE_COMMANDS)
  ): Map<string, Set<string>> {
    const names = new Map<string, Set<string>>();
    const add = (module: string, name: string): boolean => {
      const known = names.get(module) ?? new Set<string>();
      if (known.has(name)) return false;
      names.set(module, known.add(name));
      return true;
    };
    for (const site of seeds) {
      const [file, fn] = site.split('#');
      for (const e of everyFile.get(file)?.exports ?? [])
        if (e.from === null && e.local === fn) add(moduleOf(file), e.name);
    }
    for (let grew = true; grew;) {
      grew = false;
      for (const [file, f] of everyFile)
        for (const e of f.exports) {
          const from = e.from === null ? null : repoModule(file, e.from);
          const there = [...((from && names.get(from)) || [])];
          const passed = e.name === '*' ? there.filter((n) => n !== 'default') : [];
          if (e.name !== '*' && there.includes(e.local)) passed.push(e.name);
          for (const name of passed) grew = add(moduleOf(file), name) || grew;
        }
    }
    return names;
  }
  const wrappers = wrapperNames();

  /**
   * The platform's own starters, which take the command as their first argument: a function that
   * hands one of them a command it was handed starts a process from a value, as one calling
   * child_process with it did before they moved to the platform.
   */
  const PLATFORM_STARTERS = [
    'packages/platform/src/exec.ts#run',
    `${TOOLS}#spawnTool`,
    `${GROUPED}#runGrouped`
  ];
  const platformStarters = wrapperNames(PLATFORM_STARTERS);

  /** Whether a call in `file` reaches a function in VARIABLE_COMMANDS, by any name it has there. */
  function reachesListed(file: string, f: FileFacts, c: { callee: string; member: string | null }) {
    if (c.member === null && `${file}#${c.callee}` in VARIABLE_COMMANDS) return true;
    const ref = f.imports.get(c.callee);
    const name = c.member === null ? ref?.name : ref?.name === '*' ? c.member : undefined;
    const module = ref && repoModule(file, ref.module);
    return !!(name && name !== '*' && module && wrappers.get(module)?.has(name));
  }

  /**
   * The `file#function` sites of every call to a function in VARIABLE_COMMANDS, by its own name in
   * its own file or by any name an import or re-export gives it, whose command written out runs
   * `claude` or `codex`.
   */
  const wrapperAiAppSites = () =>
    [...everyFile].flatMap(([file, f]) =>
      f.aiAppCalls.filter((c) => reachesListed(file, f, c)).map((c) => c.site)
    );

  /**
   * The app's `file#function` sites that hand the platform's `run` or `spawnTool` a command they
   * were handed, by any name an import or re-export gives them (`runFile` from @uuli/funnel). The
   * packages' own helpers are covered by the platform's entries, as the funnel's runner covered the
   * scanners before.
   */
  const wrapperValueSites = () =>
    [...everyFile]
      .filter(([file]) => file.startsWith('apps/'))
      .flatMap(([file, f]) =>
        f.valueCalls
          .filter((c) => {
            const ref = f.imports.get(c.callee);
            const name = c.member === null ? ref?.name : ref?.name === '*' ? c.member : undefined;
            const module = ref && repoModule(file, ref.module);
            return !!(name && name !== '*' && module && platformStarters.get(module)?.has(name));
          })
          .map((c) => c.site)
      );

  /**
   * Server code: lib/server, every `+server.ts` and `*.server.ts` under the app, the developer
   * tools and every package. Any `*.server.ts` counts, hooks.server.ts too, because the rule is
   * every file that runs on the server, not a list of folders. Browser code (lib/api.ts,
   * organize/client.ts and every other file outside lib/server) fetches the app's own server and
   * is out of scope here.
   */
  const isServerFile = (file: string) =>
    !file.startsWith(`${APP_SRC}/`) ||
    file.startsWith(`${APP_SRC}/lib/server/`) ||
    /[+.]server\.ts$/.test(file);

  test('the guard read the files it vouches for', () => {
    assert.ok(facts.has(RUN), `${RUN} was not found`);
    const svelteScripts = [...facts].filter(
      ([file, f]) => file.endsWith('.svelte') && f.refs.length
    );
    assert.ok(svelteScripts.length > 0, 'no Svelte script was read');
  });

  test('every import names its module as written, so none can hide a process or the internet', () => {
    assert.deepEqual(
      sites((f) => f.refs.filter((r) => r.module === null).map((r) => r.line)),
      []
    );
  });

  test('the files that start a process are exactly the listed ones', () => {
    const starters = [...facts].filter(([, f]) => processRefs(f).length).map(([file]) => file);
    assert.deepEqual(starters, Object.keys(PROCESS_FILES).sort());
  });

  test('only the core boundary takes the keychain from the platform, so tests never reach the real one', () => {
    const SECRET_ACTIONS = ['readSecret', 'saveSecret', 'deleteSecret'];
    const takers = [...facts]
      .filter(
        ([file, f]) =>
          file.startsWith(`${APP_SRC}/`) &&
          f.refs.some(
            (r) =>
              r.module !== null &&
              repoModule(file, r.module) === repoModule(file, '@uuli/platform') &&
              (r.names === 'all' || r.names.some((n) => SECRET_ACTIONS.includes(n)))
          )
      )
      .map(([file]) => file);
    assert.deepEqual(takers, [`${APP_SRC}/lib/server/secrets.ts`]);
  });

  test('only the platform imports spawn, and only the AI runner and Connect import its spawnTool', () => {
    const spawns = sites((f) =>
      processRefs(f)
        .filter((r) => r.names === 'all' || r.names.includes('spawn'))
        .map((r) => r.line)
    );
    const files = spawns.map((s) => s.slice(0, s.lastIndexOf(':')));
    assert.deepEqual(
      files,
      [GROUPED, PROJECT_APPS, SQLITE, SSH, SUPERVISED, TOOLS],
      `spawn is imported at:\n${spawns.join('\n')}`
    );
    // What ships: the app and the packages. The developer tools are read by the AI-app check below.
    const users = [...facts]
      .filter(([file, f]) =>
        f.refs.some(
          (r) =>
            r.module !== null &&
            repoModule(file, r.module) === repoModule(file, '@uuli/platform') &&
            (r.names === 'all' || r.names.includes('spawnTool'))
        )
      )
      .map(([file]) => file);
    assert.deepEqual(users, [RUN, CONNECT].sort());
  });

  test('every request to an outside address is made under lib/server/ai', () => {
    const all = sites((f) =>
      f.fetches
        .filter((c) => c.address !== null && /^https?:\/\//.test(c.address))
        .map((c) => c.line)
    );
    assert.ok(
      all.some((s) => s.startsWith(AI_DIR)),
      'no outside request was found under ai/'
    );
    assert.deepEqual(
      all.filter((s) => !s.startsWith(AI_DIR)),
      []
    );
  });

  test('an ability imports only the contract', () => {
    // Uuli ships no ability today, so finding the runner shows the guard reads the folder an ability
    // would be added to.
    assert.ok(facts.has(ABILITY_RUNNER), `${ABILITY_RUNNER} was not found`);
    const abilities = [...facts].filter(
      ([file]) => file.startsWith(ABILITIES_DIR) && file !== ABILITY_RUNNER
    );
    for (const [file, f] of abilities) {
      assert.ok(f.refs.length > 0, `${file} imports nothing, so the guard cannot vouch for it`);
      for (const r of f.refs)
        assert.equal(r.module, '@uuli/contract', `${file}:${r.line + 1} imports ${r.module}`);
    }
  });

  test('every process is started by a direct call to a named import, so the checks can read it', () => {
    const hidden = sites(
      (f) => [
        ...processRefs(f)
          .filter((r) => r.names === 'all')
          .map((r) => r.line),
        ...f.passedOn
      ],
      everyFile
    );
    assert.deepEqual(hidden, [], `child_process is reached another way at:\n${hidden.join('\n')}`);
    assert.ok(
      startSites('written').length + startSites('value').length > 0,
      'no process start was found'
    );
  });

  test('a claude or codex process starts, with its command written out, only where listed, whether through child_process or a listed function under any name', () => {
    const funnel = repoModule(RUN, '@uuli/funnel');
    assert.ok(
      funnel && wrappers.get(funnel)?.has('runFile'),
      "the funnel's runFile was not read as a listed function"
    );
    const starts = new Set([...startSites('ai-app'), ...wrapperAiAppSites()]);
    assert.deepEqual([...starts].sort(), Object.keys(AI_APP_STARTS).sort());
  });

  test('every function that starts a process from a command it is handed is listed', () => {
    const found = new Set([...startSites('value'), ...wrapperValueSites()]);
    assert.deepEqual([...found].sort(), Object.keys(VARIABLE_COMMANDS).sort());
  });

  test('only callAi and the own-setup probe import the AI runner', () => {
    const runner = moduleOf(RUN);
    const importers = [...everyFile]
      .filter(
        ([file, f]) =>
          file !== RUN &&
          f.refs.some(
            (r) =>
              r.module !== null &&
              repoModule(file, r.module) === runner &&
              (r.names === 'all' || r.names.includes('runCli'))
          )
      )
      .map(([file]) => file);
    assert.deepEqual(importers, Object.keys(RUNNER_IMPORTERS).sort());
  });

  test('server code outside lib/server/ai fetches only paths on the app itself', () => {
    const server = [...everyFile].filter(([file]) => isServerFile(file));
    for (const file of [HOOKS, EVAL, RUN, 'packages/funnel/src/util/exec.ts'])
      assert.ok(
        server.some(([f]) => f === file),
        `${file} was not read as server code`
      );
    const fetches = server.flatMap(([file, f]) =>
      f.fetches.map((c) => ({ ...c, at: `${file}:${c.line + 1}` }))
    );
    assert.ok(
      fetches.some((c) => c.at.startsWith(AI_DIR)),
      'no request was found under ai/'
    );
    // `//` starts an address on another host, so only a single `/` stays on the app.
    const outside = fetches.filter(
      (c) => !c.at.startsWith(AI_DIR) && !(c.address !== null && /^\/(?!\/)/.test(c.address))
    );
    assert.deepEqual(
      outside.map((c) => c.at),
      []
    );
  });
});
