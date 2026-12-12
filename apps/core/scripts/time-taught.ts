// Times the read behind a chat's Delete (`/api/chats/[id]/taught`) with 20 learned lines and 20
// corrections held: 100 reads of a chat that taught nothing and 100 of chats that taught lines.
// The bar is a 95th percentile under 20 ms for each. It measures only while the Mac is not busy,
// since a busy Mac times the Mac, not the read. A throwaway memory, a stand-in embedder and the
// tests' stand-in AI: no real login, no model weights, nothing leaves.
// Run from the repo root: node apps/core/scripts/time-taught.ts
// Exit 0: both under the bar. 1: either at or over it. 2: the Mac was busy, nothing was measured.
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { cpus, loadavg, tmpdir } from 'node:os';
import { join } from 'node:path';
import { childHome } from './child-home.ts';

const BAR_MS = 20;
const READS = 100;

const load = loadavg()[0];
const cores = cpus().length;
console.log(`load average (1 minute) ${load.toFixed(2)}, cores ${cores}`);
if (load >= cores) {
  console.log('The Mac is busy: nothing measured. Run it again when the load is under the cores.');
  process.exit(2);
}

// A throwaway memory and a login home with no AI settings in it, set before any module that reads
// them loads. `childHome` sets no login home, so the AI apps' own settings folders are set here.
const dir = mkdtempSync(join(tmpdir(), 'uuli-time-taught-'));
childHome(dir);
process.env.HOME = join(dir, 'login');
process.env.CODEX_HOME = join(dir, 'login', 'codex');
mkdirSync(process.env.HOME, { recursive: true });

const route = await import('../src/routes/api/chats/[id]/taught/+server.ts');
const { seedTaught, useStandIns } = await import('../test/taught-seed.ts');
const nextLines = useStandIns();

const taught = async (chat: string) => {
  const res = await route.GET({ params: { id: chat } } as Parameters<typeof route.GET>[0]);
  return ((await res.json()) as { taught: unknown }).taught;
};

/** Reads `chats` in turn, after one warm read, asserting each answer, and gives the sorted times. */
async function timed(chats: string[], answer: boolean): Promise<number[]> {
  if ((await taught(chats[0])) !== answer) throw new Error(`${chats[0]} did not answer ${answer}`);
  const took: number[] = [];
  for (let i = 0; i < READS; i++) {
    const chat = chats[i % chats.length];
    const start = performance.now();
    const said = await taught(chat);
    took.push(performance.now() - start);
    if (said !== answer) throw new Error(`${chat} answered ${String(said)}, not ${answer}`);
  }
  return took.sort((a, b) => a - b);
}

let code = 0;
try {
  const { quiet, taughtLines } = await seedTaught(nextLines);
  for (const [name, took] of [
    ['taught nothing', await timed([quiet], false)],
    ['taught lines', await timed(taughtLines, true)]
  ] as const) {
    const p95 = took[Math.ceil(0.95 * took.length) - 1];
    const ms = (n: number) => n.toFixed(2);
    console.log(
      `${name}: n ${took.length}, median ${ms(took[Math.floor(took.length / 2)])} ms, p95 ${ms(p95)} ms, slowest ${ms(took[took.length - 1])} ms`
    );
    if (p95 >= BAR_MS) code = 1;
  }
  console.log(
    code ? `Over the bar: a p95 is ${BAR_MS} ms or more.` : `Under the bar of ${BAR_MS} ms.`
  );
} finally {
  rmSync(dir, { recursive: true, force: true });
}
process.exit(code);
