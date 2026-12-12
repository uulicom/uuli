/**
 * Whether Full Disk Access is granted, null until read. Pages `check` again when the window
 * returns; a core that is restarting leaves what was read last.
 */
export class FullDisk {
  granted = $state<boolean | null>(null);

  check = async (): Promise<void> => {
    try {
      const r = await fetch('/api/fulldisk');
      if (r.ok) this.granted = ((await r.json()) as { granted: boolean }).granted;
    } catch {
      // Restarting: keep what was read last.
    }
  };
}

/** Opens the system's settings at Full Disk Access, on the user's click. */
export function openFullDisk(): void {
  fetch('/api/fulldisk', { method: 'POST' }).catch(() => {});
}
