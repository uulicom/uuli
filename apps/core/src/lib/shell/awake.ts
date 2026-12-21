import { addDays, clock, dateWords, dayOf } from '@uuli/contract';

export type Mode = 'timed' | 'until' | 'indefinite' | 'while-working';
export type Unit = 'm' | 'h';
export interface SleepOptions {
  allowDisplaySleep: boolean;
  minBatteryPercent: number | null;
}
export interface KeepAwakeDefaults extends SleepOptions {
  extendAmount: number;
  extendUnit: Unit;
  autoWhileWorking: boolean;
}
export const initialDefaults: KeepAwakeDefaults = {
  allowDisplaySleep: false,
  minBatteryPercent: 10,
  extendAmount: 30,
  extendUnit: 'm',
  autoWhileWorking: false
};
export interface AwakeStatus extends SleepOptions {
  supported: boolean;
  active: boolean;
  mode: Mode | null;
  startedAtMs: number | null;
  endsAtMs: number | null;
  batteryPercent: number | null;
  onBattery: boolean;
  endedReason: 'battery' | 'expired' | 'manual' | null;
}

export function countdown(ms: number, compact = false) {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  const parts = [];
  if (hours) parts.push(hours + 'h');
  if (minutes || hours) parts.push(minutes + 'm');
  if (!hours || !compact) parts.push((seconds % 60) + 's');
  return parts.join(' ');
}

export function nextTime(time: string, now: number) {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return null;
  const today = dayOf(now);
  const at = (day: string) => new Date(day + 'T' + time + ':00').getTime();
  const target = at(today);
  return target > now ? target : at(addDays(today, 1));
}

export function clockLabel(epoch: number, now: number) {
  const date = new Date(epoch);
  const day = dayOf(epoch);
  const today = dayOf(now);
  if (day === today) return clock(date);
  if (day === addDays(today, 1)) return 'Tomorrow · ' + clock(date);
  return dateWords(date, new Date(now));
}

// A manual stop holds for the rest of this stretch of work. New turns during
// the grace period cancel the pending stop, even if another chat started them.
export function workPolicy() {
  let attempted = false;
  let idleUntil: number | null = null;
  return (now: number, working: boolean, auto: boolean, mode: Mode | null) => {
    if (!working || !auto) attempted = false;
    if (working || mode !== 'while-working') idleUntil = null;
    if (working && auto && !attempted) {
      attempted = true;
      if (!mode) return 'start';
    }
    if (!working && mode === 'while-working') {
      idleUntil ??= now + 30_000;
      if (now >= idleUntil) {
        idleUntil = null;
        return 'stop';
      }
      return idleUntil;
    }
    return null;
  };
}
