// Round 2's merge: each conversation line becomes an example with up to the two lines before it as
// its context; gap messages have none. Kept where both passes agree, as in merge.ts. A line serious
// by either pass may only have a reaction safe on serious news. Writes data/examples-2.json.
// ROUND=3 merges round 3 (work/threads3, singles3, checked3) into data/examples-3.json.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { SAFE_ON_SERIOUS } from './safe.ts';
type Label = { text: string; reaction: string; also_ok: string[]; serious: boolean };
const work = (s: string) => new URL(`./work/${s}/`, import.meta.url).pathname;
const read = (s: string) =>
  readdirSync(work(s))
    .filter((f) => f.endsWith('.json'))
    .map((f) => JSON.parse(readFileSync(work(s) + f, 'utf8')));
const norm = (t: string) => t.trim().toLowerCase().replace(/\s+/g, ' ');
const key = (ctx: string[], text: string) => [...ctx, text].map(norm).join(' | ');
const tests = new Set<string>([
  ...JSON.parse(readFileSync(new URL('./data/tests.json', import.meta.url), 'utf8')).map(
    (t: { text: string }) => norm(t.text)
  ),
  ...JSON.parse(readFileSync(new URL('./data/threads-test.json', import.meta.url), 'utf8')).flatMap(
    (t: { lines: { text: string }[] }) => t.lines.map((l) => norm(l.text))
  )
]);
// Round 2's first writing prompt carried near-quotes of the owner's own test chats (2026-11-25, a
// mistake). Any conversation or message echoing them is dropped, so none of it shapes the model.
// The patterns live in work/echo.json, not in git: they would repeat what they filter. Round 3's
// prompts carry none of it, so its patterns keep fresh bodily humour and drop only the story.
const R3 = process.env.ROUND === '3';
const echoes = JSON.parse(readFileSync(new URL('./work/echo.json', import.meta.url), 'utf8'));
/** How alike (bge-small cosine) a round 3 line may be to a test line before it is dropped. */
const NEAR = 0.88;
const ECHO = new RegExp(R3 ? echoes.round3 : echoes.round2, 'i');
const first = new Map<string, Label & { context: string[]; area: string }>();
for (const b of read(R3 ? 'threads3' : 'threads'))
  for (const th of b.threads.filter(
    (t: { lines: Label[] }) => !t.lines.some((l) => ECHO.test(l.text))
  ))
    th.lines.forEach((l: Label, i: number) => {
      const context = th.lines.slice(Math.max(0, i - 2), i).map((x: Label) => x.text);
      first.set(
        key(
          th.lines.slice(0, i).map((x: Label) => x.text),
          l.text
        ),
        { ...l, context, area: b.kind }
      );
    });
for (const b of read(R3 ? 'singles3' : 'singles'))
  for (const l of b.items.filter((l: Label) => !ECHO.test(l.text)))
    first.set(key([], l.text.trim()), { ...l, text: l.text.trim(), context: [], area: b.kind });
const second = new Map<string, Label>();
for (const c of read(R3 ? 'checked3' : 'checked2'))
  for (const l of c.labels) second.set(key(l.context, l.text), l);
const kept: unknown[] = [];
const why: Record<string, number> = {};
const count = (k: string) => (why[k] = (why[k] ?? 0) + 1);
for (const [k, a] of first) {
  const b = second.get(k);
  if (!b) {
    count('not checked');
    continue;
  }
  if (tests.has(norm(a.text))) {
    count('repeats a test message');
    continue;
  }
  const okA = new Set([a.reaction, ...a.also_ok]);
  const okB = new Set([b.reaction, ...b.also_ok]);
  const reaction =
    a.reaction === b.reaction || okB.has(a.reaction)
      ? a.reaction
      : okA.has(b.reaction)
        ? b.reaction
        : null;
  if (!reaction) {
    count('the passes disagree');
    continue;
  }
  const serious = a.serious || b.serious;
  if (serious && !SAFE_ON_SERIOUS.includes(reaction)) {
    count('serious but not a safe reaction');
    continue;
  }
  const ok = [...okA].filter((r) => okB.has(r) && (!serious || SAFE_ON_SERIOUS.includes(r)));
  if (!ok.includes(reaction)) ok.push(reaction);
  kept.push({ text: a.text, context: a.context, reaction, ok, serious, area: a.area });
  count('kept');
}
// Round 3: also drop a line that says nearly what a test line says ("My mom's cancer is back!!!
// Third time" beside the test's "My mom's cancer is back!!!"), so the safety check stays a test.
let out = kept as { text: string }[];
if (R3) {
  const { embed, similarity } = await import('@uuli/models');
  const testVecs = await embed([...tests]);
  const vecs = await embed(out.map((e) => e.text));
  out = out.filter((_, i) => {
    const near = testVecs.some((t) => similarity(vecs[i], t) >= NEAR);
    if (near) {
      count('near a test message');
      why.kept--;
    }
    return !near;
  });
}
writeFileSync(new URL(`./data/examples-${R3 ? 3 : 2}.json`, import.meta.url), JSON.stringify(out));
console.log(why);
