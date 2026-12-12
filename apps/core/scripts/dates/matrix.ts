// The hand count of an answer's dates and numbers (sandbox only, nothing ships): the one list of
// what it runs. Each persona in each of the eval's zones, at the moment the eval itself runs that
// persona there, 22:00 on the zone's wall clock on the persona's day (`evalNowFor`). The build
// (run.sh), the hand count (hand.ts) and the table (compare.ts) take that moment from the eval's
// clock, so the instant the build runs on and the instant the hand count reads are one value.
//
//   node scripts/dates/matrix.ts
//
// prints one line per run: persona, zone, instant, persona file. A whole run, from apps/core, into
// a new folder <work>:
//
//   node scripts/dates/matrix.ts | while read -r persona zone instant file; do
//     bash scripts/dates/run.sh "$persona" "$zone" "$instant" <work>
//     node scripts/dates/hand.ts "$file" "$zone" "<work>/hand-$persona-${zone//\//_}.json"
//   done
//   node scripts/dates/kinds.ts <work>/kinds.json ../../tools/persona-env/personas/*.json
//   node scripts/dates/compare.ts <work> <work>/table.md
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EVAL_ZONES, evalNowFor } from '../../src/lib/server/evals/clock.ts';

const PERSONA_DIR = join(import.meta.dirname, '../../../../tools/persona-env/personas');

/** Every persona the eval runs, by file name, as the eval lists them. */
export const PERSONAS = readdirSync(PERSONA_DIR)
  .filter((f) => f.endsWith('.json'))
  .sort()
  .map((f) => f.replace(/\.json$/, ''));

if (process.argv[1] === fileURLToPath(import.meta.url))
  for (const persona of PERSONAS) {
    const file = join(PERSONA_DIR, `${persona}.json`);
    const { weekday } = JSON.parse(readFileSync(file, 'utf8')) as { weekday: number };
    for (const [zone] of EVAL_ZONES)
      console.log(`${persona} ${zone} ${evalNowFor(weekday, zone)} ${file}`);
  }
