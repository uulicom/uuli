import { realpathSync, existsSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { applyDevReset } from '../../core/src/lib/server/dev-reset.ts';

// The shell starts with monitoring off. Enable it only after verifying the profile and its data folder.
export function configureDev(env, support, temp) {
  const profile = env.VITE_UULI_DESKTOP_DEV;
  const port = profile === 'fresh' ? 4611 : 4610;
  const home = realpathSync(env.UULI_HOME);
  if (
    !['daily', 'fresh'].includes(profile) ||
    env.UULI_APP !== '1' ||
    env.UULI_PORT !== String(port) ||
    env.UULI_NO_WATCH !== '1' ||
    (profile === 'daily'
      ? home !== join(realpathSync(support), 'Uuli Dev')
      : dirname(home) !== realpathSync(temp) || !/^uuli-dev-[a-zA-Z0-9_-]+$/.test(basename(home)))
  ) {
    throw new Error('Open Uuli Dev from Applications to start the local workspace.');
  }
  for (const name of ['Uuli', 'Uuli (dev)']) {
    const dir = join(support, name);
    if (existsSync(dir) && realpathSync(dir) === home)
      throw new Error('Dev needs a separate profile.');
  }
  applyDevReset(home, env.UULI_PREVIOUS_EXIT);
  env.UULI_NO_WATCH = '0';
  return { profile, port };
}
