import { randomUUID } from 'node:crypto';
import { record } from '../diagnostics.ts';
import { previewRevision } from './preview-session.ts';
import { openApp, openItem } from '@uuli/platform';
import { insidePreview, wantsExternalBrowser } from './preview-intent.ts';
import { previewRows, previewToken, readyUrl, requestPreviewView } from './dev-server.ts';
import { approvePreview, previewAllowed } from './preview-approval.ts';
import type { LiveTurn } from './turn.ts';
import { said, actionResult } from './lines.ts';

import { browsers, localPreviewUrl } from '../../chats/development.ts';
export { browsers };
type Browser = (typeof browsers)[number];
const bundle: Record<Exclude<Browser, 'Default'>, string> = {
  'Microsoft Edge': 'com.microsoft.edgemac',
  'Google Chrome': 'com.google.Chrome',
  Safari: 'com.apple.Safari',
  Firefox: 'org.mozilla.firefox',
  Brave: 'com.brave.Browser',
  Arc: 'company.thebrowser.Browser'
};

export function previewTarget(turn: LiveTurn, port?: number, configuration?: string) {
  const s = turn.write?.session;
  const rows = previewRows().filter(
    (r) =>
      r.session === s?.id &&
      (!configuration || r.configuration?.toLowerCase() === configuration.toLowerCase())
  );
  const intent = turn.write?.previewIntent;
  if (intent?.declined) return;
  if (intent?.app && intent.startedToken && !port)
    port = rows.find((r) => r.token === intent.startedToken)?.port;
  const targets = rows.filter((r) => r.primary);
  port ??=
    targets.length === 1
      ? targets[0].port
      : !rows.some((r) => r.target) && rows.filter((r) => r.ready).length === 1
        ? rows.find((r) => r.ready)?.port
        : rows.length === 1 && !rows[0].target
          ? rows[0].port
          : undefined;
  return rows.find((r) => r.port === port);
}
export async function openPreview(
  id: string,
  port: number,
  token: string,
  browser: Browser,
  deps = { readyUrl, previewToken, openApp, openItem },
  stillAllowed?: () => Promise<boolean>,
  path?: string
) {
  if (!token || !browsers.includes(browser) || deps.previewToken(id, port) !== token) return false;
  const url = await deps.readyUrl(id, port);
  if (
    (stillAllowed && !(await stillAllowed())) ||
    !url ||
    url !== localPreviewUrl(port, url) ||
    deps.previewToken(id, port) !== token
  )
    return false;
  const destination = path === undefined ? url : localPreviewUrl(port, path);
  if (!destination) return false;
  return (
    (await (browser === 'Default'
      ? deps.openItem(destination)
      : deps.openApp(bundle[browser], destination))) === true
  );
}

export async function requestBrowser(
  turn: LiveTurn,
  port?: number,
  browser?: Browser,
  configuration?: string
) {
  const s = turn.write?.session,
    intent = turn.write?.previewIntent;
  if (intent?.declined) return said('Preview cancelled. Do not retry.');
  const config = previewTarget(turn, port, configuration);
  port = config?.port;
  if (!config) return said('Choose a running preview by port. Use status to see available ports.');
  // A saved external preference or an AI-supplied Default cannot override Preview.
  const external = intent?.browser
    ? intent.browser !== insidePreview
    : wantsExternalBrowser(turn.typed || turn.write?.typed || '');
  const destination = external
    ? (browser ?? (intent?.browser as Browser | undefined) ?? 'Default')
    : insidePreview;
  if (!s || !port || !(await previewAllowed(turn)))
    return said('Select a running development server by port.');
  const token = previewToken(s.id, port);
  if (
    intent?.app &&
    (intent.startedToken !== token || !token || (intent.browser && destination !== intent.browser))
  )
    return said('Open only the requested app and browser after the matching server is ready.');
  const url = token && (await readyUrl(s.id, port));
  if (!token || !url)
    return said('This session has no verified HTTP preview on that port. Check dev_server status.');
  const requestId = randomUUID();
  const name = destination === 'Default' ? 'your default browser' : destination;
  const approved = await approvePreview(
    turn,
    {
      kind: 'open-preview',
      ...(destination === insidePreview ? { requestId } : {}),
      port,
      browser: destination,
      token,
      single: previewRows().filter((row) => row.session === s.id).length === 1
    },
    destination === insidePreview
      ? 'Open this app in Uuli Preview?'
      : 'Open the preview in ' + name + '?',
    destination === insidePreview
      ? 'The local page will run in this chat’s Preview pane.'
      : 'The page will run in your browser and can make network requests.',
    { Address: url }
  );
  if (approved === null)
    return said(
      'Uuli blocked the preview before review. Check the local address and worktree path for private or unsupported text. Do not retry.'
    );
  if (!approved) return said('Opening the page was declined or expired. Do not retry.');
  const allowed = async () =>
    (await previewAllowed(turn, approved === 'auto' ? 'open-preview' : undefined)) &&
    (!intent?.checkoutHead || (await previewRevision(s)) === intent.checkoutHead);
  if (destination === insidePreview) {
    const ok =
      (await readyUrl(s.id, port)) === url &&
      (await allowed()) &&
      requestPreviewView('open', s.chat, s.id, port, token, requestId);
    record('chat.preview', { step: 'open-preview', outcome: ok ? 'ready' : 'failed' });
    return ok
      ? actionResult(
          'Sent the verified app to this chat’s Uuli Preview pane. Do not open an external browser.',
          'changed'
        )
      : said(
          'The preview changed or is unavailable. Check dev_server status. Do not open a browser.'
        );
  }
  const ok = await openPreview(s.id, port, token, destination, undefined, allowed);
  record('chat.preview', { step: 'browser', outcome: ok ? 'ready' : 'failed' });
  return ok
    ? actionResult('Sent the verified local preview to ' + name + '.', 'changed')
    : said(
        'Could not open the preview. Check server status and whether the requested browser is installed.'
      );
}

export async function requestPreviewClose(turn: LiveTurn, port?: number, configuration?: string) {
  const s = turn.write?.session;
  const intent = turn.write?.previewIntent;
  if (intent?.declined) return said('Preview cancelled. Do not retry.');
  if (!s || !(await previewAllowed(turn))) return said('Check the session and command permission.');
  const row = previewTarget(turn, port ?? (intent?.close ? intent.port : undefined), configuration);
  if (!row || row.chat !== s.chat || (intent?.close && intent.port && row.port !== intent.port))
    return said('Choose a matching preview by port. Use dev_server status to see available ports.');
  const requestId = randomUUID();
  const approved = await approvePreview(
    turn,
    {
      kind: 'close-preview',
      requestId,
      port: row.port,
      single: previewRows().filter((r) => r.session === s.id).length === 1
    },
    'Close this app’s Preview tab?',
    'The development server will keep running. Unsaved page state may be lost.',
    { Port: String(row.port) }
  );
  if (!approved) return said('Closing the preview was blocked, declined or expired. Do not retry.');
  const ok =
    (await previewAllowed(turn, approved === 'auto' ? 'close-preview' : undefined)) &&
    requestPreviewView('close', s.chat, s.id, row.port, row.token, requestId);
  record('chat.preview', { step: 'close-preview', outcome: ok ? 'ready' : 'failed' });
  return ok
    ? actionResult(
        'Requested closing the matching tab in this chat’s Preview. The server stays running.',
        'changed'
      )
    : said('The preview changed or is unavailable. Check dev_server status.');
}
