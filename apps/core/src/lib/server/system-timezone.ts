import { realpathSync } from 'node:fs';
import { zonedClockParts } from '@uuli/contract';

export function zoneFromPath(path: string) {
  const zone = path.split('/zoneinfo/')[1];
  if (!zone || !/^[A-Za-z0-9_+-]+(?:\/[A-Za-z0-9_+-]+)*$/.test(zone)) return;
  try {
    zonedClockParts(0, zone);
    return zone;
  } catch {
    return;
  }
}

/** Read the current system link even when Node still has the launch zone. */
export function systemTimezone() {
  if (process.platform === 'darwin' || process.platform === 'linux') {
    try {
      const zone = zoneFromPath(realpathSync.native('/etc/localtime'));
      if (zone) return zone;
    } catch {
      // Some machines have a copied zone file or no readable link.
    }
  }
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}
