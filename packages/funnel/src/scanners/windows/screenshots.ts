// Screenshots on Windows: how many images sit in Windows' Screenshots folder (a known folder,
// often moved into OneDrive; Screenshots inside Pictures when none is set), where Windows key +
// Print Screen and the Snipping Tool save them, in total, in
// the last 30 days and per month over two years, by each file's modified date. Counts only: no
// image is opened and no file name leaves this file. Windows does not record what was captured
// (a part, a window or the whole screen), so there is no kinds item.
import { join } from 'node:path';
import { monthOf, type RawItem } from '@uuli/contract';
import { userFolder } from '@uuli/platform';
import { mapLimit } from '../../util/exec.ts';
import { DAY_MS, fmt, list, statOrNull } from '../../util/fs.ts';
import { ScanSkipped, type ScanContext, type Scanner } from '../../types.ts';
import { monthRanges, screenshotsScanner } from '../screenshots.ts';

/** What the Snipping Tool and Print Screen save as. */
const IMAGE = /\.(png|jpe?g|gif|bmp)$/i;

/** When each screenshot was last changed, or why the folder could not be read. */
async function screenshotDates(folder: string): Promise<Date[]> {
  const r = await list(folder);
  if (!r.ok)
    throw new ScanSkipped(
      r.reason === 'missing'
        ? 'There is no Screenshots folder'
        : 'The Screenshots folder could not be read'
    );
  const files = r.entries.filter((e) => e.isFile() && IMAGE.test(e.name));
  const stats = await mapLimit(files, 32, (e) => statOrNull(join(folder, e.name)));
  return stats.flatMap((s) => (s ? [s.mtime] : []));
}

// The items repeat the Mac reader's shapes (`../screenshots.ts`) rather than share a builder
// with it, so the Mac reader stays exactly as it was.
// Linux uses the same counts in the Screenshots folder inside XDG Pictures.
function folderScreenshotsScanner(machine: 'PC' | 'computer'): Scanner {
  return {
    kind: 'screenshots',
    label: 'Screenshots',
    reads: 'How many screenshots you take, per month. Never the images.',
    async run(ctx: ScanContext): Promise<RawItem[]> {
      const folder = await userFolder('screenshots', { home: ctx.home });
      const dates = await screenshotDates(folder);
      // From the start of the day 30 days ago, as the Mac's `$time.today(-30)`.
      const since = new Date(ctx.now);
      since.setHours(0, 0, 0, 0);
      const recentFrom = since.getTime() - 30 * DAY_MS;
      const total = dates.length;
      const recent = dates.filter((d) => d.getTime() >= recentFrom).length;
      const items: RawItem[] = [
        {
          source: 'screenshots',
          kind: 'screenshots',
          key: 'screenshots',
          label: 'Screenshots',
          text: `${fmt(total)} screenshots on this ${machine}, ${fmt(recent)} in the last 30 days.`,
          weight: total,
          facts: { total, last30d: recent }
        }
      ];
      // The user's own months, as the Mac reader counts them.
      const perMonth = new Map<string, number>();
      for (const d of dates) {
        const month = monthOf(d);
        perMonth.set(month, (perMonth.get(month) ?? 0) + 1);
      }
      for (const [month] of monthRanges(ctx.now)) {
        const n = perMonth.get(month) ?? 0;
        if (n <= 0) continue;
        items.push({
          source: 'screenshots',
          kind: 'screenshot-month',
          key: month,
          label: month,
          text: `${fmt(n)} screenshots taken in ${month}.`,
          weight: n,
          facts: { count: n }
        });
      }
      return items;
    },
    summarize: screenshotsScanner.summarize
  };
}
export const windowsScreenshotsScanner = folderScreenshotsScanner('PC');
export const linuxScreenshotsScanner = folderScreenshotsScanner('computer');
