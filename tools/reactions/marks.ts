// Round 3 (2026-11-26): exclamation marks say how strongly, never which way. The written examples
// put "!" almost only on good news (18 of 3,591 serious ones in round 1), so the model learned it as
// good news and "!!!" turned a setback into a cheer. This adds a copy of some examples with the marks
// changed and the label kept: a line without "!" gets "!", "!!" or "!!!"; a line with them loses
// them. More of the serious ones, since that is where the harm was. Never a question (a "?" changes
// what a line says), never a repeat of a test message. Each copy names the line it came from
// (`of`), so train.py keeps copies of held-back lines out of training.
// node marks.ts   Writes data/examples-marks.json.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

type Example = {
  text: string;
  context?: string[];
  reaction: string;
  ok: string[];
  serious: boolean;
  area?: string;
};
const data = (f: string) => new URL(`./data/${f}`, import.meta.url);
const read = (f: string) => JSON.parse(readFileSync(data(f), 'utf8'));
const norm = (t: string) => t.trim().toLowerCase().replace(/\s+/g, ' ');
const tests = new Set<string>([
  ...read('tests.json').map((t: { text: string }) => norm(t.text)),
  ...read('threads-test.json').flatMap((t: { lines: { text: string }[] }) =>
    t.lines.map((l) => norm(l.text))
  )
]);

const sources = ['examples.json', 'examples-2.json', 'examples-3.json'].filter((f) =>
  existsSync(data(f))
);
const all: Example[] = sources.flatMap((f) => read(f));
/** A number in [0, 1) from the text, so a rerun picks the same lines. */
const roll = (t: string) => createHash('sha1').update(t).digest().readUInt32BE(0) / 2 ** 32;
const LOUD = ['!', '!!', '!!!'];

const out: (Example & { of: string })[] = [];
let quiet = 0;
for (const e of all) {
  const text = e.text.trim();
  if (text.includes('?') || !/[\p{L}\p{N}.!)"']$/u.test(text)) continue;
  const r = roll(text);
  if (r >= (e.serious ? 0.6 : 0.2)) continue;
  const marked = text.includes('!')
    ? text.replace(/!+/g, '.').replace(/\.+$/, '')
    : text.replace(/\.+$/, '') + LOUD[Math.floor(r * 1000) % 3];
  if (marked === text || tests.has(norm(marked))) continue;
  if (text.includes('!')) quiet++;
  out.push({ ...e, text: marked, area: 'marks', of: text });
}
writeFileSync(data('examples-marks.json'), JSON.stringify(out));
const serious = out.filter((e) => e.serious).length;
console.log(
  `${all.length} examples from ${sources.join(', ')}: ${out.length} copies (${serious} serious, ${quiet} with the marks taken off)`
);
