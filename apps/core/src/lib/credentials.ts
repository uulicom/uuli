import { privateVariable } from './chats/development.ts';
export const services = {
  preview: 'Development server',
  api: 'HTTPS API',
  cli: 'Command line tool',
  npm: 'npm registry'
} as const;
export type Service = keyof typeof services;
export type VariableInput = { name: string; value?: string };
export type CliSettings = {
  folder: string;
  chat?: string;
  id?: string;
  label: string;
  executable: string;
  children: boolean;
  variables: VariableInput[];
};

// A CLI target ends with one variable name. Its executable may contain spaces.
export function cliTarget(target = '') {
  const i = target.lastIndexOf(' ');
  return i < 0 ? [target, ''] : [target.slice(0, i), target.slice(i + 1)];
}
export function cliReference(value: string) {
  const path = value.replace(/^\.\//, '');
  return (
    value.length <= 1024 &&
    !path.startsWith('/') &&
    !path.split('/').some((p) => !p || p.toLowerCase() === '.git') &&
    (value.includes('/')
      ? validExecutable('/repo/' + path)
      : /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(value))
  );
}

export function validExecutable(path: string) {
  return (
    typeof path === 'string' &&
    /^\/(?:[\p{L}\p{N}\p{M}_.@+ -]+\/)+[\p{L}\p{N}\p{M}_.@+ -]+$/u.test(path) &&
    !path.split('/').some((p) => p !== p.trim()) &&
    !path.split('/').some((p) => p === '..' || p === '.')
  );
}
const credentialName =
  /(TOKEN|KEY|SECRET|PASSWORD|CREDENTIALS?|PASS|AUTH|JWT|PAT|BEARER|SIGNATURE|ACCESS_ID|LICENSE|_PWD|AUTHORIZATION)$/i;
export function cliVariable(name: string) {
  return (
    typeof name === 'string' &&
    /^[A-Za-z][A-Za-z0-9_]{0,95}$/.test(name) &&
    (privateVariable(name.toUpperCase()) || credentialName.test(name)) &&
    !/^(?:BASH_FUNC_|GCONV_|RUBY|PYTHON|JAVA_|DOTNET_|PS4$|IFS$|NODE_(?!AUTH_TOKEN$)|DYLD_|LD_)/i.test(
      name
    )
  );
}
export function accountVariable(target?: string) {
  return target?.endsWith('/wrangler CLOUDFLARE_API_TOKEN') ? 'CLOUDFLARE_ACCOUNT_ID' : '';
}
export type Credential = {
  variables?: string[];
  accountHash?: string;
  projectToolPin?: string;
  id: string;
  service: Service;
  target?: string;
  actions?: import('./cli-actions.ts').CliAction[];
  packageScopes?: string[];
  keychain?: true;
  label: string;
  folder?: string;
  chat?: string;
  chatPath?: string;
  children?: boolean;
};
export type CliProposal = {
  native?: true;
  developerFolder?: boolean;
  check?: string;
  existing?: 'chat' | 'folder';
  projectTool?: boolean;
  needsProject?: boolean;
  executable: string;
  names: string[];
  optional?: string[];
  folder?: string;
  folderTaken: boolean;
};
export type CliAnswer =
  | { verify: true }
  | {
      useNow?: true;
      verify?: boolean;
      project?: string;
      scope: 'chat' | 'folder';
      label: string;
      values: string[];
    };
export type CredentialPrompt = {
  nativeAccess?: true;
  cliSetup?: CliProposal;
  setupSteps?: string[];
  verify?: boolean;
  service: Service;
  target?: string;
  reconnect?: Pick<Credential, 'label' | 'folder' | 'chat' | 'children' | 'packageScopes'>;
  saved: Pick<Credential, 'label' | 'id'>[];
  folders: { id: string; name: string }[];
  scope?: 'once' | 'chat' | 'folder';
};
export type CredentialChoice = {
  source: 'new' | 'npm' | 'saved';
  id?: string;
  label?: string;
  token?: string;
  scope: 'once' | 'chat' | 'folder';
  folder?: string;
  children?: boolean;
};
export const credentialUse = {
  preview:
    'Choose a folder and select this variable in its Development environment. Review each use before the server and its child processes receive it.',
  api: 'Send the token to this exact HTTPS address. Only use a service you trust. The chat AI can see the JSON response.',
  cli: 'Pass the named variable to this tool and its child processes. Commands ask each time unless you trust a specific action in Folder Settings.',
  npm: 'Only this registry receives the token. Uuli can follow download links without it and checks each package against the lockfile.'
};

// Closest scope wins for a tool. Never combine variables from different accounts.
export function cliOverrides(rows: Credential[], path: string[], chat?: string) {
  const eligible = rows.filter(
    (r) => r.service === 'cli' && r.target && (r.variables?.length || validCliTarget(r.target))
  );
  const levels = [
    ...(chat ? [eligible.filter((r) => r.chat === chat && r.chatPath === path.join('/'))] : []),
    ...path.map((folder, i) => eligible.filter((r) => r.folder === folder && (!i || r.children)))
  ];
  const selected = new Map<string, Credential[]>();
  for (const level of levels) {
    const seen = new Set(selected.keys());
    for (const row of level) {
      const tool = cliTarget(row.target)[0];
      if (seen.has(tool)) continue;
      if (!selected.has(tool)) selected.set(tool, []);
      selected.get(tool)!.push(row);
    }
  }
  return selected;
}

export function registryAddress(raw: string) {
  const input = raw.trim();
  if (
    !input ||
    input.length > 480 ||
    !/^https:\/\/[a-z0-9.-]+\.[a-z]{2,}(?:\/[\w.~-]+)*\/?$/.test(input)
  )
    return;
  const base = input.endsWith('/') ? input : input + '/';
  try {
    return new URL(base).href === base ? base : undefined;
  } catch {
    return;
  }
}

// Keep environment controls such as PATH, NODE_OPTIONS and loader variables out of this channel.
export function validCliTarget(target?: string) {
  return (
    typeof target === 'string' &&
    /^\/(?:[\w.+-]+\/)+[\w.+-]+ [A-Za-z][A-Za-z0-9_]{1,75}$/.test(target) &&
    !target.split('/').some((part) => part === '..' || part === '.') &&
    !/ (?:DYLD_|LD_|PWD$|OLDPWD$)/i.test(target) &&
    credentialName.test(target)
  );
}
