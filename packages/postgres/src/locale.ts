import { existsSync } from 'node:fs';

/**
 * The locale Postgres reads letters, case and word breaks with: C.UTF-8, PGlite's own, so text
 * search splits words the same way on both engines. macOS ships C.UTF-8 only from a newer release
 * than 14 (Sonoma); there `en_US.UTF-8` reads the same UTF-8 character table, so it stands in.
 * Elsewhere C.UTF-8, as before.
 */
export function textLocale(
  platform: NodeJS.Platform = process.platform,
  has: (path: string) => boolean = existsSync
): string {
  if (platform !== 'darwin') return 'C.UTF-8';
  return has('/usr/share/locale/C.UTF-8') ? 'C.UTF-8' : 'en_US.UTF-8';
}
