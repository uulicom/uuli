// How much of other people's words a Uuli memory holds: per table and source, the rows, their
// bytes and how old the oldest is. It is the measurement `THEIR_WORDS_DAYS` waits on (a heavy
// user's Mac, or a persona built to look like one). It calls no AI and deletes nothing.
//
//   node scripts/retention.ts /tmp/uuli-personas/priya/uuli
//
// The folder is a Uuli home: the one holding `db`, as UULI_HOME names it. It refuses the app's
// own data folders, so a measurement never opens a real person's memory by mistake.
import { existsSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { dataDir } from '@uuli/platform';
import type { TheirWordsRow } from '../src/lib/server/retention.ts';

const given = process.argv[2];
if (!given) {
  console.error('Usage: node scripts/retention.ts <a Uuli home made for measuring, holding db>');
  process.exit(1);
}

// A prefix of the folder's path, with no separator after it, so the app's `Uuli`, development's
// `Uuli (dev)` and anything inside either are all refused. Compared without case, since the Mac's
// disk treats `uuli` and `Uuli` as one folder. The path is checked as written before it is
// resolved through links, so a refused path is never touched at all.
const real = dataDir('Uuli').toLowerCase();
const refused = (path: string) => path.toLowerCase().startsWith(real);
const home = resolve(given);
if (refused(home) || refused(realpathSync.native(existsSync(home) ? home : '/'))) {
  console.error(`Refused: ${home} is Uuli's own data. Measure a copy or a persona's home instead.`);
  process.exit(2);
}
if (!existsSync(join(home, 'db'))) {
  console.error(`No memory at ${home}: it holds no db folder, and this script never makes one.`);
  process.exit(1);
}
// Not `childHome`: the folder given is the Uuli home itself, which this script never makes, and
// nothing it runs reads a secret or a home folder.
process.env.UULI_HOME = home;
process.env.UULI_NO_WATCH = '1';

const { memory } = await import('@uuli/memory');
const { THEIR_WORDS_DAYS, theirWordsReport } = await import('../src/lib/server/retention.ts');

/**
 * Where other people's words are stored, one query per table, each giving `TheirWordsRow`s. The
 * log keeps a message's text until the processors have read it. A moment keeps it while it is
 * within `THEIR_WORDS_DAYS`. A list item keeps the message it came from as its detail, and its
 * title when the title is their words (`title_by` 'them'), dated when the message was sent.
 */
const TABLES: Record<string, string> = {
  events: `select coalesce(body->>'app', source) as source, at, body->>'text' as words
             from events
            where kind in ('message', 'alert') and body ? 'text'
              and body->>'fromMe' is distinct from 'true'`,
  moments: `select coalesce(app, source) as source, at, detail as words
              from moments
             where kind in ('message', 'alert') and not from_me and detail is not null`,
  keepers: `select coalesce(app, 'unknown') as source, found as at,
                   concat_ws(' ', case when title_by = 'them' then title end, detail) as words
              from keepers
             where title_by = 'them' or detail is not null`
};

const mem = await memory();
const rows: TheirWordsRow[] = [];
for (const [table, sql] of Object.entries(TABLES)) {
  const r = await mem.db.query<{ source: string; at: Date; words: string }>(sql);
  for (const x of r.rows)
    rows.push({ table, source: x.source, at: new Date(x.at).toISOString(), words: x.words });
}
const now = new Date();
const lines = theirWordsReport(rows, now);

const head = ['table', 'source', 'rows', 'bytes', 'oldest (days)'];
const body = lines.map((l) => [l.table, l.source, l.rows, l.bytes, l.oldestDays].map(String));
const widths = head.map((h, i) => Math.max(h.length, ...body.map((b) => b[i].length)));
const row = (cells: string[]) =>
  cells.map((c, i) => (i < 2 ? c.padEnd(widths[i]) : c.padStart(widths[i]))).join('  ');

console.log(`Other people's words in ${home}, at ${now.toISOString()}`);
console.log(`THEIR_WORDS_DAYS is ${THEIR_WORDS_DAYS}.`);
console.log('');
console.log(row(head));
for (const b of body) console.log(row(b));
for (const table of Object.keys(TABLES))
  if (!lines.some((l) => l.table === table)) console.log(`${table}: no rows of their words`);
console.log('');
console.log(
  `${rows.length} rows, ${lines.reduce((n, l) => n + l.bytes, 0)} bytes, in ${lines.length} table and source pairs.`
);
process.exit(0);
