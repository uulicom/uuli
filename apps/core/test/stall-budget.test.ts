// The server's thread is never held for 100 ms or more by a run
// (docs/decisions/2026-12-08_the-server-never-holds-its-thread.md). A made-up Mac with thousands of
// pages, searches and documents is read by a whole run, with an embedder that gives texts
// sharing words nearby vectors, so the topics really cluster. A 10 ms timer that comes late by
// 100 ms or more, while this thread spent that long working, is a stall. Every page, search and
// document is invented.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import type { AccessChoice, RunEvent } from '@uuli/contract';
import { emptyMemory, useThrowawayHome } from './home.ts';
import { DIM } from './fake-embed.ts';

// Memory as the Mac runs it: Uuli's own Postgres where it is built, whose SQL runs in its own
// process. PGlite (elsewhere) runs its SQL on this thread; on a quiet Mac that run holds the thread
// at most about 70 ms too, but with every test file running at once it can read just over 100.
process.env.UULI_TEST_DB ??= 'postgres';
const root = useThrowawayHome('stall-budget', { scan: true, closeMemory: true });
const home = process.env.UULI_SCAN_HOME!;

const { memory } = await import('@uuli/memory');
const { useEmbedder } = await import('@uuli/models');
const { startRun } = await import('../src/lib/server/pipeline.ts');
const { STALL_MS } = await import('../src/lib/server/timing.ts');
const { afterRunState, played } = await import('../src/lib/server/after-run.ts');

/**
 * Texts that share words get vectors near each other: each word adds to a few fixed places. The
 * app's model runs on a thread of its own; this stand-in runs on the test's, so it gives the
 * thread back as often as the model's thread would leave it free.
 */
useEmbedder(async (texts) => {
  const out: number[][] = [];
  let since = performance.now();
  for (const t of texts) {
    if (performance.now() - since > 5) {
      await new Promise((r) => setImmediate(r));
      since = performance.now();
    }
    const v = new Array<number>(DIM).fill(0);
    for (const w of t.toLowerCase().match(/\p{L}{3,}/gu) ?? []) {
      let h = 2166136261;
      for (const c of w) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
      for (let k = 0; k < 3; k++) v[(h >>> (k * 8)) % DIM] += 1;
    }
    const len = Math.hypot(...v) || 1;
    out.push(v.map((x) => x / len));
  }
  return out;
});

const TOPICS = [
  'bike frame gear chain wheel saddle route climb ride cadence brake tyre spoke',
  'recipe dough flour oven bake sauce garlic onion simmer roast bread yeast',
  'allotment seed soil compost tomato bean shed water weed frost harvest leek',
  'boulder grade crimp wall rope belay chalk route problem finger hold',
  'queue retry webhook signal timeout index migration deploy test branch merge',
  'guitar chord scale tempo song riff album band practice amp pedal string',
  'train ticket station hotel booking flight luggage platform coast harbour ferry',
  'novel chapter author library shelf poem essay review history memoir fiction'
].map((t) => t.split(' '));
let seed = 7;
const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
const pick = <T>(a: T[]) => a[Math.floor(rnd() * a.length)];
const sentence = (words: string[]) =>
  Array.from({ length: 10 }, () => (rnd() < 0.5 ? pick(words) : pick(['the', 'and', 'with'])))
    .join(' ')
    .replace(/^./, (c) => c.toUpperCase()) + '.';

const PAGES = 6_000;
const SEARCHES = 1_500;
const DOCS = 150;

// Chrome's history: pages and searches over the last few months.
const { BROWSERS } = await import('@uuli/funnel');
const historyDir = join(home, BROWSERS.find((b) => b.id === 'chrome')!.chromium!, 'Default');
mkdirSync(historyDir, { recursive: true });
const h = new DatabaseSync(join(historyDir, 'History'));
h.exec(`create table urls (id integer primary key, url text, title text, visit_count integer,
          typed_count integer, last_visit_time integer, hidden integer default 0);
        create table visits (id integer primary key, url integer, visit_time integer,
          from_visit integer, transition integer not null default 805306368, segment_id integer,
          visit_duration integer);
        create table keyword_search_terms (keyword_id integer, url_id integer, term text,
          normalized_term text);`);
const chromeNow = (Date.now() / 1000 + 11_644_473_600) * 1e6;
const DAY = 86_400e6;
const url = h.prepare(
  'insert into urls (url, title, visit_count, typed_count, last_visit_time) values (?, ?, ?, 0, ?)'
);
const visit = h.prepare(
  'insert into visits (url, visit_time, transition, visit_duration) values (?, ?, 805306368, ?)'
);
const term = h.prepare('insert into keyword_search_terms values (2, ?, ?, ?)');
h.exec('begin');
for (let i = 0; i < PAGES + SEARCHES; i++) {
  const words = TOPICS[i % TOPICS.length];
  const at = chromeNow - Math.floor(rnd() * 120) * DAY - Math.floor(rnd() * DAY);
  if (i < PAGES) {
    const title = `${pick(words)} ${pick(words)} ${pick(words)} guide ${i}`;
    const id = url.run(`https://site${i % 50}.example/${i}`, title, 2, at).lastInsertRowid;
    visit.run(id, at, 60e6);
    visit.run(id, at - 7 * DAY, 60e6);
  } else {
    const q = `${pick(words)} ${pick(words)} ${pick(words)} ${i}`;
    const id = url.run(
      `https://www.google.com/search?q=${encodeURIComponent(q)}`,
      q,
      1,
      at
    ).lastInsertRowid;
    visit.run(id, at, 5e6);
    term.run(id, q, q);
  }
}
h.exec('commit');
h.close();

// Documents of a dozen paragraphs each.
const docs = join(home, 'Documents');
for (let i = 0; i < DOCS; i++) {
  const words = TOPICS[i % TOPICS.length];
  mkdirSync(join(docs, `set-${i % 8}`), { recursive: true });
  const text = Array.from({ length: 12 }, () => Array.from({ length: 6 }, () => sentence(words)))
    .map((p) => p.join(' '))
    .join('\n\n');
  writeFileSync(join(docs, `set-${i % 8}`, `notes ${i}.md`), `# Notes ${i}\n\n${text}\n`);
}

function watchThread() {
  // A stall is the thread busy on its own work for STALL_MS between two ticks of a 10 ms timer:
  // how late the timer came, but no more than the CPU this thread used meanwhile, so a Mac busy
  // with other work (a waiting thread is not a held one) cannot fail the test.
  const stalls: number[] = [];
  const cpu = () => {
    const u = process.threadCpuUsage();
    return (u.user + u.system) / 1000;
  };
  let last = performance.now();
  let lastCpu = cpu();
  const sample = () => {
    const now = performance.now();
    const used = cpu();
    const held = Math.min(now - last - 10, used - lastCpu);
    if (held >= STALL_MS) stalls.push(Math.round(held));
    last = now;
    lastCpu = used;
  };
  // An assertion before the final check must not keep the test worker alive.
  const watch = setInterval(sample, 10).unref();
  return () => {
    clearInterval(watch);
    sample();
    assert.deepEqual(stalls, [], `the thread was held for ${stalls.join(', ')} ms (in ${root})`);
  };
}

test(`a whole run on thousands of pages, searches and documents never holds the thread for ${STALL_MS} ms, and its after-run work waits for the reveal`, async () => {
  const choice: AccessChoice = {
    sources: { browser: true, files: true },
    folders: [docs],
    deep: { documents: true, searches: true, aiPrompts: false, fullDisk: false }
  };
  // Memory opens when the server starts, not in a run: PGlite's first open is a second or two.
  const mem = await memory();
  const checkThread = watchThread();
  // As the screen starts it: what the run never waits on waits for the reveal to play.
  const run = startRun(choice, { holdAfterRun: true });
  const events = await new Promise<RunEvent[]>((resolve) => {
    const end = () => resolve(run.events);
    if (run.done) return end();
    run.listeners.add((e) => {
      if ((e.type === 'stage' && e.stage === 'done') || e.type === 'error') end();
    });
  });
  assert.ok(!events.some((e) => e.type === 'error'), JSON.stringify(events.at(-1)));
  const counts = async () => {
    const c = await mem.passageCounts();
    return { kept: c.reduce((n, r) => n + r.n, 0), read: c.reduce((n, r) => n + r.embedded, 0) };
  };
  const before = await counts();
  assert.equal(run.after(), 'waiting for the reveal');
  assert.equal(before.read, 0, 'no passage is read for meaning while the reveal plays');
  assert.ok(before.kept > PAGES, `the run kept the text (${before.kept} passages)`);
  const topics = (await mem.nodes({ type: 'topic' })).length;
  assert.ok(topics >= 8, `the run found topics (${topics})`);

  // The reveal played: the held work starts, and the thread is watched till it is done.
  played(run.id);
  while (afterRunState(run.id) !== 'done') await new Promise((r) => setTimeout(r, 50));
  checkThread();
  assert.ok((await counts()).read > 0, 'the passages are read for meaning once it played');
});

test('a memory search over thousands of names and a long conversation leave the thread free', async () => {
  const { searchMemory } = await import('../src/lib/server/live/known.ts');
  const { openGate } = await import('../src/lib/server/gate/index.ts');
  const { peopleCares } = await import('../src/lib/server/cares/infer.ts');
  await emptyMemory();
  const mem = await memory();
  await mem.mergeSetting('access', { aiReadsText: true });
  await mem.db.query(
    `insert into nodes (id, type, label, facts)
     select 'e:' || i, 'entity', 'Sample' || i || ' Record',
       jsonb_build_object('kind', 'person', 'aliases', array['Alias' || i],
         'handles', array[i || '@example.invalid'])
     from generate_series(1, 2000) i`
  );
  const now = Date.now();
  const thread = Array.from({ length: 24000 }, (_, i) => ({
    at: now - (24000 - i) * 60_000,
    conversation: 'studio',
    group: false,
    name: 'River North',
    fromMe: i % 2 === 1
  }));

  // Compiling a word-boundary pattern per name or copying the conversation for every
  // message would each block the server for many ticks.
  const checkThread = watchThread();
  try {
    const gate = await openGate('live:search_memory');
    const result = await searchMemory('What’s new with Sample42 Record?', gate, new Date(now));
    assert.ok(result.lines.some((l) => l.cite === 'thing:e:42'));
    assert.ok(peopleCares(thread, now).some((c) => c.id.startsWith('people:quick:')));
  } finally {
    checkThread();
  }
});
