// Accept either four ordered measurement files or a list of history-run outputs.
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
const modes = ['original', 'fast', 'deep', 'adaptive'];
const files = process.argv.slice(2).map((file) =>
  readFileSync(file, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
);
const histories = !!files[0][0].profile;
const runs = histories ? modes.map((mode) => files.flat().filter((r) => r.mode === mode)) : files;
assert.equal(runs.length, 4);
const keys = (rows) => rows.map(({ profile, n, j, id, group }) => [profile, n, j, id, group]);
for (const rows of runs) {
  assert.deepEqual(keys(rows), keys(runs[0]));
  assert.ok(rows.every((r) => r.route !== 'unavailable'));
  for (const r of rows) assert.equal(r.rank, r.ids.includes(r.id) ? r.ids.indexOf(r.id) + 1 : null);
}
const hit = (r) => r.rank !== null && r.rank <= 10;
const fast = (r) => r.route === 'fast' || r.route === 'verified';
for (const group of ['main', ...new Set(runs[0].map((r) => r.group))]) {
  const sub = runs.map((rows) =>
    rows.filter((r) =>
      group === 'main' ? (histories ? r.group !== 'negative' : r.j < 84) : r.group === group
    )
  );
  console.log(group, sub[0].length);
  for (const [i, rows] of sub.entries()) {
    const ms = rows.map((r) => r.ms).sort((a, b) => a - b);
    const median = (ms[Math.floor(ms.length / 2)] + ms[Math.floor((ms.length - 1) / 2)]) / 2;
    console.log(
      modes[i],
      'first',
      rows.filter((r) => r.rank === 1).length,
      'top10',
      rows.filter(hit).length,
      'nonempty',
      rows.filter((r) => r.ids.length).length,
      'median ms',
      median,
      'p95',
      ms[Math.ceil(0.95 * ms.length) - 1]
    );
  }
  console.log(
    'adaptive early exits',
    sub[3].filter(fast).length,
    'lost vs deep',
    sub[3].filter((r, i) => !hit(r) && hit(sub[2][i])).length,
    'lost first vs deep',
    sub[3].filter((r, i) => r.rank !== 1 && sub[2][i].rank === 1).length
  );
}
