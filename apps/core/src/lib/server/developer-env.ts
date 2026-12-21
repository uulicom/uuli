// The Mac launcher transports the login probe as inert data. Only unpack it
// for native developer child processes, never for the app or managed sessions.
export const developerKeys = [
  'SSH_AUTH_SOCK',
  'SSL_CERT_FILE',
  'NODE_EXTRA_CA_CERTS',
  'CARGO_HOME',
  'RUSTUP_HOME',
  'CARGO_TARGET_DIR',
  'DEVELOPER_DIR',
  'SDKROOT',
  'GOPATH',
  'NVM_DIR',
  'APPLE_SIGNING_IDENTITY',
  'APPLE_TEAM_ID',
  'UULI_DEV_SIGNING_IDENTITY',
  'XDG_CONFIG_HOME',
  'XDG_DATA_HOME',
  'XDG_STATE_HOME',
  'XDG_CACHE_HOME',
  'HTTPS_PROXY',
  'HTTP_PROXY',
  'NO_PROXY',
  'ALL_PROXY',
  'https_proxy',
  'http_proxy',
  'no_proxy',
  'all_proxy'
] as const;

export function developerEnvironment(source: NodeJS.ProcessEnv, encoded?: string) {
  let login: Record<string, unknown> = {};
  try {
    if (encoded) login = JSON.parse(encoded) ?? {};
  } catch {
    // A missing or malformed probe must not block local work.
  }
  const result: NodeJS.ProcessEnv = {};
  for (const key of developerKeys) {
    const v = login[key] ?? source[key];
    if (typeof v === 'string' && v.length && v.length <= 4096 && !/[\p{Cc}]/u.test(v))
      result[key] = v;
  }
  return result;
}

const runtime = globalThis as typeof globalThis & { uuliDeveloperEnv?: NodeJS.ProcessEnv };
export const nativeEnvironment = (runtime.uuliDeveloperEnv ??= developerEnvironment(
  process.env,
  process.env.UULI_DEVELOPER_ENV
));
delete process.env.UULI_DEVELOPER_ENV;
