// Shared by the folder editor and the local preview boundary. No values or shell snippets.
export const browsers = [
  'Default',
  'Microsoft Edge',
  'Google Chrome',
  'Safari',
  'Firefox',
  'Brave',
  'Arc'
] as const;
export const dependencyCommands = [
  '',
  'npm ci',
  'npm install',
  'pnpm install',
  'yarn install',
  'bun install'
] as const;
export type Development = {
  install: (typeof dependencyCommands)[number];
  command: string;
  port: number;
  browser: (typeof browsers)[number];
  files: string[];
  credentials: string[];
};
export type PreviewService = Pick<Development, 'files' | 'credentials' | 'command'> & {
  name: string;
  port?: number;
  internet?: boolean;
};
export type PreviewAccess = 'ask' | 'session' | 'always';
export type Launch = Pick<Development, 'install' | 'browser'> & {
  name: string;
  trusted?: boolean;
  access?: PreviewAccess;
  services: PreviewService[];
  target?: number;
};
// A saved grant follows exactly the commands and sources the person reviewed.
export function launchScope(l: Launch) {
  return JSON.stringify([
    l.name,
    l.install,
    l.trusted === true,
    l.services.map((s) => [s.name, s.command, s.port, s.files, s.credentials, s.internet === true])
  ]);
}
export type Setup = { launches: Launch[] };
export type SavedSetup = Development | Setup;

// Keep old single-server preferences intact until the user next saves the folder.
export function asSetup(value: SavedSetup): Setup {
  if ('launches' in value) return value;
  const { install, browser, ...service } = value;
  return {
    launches: [{ name: 'Default', install, browser, services: [{ name: 'App', ...service }] }]
  };
}
export const validPort = (port: number | undefined) =>
  port === undefined || (Number.isInteger(port) && port >= 1024 && port <= 65535);
const label = /^[\p{L}\p{N}][\p{L}\p{N} ._()-]{0,47}$/u;
function named(items: { name: string }[]) {
  return (
    items.length > 0 &&
    items.every(
      (i) => typeof i.name === 'string' && i.name === i.name.trim() && label.test(i.name)
    ) &&
    new Set(items.map((i) => i.name.toLowerCase())).size === items.length
  );
}
export function setupProblem(setup: Setup) {
  if (!named(setup.launches))
    return 'Give each configuration a unique name of up to 48 characters.';
  for (const launch of setup.launches) {
    if (!named(launch.services)) return 'Give each service in ' + launch.name + ' a unique name.';
    if (!validPort(launch.target))
      return 'Choose a browser port from 1024 to 65535 in ' + launch.name + '.';
    const ports = new Set<number>();
    for (const service of launch.services) {
      if (!validPort(service.port) || (service.port && ports.has(service.port)))
        return (
          'Use different ports from 1024 to 65535 in ' + launch.name + ', or leave them blank.'
        );
      if (service.port) ports.add(service.port);
      if (!previewCommand(service.command, service.port ?? 0))
        return (
          'Check the dev script for ' +
          service.name +
          ' in ' +
          launch.name +
          '. Any port in the command must match its local port.'
        );
    }
    if (launch.target && !ports.has(launch.target) && launch.services.every((s) => s.port))
      return 'Choose a running service port as the browser target in ' + launch.name + '.';
  }
}
export type ProjectOptions = {
  scripts?: string[];
  files: string[];
  credentials: { id: string; label: string; variable: string }[];
  truncated: boolean;
};
export function environmentPath(path: string) {
  return (
    typeof path === 'string' &&
    path.length < 256 &&
    /^(?:[a-zA-Z0-9_][\w.-]*\/){0,6}\.(?:env|dev\.vars)(?:\.(?:development|local|test|dev|example|sample|template)){0,2}$/.test(
      path
    ) &&
    !path.split('/').includes('node_modules')
  );
}
export const examplePath = (path: string) => /\.(?:example|sample|template)$/.test(path);

// The parent owns the executable, runtime flags, search paths and network controls.
export function appVariable(name: string) {
  return (
    typeof name === 'string' &&
    /^[A-Z][A-Z0-9_]{1,95}$/.test(name) &&
    name.includes('_') &&
    !/^(?:HOME$|PATH$|USER$|LOGNAME$|NO_COLOR|FORCE_COLOR|TMP|APPDATA|SHELL$|LANG$|ENV$|IFS$|HOST$|PORT$|BROWSER$|CI$|PWD$|OLDPWD$|CDPATH$|ZDOTDIR|HIST|TERM|EDITOR|VISUAL|MAIL$|SSL_|HTTP_PROXY|HTTPS_PROXY|ALL_PROXY|NO_PROXY|REQUESTS_|CURL_|LD_|DYLD_|BASH|ZSH|GIT_|UULI_|VITE_UULI_|NODE_|NPM_|PNPM_|YARN_|BUN_|DENO_|PYTHON|PIP_|RUBY|GEM_|RUST|CARGO_|GO(?:PATH|ROOT|ENV|FLAGS|PROXY|TOOLCHAIN)|JAVA|JDK_|PERL|XDG_|WRANGLER_|MINIFLARE_|CLOUDFLARE_(?!API_TOKEN$|ACCOUNT_ID$)|ESBUILD_|VITE_USER_NODE_ENV|OPENSSL_|SSH_|SUDO_|MAKE|TZ$|LC_)/.test(
      name
    ) &&
    !/(?:_OPTIONS|_PRELOAD|_EXECUTABLE|_BINARY_PATH)$/.test(name)
  );
}
export const privateVariable = (name: string) =>
  appVariable(name) &&
  !/^(?:PUBLIC_|NEXT_PUBLIC_|VITE_|REACT_APP_|NUXT_PUBLIC_|EXPO_PUBLIC_)/.test(name);

// Only a foreground project script or local dev runner. Shell programs, extra
// commands, downloads and unfamiliar arguments still get the exact command card.
export function previewCommand(command: string, port: number) {
  if (!/^[a-zA-Z0-9_./@:= &-]+$/.test(command) || command.includes('..')) return false;
  let cmd = command
    .trim()
    .replace(/ +/g, ' ')
    .replace(/^cd (?:\.\/)?[\w@-]+(?:\/[\w@-]+)* && /, '');
  if (cmd.includes('&')) return false;
  cmd = cmd.replace(
    /^(?:(?:WRANGLER_LOG_PATH=(?:\.\/)?\.wrangler[\w./-]*|WRANGLER_SEND_METRICS=false|BROWSER=none|HOST=127\.0\.0\.1|PORT=\d+) )+/,
    (prefix) =>
      prefix.split(' ').some((s) => s.startsWith('PORT=') && s !== 'PORT=' + port) ? 'invalid ' : ''
  );
  const runner =
    /^(?:(?:npm|pnpm|yarn|bun) (?:run )?(?:dev|start|serve|preview)(?::[\w-]+)?|(?:(?:npm exec (?:-- )?|npx (?:--no-install )?|pnpm exec |(?:\.\/)?(?:[\w-]+\/)*node_modules\/\.bin\/))?vite(?: dev| serve| preview)?)(?: |$)/.exec(
      cmd
    );
  if (!runner) return false;
  const flags = cmd.slice(runner[0].length).split(' ').filter(Boolean);
  for (let i = 0; i < flags.length; i++) {
    const flag = flags[i];
    if (['--', '--strictPort', '--strict-port', '--no-open'].includes(flag)) continue;
    const [name, inline] = flag.split('=');
    if (flag.split('=').length > 2) return false;
    const value = inline ?? flags[++i];
    if (!value) return false;
    if (name === '--host' && value === '127.0.0.1') continue;
    if ((name === '--port' || name === '-p') && value === String(port)) continue;
    if (
      ['-w', '--workspace', '--filter'].includes(name) &&
      /^@?[\w][\w.-]*(?:\/[\w.-]+)?$/.test(value)
    )
      continue;
    return false;
  }
  return true;
}
