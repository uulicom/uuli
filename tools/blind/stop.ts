// Stops the app copies a blind run left running with --keep.
//
//   node tools/blind/stop.ts <run folder>
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { stopPid } from './stop-pid.ts';

const out = process.argv[2];
if (!out) {
  console.error('Usage: node tools/blind/stop.ts <run folder>');
  process.exit(1);
}
const { people } = JSON.parse(readFileSync(join(out, 'run.json'), 'utf8')) as {
  people: { id: string; pid?: number }[];
};
for (const p of people) {
  if (!p.pid) continue;
  console.log(stopPid(p.pid) ? `blind: stopped ${p.id}` : `blind: ${p.id} was not running`);
}
