import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { unzipSync, strFromU8 } from 'fflate';
import { useThrowawayHome } from './home.ts';
const root = useThrowawayHome('support');
const { record, trace, scope, withHistory } = await import('#lib/server/diagnostics.ts');
const { openHistory } = await import('#lib/server/diagnostic-store.ts');
const { bundle } = await import('#lib/server/diagnostic-export.ts');
const { POST, GET } = await import('../src/routes/api/diagnostics/+server.ts');
const post = (payload: unknown) =>
  POST({
    request: new Request('http://localhost/api/diagnostics', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload)
    })
  } as Parameters<typeof POST>[0]);
const secret = 'pretend-token-do-not-save@example.invalid';

test('voice setup reports progress states without recordings or download details', async (t) => {
  const db = openHistory(join(root, 'speech-setup'));
  t.after(() => db.close());
  withHistory(db, () => {
    record('voice.model', { reason: 'downloading', ms: 3 });
    record('voice.transcription', { dictation: true, reason: 'downloading', ms: 4 });
    // @ts-expect-error Reject download URLs.
    record('voice.model', { reason: 'downloading', ms: 3, url: secret });
    // @ts-expect-error Reject audio and transcripts.
    record('voice.transcription', { dictation: true, reason: 'downloading', ms: 4, text: secret });
  });
  const rows = db.read(0);
  assert.equal(rows.length, 2);
  assert.ok(!JSON.stringify(rows).includes(secret));
  const files = unzipSync((await bundle(db, { action: 'export', range: 'day' }))!.bytes);
  assert.match(strFromU8(files['events.jsonl']), /downloading/);
  for (const file of Object.values(files)) assert.ok(!strFromU8(file).includes(secret));
});

test('chat branch diagnostics omit the opening message and title', async (t) => {
  const db = openHistory(join(root, 'branch'));
  t.after(() => db.close());
  withHistory(db, () => {
    record('chat.branch', { outcome: 'forked' });
    // @ts-expect-error No message content belongs in diagnostics.
    record('chat.branch', { outcome: 'offered', title: secret, prompt: secret });
  });
  assert.deepEqual(
    db.read(0).map((r) => r.data),
    [{ outcome: 'forked' }]
  );
  const files = unzipSync((await bundle(db, { action: 'export', range: 'day' }))!.bytes);
  assert.match(strFromU8(files['events.jsonl']), /chat\.branch/);
  for (const file of Object.values(files)) assert.ok(!strFromU8(file).includes(secret));
});

test('GitHub star results carry no account or command output', async (t) => {
  const db = openHistory(join(root, 'star'));
  t.after(() => db.close());
  withHistory(db, () => {
    record('github.star', { outcome: 'failed' });
    // @ts-expect-error Never retain a CLI login or error.
    record('github.star', { outcome: 'failed', login: secret, error: secret });
    // @ts-expect-error Outcomes are closed.
    record('github.star', { outcome: secret });
  });
  assert.deepEqual(
    db.read(0).map((r) => r.data),
    [{ outcome: 'failed' }]
  );
  const files = unzipSync((await bundle(db, { action: 'export', range: 'day' }))!.bytes);
  assert.match(strFromU8(files['events.jsonl']), /github\.star/);
  for (const file of Object.values(files)) assert.ok(!strFromU8(file).includes(secret));
});

test('Antigravity startup and stream failures export no private provider data', async (t) => {
  const db = openHistory(join(root, 'agy'));
  t.after(() => db.close());
  withHistory(db, () => {
    record('agy.startup', { phase: 'init', ms: 415 });
    record('provider.failure', { provider: 'agy', reason: 'stream-idle' });
    // @ts-expect-error startup diagnostics must not contain provider output
    record('agy.startup', { phase: 'init', ms: 415, output: secret });
    // @ts-expect-error no API messages in failure reasons
    record('provider.failure', { provider: 'agy', reason: secret });
  });
  assert.equal(db.read(0).length, 2);
  const files = unzipSync((await bundle(db, { action: 'export', range: 'day' }))!.bytes);
  assert.match(strFromU8(files['events.jsonl']), /"event":"agy.startup"/);
  for (const file of Object.values(files)) assert.ok(!strFromU8(file).includes(secret));
});

test('provider folder retries report outcomes without paths or errors', async (t) => {
  const db = openHistory(join(root, 'cleanup'));
  t.after(() => db.close());
  withHistory(db, () => {
    record('provider.cleanup', { outcome: 'recovered' });
    record('provider.cleanup', { outcome: 'failed' }, 'warn');
    // @ts-expect-error no working directory or provider error
    record('provider.cleanup', { outcome: 'failed', path: secret, error: secret });
    // @ts-expect-error no free text in the outcome
    record('provider.cleanup', { outcome: secret });
  });
  const rows = db.read(0);
  assert.deepEqual(
    rows.map((row) => row.data),
    [{ outcome: 'recovered' }, { outcome: 'failed' }]
  );
  assert.ok(!JSON.stringify(rows).includes(secret));
  const files = unzipSync((await bundle(db, { action: 'export', range: 'day' }))!.bytes);
  assert.match(strFromU8(files['events.jsonl']), /"event":"provider.cleanup"/);
  for (const file of Object.values(files)) assert.ok(!strFromU8(file).includes(secret));
});

test('slow reads report just their phase and elapsed time, even when a read throws', async (t) => {
  const { timeRead } = await import('#lib/server/timing.ts');
  const db = openHistory(join(root, 'slow-reads'));
  t.after(() => db.close());
  let ms = 0;
  t.mock.method(performance, 'now', () => ms);
  await withHistory(db, async () => {
    await timeRead('search.index', async () => (ms += 249));
    assert.equal(
      await timeRead('recall.names', async () => {
        ms += 250;
        return secret;
      }),
      secret
    );
    await assert.rejects(
      timeRead('cares.refresh', async () => {
        ms += 700;
        throw new Error(secret);
      })
    );
    // @ts-expect-error neither a caller's label nor a query is a permitted phase
    record('read.slow', { phase: secret, ms: 500 });
    // @ts-expect-error no search terms beside a valid phase
    record('read.slow', { phase: 'search.index', ms: 500, query: secret });
  });
  const rows = db.read(0);
  assert.deepEqual(
    rows.map((r) => r.data),
    [
      { phase: 'recall.names', ms: 250 },
      { phase: 'cares.refresh', ms: 700 }
    ]
  );
  assert.ok(!JSON.stringify(rows).includes(secret));
  const files = unzipSync((await bundle(db, { action: 'export', range: 'day' }))!.bytes);
  assert.match(strFromU8(files['events.jsonl']), /"event":"read.slow"/);
  for (const file of Object.values(files)) assert.ok(!strFromU8(file).includes(secret));
});

test('terminal cleanup reports only a fixed outcome in storage and export', async (t) => {
  const db = openHistory(join(root, 'terminal'));
  t.after(() => db.close());
  await withHistory(db, async () => {
    record('chat.terminalEnd', { outcome: 'ended' });
    record('chat.terminalEnd', { outcome: 'failed' });
    // @ts-expect-error no terminal identifiers or output in reports
    record('chat.terminalEnd', { outcome: 'ended', tab: secret, output: secret });
    // @ts-expect-error no free text
    record('chat.terminalEnd', { outcome: secret });
  });
  const rows = db.read(0);
  assert.deepEqual(
    rows.map((row) => row.data),
    [{ outcome: 'ended' }, { outcome: 'failed' }]
  );
  assert.ok(!JSON.stringify(rows).includes(secret));
  const files = unzipSync((await bundle(db, { action: 'export', range: 'day' }))!.bytes);
  assert.match(strFromU8(files['events.jsonl']), /"event":"chat.terminalEnd"/);
  for (const file of Object.values(files)) assert.ok(!strFromU8(file).includes(secret));
});

test('the same closed schema guards storage, report and clear', async () => {
  const dir = join(root, 'log', 'Diagnostics');
  const downloads = join(process.env.HOME!, 'Downloads');
  mkdirSync(downloads);
  const db = openHistory(dir);
  writeFileSync(join(dir, '..', 'core.log'), secret);
  writeFileSync(join(dir, '..', 'timing.jsonl'), secret);
  await withHistory(db, async () => {
    let request = '';
    trace(() => {
      request = scope()!.request;
      record('chat.submitted', {});
      record('cli.version', { provider: 'claude', version: '2.4.11' });
      record('chat.failed', { reason: 'incomplete' }, 'error');
    });
    for (const event of [
      'ai.ended',
      'cli.ended',
      'provider.check',
      'mcp.denied',
      'chat.stopped',
      'chat.checkpoint',
      'chat.commitSelection',
      'desktop.runtime',
      'chat.archiveShortcut',
      'chat.worktreeOpen',
      'voice.state',
      'chat.failed',
      'hud.notification',
      'ui.failed',
      'database.operation',
      'openBrain.import',
      'model.download',
      'mcp.live'
    ]) {
      for (const key of [
        'message',
        'reply',
        'args',
        'token',
        'url',
        'path',
        'response',
        'audio',
        'name',
        'stderr',
        'stack'
      ]) {
        const untyped: unknown = { [key]: secret };
        record(event as 'chat.failed', untyped as { reason: 'exception' });
      }
    }
    record('openBrain.import', { outcome: 'complete', token: secret } as { outcome: 'complete' });
    // @ts-expect-error runtime events never accept host aliases or session paths
    record('desktop.runtime', { event: 'wake', alias: secret, path: secret });
    // @ts-expect-error worktree paths stay out of diagnostics
    record('chat.checkpoint', { action: 'revert', outcome: 'done', path: secret });
    // @ts-expect-error archive choices never log paths
    record('chat.archiveShortcut', { outcome: 'enabled', path: secret });
    // @ts-expect-error worktree actions never log paths
    record('chat.worktreeOpen', { outcome: 'opened', path: secret });
    // @ts-expect-error commit selections must never log file names
    record('chat.commitSelection', { outcome: 'committed', files: [secret] });
    const rows = db.read(0);
    assert.equal(rows.length, 3);
    assert.equal(db.add({ ...rows[0], build: secret }), false);
    assert.equal(db.add({ ...rows[0], version: secret }), false);
    const earlier = {
      ...rows[2],
      version: '0.0.7',
      build: 'abcdef012345',
      request: crypto.randomUUID(),
      at: new Date(Date.now() - 86400_000 * 3).toISOString()
    };
    assert.ok(db.add(earlier));
    const archive = await bundle(db, {
      action: 'export',
      range: 'incident',
      request: earlier.request
    });
    const previous = unzipSync(archive!.bytes);
    assert.match(strFromU8(previous['timeline.txt']), /v0\.0\.7 build=abcdef012345/);
    assert.deepEqual(JSON.parse(strFromU8(previous['events.jsonl'])), earlier);
    assert.ok(
      db.add({
        ...rows[0],
        at: new Date(Date.now() - 3600000).toISOString(),
        request: crypto.randomUUID()
      })
    );
    assert.ok(
      db.add({
        ...rows[0],
        at: new Date(Date.now() - 2 * 86400000).toISOString(),
        request: crypto.randomUUID()
      })
    );
    assert.equal((await bundle(db, { action: 'export', range: 'day' }))?.count, 4);
    assert.equal((await bundle(db, { action: 'export', range: 'week' }))?.count, 6);
    assert.equal(
      (
        await bundle(db, {
          action: 'export',
          range: 'custom',
          from: Date.now() - 7200000,
          to: Date.now() - 1800000
        })
      )?.count,
      1
    );
    assert.equal((await post({ action: 'export', range: 'week', path: secret })).status, 400);
    assert.equal(
      (await post({ action: 'export', range: 'incident', request: crypto.randomUUID() })).status,
      404
    );
    const response = await post({ action: 'export', range: 'incident', request });
    assert.equal(response.status, 200);
    const saved = await response.json();
    assert.equal(saved.count, 3);
    const path = join(downloads, saved.file);
    const info = statSync(path);
    assert.ok(info.isFile() && info.nlink === 1);
    if (process.platform !== 'win32') assert.equal(info.mode & 0o777, 0o600);
    assert.match(saved.file, /^Uuli-diagnostics-[\d-]+[a-f0-9]{8}\.zip$/);
    const files = unzipSync(readFileSync(path));
    assert.deepEqual(Object.keys(files).sort(), ['events.jsonl', 'report.json', 'timeline.txt']);
    for (const data of Object.values(files)) {
      assert.ok(!strFromU8(data).includes(secret));
      assert.ok(!strFromU8(data).includes(root));
    }
    assert.deepEqual(
      strFromU8(files['events.jsonl'])
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l)),
      rows
    );
    assert.ok(strFromU8(files['timeline.txt']).includes(rows[2].reference!));
    assert.equal((await (await GET({} as Parameters<typeof GET>[0])).json()).available, true);
    assert.equal((await post({ action: 'clear' })).status, 200);
    assert.equal(db.read(0).length, 0);
    assert.equal((await post({ action: 'export', range: 'day' })).status, 404);
    assert.ok(statSync(path).size > 0);
  });
  db.close();
});
test('no reports from an unrelated process', async () => {
  assert.equal((await post({ action: 'export', range: 'week' })).status, 503);
});

test('connection and idle events export only known reasons, never credentials or output', async (t) => {
  const db = openHistory(join(root, 'status'));
  t.after(() => db.close());
  await withHistory(db, () => {
    const status = { provider: 'claude', step: 'sign-in', reason: 'signed-out', ms: 10 } as const;
    const ended = {
      provider: 'codex',
      operation: 'request',
      ms: 910000,
      code: null,
      idleMs: 900000,
      lastActivity: 'tool',
      deadline: 'idle',
      reason: 'timeout'
    } as const;
    record('provider.check', status);
    record('claude.warm', { phase: 'ready', ms: 1 });
    record('chat.visible', { phase: 'text', ms: 2 });
    record('claude.warm', { phase: secret as 'claimed', ms: 1 });
    record('chat.visible', { phase: 'text', ms: 2, message: secret } as {
      phase: 'text';
      ms: number;
    });
    record('mcp.denied', { reason: 'setup' });
    record('cli.ended', ended);
    record('chat.stopped', { ms: 42 });
    record('provider.check', { ...status, reason: secret as 'ready' });
    record('cli.ended', { ...ended, lastActivity: secret as 'tool' });
    record('mcp.denied', { reason: secret as 'setup' });
    record('chat.stopped', { ms: 42, message: secret } as { ms: number });
  });
  const rows = db.read(0);
  assert.equal(rows.length, 6);
  assert.ok(!JSON.stringify(rows).includes(secret));
  const files = unzipSync((await bundle(db, { action: 'export', range: 'day' }))!.bytes);
  for (const bytes of Object.values(files)) assert.ok(!strFromU8(bytes).includes(secret));
  const timeline = strFromU8(files['events.jsonl']);
  for (const event of [
    'provider.check',
    'cli.ended',
    'mcp.denied',
    'chat.stopped',
    'chat.visible',
    'claude.warm'
  ])
    assert.ok(timeline.includes(event));
});

test('change storage keeps only the action and outcome', async (t) => {
  const db = openHistory(join(root, 'history-size'));
  t.after(() => db.close());
  await withHistory(db, () => {
    const event = { action: 'prune', outcome: 'done' } as const;
    record('chat.changeHistory', event);
    record('chat.changeHistory', { ...event, path: secret } as typeof event);
  });
  assert.equal(db.read(0).length, 1);
  assert.ok(!JSON.stringify(db.read(0)).includes(secret));
  const files = unzipSync((await bundle(db, { action: 'export', range: 'day' }))!.bytes);
  for (const bytes of Object.values(files)) assert.ok(!strFromU8(bytes).includes(secret));
  assert.match(strFromU8(files['events.jsonl']), /chat.changeHistory/);
});
test('folder diagnostics omit chat paths, names and ids', async (t) => {
  const db = openHistory(join(root, 'folders'));
  t.after(() => db.close());
  const event = { action: 'move', outcome: 'saved' } as const;
  await withHistory(db, () => {
    record('chat.folder', event);
    for (const key of ['id', 'parent', 'name', 'project'])
      record('chat.folder', { ...event, [key]: secret } as typeof event);
  });
  assert.deepEqual(
    db.read(0).map((r) => r.data),
    [event]
  );
  const files = unzipSync((await bundle(db, { action: 'export', range: 'day' }))!.bytes);
  for (const bytes of Object.values(files)) assert.ok(!strFromU8(bytes).includes(secret));
  assert.match(strFromU8(files['events.jsonl']), /chat.folder/);
});
test('a rename never records the new title', async (t) => {
  const db = openHistory(join(root, 'rename'));
  t.after(() => db.close());
  await withHistory(db, () => {
    const event = { outcome: 'saved' } as const;
    record('chat.rename', event);
    record('chat.rename', { ...event, title: secret } as typeof event);
  });
  assert.equal(db.read(0).length, 1);
  assert.ok(!JSON.stringify(db.read(0)).includes(secret));
  const files = unzipSync((await bundle(db, { action: 'export', range: 'day' }))!.bytes);
  for (const bytes of Object.values(files)) assert.ok(!strFromU8(bytes).includes(secret));
  assert.match(strFromU8(files['events.jsonl']), /chat.rename/);
});
test('a handoff stores and exports only the batch outcome', async (t) => {
  const db = openHistory(join(root, 'handoff'));
  t.after(() => db.close());
  await withHistory(db, () => {
    record('chat.handoff', { outcome: 'partial' });
    record('chat.handoff', { outcome: 'started', brief: secret } as { outcome: 'started' });
    record('chat.handoff', { outcome: secret as 'declined' });
  });
  assert.equal(db.read(0).length, 1);
  assert.ok(!JSON.stringify(db.read(0)).includes(secret));
  const files = unzipSync((await bundle(db, { action: 'export', range: 'day' }))!.bytes);
  for (const bytes of Object.values(files)) assert.ok(!strFromU8(bytes).includes(secret));
  assert.match(strFromU8(files['events.jsonl']), /chat.handoff/);
});
test('workspace actions keep only a local action and result', async (t) => {
  const db = openHistory(join(root, 'workspace'));
  t.after(() => db.close());
  await withHistory(db, () => {
    for (const action of ['move', 'link', 'branch', 'rebase'] as const) {
      record('chat.checkpoint', { action, outcome: 'done' });
      // @ts-expect-error branch names never enter diagnostics
      record('chat.checkpoint', { action, outcome: 'failed', branch: secret });
    }
  });
  assert.equal(db.read(0).length, 4);
  assert.ok(!JSON.stringify(db.read(0)).includes(secret));
  const files = unzipSync((await bundle(db, { action: 'export', range: 'day' }))!.bytes);
  for (const bytes of Object.values(files)) assert.ok(!strFromU8(bytes).includes(secret));
  assert.match(strFromU8(files['events.jsonl']), /rebase/);
});
test('file permissions export only a scope and outcome, never the folder or chat', async (t) => {
  const db = openHistory(join(root, 'saving'));
  t.after(() => db.close());
  await withHistory(db, () => {
    const event = { scope: 'chat', mode: 'chat', outcome: 'saved' } as const;
    record('chat.worktree', { outcome: 'created' });
    record('chat.worktree', { outcome: 'trashed' });
    record('chat.worktree', { outcome: 'deleted' });
    record('chat.worktree', { outcome: 'failed', folder: secret } as { outcome: 'failed' });
    record('chat.fileSaving', event);
    record('chat.fileSaving', { ...event, folder: secret } as typeof event);
    record('chat.fileSaving', { ...event, scope: secret as 'chat' });
  });
  assert.equal(db.read(0).length, 4);
  assert.ok(!JSON.stringify(db.read(0)).includes(secret));
  const files = unzipSync((await bundle(db, { action: 'export', range: 'day' }))!.bytes);
  for (const bytes of Object.values(files)) assert.ok(!strFromU8(bytes).includes(secret));
  assert.match(strFromU8(files['events.jsonl']), /chat.fileSaving/);
  assert.match(strFromU8(files['events.jsonl']), /deleted/);
  assert.match(strFromU8(files['events.jsonl']), /trashed/);
});

test('package approvals omit the command and project from storage and exports', async (t) => {
  const db = openHistory(join(root, 'package-approval'));
  t.after(() => db.close());
  await withHistory(db, () => {
    record('chat.packagePermission', { outcome: 'allowed' });
    record('chat.packagePermission', { outcome: 'allowed', command: secret, folder: secret } as {
      outcome: 'allowed';
    });
    record('chat.packagePermission', { outcome: secret as 'declined' });
  });
  assert.equal(db.read(0).length, 1);
  assert.ok(!JSON.stringify(db.read(0)).includes(secret));
  const files = unzipSync((await bundle(db, { action: 'export', range: 'day' }))!.bytes);
  for (const bytes of Object.values(files)) assert.ok(!strFromU8(bytes).includes(secret));
  assert.match(strFromU8(files['events.jsonl']), /chat.packagePermission/);
});
test('web failures store and export only known outcomes', async (t) => {
  const db = openHistory(join(root, 'web'));
  t.after(() => db.close());
  await withHistory(db, () => {
    const data = {
      tool: 'search_web',
      ms: 120000,
      reason: 'failed',
      webFailure: 'timeout'
    } as const;
    record('mcp.live', data);
    record('mcp.live', { tool: 'read_file', ms: 2, reason: 'refused', beforeTool: true });
    record('mcp.live', {
      tool: 'read_file',
      ms: 2,
      reason: 'refused',
      beforeTool: secret as unknown as true
    });
    record('mcp.live', { ...data, webFailure: secret as 'timeout' });
    record('mcp.live', { ...data, query: secret } as typeof data);
  });
  const rows = db.read(0);
  assert.equal(rows.length, 2);
  assert.ok(!JSON.stringify(rows).includes(secret));
  const files = unzipSync((await bundle(db, { action: 'export', range: 'day' }))!.bytes);
  for (const bytes of Object.values(files)) assert.ok(!strFromU8(bytes).includes(secret));
  assert.match(strFromU8(files['events.jsonl']), /"webFailure":"timeout"/);
  assert.match(strFromU8(files['events.jsonl']), /"beforeTool":true/);
});

test('startup signals and exported history include fixed steps and causes only', async (t) => {
  const { startupIssue, startupStep } = await import('#lib/server/startup.ts');
  const db = openHistory(join(root, 'startup'));
  const old = process.env.UULI_APP;
  const errors = t.mock.method(console, 'error', () => {});
  try {
    process.env.UULI_APP = '1';
    withHistory(db, () => {
      startupStep('memory');
      startupStep(secret as 'memory');
      startupIssue(new Error('The cluster in ' + secret + ' is Postgres 18; this Uuli runs 19.'));
      startupIssue(Object.assign(new Error(secret), { code: 'ENOSPC' }));
      startupIssue(Object.assign(new Error(secret), { code: 'EACCES' }));
      startupIssue(new Error(secret));
      record('startup.failed', { reason: secret as 'core' });
      record('startup.step', { step: 'ready', path: secret } as { step: 'ready' });
    });
    assert.deepEqual(
      errors.mock.calls.map((c) => c.arguments),
      [
        ['uuli: launch memory'],
        ['uuli: launch error version'],
        ['uuli: launch error space'],
        ['uuli: launch error access'],
        ['uuli: launch error core']
      ]
    );
    const rows = db.read(0);
    assert.equal(rows.length, 5);
    assert.ok(!JSON.stringify(rows).includes(secret));
    const archive = await bundle(db, { action: 'export', range: 'day' });
    const files = unzipSync(archive!.bytes);
    assert.match(strFromU8(files['events.jsonl']), /"reason":"version"/);
    for (const part of Object.values(files)) assert.ok(!strFromU8(part).includes(secret));
  } finally {
    if (old === undefined) delete process.env.UULI_APP;
    else process.env.UULI_APP = old;
    db.close();
  }
});

test('chat driver diagnostics keep only the known driver and switch state', async (t) => {
  const db = openHistory(join(root, 'driver'));
  t.after(() => db.close());
  const data = {
    provider: 'codex',
    purpose: 'chat',
    bytes: 20,
    promptChars: 10,
    systemChars: 10,
    schemaChars: 0,
    pieces: null,
    tools: true,
    live: false,
    driver: 'codex-app',
    keychain: true
  } as const;
  await withHistory(db, async () => {
    trace(() => {
      record('ai.sent', data);
      for (const extra of [
        { driver: secret },
        { keychain: secret },
        { account: secret },
        { arguments: secret }
      ]) {
        record('ai.sent', { ...data, ...extra } as typeof data);
      }
    });
    const rows = db.read(0);
    assert.deepEqual(
      rows.map((r) => r.data),
      [data]
    );
    const files = unzipSync((await bundle(db, { action: 'export', range: 'day' }))!.bytes);
    assert.deepEqual(JSON.parse(strFromU8(files['events.jsonl']).trim()).data, data);
    for (const file of Object.values(files)) assert.ok(!strFromU8(file).includes(secret));
  });
});

test('setup diagnostics omit connector details in history and exports', async (t) => {
  const db = openHistory(join(root, 'setup'));
  t.after(() => db.close());
  const data = { driver: 'codex-app', setting: 'keychain', outcome: 'declined' } as const;
  await withHistory(db, async () => {
    trace(() => {
      record('chat.setup', data);
      for (const extra of [
        { setting: secret },
        { outcome: secret },
        { driver: secret },
        { server: secret },
        { input: secret }
      ])
        record('chat.setup', { ...data, ...extra } as typeof data);
    });
    assert.deepEqual(
      db.read(0).map((r) => r.data),
      [data]
    );
    const files = unzipSync((await bundle(db, { action: 'export', range: 'day' }))!.bytes);
    assert.deepEqual(JSON.parse(strFromU8(files['events.jsonl']).trim()).data, data);
    for (const file of Object.values(files)) assert.ok(!strFromU8(file).includes(secret));
  });
});

test('model choices omit profile, model and reasoning in history and exports', async (t) => {
  const db = openHistory(join(root, 'choice'));
  t.after(() => db.close());
  const data = { scope: 'folder', outcome: 'saved' } as const;
  await withHistory(db, async () => {
    trace(() => {
      record('chat.modelChoice', data);
      for (const extra of [
        { scope: secret },
        { outcome: secret },
        { profile: secret },
        { model: secret },
        { effort: secret },
        { project: secret },
        { folder: secret }
      ])
        record('chat.modelChoice', { ...data, ...extra } as typeof data);
    });
    assert.deepEqual(
      db.read(0).map((r) => r.data),
      [data]
    );
    const files = unzipSync((await bundle(db, { action: 'export', range: 'day' }))!.bytes);
    assert.deepEqual(JSON.parse(strFromU8(files['events.jsonl']).trim()).data, data);
    for (const file of Object.values(files)) assert.ok(!strFromU8(file).includes(secret));
  });
});

test('environment events omit commands, paths and values in history and exports', async (t) => {
  const db = openHistory(join(root, 'environment'));
  t.after(() => db.close());
  const data = { phase: 'launch', outcome: 'failed', issue: 'lock' } as const;
  const recovered = { phase: 'recovery', outcome: 'ready' } as const;
  await withHistory(db, async () => {
    trace(() => {
      record('chat.environment', data);
      record('chat.environment', recovered);
      for (const extra of [
        { phase: secret },
        { outcome: secret },
        { issue: secret },
        { output: secret },
        { commandLine: secret },
        { variables: secret },
        { model: secret },
        { command: secret },
        { project: secret },
        { folder: secret }
      ])
        record('chat.environment', { ...data, ...extra } as typeof data);
    });
    assert.deepEqual(
      db.read(0).map((r) => r.data),
      [data, recovered]
    );
    const files = unzipSync((await bundle(db, { action: 'export', range: 'day' }))!.bytes);
    assert.deepEqual(
      strFromU8(files['events.jsonl'])
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line).data),
      [data, recovered]
    );
    for (const file of Object.values(files)) assert.ok(!strFromU8(file).includes(secret));
  });
});

test('connection diagnostics omit connector details in history and exports', async (t) => {
  const db = openHistory(join(root, 'connection'));
  t.after(() => db.close());
  const data = { driver: 'codex-app', outcome: 'saved' } as const;
  await withHistory(db, async () => {
    trace(() => {
      record('chat.connection', data);
      for (const extra of [
        { setting: secret },
        { outcome: secret },
        { driver: secret },
        { server: secret },
        { input: secret }
      ])
        record('chat.connection', { ...data, ...extra } as typeof data);
    });
    assert.deepEqual(
      db.read(0).map((r) => r.data),
      [data]
    );
    const files = unzipSync((await bundle(db, { action: 'export', range: 'day' }))!.bytes);
    assert.deepEqual(JSON.parse(strFromU8(files['events.jsonl']).trim()).data, data);
    for (const file of Object.values(files)) assert.ok(!strFromU8(file).includes(secret));
  });
});

test('chat save diagnostics omit words and ids in history and exports', async (t) => {
  const db = openHistory(join(root, 'chat-save'));
  t.after(() => db.close());
  const data = { kind: 'savedNote', outcome: 'saved' } as const;
  await withHistory(db, async () => {
    trace(() => {
      record('chat.save', data);
      for (const extra of [
        { kind: secret },
        { outcome: secret },
        { message: secret },
        { text: secret },
        { id: secret }
      ])
        record('chat.save', { ...data, ...extra } as typeof data);
    });
    assert.deepEqual(
      db.read(0).map((r) => r.data),
      [data]
    );
    const files = unzipSync((await bundle(db, { action: 'export', range: 'day' }))!.bytes);
    assert.deepEqual(JSON.parse(strFromU8(files['events.jsonl']).trim()).data, data);
    for (const file of Object.values(files)) assert.ok(!strFromU8(file).includes(secret));
  });
});

test('chat card diagnostics omit words and ids in history and exports', async (t) => {
  const db = openHistory(join(root, 'chat-card'));
  t.after(() => db.close());
  const data = { outcome: 'saved' } as const;
  await withHistory(db, async () => {
    trace(() => {
      record('chat.card', data);
      for (const extra of [
        { kind: secret },
        { outcome: secret },
        { message: secret },
        { text: secret },
        { id: secret }
      ])
        record('chat.card', { ...data, ...extra } as typeof data);
    });
    assert.deepEqual(
      db.read(0).map((r) => r.data),
      [data]
    );
    const files = unzipSync((await bundle(db, { action: 'export', range: 'day' }))!.bytes);
    assert.deepEqual(JSON.parse(strFromU8(files['events.jsonl']).trim()).data, data);
    for (const file of Object.values(files)) assert.ok(!strFromU8(file).includes(secret));
  });
});

test('Linear attachment diagnostics never store or export comment details', async (t) => {
  const db = openHistory(join(root, 'linear-attachment'));
  t.after(() => db.close());
  const upload = { outcome: 'confirmed' } as const;
  const comment = {
    attempt: 1,
    uploadOrder: 'before-usage-update',
    target: 'missing',
    body: 'text',
    otherFields: false,
    outcome: 'invalid-input'
  } as const;
  await withHistory(db, async () => {
    trace(() => {
      record('chat.linearUpload', upload);
      record('chat.linearComment', comment);
      for (const field of [
        'outcome',
        'message',
        'url',
        'body',
        'target',
        'issueId',
        'otherFields',
        'uploadOrder',
        'attempt'
      ]) {
        record('chat.linearComment', { ...comment, [field]: secret } as typeof comment);
        record('chat.linearUpload', { ...upload, [field]: secret } as typeof upload);
      }
    });
    assert.deepEqual(
      db.read(0).map((r) => r.data),
      [upload, comment]
    );
    const files = unzipSync((await bundle(db, { action: 'export', range: 'day' }))!.bytes);
    assert.deepEqual(
      strFromU8(files['events.jsonl'])
        .trim()
        .split('\n')
        .map((s) => JSON.parse(s).data),
      [upload, comment]
    );
    for (const file of Object.values(files)) assert.ok(!strFromU8(file).includes(secret));
  });
});

test('app launch logs and exports an outcome without app or file names', async (t) => {
  const db = openHistory(join(root, 'app-request'));
  t.after(() => db.close());
  await withHistory(db, () => {
    const data = { outcome: 'opened' } as const;
    record('chat.launch', data);
    record('chat.launch', { ...data, app: secret, path: secret } as typeof data);
  });
  assert.equal(db.read(0).length, 1);
  assert.ok(!JSON.stringify(db.read(0)).includes(secret));
  const files = unzipSync((await bundle(db, { action: 'export', range: 'day' }))!.bytes);
  for (const bytes of Object.values(files)) assert.ok(!strFromU8(bytes).includes(secret));
  assert.match(strFromU8(files['events.jsonl']), /chat.launch/);
});

test('HUD actions keep only the outcome in local history and exports', async () => {
  const db = openHistory(join(root, 'hud'));
  await withHistory(db, async () => {
    record('hud.notification', { outcome: 'opened' });
    // @ts-expect-error HUD chat names and commands must never be stored
    record('hud.notification', { outcome: 'failed', title: secret, command: secret });
  });
  const rows = db.read(0);
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].data, { outcome: 'opened' });
  assert.ok(!JSON.stringify(rows).includes(secret));
  const archive = await bundle(db, { action: 'export', range: 'day' });
  const files = unzipSync(archive!.bytes);
  assert.match(strFromU8(files['events.jsonl']), /hud.notification/);
  for (const contents of Object.values(files)) assert.ok(!strFromU8(contents).includes(secret));
  db.close();
});
test('GitHub outcomes never record branch or repository details', async (t) => {
  const db = openHistory(join(root, 'pulls'));
  t.after(() => db.close());
  await withHistory(db, () => {
    for (const outcome of ['merged', 'replaced', 'planned', 'planFailed'] as const) {
      const event = { outcome, repair: 'cancelled' as const };
      record('chat.pull', { ...event, repair: secret } as unknown as typeof event);
      record('chat.pull', event);
      record('chat.pull', { ...event, branch: secret, repo: secret } as typeof event);
    }
  });
  assert.equal(db.read(0).length, 4);
  assert.ok(!JSON.stringify(db.read(0)).includes(secret));
  const files = unzipSync((await bundle(db, { action: 'export', range: 'day' }))!.bytes);
  for (const bytes of Object.values(files)) assert.ok(!strFromU8(bytes).includes(secret));
  assert.match(strFromU8(files['events.jsonl']), /chat.pull/);
  assert.match(strFromU8(files['events.jsonl']), /replaced/);
  assert.match(strFromU8(files['events.jsonl']), /cancelled/);
});

test('Codex startup records only the phase and duration locally and in exports', async (t) => {
  const db = openHistory(join(root, 'codex-startup'));
  t.after(() => db.close());
  withHistory(db, () => {
    record('codex.startup', { phase: 'reuse', ms: 123 });
    // @ts-expect-error paths cannot be phase names
    record('codex.startup', { phase: secret, ms: 11 });
    // @ts-expect-error even a valid phase cannot include a path
    record('codex.startup', { phase: 'fresh', ms: 123, file: secret });
  });
  assert.deepEqual(
    db.read(0).map((r) => r.data),
    [{ phase: 'reuse', ms: 123 }]
  );
  const files = unzipSync((await bundle(db, { action: 'export', range: 'day' }))!.bytes);
  assert.match(strFromU8(files['events.jsonl']), /codex.startup/);
  for (const file of Object.values(files)) assert.ok(!strFromU8(file).includes(secret));
});

test('Claude startup diagnostics retain only an identity outcome and duration', async (t) => {
  const db = openHistory(join(root, 'claude-startup'));
  t.after(() => db.close());
  withHistory(db, () => {
    record('claude.startup', { identity: 'rechecked', ms: 110 });
    // @ts-expect-error Never log account details.
    record('claude.startup', { identity: 'matched', ms: 1, email: secret });
    // @ts-expect-error No arbitrary strings as outcomes.
    record('claude.startup', { identity: secret, ms: 1 });
  });
  assert.deepEqual(
    db.read(0).map((r) => r.data),
    [{ identity: 'rechecked', ms: 110 }]
  );
  const files = unzipSync((await bundle(db, { action: 'export', range: 'day' }))!.bytes);
  assert.match(strFromU8(files['events.jsonl']), /claude.startup/);
  for (const bytes of Object.values(files)) assert.ok(!strFromU8(bytes).includes(secret));
});

test('generated file diagnostics keep paths and content out of history and exports', async (t) => {
  const db = openHistory(join(root, 'generated'));
  t.after(() => db.close());
  withHistory(db, () => {
    record('file.reuse', { outcome: 'ready' });
    record('file.preview', { kind: 'pdf', outcome: 'ready' });
    // @ts-expect-error no file or source text
    record('file.preview', { kind: 'pdf', outcome: 'ready', source: secret });
    // @ts-expect-error paths are private
    record('file.reuse', { outcome: 'ready', path: secret });
    // @ts-expect-error no free text
    record('file.reuse', { outcome: secret });
  });
  const rows = db.read(0);
  assert.deepEqual(
    rows.map((x) => x.data),
    [{ outcome: 'ready' }, { kind: 'pdf', outcome: 'ready' }]
  );
  const files = unzipSync((await bundle(db, { action: 'export', range: 'day' }))!.bytes);
  assert.match(strFromU8(files['events.jsonl']), /file.reuse/);
  assert.match(strFromU8(files['events.jsonl']), /file.preview/);
  for (const file of Object.values(files)) assert.ok(!strFromU8(file).includes(secret));
});
test('team diagnostics omit prompts and portraits from storage and export', async (t) => {
  const db = openHistory(join(root, 'team'));
  t.after(() => db.close());
  const { teamRequest } = await import('../src/lib/server/workflows/observe.ts');
  await withHistory(db, async () => {
    await teamRequest('portrait', async () => secret);
    await teamRequest('worker-limit', async () => ({ folder: secret }));
    await assert.rejects(
      teamRequest('worker-limit', async () => {
        throw Error(secret);
      })
    );
    // @ts-expect-error Folder names must never be logged.
    record('team.request', { action: 'worker-limit', outcome: 'completed', folder: secret });
    await teamRequest('mode', async () => ({ runId: secret }));
    await assert.rejects(
      teamRequest('mode', async () => {
        throw Error(secret);
      })
    );
    // @ts-expect-error Never include a run ID in diagnostics.
    record('team.request', { action: 'mode', outcome: 'completed', runId: secret });
    await teamRequest('rework', async () => ({ note: secret }));
    await assert.rejects(
      teamRequest('rework', async () => {
        throw Error(secret);
      })
    );
    // @ts-expect-error Never include the note or review findings in diagnostics.
    record('team.request', { action: 'rework', outcome: 'completed', findings: secret });
    await teamRequest('summary', async () => secret);
    await assert.rejects(
      teamRequest('summary', async () => {
        throw Error(secret);
      })
    );
    await assert.rejects(
      teamRequest('draft', async () => {
        throw new Error(secret);
      })
    );
    record('team.request', { action: 'name', outcome: 'completed', name: secret } as {
      action: 'name';
      outcome: 'completed';
    });
    record('team.request', { action: secret as 'name', outcome: 'failed' });
  });
  assert.equal(db.read(0).length, 10);
  assert.ok(!JSON.stringify(db.read(0)).includes(secret));
  const files = unzipSync((await bundle(db, { action: 'export', range: 'day' }))!.bytes);
  for (const bytes of Object.values(files)) assert.ok(!strFromU8(bytes).includes(secret));
  assert.match(strFromU8(files['events.jsonl']), /team.request/);
  assert.match(strFromU8(files['events.jsonl']), /mode/);
  assert.match(strFromU8(files['events.jsonl']), /rework/);
  assert.match(strFromU8(files['events.jsonl']), /worker-limit/);
});

test('adaptive plans export outcomes without assignments or participants', async (t) => {
  const db = openHistory(join(root, 'adaptive-plans'));
  t.after(() => db.close());
  await withHistory(db, () => {
    const unsafe = { outcome: 'applied', worker: secret, goal: secret } as const;
    record('team.adaptive', unsafe);
    record('team.adaptive', { outcome: secret as 'applied' });
    record('team.adaptive', { outcome: 'applied' });
  });
  assert.equal(db.read(0).length, 1);
  assert.ok(!JSON.stringify(db.read(0)).includes(secret));
  const files = unzipSync((await bundle(db, { action: 'export', range: 'day' }))!.bytes);
  for (const bytes of Object.values(files)) assert.ok(!strFromU8(bytes).includes(secret));
  assert.match(strFromU8(files['events.jsonl']), /team.adaptive/);
});
test('parallel handoffs store and export outcomes only', async (t) => {
  const db = openHistory(join(root, 'workflow-paths'));
  t.after(() => db.close());
  await withHistory(db, () => {
    for (const outcome of [
      'expanded',
      'revising',
      'integrated',
      'conflict',
      'refused',
      'continued',
      'recovered'
    ] as const)
      record('team.paths', { outcome });
    record('team.paths', { outcome: 'joined' });
    record('team.paths', { outcome: 'blocked' });
    const unsafe = { outcome: 'joined', goal: secret, summary: secret } as const;
    record('team.paths', unsafe);
    record('team.paths', { outcome: secret as 'joined' });
    const leaked = { outcome: 'recovered', checkout: secret, files: [secret] } as const;
    record('team.paths', leaked);
  });
  assert.equal(db.read(0).length, 9);
  assert.ok(!JSON.stringify(db.read(0)).includes(secret));
  const files = unzipSync((await bundle(db, { action: 'export', range: 'day' }))!.bytes);
  for (const bytes of Object.values(files)) assert.ok(!strFromU8(bytes).includes(secret));
  for (const outcome of ['joined', 'blocked', 'continued', 'recovered'])
    assert.ok(strFromU8(files['events.jsonl']).includes(outcome));
});

test('worker reviews store and export only closed outcomes', async (t) => {
  const db = openHistory(join(root, 'worker-review'));
  t.after(() => db.close());
  const outcomes = ['activated', 'expired', 'revoked', 'answered', 'cancelled', 'changed'] as const;
  await withHistory(db, () => {
    for (const outcome of outcomes) record('chat.workerReview', { outcome });
    const unsafe = { outcome: 'activated', path: secret, command: secret, reply: secret } as const;
    record('chat.workerReview', unsafe);
    record('chat.workerReview', { outcome: secret as 'answered' });
  });
  assert.equal(db.read(0).length, outcomes.length);
  assert.ok(!JSON.stringify(db.read(0)).includes(secret));
  const files = unzipSync((await bundle(db, { action: 'export', range: 'day' }))!.bytes);
  for (const bytes of Object.values(files)) assert.ok(!strFromU8(bytes).includes(secret));
  for (const outcome of outcomes) assert.ok(strFromU8(files['events.jsonl']).includes(outcome));
});

test('Multi Chat records only grid outcomes in history and exports', async (t) => {
  const { POST: screen } = await import('../src/routes/api/diagnostics/screen/+server.ts');
  const { recordGrid } = await import('#lib/chats/diagnose-grid.ts');
  const dir = join(root, 'multi-chat');
  const db = openHistory(dir);
  t.after(() => db.close());
  const request = (body: unknown) =>
    screen({
      request: new Request('http://localhost/api/diagnostics/screen', {
        method: 'POST',
        body: JSON.stringify(body)
      })
    } as Parameters<typeof screen>[0]);
  const sent: unknown[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, '/api/diagnostics/screen');
    sent.push(JSON.parse(String(init.body)));
    return new Response(null, { status: 204 });
  });
  recordGrid('enter');
  recordGrid('exit');
  recordGrid('clear');
  recordGrid('undo');
  recordGrid('restore');
  recordGrid('storage-failed');
  // @ts-expect-error Untrusted text must never become a diagnostic outcome.
  recordGrid(secret);
  assert.deepEqual(sent, [
    { screen: 'multi-chat', outcome: 'enter' },
    { screen: 'multi-chat', outcome: 'exit' },
    { screen: 'multi-chat', outcome: 'clear' },
    { screen: 'multi-chat', outcome: 'undo' },
    { screen: 'multi-chat', outcome: 'restore' },
    { screen: 'multi-chat', outcome: 'storage-failed' }
  ]);
  await withHistory(db, async () => {
    for (const body of sent) assert.equal((await request(body)).status, 204);
    for (const body of [
      { screen: 'multi-chat' },
      { screen: 'multi-chat', outcome: secret },
      { screen: 'multi-chat', outcome: 'enter', chat: secret },
      { screen: 'multi-chat', outcome: 'restore', slots: [secret] },
      { screen: 'multi-chat', outcome: 'exit', folder: secret, draft: secret },
      { screen: 'chats', outcome: 'enter' }
    ])
      assert.equal((await request(body)).status, 400);
  });
  assert.deepEqual(
    db.read(0).map((row) => row.data),
    sent
  );
  assert.ok(!readFileSync(join(dir, 'history.sqlite')).includes(secret));
  const files = unzipSync((await bundle(db, { action: 'export', range: 'day' }))!.bytes);
  assert.match(strFromU8(files['events.jsonl']), /"screen":"multi-chat"/);
  for (const file of Object.values(files)) assert.ok(!strFromU8(file).includes(secret));
});

test('worktree switches keep project and pull request details out of history and exports', async (t) => {
  const db = openHistory(join(root, 'switch-worktree'));
  t.after(() => db.close());
  withHistory(db, () => {
    const event = { trigger: 'checkout-pr', outcome: 'switched' } as const;
    record('chat.worktreeSwitch', event);
    for (const key of ['repo', 'folder', 'branch', 'title'])
      record('chat.worktreeSwitch', { ...event, [key]: secret });
  });
  assert.equal(db.read(0).length, 1);
  assert.ok(!JSON.stringify(db.read(0)).includes(secret));
  const files = unzipSync((await bundle(db, { action: 'export', range: 'day' }))!.bytes);
  assert.match(strFromU8(files['events.jsonl']), /chat.worktreeSwitch/);
  for (const bytes of Object.values(files)) assert.ok(!strFromU8(bytes).includes(secret));
});
