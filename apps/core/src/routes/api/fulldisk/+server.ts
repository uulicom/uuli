import { json } from '@sveltejs/kit';
import { openItem, unavailable } from '@uuli/platform';
import { keepDiskInStep } from '#lib/server/full-disk.ts';

/**
 * Full Disk Access: whether this process may read Screen Time's database, kept in step with the
 * saved choice (`keepDiskInStep`), and a way to open the right System Settings pane.
 */
export async function GET() {
  const off = unavailable('full-disk-access');
  if (off) return json({ granted: false, app: process.env.UULI_APP === '1', ...off });
  return json({ granted: await keepDiskInStep(), app: process.env.UULI_APP === '1' });
}

/** Opens System Settings at Privacy & Security, Full Disk Access. The user flips the switch. */
export function POST() {
  const off = unavailable('full-disk-access');
  if (off) return json({ ok: false, ...off });
  void openItem('x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles');
  return json({ ok: true });
}
