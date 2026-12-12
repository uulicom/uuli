// Readies one invented person for a blind test (tools/blind/): Uuli reads their synthetic home and
// their AI writes the reveal, on the real clock, so the copy started next opens on their today.
//
//   node scripts/blind-prepare.ts <folder built by tools/persona-env/build.ts>
//
// Uses its own memory (<folder>/uuli) and reads only <folder>/home. Calls the default Claude Code
// profile for the reveal, with the login's own setup left out.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { childHome } from './child-home.ts';

const out = process.argv[2];
if (!out || !existsSync(join(out, 'persona.json'))) {
  console.error(
    'Usage: node scripts/blind-prepare.ts <folder built by tools/persona-env/build.ts>'
  );
  process.exit(1);
}
// Before any import that reaches memory or the home readers.
childHome(out);

const { preparePersona } = await import('../src/lib/server/evals/persona.ts');
const t0 = Date.now();
const { generatedBy } = await preparePersona(out, { agent: true, now: new Date() });
console.log(`Ready in ${Math.round((Date.now() - t0) / 1000)} s; reveal by ${generatedBy}`);
process.exit(0);
