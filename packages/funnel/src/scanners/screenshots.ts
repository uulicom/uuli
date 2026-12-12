// Screenshots: how many Spotlight knows about, in total, in 30 days, per
// month over two years, and by how they were taken (a selection, a window or
// the whole screen). Counts only, all from Spotlight queries: no file is
// opened and no path is read. macOS does not record which app was in front.
import { monthOf, type RawItem } from '@uuli/contract';
import { mapLimit, run } from '../util/exec.ts';
import { fmt } from '../util/fs.ts';
import { ScanSkipped, type ScanContext, type Scanner } from '../types.ts';

const MDFIND = '/usr/bin/mdfind';
const BASE = 'kMDItemIsScreenCapture == 1';
const MONTHS = 24;
const CAPTURE_TYPES = ['selection', 'window', 'display'] as const;

async function count(query: string): Promise<number | null> {
  const r = await run(MDFIND, ['-count', query], { timeoutMs: 30_000 });
  const n = Number.parseInt(r.stdout.trim(), 10);
  return r.ok && Number.isFinite(n) ? n : null;
}

/**
 * The last `n` of the user's own months, newest first, as [label, start, end]: each starts and ends
 * at their local midnight, written as the UTC instant Spotlight's `$time.iso` reads.
 */
export function monthRanges(now: Date, n = MONTHS): [string, string, string][] {
  const out: [string, string, string][] = [];
  for (let i = 0; i < n; i++) {
    const start = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const end = new Date(start.getFullYear(), start.getMonth() + 1, 1);
    const iso = (d: Date) => d.toISOString().slice(0, 19) + 'Z';
    out.push([monthOf(start), iso(start), iso(end)]);
  }
  return out;
}

export const screenshotsScanner: Scanner = {
  kind: 'screenshots',
  label: 'Screenshots',
  reads:
    'How many screenshots you take, per month and of what (a part, a window or the whole screen). Never the images.',
  async run(ctx: ScanContext): Promise<RawItem[]> {
    const [total, recent] = await Promise.all([
      count(BASE),
      count(`${BASE} && kMDItemContentCreationDate >= $time.today(-30)`)
    ]);
    if (total === null) throw new ScanSkipped('Spotlight did not answer');
    const byType: Record<string, number> = {};
    await mapLimit(CAPTURE_TYPES, 3, async (t) => {
      byType[t] = (await count(`${BASE} && kMDItemScreenCaptureType == "${t}"`)) ?? 0;
    });
    const items: RawItem[] = [
      {
        source: 'screenshots',
        kind: 'screenshots',
        key: 'screenshots',
        label: 'Screenshots',
        text: `${fmt(total)} screenshots on this Mac, ${fmt(recent ?? 0)} in the last 30 days.`,
        weight: total,
        facts: { total, last30d: recent }
      }
    ];
    if (total > 0 && CAPTURE_TYPES.some((t) => byType[t] > 0)) {
      items.push({
        source: 'screenshots',
        kind: 'screenshot-types',
        key: 'screenshot-types',
        label: 'Screenshot kinds',
        text: `Screenshots of a selection: ${fmt(byType.selection)}, of a window: ${fmt(byType.window)}, of the whole screen: ${fmt(byType.display)}.`,
        weight: total,
        facts: byType
      });
    }
    if (total > 0) {
      const months = monthRanges(ctx.now);
      const counts = await mapLimit(months, 12, ([, start, end]) =>
        count(
          `${BASE} && kMDItemContentCreationDate >= $time.iso(${start}) && kMDItemContentCreationDate < $time.iso(${end})`
        )
      );
      months.forEach(([month], i) => {
        const n = counts[i] ?? 0;
        if (n <= 0) return;
        items.push({
          source: 'screenshots',
          kind: 'screenshot-month',
          key: month,
          label: month,
          text: `${fmt(n)} screenshots taken in ${month}.`,
          weight: n,
          facts: { count: n }
        });
      });
    }
    return items;
  },
  summarize(items) {
    return `Counted ${fmt(items[0]?.weight ?? 0)} screenshots`;
  }
};
