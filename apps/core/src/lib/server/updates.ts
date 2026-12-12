// Preferences live on disk. Permission to restart belongs to one verified version in this launch.
const hour = 3600000;
export type Preferences = { auto: boolean; hour: number };
export type UpdateView = Preferences & {
  current: string;
  phase: 'idle' | 'checking' | 'downloading' | 'ready' | 'current' | 'failed' | 'installing';
  checkedAt: number | null;
  version: string | null;
  hidden: boolean;
  scheduled: number | null;
  now: boolean;
};
export type Report = 'idle' | 'downloading' | 'ready' | 'current' | 'failed' | 'confirm';

function nextWindow(now: number, start: number) {
  const next = new Date(now);
  next.setHours(start, 0, 0, 0);
  if (next.getTime() <= now) {
    next.setDate(next.getDate() + 1);
    next.setHours(start, 0, 0, 0);
  }
  return next.getTime();
}

export class MacUpdates {
  view: UpdateView;
  private manual = false;
  private nextCheck = 0;
  private deferred: string | null = null;

  constructor(current: string, prefs?: Preferences | null) {
    this.view = {
      current,
      auto: prefs?.auto ?? true,
      hour: prefs?.hour ?? 2,
      phase: 'idle',
      checkedAt: null,
      version: null,
      hidden: false,
      scheduled: null,
      now: false
    };
  }

  choose(action: unknown, version: unknown, time = Date.now()): boolean {
    const v = this.view;
    if (!v.current || v.phase === 'installing') return false;
    if (action === 'check') {
      if (v.phase === 'ready') {
        v.hidden = false;
        this.deferred = null;
      } else if (v.phase !== 'checking' && v.phase !== 'downloading') {
        this.manual = true;
        v.phase = 'checking';
      }
      return true;
    }
    if (v.phase !== 'ready' || !v.version || version !== v.version) return false;
    if (action !== 'now' && action !== 'tonight' && action !== 'later') return false;
    v.hidden = action === 'later';
    this.deferred = v.hidden ? v.version : null;
    v.now = action === 'now';
    v.scheduled = action === 'tonight' ? nextWindow(time, v.hour) : null;
    return true;
  }

  report(
    phase: Report,
    version: string | null,
    busy: boolean,
    time = Date.now()
  ): { check?: true; install?: string } {
    const v = this.view;
    if (!v.current) return {};
    if (phase === 'confirm') {
      if (v.phase !== 'ready' || version !== v.version) return {};
    } else {
      if (v.version !== version || phase !== 'ready') {
        v.now = false;
        v.scheduled = null;
        v.hidden = false;
      }
      if (
        !this.manual &&
        phase !== v.phase &&
        (phase === 'current' || phase === 'failed' || phase === 'ready')
      )
        v.checkedAt = time;
      v.phase = phase;
      v.version = version;
      if (phase === 'downloading') return {};
      if (phase === 'ready') v.hidden = this.deferred === version;
      if (phase !== 'ready' || (!v.now && v.scheduled === null && v.hidden)) {
        if (this.manual || (v.auto && time >= this.nextCheck)) {
          this.manual = false;
          this.nextCheck = time + 4 * hour;
          v.phase = 'checking';
          v.version = null;
          return { check: true };
        }
        return {};
      }
    }
    // Never restart on waking after the two-hour window.
    if (v.scheduled !== null && time >= v.scheduled + 2 * hour) v.scheduled = null;
    if (!busy && v.version && (v.now || (v.scheduled !== null && time >= v.scheduled))) {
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
