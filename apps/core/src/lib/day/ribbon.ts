// Which hours the day ribbon labels. Plain TypeScript, so a node test measures it.

/**
 * The least pixels between two hour labels' anchors: twice a label's width ("12 AM", about 36 px)
 * plus a gap, since the first label starts at its hour and the last ends at its.
 */
export const LABEL_PX = 80;

/** Hour steps a ribbon may label by, smallest first, each a clean division of the day. */
const STEPS = [1, 2, 3, 4, 6, 12];

/**
 * The hours to label on a ribbon `width` px wide from hour `from` to `to`, by the smallest step
 * that keeps labels `LABEL_PX` apart. Only the first when no step fits.
 */
export function ribbonHours(width: number, from: number, to: number): number[] {
  const hourPx = width / (to - from);
  const step = STEPS.find((s) => s * hourPx >= LABEL_PX);
  if (step === undefined) return [from];
  return Array.from({ length: Math.floor((to - from) / step) + 1 }, (_, i) => from + i * step);
}
