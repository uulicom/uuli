import { readFileSync } from 'node:fs';
import { targets } from './questions.mjs';
export const fixtures = [...targets];
const seen = new Set(fixtures.map((r) => r.text));
for (const person of ['noor', 'jodie', 'priya', 'ray', 'theo']) {
  const p = JSON.parse(
    readFileSync(new URL('../persona-env/personas/' + person + '.json', import.meta.url))
  );
  function add(text) {
    if (typeof text === 'string' && text.length > 15 && !seen.has(text)) {
      fixtures.push({ id: 'f' + fixtures.length, text: text.slice(0, 900) });
      seen.add(text);
    }
  }
  for (const a of p.threads ?? []) for (const l of a.lines ?? []) add(l[3]);
  for (const a of p.documents ?? []) add(a[2]);
  for (const a of p.aiSessions ?? []) for (const l of a.turns ?? []) add(l[1]);
  for (const a of p.mail ?? []) add(a.text);
}
