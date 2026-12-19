export type LoginTarget = {
  server: string;
  endpoint: string;
  transport: string;
  label: string;
};
export type LoginNotice = (server: string, duringCall?: boolean) => void;

export function serviceName(server: string) {
  return server.replace(/^plugin:[^:]+:/, '');
}

// Bind to the filtered inventory actually supplied to the provider on this turn.
// Never accept a destination, login URL or shell command from the model.
export function loginTarget(
  servers: Record<string, unknown>,
  server: string
): LoginTarget | undefined {
  if (
    !Object.hasOwn(servers, server) ||
    !/^(?:[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}|plugin:[a-z0-9][a-z0-9-]{0,35}:[a-z0-9][a-z0-9-]{0,35})$/.test(
      server
    )
  )
    return;
  const def = servers[server] as { url?: string; type?: string };
  if (!def?.url || URL.parse(def.url)?.protocol !== 'https:') return;
  const name = serviceName(server);
  return {
    server,
    endpoint: def.url,
    transport: def.type ?? 'http',
    label: name
      .split(/[-_]+/)
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join(' ')
      .trim()
  };
}

export function mentionsService(question: string, server: string) {
  const words = (s: string) =>
    s
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter(Boolean)
      .join(' ');
  const name = words(serviceName(server));
  return !!name && (' ' + words(question) + ' ').includes(' ' + name + ' ');
}

// Only inspect provider errors. Tool results and assistant prose are untrusted.
export function needsLogin(message: string) {
  const status = message.replace(/[_-]+/g, ' ');
  if (/\b(?:forbidden|permission denied|insufficient scope|403)\b/i.test(status)) return false;
  return /\b(?:unauthenticated|unauthorized|not (?:authenticated|logged in|signed in)|(?:auth|authentication|reauthentication) (?:required|failed)|(?:login|log in|sign in) (?:required|again)|(?:please|must) (?:log in|sign in)|invalid grant|(?:token|credentials?) (?:has |have )?(?:expired|revoked)|(?:http|status)[: ]+401)\b/i.test(
    status
  );
}
