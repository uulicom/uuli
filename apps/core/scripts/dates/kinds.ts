// The kind the app names for each persona app (apptime/kinds.ts), with no stored category, as the
// personas' made-up bundles have none (sandbox only, nothing ships). An input to the hand count's
// by-kind sums, not a value it checks: the check is the adding up.
//   node scripts/dates/kinds.ts <out.json> <persona.json>...
import { readFileSync, writeFileSync } from 'node:fs';
import { appKind } from '../../src/lib/server/apptime/kinds.ts';

const [file, ...personas] = process.argv.slice(2);
const kinds: Record<string, string> = {};
for (const path of personas) {
  const p = JSON.parse(readFileSync(path, 'utf8')) as {
    appTime?: { pattern: [string, number, string][] };
  };
  for (const [, , app] of p.appTime?.pattern ?? []) kinds[app] = appKind(app, null);
}
writeFileSync(file, JSON.stringify(kinds, null, 2));
console.log(`kinds: ${Object.keys(kinds).length} apps -> ${file}`);
