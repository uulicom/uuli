import { root, m, q, log, fixtures } from './db.mjs';
import { questions, personaQuestions } from './questions.mjs';
import { appendFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const { embed, hasReranker } = await import('@uuli/models');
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
  const mode = process.env.ROUTE;
  if (mode) assert.ok(['fast', 'original', 'deep', 'adaptive'].includes(mode), 'Unknown route');
  if (mode === 'deep' || mode === 'adaptive') assert.ok(hasReranker(), 'Provision the model first');
  const count = await q('select count(*) n,count(embedding) vectors from passages');
  assert.equal(Number(count[0].n), n);
  assert.equal(Number(count[0].vectors), n);
  if (n > fixtures.length + 128)
    for (const [i, text] of frequent) questions.push({ id: 'b' + i, text, group: 'common' });
  for (const text of missing) questions.push({ id: null, text, group: 'negative' });
  // Leave the original suite in its original order. These probes were written after tuning.
  if (process.env.VALIDATE) {
    for (const [needle, text] of [
      ['chalk bag back', 'Which bit of climbing gear am I supposed to return?'],
      ['timer test flaky', 'Is the automated timing check still unreliable?'],
      ['delivery log line', 'Which two retry numbers are recorded when sending something?'],
      ['December rota', 'Where should I look for the holiday month work schedule?'],
      ['starting the Faure', 'Which composer are we singing at rehearsal tonight?'],
      [
        'justify-content moves',
        'Which CSS property controls horizontal distribution in a flex row?'
      ],
      ['May 16 in Lisbon', 'When and where are the Portuguese nuptials?'],
      ['east car park', 'What is the new location for the weekend stalls?'],
      ['letterpress menu cards', 'Which products still need image descriptions on the storefront?'],
      ['600 gsm cotton', 'Which paper stock avoids marks on the reverse after printing?'],
      ['lighthouse on the order', 'What audit was I going to run on the checkout screen?'],
      [
        'walking distance from the tram',
        'How many accommodation options are close to public transportation?'
      ],
      ['Four horses', 'What was the wager per animal in the weekend bet?'],
      ['Paid you back the 300', 'How much did the child reimburse their father?'],
      ['new hinge clamp', 'What replacement part will be purchased this evening?'],
      ['three thumbnail sizes', 'How many preview dimensions do we need per installment?']
    ]) {
      const matches = fixtures.filter((r) => r.text.includes(needle));
      assert.equal(matches.length, 1, needle);
      questions.push({ id: matches[0].id, text, group: 'validation' });
    }
  }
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
    const answer = await searchContext(text, gate, now, {
      retrieval: process.env.ROUTE,
      vector: async () => vectors[j]
    });
    assert.notEqual(answer.route, 'unavailable', 'Model failed to score a query');
    if (mode && mode !== 'adaptive') assert.equal(answer.route, mode);
    const ids = answer.items.map((x) => x.cite.replace(/^passage:/, ''));
    const rank = ids.includes(id) ? ids.indexOf(id) + 1 : null;
    const row = {
      n,
      j,
      id,
      group,
      rank,
      ids,
      route: answer.route,
      ms: Math.round(performance.now() - start)
    };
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
