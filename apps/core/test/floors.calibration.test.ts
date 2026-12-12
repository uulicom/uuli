// Every named meaning floor has a table of invented pairs (`test/floors/`), and its value moves only
// with its table (docs/decisions/2026-12-09_every-threshold-has-its-table.md). The pairs are scored
// with the bundled English model, the scale every floor is on, in a process of its own (`embed`
// refuses the real model under the test runner). For each floor it reports the matches it misses
// and the non-matches it lets through, and fails when:
// - a privacy floor stops holding a pair its table says it holds, whatever else is recorded;
// - the floor's value in its file is not the value its table recorded;
// - the result at that value is not the result its table recorded.
// To change a floor: change it, run this file, and record the value and the result it prints.
// Every pair is invented (rule 7).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { before, describe, test } from 'node:test';
import candidates from './floors/candidates.ts';
import search from './floors/search.ts';
import sameItem from './floors/same-item.ts';
import type { FloorRecord, FloorTable, Pair, PairKind } from './floors/table.ts';

// A floor that decided a match alone is gone with its table (2026-12-09: a match is an id the AI
// gave): STILL_RIGHT_FLOOR, MOVED_FLOOR, SAID_AGAIN, PICK_FLOOR and PAIR_FLOOR. So are the rule
// floors MEANING_GUARD, TOPIC_GUARD and NEAR_MARGIN (2026-12-09: a rule is a topic the user's AI
// applies).
const TABLES: FloorTable[] = [sameItem, candidates, search];

const SERVER = new URL('../src/lib/server/', import.meta.url);
const SCORE = fileURLToPath(new URL('./floors/score.ts', import.meta.url));
const CORE = fileURLToPath(new URL('..', import.meta.url));
const KINDS: PairKind[] = ['again', 'language', 'typo', 'same-person', 'near-miss'];

/** A numeric constant as written in its file under `src/lib/server/`, found exactly once. */
function constant(file: string, name: string): number {
  const source = readFileSync(new URL(file, SERVER), 'utf8');
  const found = [...source.matchAll(new RegExp(`^(?:export )?const ${name} = ([0-9.]+);`, 'gm'))];
  assert.equal(found.length, 1, `${name} is written once as a number in ${file}`);
  return Number(found[0][1]);
}

/** Each pair's score, by pair id, as its floor's code compares the two. */
const scores = new Map<string, number>();

before(() => {
  const asks: [string, string, boolean][] = [];
  const at = new Map<string, number>();
  const ask = (a: string, b: string, query: boolean) => {
    const key = JSON.stringify([a, b, query]);
    if (!at.has(key)) at.set(key, asks.push([a, b, query]) - 1);
    return at.get(key)!;
  };
  const plan = TABLES.flatMap((t) =>
    t.pairs.map((p) => ({ p, main: ask(p.a, p.b, t.compare === 'query') }))
  );
  // Without the test runner's mark, which is what refuses the real model here.
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    UULI_SANDBOX: '1',
    UULI_EMBEDDER: 'bge-small-en'
  };
  delete env.NODE_TEST_CONTEXT;
  const got = JSON.parse(
    execFileSync(process.execPath, [SCORE], {
      cwd: CORE,
      env,
      input: JSON.stringify(asks),
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024
    })
  ) as number[];
  for (const { p, main } of plan) scores.set(p.id, got[main]);
});

/** The result of one floor at `value`: what it misses, lets through and (for privacy) holds. */
function resultAt(t: FloorTable, f: FloorRecord, value: number) {
  const over = (p: Pair) => scores.get(p.id)! >= value;
  const missed = t.pairs.filter((p) => p.match && !over(p)).map((p) => p.id);
  const passed = t.pairs.filter((p) => !p.match && over(p)).map((p) => p.id);
  const held = !f.privacy
    ? []
    : f.privacy.holdsMore === 'lower'
      ? t.pairs.filter((p) => p.match && over(p)).map((p) => p.id)
      : t.pairs.filter((p) => !p.match && !over(p)).map((p) => p.id);
  return { missed, passed, held };
}

const rate = (n: number, of: number) => `${n} of ${of} (${Math.round((100 * n) / (of || 1))}%)`;

test('every table covers each kind of pair, and every pair id is its own', () => {
  const ids = TABLES.flatMap((t) => t.pairs.map((p) => p.id));
  assert.deepEqual(
    ids.filter((id, i) => ids.indexOf(id) !== i),
    [],
    'pair ids repeat'
  );
  for (const t of TABLES)
    for (const kind of KINDS)
      assert.ok(
        t.pairs.some((p) => p.kind === kind),
        `${t.table} has no "${kind}" pair`
      );
});

for (const t of TABLES)
  describe(`the ${t.table} table: ${t.a}, against ${t.b}`, () => {
    for (const f of t.floors)
      test(`${f.name} (${f.file}): ${f.does}`, (ctx) => {
        const value = constant(f.file, f.name);
        const now = resultAt(t, f, value);
        const matches = t.pairs.filter((p) => p.match).length;
        ctx.diagnostic(
          `${f.name} at ${value}: matches missed ${rate(now.missed.length, matches)}, ` +
            `non-matches let through ${rate(now.passed.length, t.pairs.length - matches)}`
        );
        if (now.missed.length) ctx.diagnostic(`  missed: ${now.missed.join(', ')}`);
        if (now.passed.length) ctx.diagnostic(`  let through: ${now.passed.join(', ')}`);
        if (f.privacy) ctx.diagnostic(`  held: ${now.held.join(', ')}`);
        if (process.env.UULI_FLOORS_SHOW)
          ctx.diagnostic(`  record ${t.table} ${f.name} ${JSON.stringify(now)}`);
        for (const p of t.pairs)
          if (process.env.UULI_FLOORS_SHOW)
            ctx.diagnostic(
              `  ${scores.get(p.id)!.toFixed(3)} ${p.match ? 'match' : 'no   '} ${p.id}`
            );

        if (f.privacy) {
          const lost = f.privacy.held.filter((id) => !now.held.includes(id));
          assert.deepEqual(
            lost,
            [],
            `${f.name} is a privacy floor: at ${value} it no longer holds ${lost.join(', ')}. ` +
              `It may move toward holding less only when no held pair is lost.`
          );
        }
        assert.equal(
          value,
          f.value,
          `${f.name} is ${value} in ${f.file}, but its table recorded ${f.value}. Record the value ` +
            `and its result in test/floors/${t.table}.ts: ${JSON.stringify(now)}`
        );
        assert.deepEqual(
          { missed: now.missed, passed: now.passed, ...(f.privacy ? { held: now.held } : {}) },
          {
            missed: f.recorded.missed,
            passed: f.recorded.passed,
            ...(f.privacy ? { held: f.privacy.held } : {})
          },
          `${f.name}'s result on its table is not the one recorded in test/floors/${t.table}.ts`
        );
      });
  });
