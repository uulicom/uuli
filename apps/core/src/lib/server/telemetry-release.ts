import { createHmac } from 'node:crypto';
// Only a verified desktop shell can provide this suffix. Never put it in the child environment.
type Credentials = { token: string; build: string; version: string };
let release: Credentials | undefined;
export function readRelease(line: string) {
  const match = /^([a-f0-9]{64}) ([a-f0-9]{64}) ([a-f0-9]{12}) (\d{1,5}\.\d{1,5}\.\d{1,5})$/.exec(
    line
  );
  if (!match) return null;
  release = { token: match[2], build: match[3], version: match[4] };
  return match[1];
}
export function telemetryTarget(override = process.env.UULI_TELEMETRY_URL, credentials = release) {
  if (override) {
    // A release can never be redirected. The fixture identity has no production authority.
    if (credentials || (process.env.UULI_APP === '1' && !process.env.VITE_UULI_DESKTOP_DEV))
      return null;
    if (!/^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):[1-9]\d{0,4}$/.test(override)) return null;
    const platform =
      process.platform === 'darwin' ? 'macos' : process.platform === 'win32' ? 'windows' : 'linux';
    const version = '0.0.16',
      build = 'aabbccddeeff';
    const token = createHmac('sha256', 'synthetic-local-test-master-key-0001')
      .update(version + ':' + build + ':' + platform)
      .digest('hex');
    return {
      endpoint: override,
      token,
      build,
      version,
      channel: 'dev' as const
    };
  }
  return credentials && !process.env.VITE_UULI_DESKTOP_DEV && process.env.UULI_APP === '1'
    ? { endpoint: 'https://telemetry.uuli.com', ...credentials, channel: 'stable' as const }
    : null;
}
export type Target = NonNullable<ReturnType<typeof telemetryTarget>>;
