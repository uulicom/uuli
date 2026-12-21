import { get } from '#lib/api.ts';
import { msUntilNextGreetingCheck } from './home-time.ts';

export const homeClock = $state({ now: Date.now(), timeZone: undefined as string | undefined });

export function watchHomeClock() {
  let timer: ReturnType<typeof setTimeout>;
  let stopped = false;
  let pending = false;
  let checked = -Infinity;

  function schedule(timeZone?: string) {
    const now = Date.now();
    const delay = msUntilNextGreetingCheck(now, timeZone);
    homeClock.now = now;
    homeClock.timeZone = timeZone;
    clearTimeout(timer);
    timer = setTimeout(sync, delay);
  }

  function sync() {
    schedule(homeClock.timeZone);
    if (pending || Math.abs(homeClock.now - checked) < 10_000) return;
    checked = homeClock.now;
    pending = true;
    void get<{ timeZone: string }>('/api/time')
      .then(({ timeZone }) => {
        if (!stopped && timeZone) schedule(timeZone);
      })
      .catch(() => {
        // Keep the last usable zone and timer when the local server is restarting.
      })
      .finally(() => {
        pending = false;
      });
  }
  const visible = () => {
    if (document.visibilityState === 'visible') sync();
  };
  window.addEventListener('focus', sync);
  window.addEventListener('pageshow', sync);
  document.addEventListener('visibilitychange', visible);
  sync();
  return () => {
    stopped = true;
    clearTimeout(timer);
    window.removeEventListener('focus', sync);
    window.removeEventListener('pageshow', sync);
    document.removeEventListener('visibilitychange', visible);
  };
}
