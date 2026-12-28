import { root, m, q, log, fixtures } from './db.mjs';
import { questions, personaQuestions } from './questions.mjs';
import { appendFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const { embed } = await import('@uuli/models');
const { openGate } = await import('../../apps/core/src/lib/server/gate/index.ts');
const { searchContext } = await import('../../apps/core/src/lib/server/recall/search.ts');
for (const [needle, text] of personaQuestions) {
  const f = fixtures.filter((r) => r.text.includes(needle));
  if (f.length !== 1) throw Error(needle + ': ' + f.length);
  questions.push({ id: f[0].id, text, group: 'persona' });
}
import { frequent, missing } from './controls.mjs';
import assert from 'node:assert/strict';
assert.equal(questions.length, 84);
const n = Number(process.argv[3]);
const tag = process.argv[4];
assert.match(tag, /^[a-z0-9-]+$/);
const file = join(root, tag + '.ndjson');
try {
  const count = await q('select count(*) n,count(embedding) vectors from passages');
  assert.equal(Number(count[0].n), n);
  assert.equal(Number(count[0].vectors), n);
  if (n > fixtures.length + 128)
    for (const [i, text] of frequent) questions.push({ id: 'b' + i, text, group: 'common' });
  for (const text of missing) questions.push({ id: null, text, group: 'negative' });
  const vectors = await embed(
    questions.map((x) => x.text),
    { query: true }
  );
  const gate = await openGate('chat');
  assert.ok(gate.passages);
  const now = new Date('2026-01-01T00:00:00Z');
  const rows = [];
  writeFileSync(file, '', { flag: 'wx' });
  for (const [j, { text, id, group }] of questions.entries()) {
    const start = performance.now();
    const answer = await searchContext(text, gate, now, { vector: async () => vectors[j] });
    const ids = answer.items.map((x) => x.cite.replace(/^passage:/, ''));
    const rank = ids.includes(id) ? ids.indexOf(id) + 1 : null;
    const row = { n, j, id, group, rank, ids, ms: Math.round(performance.now() - start) };
    rows.push(row);
    appendFileSync(file, JSON.stringify(row) + '\n');
    log(j, group, rank, row.ms);
  }
  for (const group of ['main', ...new Set(rows.map((r) => r.group))]) {
    const part = group === 'main' ? rows.slice(0, 84) : rows.filter((r) => r.group === group);
    const hits = (k) => part.filter((r) => r.rank && r.rank <= k).length;
    const times = part.map((r) => r.ms).sort((a, b) => a - b);
    console.log(
      group,
      part.length,
      'first',
      hits(1),
      'top10',
      hits(10),
      'nonempty',
      part.filter((r) => r.ids.length).length,
      'median ms',
      times[Math.floor(times.length / 2)]
    );
  }
} finally {
  await m.close();
}
process.exit(0);
