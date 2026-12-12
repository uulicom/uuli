// Runs a full scan on this Mac with every deep switch on and prints counts,
// kinds, timings and guard decisions only: never a label, name, title, path
// or body. Run from the repo root:
//   node packages/funnel/scripts/smoke.ts
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { AccessChoice, ScanProgress, SourceKind } from '@uuli/contract';
import { SOURCE_KINDS } from '@uuli/contract';
import { userFolder } from '@uuli/platform';
import { BUILTIN_GUARDRAILS, decide, isCredentialFile, runScan } from '../src/index.ts';

const home = homedir();
const everyday = await Promise.all(
  (['downloads', 'desktop', 'documents'] as const).map((k) => userFolder(k))
);
const choice: AccessChoice = {
  sources: Object.fromEntries(SOURCE_KINDS.map((k) => [k, true])),
  folders: [...everyday, join(home, 'gitroot')],
  deep: { documents: true, searches: true, aiPrompts: true, fullDisk: true }
};

const started = new Map<SourceKind, number>();
const rows = new Map<SourceKind, { phase: string; ms: number }>();
const logs: string[] = [];
const t0 = performance.now();

const onProgress = (p: ScanProgress) => {
  if (p.phase === 'start') {
    started.set(p.source, performance.now());
    return;
  }
  const ms = Math.round(performance.now() - (started.get(p.source) ?? t0));
  rows.set(p.source, { phase: p.phase, ms });
};

// Log lines are counts and reasons; any path-like text is blanked before printing anyway.
const scrub = (s: string) => s.replace(/(?:~|\/)[^\s)]*\/[^\s)]*/g, '<path>');
const items = await runScan(choice, onProgress, { log: (m) => logs.push(scrub(m)) });
const total = Math.round(performance.now() - t0);

type Tally = { keep: number; hide: number; drop: number };
const blank = (): Tally => ({ keep: 0, hide: 0, drop: 0 });
const bySource = new Map<SourceKind, Tally>();
const byKind = new Map<string, Tally & { body: number }>();
const byCategory = new Map<string, number>();
let credentialFiles = 0;
const tg = performance.now();
for (const item of items) {
  const d = decide(item, BUILTIN_GUARDRAILS);
  const row = bySource.get(item.source) ?? blank();
  row[d.action]++;
  bySource.set(item.source, row);
  const k = `${item.source}/${item.kind}`;
  const kr = byKind.get(k) ?? { ...blank(), body: 0 };
  kr[d.action]++;
  if (item.body) kr.body++;
  byKind.set(k, kr);
  if (d.action !== 'keep')
    byCategory.set(String(d.category), (byCategory.get(String(d.category)) ?? 0) + 1);
  if (isCredentialFile(item)) credentialFiles++;
}
const guardMs = Math.round(performance.now() - tg);

const pad = (v: unknown, n: number) => String(v).padStart(n);
console.log('source       phase    items   keep   hide   drop      ms');
for (const kind of SOURCE_KINDS) {
  const r = rows.get(kind);
  const d = bySource.get(kind) ?? blank();
  console.log(
    `${kind.padEnd(12)} ${(r?.phase ?? '?').padEnd(8)} ${pad(d.keep + d.hide + d.drop, 5)} ${pad(d.keep, 6)} ${pad(d.hide, 6)} ${pad(d.drop, 6)} ${pad(r?.ms ?? 0, 7)}`
  );
}
console.log('\nkind                          items   keep   hide  bodies');
for (const [k, v] of [...byKind].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
  console.log(
    `${k.padEnd(28)} ${pad(v.keep + v.hide + v.drop, 6)} ${pad(v.keep, 6)} ${pad(v.hide, 6)} ${pad(v.body, 7)}`
  );
}
// Music and creative tools, by provider, product and format: counts only, never an artist or project.
const providers = new Map<string, number>();
for (const i of items)
  if (i.source === 'music' && i.kind === 'artist') {
    const p = String(i.facts?.provider ?? 'unknown');
    providers.set(p, (providers.get(p) ?? 0) + 1);
  }
console.log('\nmusic artists by provider:', Object.fromEntries(providers));
const spotify = items.find((i) => i.kind === 'music-library' && i.key === 'spotify');
if (spotify) {
  const f = spotify.facts ?? {};
  console.log(
    `spotify: ${f.recentPlays} recent plays (${f.recentResolved} resolved, ${f.recentDays} days), ${f.saved} saved, ${f.playlists} playlists cached, export ${f.export ? `found, ${f.exportPlays} plays` : 'not found'}`
  );
}
const musicApps = items.filter((i) => i.kind === 'music-app');
console.log('music apps (opens):', Object.fromEntries(musicApps.map((i) => [i.label, i.weight])));
console.log('\ncreative app            opens  recent  files90d');
for (const i of items.filter((x) => x.kind === 'creative-app'))
  console.log(
    `${i.label.padEnd(22)} ${pad(i.facts?.uses, 6)} ${pad(i.facts?.recentCount, 7)} ${pad(i.facts?.filesLast90d, 9)}`
  );
console.log('creative format          12m    90d  weeks13');
for (const i of items.filter((x) => x.kind === 'creative-work'))
  console.log(
    `${i.key.padEnd(22)} ${pad(i.facts?.files12m, 6)} ${pad(i.facts?.files90d, 6)} ${pad(i.facts?.weeks13, 8)}`
  );

console.log(`\n${items.length} items in ${total} ms; guard decisions took ${guardMs} ms`);
console.log('hidden by category:', Object.fromEntries([...byCategory].sort((a, b) => b[1] - a[1])));
console.log('credential-like files:', credentialFiles);
console.log('\nscanner log (counts and reasons only):');
for (const l of logs) console.log(`  ${l}`);
