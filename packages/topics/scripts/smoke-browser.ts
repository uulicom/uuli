// Runs the browser scanner on this Mac, then finds topics in its page and
// search items. Prints counts and timings only: never a title, a search, a
// keyword, an example or a site. Run from the repo root:
//   node packages/topics/scripts/smoke-browser.ts
import { homedir } from 'node:os';
import { SCANNERS, type ScanContext } from '@uuli/funnel';
import { embed } from '@uuli/models';
import { findTopics, type TopicInput } from '../src/index.ts';

let missedParts = 0;
const ctx: ScanContext = {
  home: homedir(),
  folders: [],
  now: new Date(),
  deep: { documents: false, searches: true, aiPrompts: false, fullDisk: true },
  // Scanner log lines can name a browser; counts are all this script needs.
  log: () => {},
  // A missed part can name a profile; its count is all this script prints.
  missed: () => missedParts++
};

const scanner = SCANNERS.browser;
let t = performance.now();
const items = await scanner.run(ctx);
const scanMs = performance.now() - t;

const byKind = new Map<string, number>();
for (const i of items) byKind.set(i.kind, (byKind.get(i.kind) ?? 0) + 1);
const pages = items.filter((i) => i.kind === 'page');
const searches = items.filter((i) => i.kind === 'search');

// Proof without printing content: no item may hold a URL.
const withUrl = items.filter((i) => /:\/\/|https?%3a/i.test(JSON.stringify(i))).length;

console.log(`scan: ${Math.round(scanMs)} ms, ${items.length} items, ${missedParts} parts missed`);
console.log('items by kind:', Object.fromEntries([...byKind].sort()));
console.log('summary line:', scanner.summarize?.(items));
console.log('pages tagged with a platform:', pages.filter((p) => p.facts?.platform).length);
console.log('pages from bookmarks:', pages.filter((p) => p.facts?.bookmark).length);
console.log('pages with a community:', pages.filter((p) => p.facts?.community).length);
console.log('items holding a URL (must be 0):', withUrl);

const inputs: TopicInput[] = [...pages, ...searches].map((i) => ({
  id: `${i.kind}:${i.key}`,
  source: i.source,
  kind: i.kind,
  label: i.label,
  body: i.body ?? i.label,
  at: i.at,
  weight: i.weight
}));

let embedMs = 0;
let embedded = 0;
const timedEmbed = async (texts: string[]) => {
  const s = performance.now();
  const out = await embed(texts);
  embedMs += performance.now() - s;
  embedded += texts.length;
  return out;
};
await embed(['warm up the model']);
t = performance.now();
const topics = await findTopics(inputs, { embed: timedEmbed });
const totalMs = performance.now() - t;

const sizes = topics.map((x) => x.size).sort((a, b) => b - a);
const placed = sizes.reduce((s, x) => s + x, 0);
const buckets: Record<string, number> = { '4-9': 0, '10-24': 0, '25-49': 0, '50-99': 0, '100+': 0 };
for (const s of sizes) {
  if (s < 10) buckets['4-9']++;
  else if (s < 25) buckets['10-24']++;
  else if (s < 50) buckets['25-49']++;
  else if (s < 100) buckets['50-99']++;
  else buckets['100+']++;
}
console.log(
  `topics: ${inputs.length} inputs, ${embedded} distinct bodies embedded in ${(embedMs / 1000).toFixed(1)} s, ` +
    `clustered and described in ${((totalMs - embedMs) / 1000).toFixed(2)} s`
);
console.log(
  `${topics.length} topics; ${placed} inputs placed (${Math.round((placed / Math.max(1, inputs.length)) * 100)}%)`
);
console.log('topic sizes, largest first:', sizes.join(' '));
console.log('size distribution:', buckets);
console.log(
  'keywords per topic:',
  topics.map((x) => x.keywords.length).join(' '),
  '| examples per topic:',
  topics.map((x) => x.examples.length).join(' ')
);
