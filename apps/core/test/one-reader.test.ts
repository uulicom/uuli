// One reader (truth layer, rule 6; docs/decisions/2026-12-07_one-truth-layer.md): no file outside
// `src/lib/server/truth/` and `packages/memory` reads claims, list rows or calendar rows for a
// screen or a prompt. They read through `truth/` (`standing`, `subjectNow`, `items`, `events`,
// `agenda`, `rendering`, `listRows`), which settles every value and keeps the gate.
//
// A read is a SQL `from` or `join` on one of the truth layer's tables, or a call of one of
// memory's claim, rendering or calendar readers. A count reads no fact and does not count. The
// allowed list names the writers that read a list row only to change it and to put it back on
// Undo: what they read never reaches a screen or a prompt. Each says why. A writer that stops
// reading leaves the list, so the list cannot go stale.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { test } from 'node:test';

const CORE = join(import.meta.dirname, '..');
const PACKAGES = join(CORE, '..', '..', 'packages');

/** The truth layer's own tables. */
const TABLES = 'claims|claim_links|keepers|calendar_ahead|renderings|truth_changes';
const SQL = new RegExp(`(?<!delete\\s+)\\b(?:from|join)\\s+(?:${TABLES})\\b`, 'gi');
/** Memory's readers of the same tables. */
const API =
  /\.(?:claims|claimLinks|claimWords|calendarAhead|calendarRead|rendering|renderings|truthChange|truthChanges)\(/g;
/** A count says how many, never what: "select count(*)::int from keepers". */
const COUNT = /count\(\*\)[^`]*$/i;

/** Writers that read a list row only to change it, and why. Paths are from `apps/core/`. */
const ALLOWED: Record<string, string> = {
  'src/lib/server/watch/item-state.ts':
    "The list's one writer (`applyChange`): reads the row a change acts on, to check pins, write only what differs and keep how it stood for a card's Undo.",
  'src/lib/server/watch/keepers.ts':
    'The list writer: finds the row a message is about, merges a found item into it, and updates it.',
  'src/lib/server/watch/edit.ts':
    'Change…: reads the row it changes and keeps a copy of it for Undo.',
  'src/lib/server/watch/path.ts':
    'The one path into the list: reads the row a line joins, closes, sets waiting or merges, to change it and grow its evidence.',
  'src/lib/server/live/list.ts':
    "A chat's list tools: read the fields of the row each tool changes, keep how it stood for the card's Undo, and join merged items' evidence.",
  'src/lib/server/live/calendar.ts':
    "A chat's calendar tools: read the calendar's own row (its stored time, which the store finds it by) for the event a tool or a Fix changes, and its new id after the change.",
  'src/lib/server/reads/index.ts':
    "Writes each row's `about` read: reads the rows whose read is stale."
};

function filesIn(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'node_modules' ? [] : filesIn(path);
    return /\.(ts|svelte)$/.test(name) ? [path] : [];
  });
}

/** Each read in a file, as "line: text". Comment lines are not code. */
function readsIn(path: string): string[] {
  const lines = readFileSync(path, 'utf8').split('\n');
  return lines.flatMap((line, i) => {
    if (/^\s*(\/\/|\*|\/\*)/.test(line)) return [];
    const sql = [...line.matchAll(SQL)].filter((m) => !COUNT.test(line.slice(0, m.index)));
    const api = [...line.matchAll(API)];
    return sql.length || api.length ? [`${i + 1}: ${line.trim()}`] : [];
  });
}

/** Every file outside the truth layer that reads its tables, with its reads. */
function readers(): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const path of filesIn(join(CORE, 'src'))) {
    const rel = relative(CORE, path);
    if (rel.startsWith('src/lib/server/truth/')) continue;
    const found = readsIn(path);
    if (found.length) out.set(rel, found);
  }
  return out;
}

test('no screen or prompt reads claims, list rows or calendar rows around the truth layer', () => {
  const around = [...readers()].filter(([file]) => !(file in ALLOWED));
  assert.deepEqual(
    around.map(([file, reads]) => `${file}\n  ${reads.join('\n  ')}`),
    [],
    'Read these through src/lib/server/truth/ instead'
  );
});

test('every writer on the allowed list still reads, and says why', () => {
  const found = readers();
  for (const [file, why] of Object.entries(ALLOWED)) {
    assert.ok(found.has(file), `${file} no longer reads the truth tables: take it off the list`);
    assert.ok(why.length > 20, `${file} needs a reason`);
  }
});

test('no package but memory reads the truth tables', () => {
  const around = readdirSync(PACKAGES)
    .filter(
      (name) =>
        name !== 'memory' &&
        statSync(join(PACKAGES, name, 'src'), { throwIfNoEntry: false })?.isDirectory()
    )
    .flatMap((name) => filesIn(join(PACKAGES, name, 'src')))
    .flatMap((path) => readsIn(path).map((r) => `${relative(PACKAGES, path)}:${r}`));
  assert.deepEqual(around, []);
});

test('the check finds a read: a SQL select, a join and a memory reader, never a delete or a count', () => {
  const line = (text: string) =>
    [...text.matchAll(SQL)].filter((m) => !COUNT.test(text.slice(0, m.index))).length +
    [...text.matchAll(API)].length;
  assert.equal(line('`select * from keepers where id = $1`'), 1);
  assert.equal(line('`select c.id from ready r join claims c on c.id = r.claim`'), 1);
  assert.equal(line('const found = await mem.claims({ ids });'), 1);
  assert.equal(line('await mem.calendarAhead({ ids: [event] });'), 1);
  assert.equal(line('`delete from keepers where id = any($1)`'), 0);
  assert.equal(line('`select count(*)::int as n from keepers`'), 0);
  assert.equal(line('const r = await rendering(HEADLINE);'), 0);
});
