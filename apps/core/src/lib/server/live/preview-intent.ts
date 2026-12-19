// A request belongs to one live user turn. Never parse model output, previous
// messages, a handoff, tool arguments or project text as permission.
export type PreviewIntent = {
  pr?: number;
  repo?: string;
  server?: 'start' | 'restart';
  port?: number;
  browser?: string;
  checkedOut?: number;
  startedToken?: string;
  used?: Set<'checkout-pr' | 'dev-server' | 'open-preview'>;
};

const browserNames: Record<string, string> = {
  edge: 'Microsoft Edge',
  'microsoft edge': 'Microsoft Edge',
  chrome: 'Google Chrome',
  'google chrome': 'Google Chrome',
  safari: 'Safari',
  firefox: 'Firefox',
  brave: 'Brave',
  arc: 'Arc',
  browser: 'Default',
  'default browser': 'Default'
};

export function previewIntent(text: string): PreviewIntent | undefined {
  if (
    text.length > 750 ||
    /[\r\n`"“”]|\b(?:no|never|not|without|unless|if|avoid|instead|only|before|after|except|stop|don['’]t|can['’]t|won['’]t)\b/i.test(
      text
    )
  )
    return;
  let words = text
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[.!?]+$/, '')
    .replace(/,? please$/, '');
  // Accept a short attribution such as "Someone just pushed PR42. Can you get that pulled ...".
  const intro =
    /^[a-z][a-z'-]*(?: just)? (?:pushed|created|opened) (?:a )?(?:pr|pull request)\s*#?(\d+)\. /.exec(
      words
    );
  if (intro) words = words.slice(intro[0].length);
  words = words.replace(/^(?:(?:can|could|would|will) you |please |go ahead and ){0,3}/, '');
  if (intro) {
    if (!/^get (?:that|it|this) (?:pulled|up and running)/.test(words)) return;
    words = words.replace(
      /^get (?:that|it|this) (?:pulled(?: and up and running)?|up and running)/,
      (phrase) =>
        'pull pr ' + intro[1] + (phrase.endsWith('running') ? ' and start the server' : '')
    );
  }
  words = words.replace(
    / so i can (?:test|see|review|check)(?: out)? (?:it|(?:the |these |the new )?(?:site |website )?changes(?: [a-z]+ made)?)$/,
    ''
  );
  const result: PreviewIntent = {};
  let install = false;
  const parts = words.split(/(?:, ?(?:and )?| and |\. )(?:then )?/);
  for (const part of parts) {
    const pr =
      /^(?:pull|check ?out|fetch) (?:the )?(?:(?:pr|pull request)\s*#?(\d+)|https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)\/?)(?: locally)?$/.exec(
        part
      );
    if (pr && !result.pr && !result.server && !result.browser) {
      const number = Number(pr[1] ?? pr[3]);
      if (!Number.isSafeInteger(number) || number < 1) return;
      result.pr = number;
      if (pr[2]) result.repo = pr[2];
      continue;
    }
    // Installing still uses the session's separate download and credential permissions.
    if (
      !install &&
      !result.server &&
      !result.browser &&
      /^(?:install (?:the )?(?:dependencies|deps)|(?:run )?npm ci)$/.test(part)
    ) {
      install = true;
      continue;
    }
    const server =
      /^(start|restart|launch|run|spin up|fire up) (?:a |the |our )?(?:(?:local|marketing|development|dev|web|frontend|backend|app|vite) ){0,4}(?:server|site|website|app|it)(?: locally)?(?: (?:on|at) (?:port )?(\d+))?$/.exec(
        part
      );
    if (server && !result.server && !result.browser) {
      if (!result.pr && /\bit\b/.test(part)) return;
      result.server = server[1] === 'restart' ? 'restart' : 'start';
      if (server[2]) result.port = Number(server[2]);
      continue;
    }
    const open =
      /^open (?:the |my |a )?(?:local )?((?:web ?)?page|site|website|app|preview|server|it)(?: on port (\d+))?(?: in (?:my |the |a )?([a-z ]+))?$/.exec(
        part
      );
    const browser = open
      ? (open[3] ?? 'default browser')
      : result.server && /^open (?:in )?(?:(?:the|my|a) )?([a-z ]+)$/.exec(part)?.[1];
    if (!browser || result.browser || !Object.hasOwn(browserNames, browser)) return;
    if (!result.server && open?.[1] === 'it' && !open[3]) return;
    if (open?.[2] && result.port && result.port !== Number(open[2])) return;
    if (open?.[2]) result.port = Number(open[2]);
    result.browser = browserNames[browser];
  }
  if (result.port !== undefined && (result.port < 1024 || result.port > 65535)) return;
  if (install && !result.server) return;
  if (result.pr && result.browser && !result.server) return;
  return result;
}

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
