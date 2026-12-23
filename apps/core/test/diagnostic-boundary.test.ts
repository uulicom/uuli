import assert from 'node:assert/strict';
import { linkSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { useThrowawayHome } from './home.ts';

const root = useThrowawayHome('diagnostic-boundary');
const { record, framesOf, withHistory } = await import('#lib/server/diagnostics.ts');
const { openHistory, HISTORY_MS } = await import('#lib/server/diagnostic-store.ts');
const { clientFrames } = await import('#lib/report-error.ts');
const { POST } = await import('../src/routes/api/page-error/+server.ts');

const privateText = 'fictional-inbox@example.invalid';

test('only app frame positions survive the browser and server stacks', async () => {
  const error = new Error(privateText);
  error.stack = [
    privateText,
    privateText + '@http://127.0.0.1:4600/_app/immutable/chunks/example.js:12:34',
    '    at ' + privateText + ' (/Users/fake/build/server/chunks/example.js:12:34)',
    '    at /Users/fake/Documents/letter.ts:1:1',
    '@https://example.invalid/_app/immutable/chunks/external.js:4:5',
    '@http://localhost:4600/_app/immutable/chunks/private.js?key=' + privateText + ':2:3'
  ].join('\n');
  const frames = await clientFrames(error);
  assert.equal(frames.length, 1);
  assert.match(frames[0].file, /^[a-f0-9]{12}$/);
  assert.deepEqual(frames, [{ file: frames[0].file, line: 12, column: 34 }]);
  assert.deepEqual(framesOf(error), frames);
  assert.deepEqual(await clientFrames({ stack: error.stack }), []);
  const db = openHistory(join(root, 'reports'));
  const send = (body: unknown) =>
    POST({
      request: new Request('http://localhost/api/page-error', {
        method: 'POST',
        body: JSON.stringify(body)
      })
    } as Parameters<typeof POST>[0]);
  await withHistory(db, async () => {
    for (const bad of [
      { area: privateText, frames },
      { area: 'page', frames, message: privateText },
      { area: 'chat', frames: [{ ...frames[0], path: privateText }] },
      { area: 'chat', frames: [{ ...frames[0], file: privateText }] },
      { area: 'page', frames: Array(13).fill(frames[0]) }
    ])
      assert.equal((await send(bad)).status, 400);
    assert.equal((await send({ area: 'page', frames })).status, 204);
  });
  const rows = db.read(0);
  db.close();
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].frames, frames);
  assert.ok(!JSON.stringify(rows).includes(privateText));
});

test('a corrupt or extended row stays out of the history read back from disk', () => {
  const dir = join(root, 'tampered');
  const db = openHistory(dir);
  withHistory(db, () => record('request.started', { area: 'chat' }));
  const [row] = db.read(0);
  db.close();
  const raw = new DatabaseSync(join(dir, 'history.sqlite'));
  const put = raw.prepare('INSERT INTO history(stamp,body) VALUES(?,?)');
  for (const value of [
    '{',
    JSON.stringify({ ...row, request: privateText }),
    JSON.stringify({ ...row, event: privateText }),
    JSON.stringify({ ...row, data: { ...row.data, path: privateText } })
  ])
    put.run(Date.parse(row.at), value);
  raw.close();
  const reopened = openHistory(dir);
  assert.deepEqual(reopened.read(0), [row]);
  reopened.close();
});

test('reopening after a week removes expired identifiers from disk', () => {
  const dir = join(root, 'expired');
  const db = openHistory(dir);
  withHistory(db, () => record('request.started', { area: 'run' }));
  const [row] = db.read(0);
  db.close();
  const path = join(dir, 'history.sqlite');
  assert.ok(readFileSync(path).includes(row.request));
  const reopened = openHistory(dir, () => Date.parse(row.at) + HISTORY_MS + 1);
  assert.deepEqual(reopened.read(0), []);
  reopened.close();
  assert.ok(!readFileSync(path).includes(row.request));
});

test(
  'diagnostics refuses a linked directory or database',
  { skip: process.platform === 'win32' },
  () => {
    const target = join(root, 'untouched');
    mkdirSync(target);
    const file = join(target, 'history.sqlite');
    writeFileSync(file, privateText);
    const alias = join(root, 'alias');
    symlinkSync(target, alias);
    assert.throws(() => openHistory(alias));
    for (const link of [symlinkSync, linkSync]) {
      const dir = join(root, link.name);
      mkdirSync(dir);
      link(file, join(dir, 'history.sqlite'));
      assert.throws(() => openHistory(dir));
    }
    assert.equal(readFileSync(file, 'utf8'), privateText);
  }
);

test('every event rejects free text and undeclared properties, including new events', async () => {
  const { z } = await import('zod');
  const { events, frame } = await import('#lib/server/diagnostic-events.ts');
  const patterns = new Set([
    String.raw`^\d{1,5}\.\d{1,5}\.\d{1,5}$`,
    '^[a-f0-9]{12}$',
    '^[A-F0-9]{12}$'
  ]);
  function inspect(schema: Record<string, unknown>, field: string) {
    if (Array.isArray(schema.anyOf)) {
      for (const branch of schema.anyOf) inspect(branch, field);
      return;
    }
    switch (schema.type) {
      case 'object':
        assert.equal(schema.additionalProperties, false, field);
        for (const [key, prop] of Object.entries(
          schema.properties as Record<string, Record<string, unknown>>
        ))
          inspect(prop, field + '.' + key);
        break;
      case 'string':
        assert.ok(Array.isArray(schema.enum) || patterns.has(String(schema.pattern)), field);
        break;
      case 'array':
        assert.ok(typeof schema.maxItems === 'number' && schema.maxItems <= 16, field);
        inspect(schema.items as Record<string, unknown>, field);
        break;
      default:
        assert.ok(['integer', 'boolean', 'null'].includes(String(schema.type)), field);
    }
  }
  for (const [name, shape] of Object.entries({ ...events, frame })) {
    inspect(z.toJSONSchema(shape), name);
  }
});

test('database failures keep only a fixed operation, duration and outcome', async () => {
  const { observeDatabase, monitored } =
    await import('../../../packages/memory/src/diagnostics.ts');
  const reports: unknown[] = [];
  observeDatabase((event) => reports.push(event));
  try {
    const fail = async () => {
      throw Error(privateText);
    };
    const db = monitored({ query: fail, exec: fail, transaction: fail, close: async () => {} });
    await assert.rejects(db.query('select $1', [privateText]));
    await assert.rejects(db.exec('insert into ' + privateText));
    assert.equal(reports.length, 2);
    assert.deepEqual(
      reports.map((r) => (r as { operation: string }).operation),
      ['read', 'write']
    );
    assert.ok(!JSON.stringify(reports).includes(privateText));
  } finally {
    observeDatabase();
  }
});
