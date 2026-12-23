// Bring your Open Brain, and export with a password. The Open Brain data is invented (hard rule 7).
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { useEmbedder } from '@uuli/models';

const dir = mkdtempSync(join(tmpdir(), 'uuli-import-export-'));
process.env.UULI_HOME = join(dir, 'uuli');
process.env.UULI_NO_WATCH = '1';
mkdirSync(process.env.UULI_HOME, { recursive: true });
after(() => rmSync(dir, { recursive: true, force: true }));

before(() =>
  useEmbedder(async (texts) => texts.map((t) => [t.length % 7, 1, ...new Array(382).fill(0)]))
);
after(() => useEmbedder(null));

const { memory } = await import('@uuli/memory');
const { importOpenBrain, removeOpenBrain, importedCount } =
  await import('../src/lib/server/import/open-brain.ts');
const { writeExport, restoreExport, open } = await import('../src/lib/server/export.ts');
const { toldSection } = await import('../src/lib/server/told.ts');
const { openGate } = await import('../src/lib/server/gate/index.ts');
const { apply } = await import('../src/lib/server/truth/apply.ts');
const { notRight } = await import('../src/lib/server/truth/bind.ts');

// Invented rows read from Open Brain.
const OB = [
  {
    id: 'a1',
    content: 'Decided to plant the orchard with cider apples this spring',
    metadata: { type: 'idea', topics: ['orchard', 'cider'] },
    created_at: '2026-03-02T09:00:00Z'
  },
  {
    id: 'a2',
    content: 'Wren prefers the blue kayak for long trips',
    metadata: { type: 'person_note', people: ['Wren'] },
    created_at: '2026-04-10T18:30:00Z'
  },
  {
    id: 'a3',
    created_at: '2026-03-02T09:00:00Z',
    content: 'the api key is sk-ant-' + 'api03-abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGH'
  },
  { id: 'a4', content: '   ', created_at: '2026-03-02T09:00:00Z' }
];

test('Open Brain thoughts come in as things the user told Uuli, once', async () => {
  const r = await importOpenBrain(OB);
  assert.equal(r.imported, 3);
  assert.deepEqual(r.held, {});
  const mem = await memory();
  const mine = await mem.claims({ sources: ['you'] });
  const orchard = mine.find((c) => c.text.includes('orchard'));
  // Dated when the user first saved it in Open Brain.
  assert.equal(orchard?.validFrom, '2026-03-02T09:00:00.000Z');
  assert.equal(orchard?.words, orchard?.text);
  assert.ok((await mem.matchPassages('kayak')).some((p) => p.source === 'open-brain'));

  const again = await importOpenBrain(OB);
  assert.equal(again.imported, 0);
  assert.equal(again.already, 3);
  assert.equal(await importedCount(), 3);
});

test('imported thoughts stay out of the reveal and Mirror list, which has no cap', async () => {
  for (const exit of ['reveal', 'mirror'] as const) {
    const told = await toldSection(await openGate(exit));
    assert.doesNotMatch(told.lines.map((l) => l.text).join('\n'), /orchard/, exit);
  }
});

test('removing the import takes the thoughts and their passages out', async () => {
  assert.equal(await removeOpenBrain(), 3);
  const mem = await memory();
  assert.equal((await mem.matchPassages('kayak')).length, 0);
  assert.equal(await importedCount(), 0);
});

test('an export opens only with its password, and restore brings rows back', async () => {
  const mem = await memory();
  await importOpenBrain(OB);
  await mem.db.query(
    `insert into keepers (id, kind, title, found, title_by) values ('k-ex', 'remember', 'Water the fig', now(), 'you')`
  );
  // A line of Uuli's the user corrected: the replaced line and the link travel with the export.
  const formed = await apply('reveal', [
    {
      op: 'add',
      claim: {
        subject: 'self',
        text: 'You sail a dinghy on the reservoir.',
        source: 'uuli.reveal',
        force: 'states',
        bound: 'sure',
        handle: 'finding:export-dinghy'
      }
    }
  ]);
  await notRight(formed.added[0], { words: 'I sold the dinghy years ago.' });
  const out = join(dir, 'exports');
  const { file, counts } = await writeExport('correct horse battery', out);
  assert.ok(counts.claims >= 2);
  const text = readFileSync(file, 'utf8');
  assert.doesNotMatch(text, /cider apples|Water the fig/);
  await assert.rejects(open(text, 'wrong password!'), /does not open/);
  await assert.rejects(writeExport('short', out), /at least/);

  await mem.resetGathered();
  assert.equal((await mem.claims({ sources: ['you'] })).length, 0);
  const back = await restoreExport({ path: file }, 'correct horse battery');
  assert.ok(back.claims >= 2);
  assert.equal(back.keepers, 1);
  const restored = await mem.claims({ sources: ['you'] });
  assert.ok(restored.some((c) => c.text.includes('orchard')));
  const [replaced] = await mem.claims({ handles: ['finding:export-dinghy'] });
  assert.equal(replaced?.status, 'superseded');
  assert.equal((await mem.claimLinks({ ids: [replaced.id], kinds: ['supersedes'] })).length, 1);
  // Restored claims are embedded again on this Mac.
  const v = await mem.db.query<{ n: number }>(
    `select count(*)::int as n from claims where embedding is null`
  );
  assert.equal(v.rows[0].n, 0);
  const twice = await restoreExport({ path: file }, 'correct horse battery');
  assert.equal(twice.claims, 0);
});

test('same-day exports keep the first file intact and each concurrent save gets its own name', async () => {
  const out = join(dir, 'orchard copies');
  const now = new Date(2026, 11, 22, 12);
  const save = () => writeExport('orchard test 42', out, now);
  const original = (await save()).file;
  const first = readFileSync(original);
  const copies = await Promise.all([save(), save()]);
  assert.equal(original, join(out, 'Uuli-export-2026-12-22.uuli'));
  assert.deepEqual(copies.map(({ file }) => file).sort(), [
    join(out, 'Uuli-export-2026-12-22 (2).uuli'),
    join(out, 'Uuli-export-2026-12-22 (3).uuli')
  ]);
  assert.deepEqual(readFileSync(original), first);
  for (const { file } of copies) assert.ok(readFileSync(file).length);
});

test('a topic switch comes back from an export even when its row is not there yet', async () => {
  const mem = await memory();
  const { BUILTIN_GUARDRAILS } = await import('@uuli/funnel');
  const health = BUILTIN_GUARDRAILS.find((g) => g.id === 'builtin:health');
  assert.ok(health);
  await mem.saveGuardrail({ ...health, enabled: true });
  const file = (await writeExport('topic switch password', dir)).file;
  await mem.db.query(`delete from guardrails where id = 'builtin:health'`);
  await restoreExport({ path: file }, 'topic switch password');
  const row = await mem.db.query<{ enabled: boolean }>(
    `select enabled from guardrails where id = 'builtin:health'`
  );
  assert.equal(row.rows[0]?.enabled, true);
});

test('restore brings back only the settings an export writes', async () => {
  const mem = await memory();
  const { seal } = await import('../src/lib/server/export.ts');
  const file = (await writeExport('known settings password', dir)).file;
  const body = (await open(readFileSync(file, 'utf8'), 'known settings password')) as {
    settings: Record<string, unknown>;
  };
  body.settings['mcp-token'] = 'planted-token';
  body.settings['voice'] = { invented: true };
  const content = await seal(body, 'known settings password');
  await restoreExport({ content }, 'known settings password');
  assert.notEqual(await mem.getSetting('mcp-token'), 'planted-token');
  assert.deepEqual(await mem.getSetting('voice'), { invented: true });
});
