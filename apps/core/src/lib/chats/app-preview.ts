import { previewPath } from './development.ts';
import { serviceLabel, type Preview } from './resources.ts';

export type AppTarget =
  | { line: string; task: string; url: string }
  | { chat: string; session: string; port: number; token: string; path?: string };
export type AppView = { parent: string; name: string; target: AppTarget };

export function serviceView(parent: string, server: Preview, path?: string): AppView {
  const { chat, session, port, token } = server;
  return {
    parent,
    name: serviceLabel(server) || 'Local app',
    target: { chat, session, port, token, path }
  };
}

// Route only links to known, ready services belonging to this chat. The
// core separately checks the session, URL and listener before a view opens.
export function linkedApp(
  raw: string,
  parent: string,
  servers: Preview[],
  owners?: Map<string, string>
) {
  const match = /^http:\/\/(?:127\.0\.0\.1|localhost):([1-9]\d{3,4})(\/[^?#]*)?$/i.exec(raw);
  if (!match || !previewPath(match[2] || '/')) return;
  const server = servers
    .flatMap((s) => [s, ...(s.endpoints ?? [])])
    .find(
      (s) => (s.chat === parent || owners?.has(s.chat)) && s.port === Number(match[1]) && s.ready
    );
  if (server) return serviceView(parent, server, match[2] || '/');
}
