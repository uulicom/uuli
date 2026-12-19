export const services = {
  preview: 'Development server',
  api: 'HTTPS API',
  cli: 'Command line tool',
  npm: 'npm registry'
} as const;
export type Service = keyof typeof services;
export type Credential = {
  id: string;
  service: Service;
  target?: string;
  packageScopes?: string[];
  keychain?: true;
  label: string;
  folder?: string;
  chat?: string;
  chatPath?: string;
  children?: boolean;
};
export type CredentialPrompt = {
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
  cli: 'Pass the named variable to this tool and its child processes. Each Mac command still needs approval.',
  npm: 'Only this registry receives the token. Uuli can follow download links without it and checks each package against the lockfile.'
};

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
    /(TOKEN|KEY|SECRET|PASSWORD|CREDENTIALS?|PASS|AUTH|JWT|PAT|BEARER|SIGNATURE|ACCESS_ID|LICENSE|_PWD|AUTHORIZATION)$/i.test(
      target
    )
  );
}
