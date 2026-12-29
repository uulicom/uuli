import { HOUR_MS, zonedClockParts } from '@uuli/contract';

// Pacific midnight always falls on an hour boundary. Avoid formatting on every keystroke.
let cached: { hour: number; day: string } | undefined;

export function activityDay(at: number | Date = Date.now()) {
  const hour = Math.floor(+at / HOUR_MS);
  if (cached?.hour !== hour) {
    cached = { hour, day: zonedClockParts(at, 'America/Los_Angeles').day };
  }
  return cached.day;
}
