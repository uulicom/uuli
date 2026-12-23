// Fixed, read-only probes. Never run ufw, change a setting, request authorization,
// inspect network rules or keep command output. An unreadable setting stays unknown.
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { run } from '../exec.ts';
import { isSandboxed } from '../sandbox.ts';

export interface LinuxDefender {
  selinux?: 'Enforcing' | 'Permissive' | 'Disabled';
  appArmor?: boolean;
  firewalld?: 'active' | 'inactive' | 'failed';
  ufwStartup?: boolean;
  gnome: boolean;
  lock?: 'disabled' | 'no-idle' | { idle: number; delay: number };
}

type Readings = Partial<
  Record<
    'enforce' | 'apparmor' | 'firewalld' | 'ufw' | 'lock' | 'blocked' | 'delay' | 'idle',
    string
  >
>;

function seconds(value?: string) {
  const match = /^uint32 (\d{1,10})$/.exec(value ?? '');
  if (match && Number(match[1]) <= 4294967295) return Number(match[1]);
}

export function protectionState(desktop: string, data: Readings): LinuxDefender {
  const gnome = desktop.toUpperCase().split(':').includes('GNOME');
  const report: LinuxDefender = { gnome };
  if (data.enforce === 'Enforcing' || data.enforce === 'Permissive' || data.enforce === 'Disabled')
    report.selinux = data.enforce;
  if (data.apparmor === 'Y' || data.apparmor === 'N') report.appArmor = data.apparmor === 'Y';

  const unit = data.firewalld?.split('\n');
  if (unit?.length === 2 && unit.includes('LoadState=loaded')) {
    if (unit.includes('ActiveState=active')) report.firewalld = 'active';
    if (unit.includes('ActiveState=inactive')) report.firewalld = 'inactive';
    if (unit.includes('ActiveState=failed')) report.firewalld = 'failed';
  }
  // ufw.service can be active even when UFW is configured not to start.
  const flags = data.ufw?.split('\n').filter((line) => /^\s*ENABLED\s*=/.test(line));
  if (flags?.length === 1 && (flags[0] === 'ENABLED=no' || flags[0] === 'ENABLED=yes'))
    report.ufwStartup = flags[0] === 'ENABLED=yes';
  if (gnome) {
    const idle = seconds(data.idle);
    const delay = seconds(data.delay);
    if (data.blocked === 'true' || data.lock === 'false') report.lock = 'disabled';
    else if (idle === 0) report.lock = 'no-idle';
    else if (
      data.blocked === 'false' &&
      data.lock === 'true' &&
      idle !== undefined &&
      delay !== undefined
    )
      report.lock = { idle, delay };
  }
  return report;
}

async function flag(path: '/sys/module/apparmor/parameters/enabled' | '/etc/ufw/ufw.conf') {
  try {
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.uid !== 0 || stat.size > 8192 || stat.mode & 0o022) return;
      const buffer = Buffer.alloc(8193);
      const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
      if (bytesRead <= 8192 && (path.startsWith('/sys/') || bytesRead === stat.size))
        return buffer.toString('utf8', 0, bytesRead).trimEnd();
    } finally {
      await file.close();
    }
  } catch {
    return;
  }
}

/** The user's current session, only when they open Defender. */
export async function linuxDefender(): Promise<LinuxDefender | null> {
  if (
    process.platform !== 'linux' ||
    isSandboxed() ||
    process.env.UULI_SCAN_HOME ||
    (process.env.UULI_HOME && process.env.UULI_APP !== '1')
  )
    return null;
  const desktop = process.env.XDG_CURRENT_DESKTOP ?? '';
  const opts = {
    timeoutMs: 1800,
    maxBuffer: 4096,
    env: { ...process.env, LC_ALL: 'C', SYSTEMD_COLORS: '0' }
  };
  const text = (result: { ok: boolean; stdout: string }) =>
    result.ok ? result.stdout.trim() : undefined;
  const setting = async (schema: string, key: string) =>
    desktop.toUpperCase().split(':').includes('GNOME')
      ? text(await run('/usr/bin/gsettings', ['get', 'org.gnome.desktop.' + schema, key], opts))
      : undefined;
  const [enforce, apparmor, firewalld, ufw, lock, blocked, delay, idle] = await Promise.all([
    run('/usr/sbin/getenforce', [], opts).then(text),
    flag('/sys/module/apparmor/parameters/enabled'),
    run(
      '/usr/bin/systemctl',
      ['--system', 'show', '--no-pager', '--property=LoadState,ActiveState', 'firewalld.service'],
      opts
    ).then(text),
    flag('/etc/ufw/ufw.conf'),
    setting('screensaver', 'lock-enabled'),
    setting('lockdown', 'disable-lock-screen'),
    setting('screensaver', 'lock-delay'),
    setting('session', 'idle-delay')
  ]);
  return protectionState(desktop, {
    enforce,
    apparmor,
    firewalld,
    ufw,
    lock,
    blocked,
    delay,
    idle
  });
}
