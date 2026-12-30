import { previewPath } from './development.ts';
import {
  serviceLabel,
  type Preview,
  type PreviewRequest,
  type ChatResources
} from './resources.ts';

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

export function samePreview(target: AppTarget | undefined, request: PreviewRequest) {
  return (
    target &&
    'token' in target &&
    target.chat === request.chat &&
    target.session === request.session &&
    target.port === request.port &&
    target.token === request.token
  );
}

// Prevent polls, duplicate tiles or reloads from closing a reopened tab.
const handled = new Set<string>();
function claim(id: string) {
  if (handled.has(id)) return false;
  const key = 'uuli.opened-previews';
  try {
    if (typeof window !== 'undefined') {
      const recent = (sessionStorage.getItem(key) ?? '').split(',').filter(Boolean);
      if (recent.includes(id)) return false;
      sessionStorage.setItem(key, [...recent.slice(-49), id].join(','));
    }
  } catch {
    /* Keep working if session storage is unavailable. */
  }
  if (handled.size >= 50) handled.delete(handled.values().next().value!);
  handled.add(id);
  return true;
}

export function takeRequestedPreviews(
  parent: string,
  resources: Pick<ChatResources, 'servers' | 'previewRequests'>,
  now = Date.now(),
  accepts: (id: string) => boolean = () => true
) {
  const actions: (
    { action: 'open'; app: AppView } | { action: 'close'; request: PreviewRequest }
  )[] = [];
  for (const request of resources.previewRequests ?? []) {
    if (
      request.chat !== parent ||
      request.expires <= now ||
      handled.has(request.id) ||
      !accepts(request.id)
    )
      continue;
    if (request.action === 'close') {
      if (claim(request.id)) actions.push({ action: 'close', request });
      continue;
    }
    const row = resources.servers
      .flatMap((s) => [s, ...(s.endpoints ?? [])])
      .find((s) => s.ready && samePreview(s, request));
    if (row && claim(request.id)) actions.push({ action: 'open', app: serviceView(parent, row) });
  }
  return actions;
}
