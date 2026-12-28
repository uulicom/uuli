// Give each fictional person their own disposable database, mixed sources and a separate history.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { histories } from './histories.mjs';
import { root, m, q, fixtures } from './db.mjs';
const { embed, hasReranker } = await import('@uuli/models');
const { openGate } = await import('../../apps/core/src/lib/server/gate/index.ts');
const { searchContext } = await import('../../apps/core/src/lib/server/recall/search.ts');
const index = Number(process.argv[3]);
const profile = histories[index];
const now = new Date('2026-01-01T00:00:00Z');
try {
  assert.ok(profile && hasReranker());
  assert.equal(Number((await q('select count(*) n from passages'))[0].n), 0);
  await m.setSetting('access', { sources: {}, folders: [], aiReadsText: true });
  const records = [];
  function add(id, kind, text, days) {
    const source = { message: 'messages', mail: 'mail', doc: 'files', commit: 'git' }[kind];
    records.push({
      id,
      source,
      kind,
      text,
      item: id,
      at: new Date(+now - days * 86400000).toISOString(),
      from_me: kind === 'commit',
      ...(kind === 'message' ? { conversation: 'weekend', who: 'Casey' } : {})
    });
  }
  const probes = [];
  // Alternate the two versions' insertion order. Store the earlier account with its own date.
  for (const [i, [kind, answer, other, text]] of profile.facts.entries()) {
    const id = 'current' + i;
    if (i % 2) add('other' + i, kind, other, 80 + i);
    add(id, kind, answer, 5 + i);
    if (!(i % 2)) add('other' + i, kind, other, 80 + i);
    probes.push({ id, text, group: i < 4 ? 'paraphrase' : 'direct' });
  }
  for (const text of profile.absent) probes.push({ id: null, text, group: 'negative' });
  // Split unrelated fictional correspondence between archives. No shared note IDs.
  fixtures.slice(48).forEach(({ id, text }, i) => {
    if (i % histories.length === index)
      add(id, ['mail', 'message', 'doc'][Math.floor(i / histories.length) % 3], text, i + 1);
  });
  const vectors = await embed(records.map((r) => r.text));
  await m.upsertPassages(records.map((r, i) => ({ ...r, embedding: vectors[i] })));
  assert.equal(Number((await q('select count(embedding) n from passages'))[0].n), records.length);
  const queries = await embed(
    probes.map((r) => r.text),
    { query: true }
  );
  const rows = [];
  for (const mode of ['original', 'fast', 'deep', 'adaptive']) {
    const gate = await openGate('chat');
    assert.ok(gate.passages);
    for (const [j, { id, text, group }] of probes.entries()) {
      const start = performance.now();
      const a = await searchContext(text, gate, now, {
        retrieval: mode,
        vector: async () => queries[j]
      });
      const ids = a.items.map((x) => x.cite.replace(/^passage:/, ''));
      const rank = ids.includes(id) ? ids.indexOf(id) + 1 : null;
      assert.notEqual(a.route, 'unavailable');
      rows.push({
        profile: profile.name,
        n: records.length,
        j,
        id,
        group,
        mode,
        route: a.route,
        rank,
        ids,
        ms: Math.round(performance.now() - start)
      });
    }
  }
  writeFileSync(
    join(root, 'history.ndjson'),
    rows.map((r) => JSON.stringify(r)).join('\n') + '\n',
    { flag: 'wx' }
  );
} finally {
  await m.close();
}
process.exit(0);
