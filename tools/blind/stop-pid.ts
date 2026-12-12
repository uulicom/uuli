// Ends one app copy for certain. A copy can outlive a plain stop request while it closes its
// database, so it gets a few seconds to finish, then is ended outright.

const GRACE_MS = 5000;

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** Stops the process `pid`. False when it was not running. */
export function stopPid(pid: number): boolean {
  if (!alive(pid)) return false;
  try {
    process.kill(pid, 'SIGTERM');
  } catch {
    return false;
  }
  const pause = new Int32Array(new SharedArrayBuffer(4));
  for (let waited = 0; waited < GRACE_MS && alive(pid); waited += 100)
    Atomics.wait(pause, 0, 0, 100);
  if (alive(pid)) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // It ended on its own just now.
    }
  }
  return true;
}

/**
 * Stops a whole process group (a process started with `detached: true` and everything it
 * started): a stop request now, then ended outright after the grace time, without waiting.
 */
export function stopGroup(pid: number): void {
  try {
    process.kill(-pid, 'SIGTERM');
  } catch {
    return;
  }
  setTimeout(() => {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      // Already gone.
    }
  }, GRACE_MS).unref();
}
