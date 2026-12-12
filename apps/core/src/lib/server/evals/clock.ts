// The memory eval's one clock. The persona build and the eval child run at the persona's moment
// in one of the eval's zones, so two runs give the same table whenever they run. Only a process
// started with `onEvalClock` reads it. Zone parts come from `Intl`, not this process's zone.
import { join } from 'node:path';

/**
 * A Thursday at 22:00 UTC, after every persona line. Every persona's moment falls in the week
 * ending on this date, at 22:00 on its zone's wall clock (`evalNowFor`).
 */
export const EVAL_NOW = '2026-11-19T22:00:00Z';

/**
 * The eval's zones with their UTC offsets (none has daylight saving). The two far ends put 22:00 on
 * another UTC day, so a day read from UTC instead of the wall clock shows as a different answer.
 */
export const EVAL_ZONES = [
  ['UTC', 0],
  ['Pacific/Kiritimati', 14],
  ['Pacific/Pago_Pago', -11]
] as const;

export type EvalZone = (typeof EVAL_ZONES)[number][0];

/** What a clock on the wall in a zone shows: month 1 to 12, hour 0 to 23. */
export interface WallClock {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}

/** The module that sets a process's clock from UULI_CLOCK, loaded with `node --import`. */
export const CLOCK_PRELOAD = join(import.meta.dirname, 'clock-preload.ts');

const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;

const wallClockAt = (at: number, zone: EvalZone): WallClock => {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric'
  }).formatToParts(at);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((p) => p.type === type)?.value);
  return {
    year: part('year'),
    month: part('month'),
    day: part('day'),
    hour: part('hour'),
    minute: part('minute')
  };
};

/** A wall clock's reading counted as if it were UTC, so two readings subtract to whole minutes. */
const asUtc = (w: WallClock) => Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute);

/**
 * The moment a persona runs at in `zone`: 22:00 local on the day of `weekday` (0 Sunday) in the
 * week ending on `EVAL_NOW`'s date, or that date with no weekday. Pinned to the wall clock, since
 * one UTC instant would fall on another local hour or day in a far zone.
 */
export function evalNowFor(weekday?: number, zone: EvalZone = 'UTC'): string {
  const pin = wallClockAt(Date.parse(EVAL_NOW), 'UTC');
  const pinDay = Date.UTC(pin.year, pin.month - 1, pin.day);
  let back = 0;
  if (weekday !== undefined) {
    if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6)
      throw new Error(
        `A weekday is a whole number from 0 (Sunday) to 6 (Saturday), not ${weekday}`
      );
    // Day 0 of the epoch, 1970-01-01, was a Thursday.
    back = (((pinDay / DAY_MS + 4 - weekday) % 7) + 7) % 7;
  }
  const wall = pinDay - back * DAY_MS + (pin.hour * 60 + pin.minute) * MINUTE_MS;
  // Offset read twice, so an offset change between the guess and the answer still lands right.
  const offsetAt = (at: number) => asUtc(wallClockAt(at, zone)) - at;
  const at = wall - offsetAt(wall - offsetAt(wall));
  // In EVAL_NOW's own form, whole seconds with no milliseconds.
  return new Date(at).toISOString().replace(/\.000Z$/, 'Z');
}

/**
 * The eval's moment for `weekday` on `zone`'s wall clock. A process in another zone builds its
 * dates from these parts to name the same day.
 */
export function evalWallClock(weekday?: number, zone: EvalZone = 'UTC'): WallClock {
  return wallClockAt(Date.parse(evalNowFor(weekday, zone)), zone);
}

/**
 * The Node arguments and environment that start a process on the eval's clock in `zone`. Each
 * overrides `env`, so an outer clock or zone never reaches the run.
 */
export function onEvalClock(
  env: NodeJS.ProcessEnv,
  weekday?: number,
  zone: EvalZone = 'UTC'
): { args: string[]; env: NodeJS.ProcessEnv } {
  return {
    args: ['--import', CLOCK_PRELOAD],
    env: { ...env, UULI_CLOCK: evalNowFor(weekday, zone), TZ: zone }
  };
}

/** The eval zone a name gives, or null when it is not one of `EVAL_ZONES`. */
export function evalZone(name: string): EvalZone | null {
  return EVAL_ZONES.find(([zone]) => zone === name)?.[0] ?? null;
}
