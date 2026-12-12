import { realpathSync, existsSync } from 'node:fs';
import { join } from 'node:path';

// The shell starts with monitoring off. Only the verified daily profile may resume it.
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
      : !home.startsWith(join(realpathSync(temp), 'uuli-dev-')))
  ) {
    throw new Error('Open Uuli Dev from Applications to start the local workspace.');
  }
  for (const name of ['Uuli', 'Uuli (dev)']) {
    const dir = join(support, name);
    if (existsSync(dir) && realpathSync(dir) === home)
      throw new Error('Dev needs a separate profile.');
  }
  if (profile === 'daily') env.UULI_NO_WATCH = '0';
  return { profile, port };
}
