// The user's full name as their account on this computer knows it, so Uuli
// can tell their own name apart from other words. On the Mac `id -F`; on
// Windows the account's display name (`./account-windows.ts`). In a sandbox it is
// never read: a test or a hand check would otherwise see the developer's own name.
import { os } from '../os.ts';
import { isSandboxed } from '../sandbox.ts';
import * as windows from './account-windows.ts';
import { runAction } from './run.ts';
import { unavailable, type Unavailable } from './unavailable.ts';

/** The account's full name, or '' when it has none. */
export async function accountFullName(): Promise<string | Unavailable> {
  const off = unavailable('account-name');
  if (off) return off;
  if (isSandboxed()) return { unavailable: true, reason: 'Not read in a sandbox' };
  if (os === 'win32') return windows.accountFullName();
  if (os === 'linux') {
    // Ask only the local passwd database for this account, never a directory service.
    const uid = process.getuid?.();
    if (uid === undefined) return '';
    const r = await runAction('/usr/bin/getent', ['-s', 'files', 'passwd', String(uid)], {
      timeoutMs: 3000
    });
    const fields = r.stdout.split(':');
    return r.ok && fields[2] === String(uid) ? (fields[4]?.split(',')[0].trim() ?? '') : '';
  }
  const r = await runAction('/usr/bin/id', ['-F'], { timeoutMs: 3_000 });
  return r.ok ? r.stdout.trim() : '';
}
