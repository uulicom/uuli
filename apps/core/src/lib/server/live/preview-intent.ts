// A request belongs to one live user turn. Never parse model output, previous
// messages, a handoff, tool arguments or project text as permission.
import type { Launch } from '../../chats/development.ts';
export type PreviewIntent = {
  app?: string;
  configure?: boolean;
  draft?: Launch;
  declined?: boolean;
  checkoutHead?: string;
  pr?: number;
  memberOnly?: boolean;
  repo?: string;
  server?: 'start' | 'restart';
  configuration?: string;
  port?: number;
  browser?: string;
  close?: boolean;
  checkedOut?: number;
  startedToken?: string;
  // Only a failed, previously trusted start can authorize one matching retry.
  failedStart?: string;
  used?: Set<'checkout-pr' | 'dev-server' | 'open-preview' | 'close-preview'>;
};

// Choose the provider before it starts. This hint never authorizes a checkout.
export function needsManagedCheckout(text: string, intent?: PreviewIntent) {
  return (
    !!intent?.pr ||
    /\b(?:check\s*out|pull(?: down)?|fetch|bring down)\s+(?:the\s+)?(?:pr\s*#?\d+|pull request\s*#?\d+|#\d+|https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+)\b/i.test(
      text
    )
  );
}

// A request to pull for review does not authorize installation or starting a service.
export function memberCheckoutIntent(text: string): PreviewIntent | undefined {
  if (text.length > 750) return;
  const request = text
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/^(?:(?:can|could|would|will) you |please |go ahead and ){0,3}/, '')
    .replace(/(?:,? please)?[.!?]?$/, '')
    .replace(
      /[,.;]? (?:and (?:then )?|then )(?:run (?:the )?(?:tests?|test suite|build|type checks?)|test (?:it|the changes)|npm (?:test|run (?:build|test)))$/,
      ''
    )
    .replace(
      / (?:locally|in (?:an? |this )?(?:isolated |new )?worktree|for (?:me to )?(?:review|testing))$/,
      ''
    )
    .replace(
      / (?:and (?:review|inspect|test|summarize)|so (?:we|i) can (?:review|inspect|test)) (?:it|the changes|the diff)$/,
      ''
    );
  const m =
    /^(?:check ?out|pull(?: down)?|fetch|bring down) (?:the )?(?:(?:(?:pr|pull request)\s*#?|#)(\d+)|https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)\/?)$/.exec(
      request
    );
  if (!m) return;
  const pr = Number(m[1] ?? m[3]);
  if (Number.isSafeInteger(pr) && pr > 0)
    return { pr, memberOnly: true, ...(m[2] ? { repo: m[2] } : {}) };
}

export const insidePreview = 'Uuli Preview';

// This hint only chooses the destination of a reviewed action. It grants no permission.
export function wantsExternalBrowser(text: string) {
  if (
    /\b(?:in|inside|into) (?:the |my )?(?:uuli(?:’s|'s)? )?(?:app )?preview\b|\b(?:not|never|avoid|without|instead of|don['’]t)\b/i.test(
      text
    )
  )
    return false;
  return /\b(?:in|using|use|open|launch|with) (?:my |the |a |an )?(?:(?:default|external) browser|browser|safari|(?:microsoft )?edge|(?:google )?chrome|firefox|brave|arc)\b|\bexternally\b/i.test(
    text
  );
}

const browserNames: Record<string, string> = {
  preview: insidePreview,
  'preview pane': insidePreview,
  'preview tab': insidePreview,
  'uuli preview': insidePreview,
  'uuli preview pane': insidePreview,
  'uuli preview tab': insidePreview,
  uuli: insidePreview,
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

export function previewIntent(
  text: string,
  configurations: readonly string[] = []
): PreviewIntent | undefined {
  if (
    text.length > 750 ||
    /[\r\n`"“”]|\b(?:no|never|not|without|unless|if|avoid|instead|before|after|except|stop|don['’]t|can['’]t|won['’]t)\b/i.test(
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
  const close =
    !intro &&
    /^(?:close|dismiss) (?:my |the |this )?(?:uuli |app )?preview(?: tab| pane)?(?: on port (\d+))?$/.exec(
      words
    );
  if (close) {
    if (!close[1]) return { close: true };
    const port = Number(close[1]);
    return port >= 1024 && port <= 65535 ? { close: true, port } : undefined;
  }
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
  // Keep the paired verb inside its clause. Never strip "only" globally.
  words = words.replace(/\bconfigure and (start|run|launch) /g, 'configure $1 ');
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
    const scoped =
      /^(configure )?(start|launch|run|restart|spin up|fire up) (?:(just|only) )?(?:the |a |our )?([a-z0-9][\w-]{0,47}) (?:dev )?(?:server|site|website|app)(?: locally)?(?: (?:on|at) (?:port )?(\d+))?$/.exec(
        part
      );
    if (
      scoped &&
      !/^(?:web|dev|development|local|app|vite|only|just|the|it|a|our)$/.test(scoped[4])
    ) {
      if (result.server || result.browser) return;
      result.app = scoped[4];
      result.server = scoped[2] === 'restart' ? 'restart' : 'start';
      if (scoped[1]) result.configure = true;
      if (scoped[5]) result.port = Number(scoped[5]);
      continue;
    }
    if (/\b(?:only|just)\b/.test(part)) return;
    const named = /^(start|restart|launch|run|spin up) (?:the )?(?:configuration )?(.+)$/.exec(
      part
    );
    const match = named && configurations.find((name) => name.toLowerCase() === named[2]);
    if (match && !result.server && !result.browser) {
      result.server = named![1] === 'restart' ? 'restart' : 'start';
      result.configuration = match;
      continue;
    }
    const server =
      /^(start|restart|launch|run|spin up|fire up) (?:a |the |our )?(?:(?:local|development|dev|web|app|vite) ){0,4}(?:server|site|website|app|it)(?: locally)?(?: (?:on|at) (?:port )?(\d+))?$/.exec(
        part
      );
    if (server && !result.server && !result.browser) {
      if (!result.pr && /\bit\b/.test(part)) return;
      result.server = server[1] === 'restart' ? 'restart' : 'start';
      if (server[2]) result.port = Number(server[2]);
      continue;
    }
    if (!result.browser && /^open in (?:the )?(?:uuli )?preview(?: pane| tab)?$/.test(part)) {
      result.browser = insidePreview;
      continue;
    }
    const open =
      /^open (?:the |my |a )?(?:local )?((?:web ?)?page|site|website|app|preview|server|it)(?: on port (\d+))?(?: in (?:my |the |a )?([a-z ]+))?$/.exec(
        part
      );
    const browser = open
      ? (open[3] ?? 'preview')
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

// A display name cannot override an explicit workspace or expand a single app
// into a compound launch. Compare whole path components, never substrings.
export function appCommand(app: string, command: string, label?: string) {
  const dir = /^cd (?:\.\/)?([\w@/-]+) && /.exec(command)?.[1];
  const workspace = /(?:^| )(?:-w|--workspace|--filter)(?:=| )([\w@/.-]+)(?: |$)/.exec(
    command
  )?.[1];
  const targets = [dir, workspace].filter((v): v is string => !!v);
  return targets.length
    ? targets.every((t) => t.split('/').at(-1)?.toLowerCase() === app)
    : label?.toLowerCase() === app;
}
export function appLaunch(app: string, launch: Launch) {
  const [service] = launch.services;
  return launch.services.length === 1 && appCommand(app, service.command, launch.name);
}

export { previewCommand } from '../../chats/development.ts';

// Scheduling only. This broader check never authorizes a launch or picks a command.
export function previewOnlyRequest(text: string) {
  if (
    text.length > 750 ||
    /[\r\n]|\b(?:pr\s*#?\d+|pull request|check ?out|git|install|ci|edit|add|fix|write|change|create|update|implement|modify|build|tests?|type ?check|lint|deploy|commit|configure)\b/i.test(
      text
    )
  )
    return false;
  const intent = previewIntent(text);
  if (intent?.pr) return false;
  if (intent?.server || intent?.browser) return true;
  const request = text
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/^(?:(?:can|could|would|will) you |please |go ahead and ){0,3}/, '')
    .replace(/[.!?]+$/, '');
  if (/\b(?:and|then|unless|if|before|after|instead|without)\b/.test(request)) return false;
  return (
    /^(?:start|restart|stop|launch|preview|open|spin up|fire up) (?:[\w.-]+ ){0,7}[\w.-]+$/.test(
      request
    ) ||
    /^run (?:my |the |configuration |npm run dev\b|(?:pnpm|yarn) dev\b)/.test(request) ||
    /^(?:inspect|show|check|view|get|what is|status|logs)\b.*\b(?:app|server|site|preview|logs)\b/.test(
      request
    )
  );
}

// A unique short name is only a hint for the review card. The approval
// gate still requires a separate user decision for a project preview.
export function projectIntent(text: string, names: string[]): PreviewIntent {
  const intent = previewIntent(text, names);
  if (intent) return intent;
  const match =
    /\b(?:start|launch|run|restart|open|preview) (?:(?:the|my|configuration) )?([\w.-]+(?: [\w.-]+)*)[?!]*$/i.exec(
      text.trim()
    );
  if (!match) return {};
  const name = match[1].toLowerCase();
  const exact = names.find((n) => n.toLowerCase() === name);
  const matches = names.filter((n) => n.toLowerCase().startsWith(name + ' '));
  return { configuration: exact ?? (matches.length === 1 ? matches[0] : undefined) };
}
