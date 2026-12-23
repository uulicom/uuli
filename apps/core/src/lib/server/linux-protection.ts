import type { LinuxDefender } from '@uuli/platform';
import type { Finding } from './defender.ts';

/** These are individual settings. None of them is a verdict on all traffic or all apps. */
export function linuxFindings(state: LinuxDefender): Finding[] {
  const rows: Finding[] = [];
  const { lock, selinux, appArmor, firewalld, ufwStartup } = state;
  if (typeof lock === 'object') {
    rows.push({
      id: 'screen-lock',
      area: 'protection',
      level: 'good',
      title: 'GNOME automatic locking is on',
      detail:
        `The idle timer is ${lock.idle.toLocaleString()} seconds. ` +
        (lock.delay
          ? `The lock delay is ${lock.delay.toLocaleString()} seconds.`
          : 'There is no extra lock delay.')
    });
  } else if (lock) {
    rows.push({
      id: 'screen-lock',
      area: 'protection',
      level: 'warn',
      title: lock === 'no-idle' ? 'The GNOME idle timer is off' : 'GNOME automatic locking is off',
      detail: 'GNOME may leave your session open while you are away.',
      why: 'The screen needs an idle timer and automatic locking to lock on its own.',
      fix: [
        'Open Settings and search for Screen Lock.',
        'Review automatic locking and choose a screen blank delay.'
      ]
    });
  } else {
    rows.push({
      id: 'screen-lock',
      area: 'protection',
      level: 'info',
      title: 'Automatic locking is unverified',
      detail: state.gnome
        ? 'Some GNOME lock settings were unavailable.'
        : 'This check is available in GNOME.',
      why: 'Check your desktop’s screen lock and idle settings. Uuli leaves them unchanged.'
    });
  }

  if (selinux === 'Enforcing') {
    rows.push({
      id: 'selinux',
      area: 'protection',
      level: 'good',
      title: 'SELinux is enforcing its policy',
      detail: 'The system reports enforcing mode.'
    });
  } else if (selinux === 'Permissive' || (selinux === 'Disabled' && !appArmor)) {
    rows.push({
      id: 'selinux',
      area: 'protection',
      level: 'info',
      title: selinux === 'Permissive' ? 'SELinux is in permissive mode' : 'SELinux is disabled',
      detail: 'SELinux is not enforcing a policy.',
      why: 'Other controls may apply. Check the policies for your distribution or contact your administrator.'
    });
  }
  if (appArmor === true) {
    rows.push({
      id: 'apparmor',
      area: 'protection',
      level: 'info',
      title: 'The AppArmor module is enabled',
      detail: 'Uuli couldn’t verify individual app profiles.',
      why: 'Each profile can have its own mode. An enabled module alone does not show which apps are confined.'
    });
  }
  if (!selinux && !appArmor) {
    rows.push({
      id: 'isolation',
      area: 'protection',
      level: 'info',
      title: 'App protection is unverified',
      detail: 'Uuli couldn’t confirm SELinux or AppArmor enforcement.',
      why: 'Available checks vary by distribution and by your account permissions.'
    });
  }
  const why =
    'Uuli can’t verify the live rules or which connections they allow. Your computer may use other firewall tools.';
  if (firewalld)
    rows.push({
      id: 'firewalld',
      area: 'protection',
      level: 'info',
      title: 'Firewall service',
      detail:
        firewalld === 'failed'
          ? 'The firewalld service reports a failure.'
          : `The firewalld service is ${firewalld}.`,
      why
    });
  if (ufwStartup !== undefined)
    rows.push({
      id: 'ufw-startup',
      area: 'protection',
      level: 'info',
      title: 'Firewall startup settings',
      detail: ufwStartup ? 'UFW is set to start at boot.' : 'UFW is set to stay off at boot.',
      why
    });
  if (!firewalld && ufwStartup === undefined)
    rows.push({
      id: 'firewall-unknown',
      area: 'protection',
      level: 'info',
      title: 'Firewall status is unverified',
      detail: 'No readable firewalld service state or UFW startup setting was found.',
      why
    });
  return rows;
}
