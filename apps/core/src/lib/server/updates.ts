// Preferences live on disk. Permission to restart belongs to one verified version in this launch.
import { addDays, atHour, dayOf, HOUR_MS } from '@uuli/contract';
export type Channel = 'stable' | 'alpha';
export type Preferences = { channel?: Channel; auto: boolean; hour: number };
type Transfer = { percent: number | null; detail: string; note: string };
type UpdateStatus = { progress?: Transfer; failure?: string };
export type UpdateView = Preferences &
  UpdateStatus & {
    channel: Channel;
    current: string;
    phase:
      | 'idle'
      | 'checking'
      | 'available'
      | 'downloading'
      | 'ready'
      | 'current'
      | 'failed'
      | 'installing';
    checkedAt: number | null;
    version: string | null;
    scheduled: number | null;
    now: boolean;
  };
export type Report =
  'idle' | 'available' | 'downloading' | 'ready' | 'current' | 'failed' | 'confirm';

function nextWindow(now: number, start: number) {
  const day = dayOf(now);
  const next = atHour(day, start).getTime();
  return next > now ? next : atHour(addDays(day, 1), start).getTime();
}

export class DesktopUpdates {
  view: UpdateView;
  private manual = false;
  private nextCheck = 0;

  private readonly interactive: boolean;

  constructor(current: string, prefs?: Preferences | null, interactive = false) {
    this.interactive = interactive;
    this.view = {
      current,
      channel: prefs?.channel === 'alpha' ? 'alpha' : 'stable',
      auto: prefs?.auto ?? true,
      hour: prefs?.hour ?? 2,
      phase: 'idle',
      checkedAt: null,
      version: null,
      scheduled: null,
      now: false
    };
  }

  setPreferences(prefs: Required<Preferences>) {
    const changed = this.view.channel !== prefs.channel;
    Object.assign(this.view, prefs);
    if (!changed) return;
    this.nextCheck = 0;
    this.manual = false;
    const v = this.view;
    v.phase = v.auto ? 'checking' : 'idle';
    v.checkedAt = v.version = v.scheduled = null;
    v.now = false;
    delete v.failure;
    delete v.progress;
  }

  choose(action: unknown, version: unknown, time = Date.now()): boolean {
    const v = this.view;
    if (!v.current || v.phase === 'installing') return false;
    if (action === 'download') {
      if (v.phase !== 'available' || !v.version || version !== v.version) return false;
      v.phase = 'downloading';
      return true;
    }
    if (action === 'check') {
      if (
        v.phase !== 'available' &&
        v.phase !== 'ready' &&
        v.phase !== 'checking' &&
        v.phase !== 'downloading'
      ) {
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
    status: UpdateStatus = {}
  ): { check?: true; download?: string; install?: string } {
    const v = this.view;
    if (!v.current) return {};
    // A download choice only applies to the exact offer the person saw.
    if (phase === 'available' && version && version === v.version && v.phase === 'downloading')
      return { download: version };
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
        (phase === 'current' || phase === 'failed' || phase === 'available' || phase === 'ready')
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
      if ((phase === 'available' || phase === 'ready') && !this.nextCheck)
        this.nextCheck = time + HOUR_MS;
      // A package left in Settings should not mask a newer release.
      if (phase !== 'ready' || (!v.now && v.scheduled === null)) {
        if (this.manual || (v.auto && time >= this.nextCheck)) {
          this.manual = false;
          this.nextCheck = time + HOUR_MS;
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
