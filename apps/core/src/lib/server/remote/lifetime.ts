import { memory } from '@uuli/memory';
import {
  installedLinux,
  installedMac,
  installedWindows,
  macDesktop,
  worktreeDesktop
} from '../homes.ts';
import { record } from '../diagnostics.ts';

export function developmentRelay(env: NodeJS.ProcessEnv) {
  const { UULI_RELAY_URL: relayUrl, UULI_AUTH_URL: authUrl } = env;
  if (!relayUrl && !authUrl) return;
  if (relayUrl === 'wss://relay-staging.uuli.com' && authUrl === 'https://auth-staging.uuli.com')
    return { profile: 'phone-link-staging', options: { relayUrl, authUrl } };
  if (
    !relayUrl ||
    !authUrl ||
    !/^(ws|http):\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(relayUrl) ||
    relayUrl.replace(/^ws:/, 'http:') !== authUrl
  )
    throw Error();
  return { profile: 'phone-link-local', options: { relayUrl, authUrl } };
}
export const phoneSettings =
  import.meta.env?.DEV && (process.env.UULI_RELAY_URL || process.env.UULI_AUTH_URL)
    ? process.env.UULI_RELAY_URL === 'wss://relay-staging.uuli.com'
      ? 'phone-link-staging'
      : 'phone-link-local'
    : 'phone-link';

// Keep installed relay trust independent of both direct connections and daily Dev.
// Only the desktop build selects the endpoints. Never take them from a window.
export function installedRelay(
  env = process.env,
  os = process.platform,
  production = import.meta.env?.PROD
) {
  if (!(
    installedMac(env, os, production) ||
    installedWindows(env, os, production) ||
    installedLinux(env, os, production)
  ))
    return;
  return {
    action: 'relay' as const,
    profile: 'phone-link-relay',
    options: { authUrl: 'https://auth.uuli.com', relayUrl: 'wss://relay.uuli.com' }
  };
}

export function dailyRelay(
  env = process.env,
  os = process.platform,
  development = import.meta.env?.DEV
) {
  return (
    development === true && (macDesktop(env, os) || worktreeDesktop(env, os, false, development))
  );
}
export const relayTarget =
  installedRelay() ??
  (dailyRelay() && phoneSettings === 'phone-link'
    ? {
        action: 'staging' as const,
        profile: 'phone-link-staging',
        options: {
          authUrl: 'https://auth-staging.uuli.com',
          relayUrl: 'wss://relay-staging.uuli.com'
        }
      }
    : undefined);

type Lifetime = {
  retry?: ReturnType<typeof setTimeout>;
  failures?: number;
  epoch: number;
  sleeping: boolean;
  shutdown?: () => void;
};
export const lifetime: Lifetime = ((
  globalThis as typeof globalThis & {
    uuliPhone?: Lifetime;
  }
).uuliPhone ??= { epoch: 0, sleeping: false });

export const relayLifetime: Lifetime = ((
  globalThis as typeof globalThis & { uuliRelayPhone?: Lifetime }
).uuliRelayPhone ??= { epoch: 0, sleeping: false });

export function disconnectPhones() {
  stopConnection(lifetime);
  stopConnection(relayLifetime);
}

export function stopConnection(lifetime: Lifetime) {
  lifetime.epoch++;
  clearTimeout(lifetime.retry);
  lifetime.retry = undefined;
  lifetime.failures = 0;
  const stop = lifetime.shutdown;
  lifetime.shutdown = undefined;
  stop?.();
}

// Stop sockets synchronously, before the Private Mode write yields.
export async function pausePhones() {
  disconnectPhones();
  const mem = await memory();
  for (const key of ['phone-link', 'phone-link-local', 'phone-link-staging', 'phone-link-relay']) {
    if (await mem.getSetting(key))
      await mem.mergeSetting(key, { mode: 'off', offlineDrops: false });
  }
  record('phone.action', { operation: 'pause', outcome: 'ok' });
}
