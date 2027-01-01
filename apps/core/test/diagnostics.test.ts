import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { readFileSync, statSync } from 'node:fs';
import { useThrowawayHome } from './home.ts';
const root = useThrowawayHome('diagnostics');
const { record, trace, span, withHistory } = await import('#lib/server/diagnostics.ts');
const { openHistory, HISTORY_MS } = await import('#lib/server/diagnostic-store.ts');
const { timed, startTrace, endTrace } = await import('#lib/server/timing.ts');

test('one action has one request ID even when agents overlap', async () => {
  const db = openHistory(join(root, 'requests'));
  await withHistory(db, () =>
    Promise.all(
      [1, 2].map(() =>
        trace(async () => {
          record('request.started', { area: 'chat' });
          await span(async () => {
            await Promise.resolve();
            record('request.failed', {}, 'error');
          });
        })
      )
    )
  );
  const rows = db.read(0);
  assert.equal(rows.length, 4);
  assert.equal(new Set(rows.map((r) => r.request)).size, 2);
  for (const row of rows.slice(2)) {
    assert.equal(row.request, row.parent);
    assert.notEqual(row.request, row.span);
    assert.equal(row.reference, rows[2].reference);
  }
  db.close();
});
test('rejects private values and unknown fields before persistence', async () => {
  const dir = join(root, 'privacy');
  const db = openHistory(dir);
  const secret = 'private-fake-answer@example.invalid';
  await withHistory(db, async () => {
    // @ts-expect-error unknown fields fail compile time checks too
    record('ui.failed', { text: secret });
    // @ts-expect-error invalid category
    record('request.started', { area: secret });
    // @ts-expect-error unregistered event
    record(secret, {});
    startTrace(secret);
    await assert.rejects(
      timed(secret, async () => {
        throw Error(secret);
      })
    );
    endTrace();
  });
  const rows = db.read(0);
  assert.equal(rows.length, 3);
  assert.equal(rows[1].level, 'error');
  assert.equal(db.add({ ...rows[0], stack: secret }), false);
  assert.equal(db.add({ ...rows[0], data: { ...rows[0].data, extra: secret } }), false);
  const file = join(dir, 'history.sqlite');
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal(statSync(dir).mode & 0o777, 0o700);
  assert.ok(!readFileSync(file).includes(secret));
  db.close();
});
test('Claude recovery records only a closed reason in storage and exports', async () => {
  const { bundle } = await import('#lib/server/diagnostic-export.ts');
  const { unzipSync, strFromU8 } = await import('fflate');
  const dir = join(root, 'claude-check');
  const db = openHistory(dir);
  const secret = 'fake-provider-output@example.invalid';
  const ended = {
    provider: 'claude',
    purpose: 'chat',
    ms: 5,
    firstLineMs: null,
    firstTextMs: null,
    apiMs: null,
    turns: null,
    tokens: null,
    inputTokens: null,
    outputTokens: null,
    liveCalls: null,
    toolCalls: null,
    toolsDone: null
  } as const;
  await withHistory(db, () => {
    record('claude.startup', { identity: 'rejected', ms: 1 });
    record('ai.ended', { ...ended, reason: 'claude-effort' });
    // @ts-expect-error provider text is never a failure reason
    record('ai.ended', { ...ended, reason: secret });
    // @ts-expect-error account details cannot accompany a rejected identity
    record('claude.startup', { identity: 'rejected', ms: 1, email: secret });
    record('cli.ended', {
      provider: 'claude',
      operation: 'request',
      ms: 5,
      code: 0,
      reason: 'ok',
      stdoutBytes: 12,
      stdoutJson: 'invalid'
    });
    record('cli.ended', {
      provider: 'claude',
      operation: 'request',
      ms: 5,
      code: 0,
      reason: 'ok',
      stdoutBytes: 12,
      // @ts-expect-error only closed JSON categories are allowed
      stdoutJson: secret
    });
    record('provider.health', {
      provider: 'claude',
      reason: 'sign-in',
      failures: 4,
      retryInMs: 3600000,
      stalled: true
    });
  });
  assert.equal(db.read(0).length, 4);
  const report = await bundle(db, { action: 'export', range: 'day' });
  db.close();
  assert.ok(!readFileSync(join(dir, 'history.sqlite')).includes(secret));
  assert.ok(report);
  const files = unzipSync(report.bytes);
  assert.match(strFromU8(files['events.jsonl']), /"reason":"claude-effort"/);
  assert.match(strFromU8(files['events.jsonl']), /"stdoutJson":"invalid"/);
  assert.match(strFromU8(files['events.jsonl']), /"stalled":true/);
  for (const bytes of Object.values(files)) assert.ok(!strFromU8(bytes).includes(secret));
});

test('connection checks store and export only a bounded outcome', async () => {
  const { bundle } = await import('#lib/server/diagnostic-export.ts');
  const { unzipSync, strFromU8 } = await import('fflate');
  const dir = join(root, 'cli-check');
  const db = openHistory(dir);
  const secret = 'fake-private-output@example.invalid';
  await withHistory(db, async () => {
    record('update.channel', { channel: 'alpha', ok: true });
    // @ts-expect-error never store arbitrary channel names
    record('update.channel', { channel: secret, ok: false });
    record('cli.check', { outcome: 'verified' });
    record('connection.action', { operation: 'call', ms: 12, ok: true });
    // @ts-expect-error credentials must not reach diagnostics
    record('connection.action', { operation: 'call', ms: 4, ok: false, token: secret });
    // @ts-expect-error raw output is forbidden
    record('cli.check', { outcome: 'failed', output: secret });
    // @ts-expect-error only approved statuses
    record('cli.check', { outcome: secret });
  });
  assert.equal(db.read(0).length, 3);
  const report = await bundle(db, { action: 'export', range: 'day' });
  db.close();
  assert.ok(!readFileSync(join(dir, 'history.sqlite')).includes(secret));
  assert.ok(report);
  const files = unzipSync(report.bytes);
  assert.match(strFromU8(files['events.jsonl']), /"channel":"alpha"/);
  assert.match(strFromU8(files['events.jsonl']), /"outcome":"verified"/);
  for (const bytes of Object.values(files)) assert.ok(!strFromU8(bytes).includes(secret));
});
test('expires old rows, bounds storage and clears persisted records', () => {
  let time = Date.now();
  const dir = join(root, 'limits');
  const db = openHistory(dir, () => time, 65536);
  withHistory(db, () => record('ui.failed', {}, 'error'));
  time = Date.now();
  const row = db.read(0)[0];
  for (let n = 0; n < 700; n++) assert.ok(db.add(row));
  assert.ok(db.bytes() <= 65536);
  assert.ok(db.read(0).length < 700);
  time += HISTORY_MS + 10000;
  db.prune();
  assert.deepEqual(db.read(0), []);
  assert.ok(!db.add(row));
  assert.ok(db.add({ ...row, at: new Date(time).toISOString() }));
  db.clear();
  db.close();
  const reopened = openHistory(dir, () => time);
  assert.deepEqual(reopened.read(0), []);
  reopened.close();
});

test('WebKit and V8 frames identify the build location without messages or paths', async () => {
  const { framesOf } = await import('#lib/server/diagnostics.ts');
  const { clientFrames } = await import('#lib/report-error.ts');
  const e = Error('private content');
  e.stack =
    'Error: secret\n    at user (/Users/Private/app/build/server/chunks/abc.js:10:20)\n    at /tmp/private.ts:10:2';
  const stack = framesOf(e);
  assert.equal(stack.length, 1);
  const web = Error();
  web.stack =
    'private@http://127.0.0.1:4600/_app/immutable/chunks/abc.js:10:20\n@http://outside.invalid/private.js:3:5';
  assert.deepEqual(await clientFrames(web), stack);
  assert.match(stack[0].file, /^[a-f0-9]{12}$/);
  assert.equal(stack[0].line, 10);
  assert.doesNotMatch(JSON.stringify(stack), /secret|user|private|abc\.js/i);
  assert.deepEqual(framesOf({ stack: e.stack }), []);
});
test('context changes store and export only a bounded outcome', async () => {
  const { bundle } = await import('#lib/server/diagnostic-export.ts');
  const { unzipSync, strFromU8 } = await import('fflate');
  const dir = join(root, 'context-check');
  const db = openHistory(dir);
  const secret = 'fake-private-output@example.invalid';
  await withHistory(db, async () => {
    record('chat.context', { outcome: 'fresh' });
    record('chat.undoQueued', { outcome: 'removed' });
    // @ts-expect-error queued words must stay private
    record('chat.undoQueued', { outcome: 'removed', text: secret });
    record('chat.teamReferences', { outcome: 'ready', files: 2, images: 1 });
    // @ts-expect-error never log attachment content
    record('chat.teamReferences', { outcome: 'ready', files: 2, images: 1, text: secret });
    // @ts-expect-error never log file names
    record('chat.teamReferences', { outcome: secret, files: 2, images: 1 });
    // @ts-expect-error raw output is forbidden
    record('chat.context', { outcome: 'stale', output: secret });
    // @ts-expect-error only approved statuses
    record('chat.context', { outcome: secret });
  });
  assert.equal(db.read(0).length, 3);
  const report = await bundle(db, { action: 'export', range: 'day' });
  db.close();
  assert.ok(!readFileSync(join(dir, 'history.sqlite')).includes(secret));
  assert.ok(report);
  const files = unzipSync(report.bytes);
  assert.match(strFromU8(files['events.jsonl']), /"outcome":"fresh"/);
  assert.match(strFromU8(files['events.jsonl']), /chat\.undoQueued/);
  assert.match(strFromU8(files['events.jsonl']), /chat\.teamReferences/);
  for (const bytes of Object.values(files)) assert.ok(!strFromU8(bytes).includes(secret));
});

test('awake defaults only record the result, without settings or filenames', async () => {
  const { bundle } = await import('#lib/server/diagnostic-export.ts');
  const { unzipSync, strFromU8 } = await import('fflate');
  const dir = join(root, 'awake-check');
  const db = openHistory(dir);
  const secret = 'fake-private-file@example.invalid';
  withHistory(db, () => {
    record('awake.defaults', { outcome: 'saved' });
    // @ts-expect-error a filename cannot travel with a preference
    record('awake.defaults', { outcome: 'saved', file: secret });
    // @ts-expect-error only bounded outcomes are accepted
    record('awake.defaults', { outcome: secret });
  });
  assert.equal(db.read(0).length, 1);
  const report = await bundle(db, { action: 'export', range: 'day' });
  db.close();
  assert.ok(!readFileSync(join(dir, 'history.sqlite')).includes(secret));
  assert.ok(report);
  const files = unzipSync(report.bytes);
  assert.match(strFromU8(files['events.jsonl']), /awake\.defaults/);
  for (const bytes of Object.values(files)) assert.ok(!strFromU8(bytes).includes(secret));
});

test('chat changes keep only the outcome in diagnostics and exports', async () => {
  const { bundle } = await import('#lib/server/diagnostic-export.ts');
  const { unzipSync, strFromU8 } = await import('fflate');
  const dir = join(root, 'chat-move');
  const db = openHistory(dir);
  const secret = 'private-worker@example.invalid';
  withHistory(db, () => {
    record('chat.title', { outcome: 'named' });
    // @ts-expect-error never record message text or the suggested title
    record('chat.title', { outcome: 'named', opening: secret, title: secret });
    // @ts-expect-error outcomes are closed
    record('chat.title', { outcome: secret });
    record('chat.move', { outcome: 'active' });
    // @ts-expect-error chat titles and folder names stay out
    record('chat.move', { outcome: 'moved', title: secret, folder: secret });
    // @ts-expect-error outcomes are closed
    record('chat.move', { outcome: secret });
  });
  assert.equal(db.read(0).length, 2);
  const report = await bundle(db, { action: 'export', range: 'day' });
  db.close();
  assert.ok(!readFileSync(join(dir, 'history.sqlite')).includes(secret));
  assert.ok(report);
  const files = unzipSync(report.bytes);
  assert.match(strFromU8(files['events.jsonl']), /"outcome":"active"/);
  assert.match(strFromU8(files['events.jsonl']), /"outcome":"named"/);
  for (const bytes of Object.values(files)) assert.ok(!strFromU8(bytes).includes(secret));
});

test('preview inspections store and export only a bounded outcome', async () => {
  const { bundle } = await import('#lib/server/diagnostic-export.ts');
  const { unzipSync, strFromU8 } = await import('fflate');
  const dir = join(root, 'inspect-check');
  const db = openHistory(dir);
  const secret = 'fake-private-output@example.invalid';
  await withHistory(db, async () => {
    record('preview.inspect', { outcome: 'captured' });
    // @ts-expect-error raw output is forbidden
    record('preview.inspect', { outcome: 'failed', output: secret });
    // @ts-expect-error only approved statuses
    record('preview.inspect', { outcome: secret });
  });
  assert.equal(db.read(0).length, 1);
  const report = await bundle(db, { action: 'export', range: 'day' });
  db.close();
  assert.ok(!readFileSync(join(dir, 'history.sqlite')).includes(secret));
  assert.ok(report);
  const files = unzipSync(report.bytes);
  assert.match(strFromU8(files['events.jsonl']), /"outcome":"captured"/);
  for (const bytes of Object.values(files)) assert.ok(!strFromU8(bytes).includes(secret));
});

test('handoff diagnostics keep decisions but never briefs, model names or profile IDs', async () => {
  const { bundle } = await import('#lib/server/diagnostic-export.ts');
  const { unzipSync, strFromU8 } = await import('fflate');
  const dir = join(root, 'handoff-decisions');
  const db = openHistory(dir);
  const secret = 'invented-private-handoff@example.invalid';
  await withHistory(db, async () => {
    for (const outcome of ['waiting', 'declined', 'started', 'partial', 'failed'] as const)
      record('chat.handoff', { outcome });
    for (const outcome of ['restored', 'answered', 'dismissed'] as const)
      record('chat.recovery', { outcome });
    // @ts-expect-error never include question content
    record('chat.recovery', { outcome: 'answered', question: secret });
    // @ts-expect-error never include arbitrary outcome values
    record('chat.recovery', { outcome: secret });
    // @ts-expect-error worker metadata must stay out of diagnostics
    record('chat.handoff', { outcome: 'waiting', model: secret, brief: secret, profileId: secret });
    // @ts-expect-error only approved status values
    record('chat.handoff', { outcome: secret });
    record('file.reuse', { outcome: 'ready' });
    record('project.change', { action: 'create', ok: true });
    // @ts-expect-error exports cannot include file locations or source text
    record('file.reuse', { outcome: 'ready', path: secret, source: secret });
    // @ts-expect-error promotions cannot include the project name or draft ID
    record('project.change', { action: 'create', ok: true, name: secret, draft: secret });
  });
  assert.equal(db.read(0).length, 10);
  const report = await bundle(db, { action: 'export', range: 'day' });
  db.close();
  assert.ok(!readFileSync(join(dir, 'history.sqlite')).includes(secret));
  assert.ok(report);
  const files = unzipSync(report.bytes);
  assert.match(strFromU8(files['events.jsonl']), /"outcome":"waiting"/);
  for (const bytes of Object.values(files)) assert.ok(!strFromU8(bytes).includes(secret));
});

test('a full pre-telemetry history upgrades within its cap and retains recent evidence', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { mkdirSync } = await import('node:fs');
  const dir = join(root, 'upgrade');
  mkdirSync(dir);
  const file = join(dir, 'history.sqlite');
  const legacy = new DatabaseSync(file);
  const now = Date.now();
  legacy.exec(`PRAGMA auto_vacuum=FULL;
    CREATE TABLE history(seq INTEGER PRIMARY KEY, stamp INTEGER NOT NULL, body TEXT NOT NULL);
    CREATE INDEX expiry ON history(stamp);`);
  legacy
    .prepare(
      `WITH RECURSIVE rows(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM rows WHERE i < 4500)
    INSERT INTO history(stamp,body) SELECT ?,json_object('request',hex(randomblob(16)),'pad',hex(zeroblob(150))) FROM rows`
    )
    .run(now);
  legacy.close();
  const cap = statSync(file).size;
  const db = openHistory(dir, () => now + 1000, cap);
  const last = 'x'.repeat(65000);
  db.reporting.write('last', last);
  withHistory(db, () => record('ui.failed', {}, 'error', [], now));
  assert.ok(db.bytes() <= cap);
  db.close();
  const check = new DatabaseSync(file, { readOnly: true });
  const count = Number(
    check.prepare('SELECT count(*) AS n FROM history WHERE seq <= 4500').get()?.n
  );
  assert.ok(count > 0 && count < 4500);
  assert.ok(check.prepare('SELECT seq FROM history WHERE seq=4500').get());
  check.close();
  const reopened = openHistory(dir, () => now + 1000, cap);
  assert.equal(reopened.reporting.read('last'), last);
  assert.equal(reopened.read(0).at(-1)?.event, 'ui.failed');
  reopened.close();
});

test('Codex diagnostics reject arbitrary reasons, provider codes and message fields', async () => {
  const db = openHistory(join(root, 'codex-errors'));
  try {
    await withHistory(db, () =>
      trace(async () => {
        for (const data of [
          { reason: 'private' },
          { reason: 'turn-failed', info: 'private' },
          { reason: 'turn-failed', message: 'private' }
        ])
          record('codex.failed', data as never);
        record('codex.failed', { reason: 'turn-failed', info: 'other' });
      })
    );
    assert.equal(db.read(0).filter((row) => row.event === 'codex.failed').length, 1);
    assert.doesNotMatch(JSON.stringify(db.read(0)), /private/);
  } finally {
    db.close();
  }
});
