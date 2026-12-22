// A preview can print credentials or arbitrary instructions. Only return a fixed
// category and a local explanation. Never interpolate text from either stream.
export const issueKinds = [
  'temporary',
  'bind',
  'lock',
  'occupied',
  'plugin',
  'missing-command',
  'access',
  'network',
  'missing-path',
  'concurrency',
  'compile',
  'runtime',
  'timeout',
  'listener',
  'unknown'
] as const;
export type Issue = (typeof issueKinds)[number];

const signatures: [Issue, RegExp][] = [
  [
    'temporary',
    /(?:EPERM|EACCES|operation not permitted|permission denied)[^\n]{0,240}(?:\/private)?\/tmp\//i
  ],
  ['bind', /(?:listen|bind)\s+(?:EACCES|EPERM)|(?:EACCES|EPERM)[^\n]{0,60}(?:listen|bind)\b/i],
  ['lock', /vite:command-lock|Found another Vite dev process/i],
  ['occupied', /EADDRINUSE|address already in use|Port \d+ is already in use/i],
  [
    'plugin',
    /PluginImportError|couldn.t import the plugin|failed to (?:download|fetch) (?:a |the )?plugin/i
  ],
  [
    'missing-command',
    /MODULE_NOT_FOUND|cannot find (?:module|package)|command not found|missing script:/i
  ],
  ['access', /EACCES|EPERM|operation not permitted|permission denied/i],
  [
    'network',
    /no such host|could not resolve host|ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|failed to fetch|fetch failed/i
  ],
  ['missing-path', /ENOENT|no such file or directory/i],
  ['concurrency', /too many persistent tasks|concurrency of at least/i],
  ['compile', /error TS\d{4}|failed to compile|build failed with \d+ error/i],
  ['runtime', /(?:TypeError|ReferenceError|SyntaxError):/]
];

export function previewEvidence() {
  let match = signatures.length;
  let overlap = '';
  return {
    observe(chunk: string) {
      const text = (overlap + chunk).replace(/\x1b\[[\d;]*m/g, '');
      overlap = text.slice(-384);
      for (let i = 0; i < match; i++)
        if (signatures[i][1].test(text)) {
          match = i;
          break;
        }
    },
    issue(): Issue | undefined {
      return signatures[match]?.[0];
    }
  };
}

export function previewAdvice(issue: Issue, online: boolean) {
  const network = online
    ? 'Check the connection and service address.'
    : 'This preview is offline. Use a local dependency or enable Internet access for the saved service in Folder Settings → Development environment.';
  const advice: Record<Issue, string> = {
    temporary:
      'A process was denied access to a shared temporary directory. Check whether the task runner passes TMPDIR to child processes. Use the directory supplied by the launch environment.',
    bind: 'The process could not bind a listener. Use 127.0.0.1 and an available port above 1023.',
    lock: 'Another Vite dev server is already running for this project folder. Stop it or restart it from Uuli.',
    occupied: 'A port is already in use. Check the configured ports and running services.',
    plugin:
      'A plugin import failed. Check the plugin cache and regenerate any missing modules. ' +
      network,
    'missing-command':
      'A command, package or script is missing. Check the launch script and installed dependencies.',
    access: 'The process reported a permission error. Check file access and writable paths.',
    network: 'A network lookup or fetch failed. ' + network,
    'missing-path':
      'The process reported a missing path. Check the working directory and required generated files.',
    concurrency: 'The task runner needs more concurrency for the configured services.',
    compile: 'Compilation failed. Run the project’s build or type check to isolate the error.',
    runtime:
      'The application reported a runtime error. Check generated modules and server-side dependencies.',
    timeout:
      'No matching HTTP response arrived in time. Check the browser target and the service ports.',
    listener:
      'A service listened outside localhost. Configure every child server to bind to 127.0.0.1. Check that the task runner passes HOST and that each app honors it.',
    unknown: 'Check the startup log for details before retrying.'
  };
  return advice[issue];
}
