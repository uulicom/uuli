// Preferences live on disk. Permission to restart belongs to one verified version in this launch.
import { addDays, atHour, dayOf, HOUR_MS } from '@uuli/contract';
export type Preferences = { auto: boolean; hour: number };
type Transfer = { percent: number | null; detail: string; note: string };
type UpdateStatus = { progress?: Transfer; failure?: string };
export type UpdateView = Preferences &
  UpdateStatus & {
    current: string;
    phase: 'idle' | 'checking' | 'downloading' | 'ready' | 'current' | 'failed' | 'installing';
    checkedAt: number | null;
    version: string | null;
    scheduled: number | null;
    now: boolean;
  };
export type Report = 'idle' | 'downloading' | 'ready' | 'current' | 'failed' | 'confirm';

function nextWindow(now: number, start: number) {
  const day = dayOf(now);
  const next = atHour(day, start).getTime();
  return next > now ? next : atHour(addDays(day, 1), start).getTime();
}

export class DesktopUpdates {
  view: UpdateView;
  private manual = false;
  private launchVersion: string | null = null;
  private nextCheck = 0;

  private readonly interactive: boolean;

  constructor(current: string, prefs?: Preferences | null, interactive = false) {
    this.interactive = interactive;
    this.view = {
      current,
      auto: prefs?.auto ?? true,
      hour: prefs?.hour ?? 2,
      phase: 'idle',
      checkedAt: null,
      version: null,
      scheduled: null,
      now: false
    };
  }

  choose(action: unknown, version: unknown, time = Date.now()): boolean {
    const v = this.view;
    if (!v.current || v.phase === 'installing') return false;
    this.launchVersion = null;
    if (action === 'check') {
      if (v.phase !== 'ready' && v.phase !== 'checking' && v.phase !== 'downloading') {
        this.manual = true;
        v.phase = 'checking';
        delete v.failure;
      }
      return true;
    }
    if (v.phase !== 'ready' || !v.version || version !== v.version) return false;
    if (action !== 'now' && action !== 'tonight' && action !== 'later') return false;
    if (action === 'tonight' && this.interactive) return false;
    v.now = action === 'now';
    v.scheduled = action === 'tonight' ? nextWindow(time, v.hour) : null;
    return true;
  }

  report(
    phase: Report,
    version: string | null,
    busy: boolean,
    time = Date.now(),
    launch = false,
    status: UpdateStatus = {}
  ): { check?: true; install?: string } {
    const v = this.view;
    if (!v.current) return {};
    // A splash click authorizes one immediate ready/confirm pair. Unlike the
    // Settings choice, it must never queue a restart after the window opens.
    const approved = this.launchVersion;
    this.launchVersion = null;
    if (phase === 'confirm') {
      if (v.phase !== 'ready' || version !== v.version) return {};
    } else {
      if (v.version !== version || phase !== 'ready') {
        v.now = false;
        v.scheduled = null;
      }
      if (
        !this.manual &&
        phase !== v.phase &&
        (phase === 'current' || phase === 'failed' || phase === 'ready')
      )
        v.checkedAt = time;
      v.phase = phase;
      v.version = version;
      delete v.progress;
      delete v.failure;
      if (phase === 'downloading') {
        if (status.progress) v.progress = status.progress;
        return {};
      }
      if (phase === 'failed' && status.failure) v.failure = status.failure;
      // The shell can already have a verified archive when Node restarts.
      if (phase === 'ready' && !this.nextCheck) this.nextCheck = time + 4 * HOUR_MS;
      // A package left in Settings should not mask a newer release.
      if (phase !== 'ready' || (!launch && !v.now && v.scheduled === null)) {
        if (this.manual || (v.auto && time >= this.nextCheck)) {
          this.manual = false;
          this.nextCheck = time + 4 * HOUR_MS;
          v.phase = 'checking';
          delete v.failure;
          v.version = null;
          return { check: true };
        }
        return {};
      }
    }
    // Never restart on waking after the two-hour window.
    if (v.scheduled !== null && time >= v.scheduled + 2 * HOUR_MS) v.scheduled = null;
    if (launch) {
      if (busy || !v.version || (phase === 'confirm' && approved !== version)) return {};
      if (phase === 'ready') this.launchVersion = v.version;
    }
    if (!busy && v.version && (launch || v.now || (v.scheduled !== null && time >= v.scheduled))) {
      if (phase === 'confirm') {
        v.phase = 'installing';
        v.now = false;
        v.scheduled = null;
      }
      return { install: v.version };
    }
    return {};
  }
}

// During the final handshake, drain existing writes and prevent a new one racing shutdown.
export const updateGate = { writes: 0, restartingUntil: 0 };
