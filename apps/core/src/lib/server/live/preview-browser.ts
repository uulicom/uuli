import { openApp, openItem } from '@uuli/platform';
import { previewRows, previewToken, readyUrl } from './dev-server.ts';
import { approvePreview, previewAllowed } from './preview-approval.ts';
import type { LiveTurn } from './turn.ts';
import { said, actionResult } from './lines.ts';

export const browsers = [
  'Default',
  'Microsoft Edge',
  'Google Chrome',
  'Safari',
  'Firefox',
  'Brave',
  'Arc'
] as const;
type Browser = (typeof browsers)[number];
const bundle: Record<Exclude<Browser, 'Default'>, string> = {
  'Microsoft Edge': 'com.microsoft.edgemac',
  'Google Chrome': 'com.google.Chrome',
  Safari: 'com.apple.Safari',
  Firefox: 'org.mozilla.firefox',
  Brave: 'com.brave.Browser',
  Arc: 'company.thebrowser.Browser'
};

export async function openPreview(
  id: string,
  port: number,
  token: string,
  browser: Browser,
  deps = { readyUrl, previewToken, openApp, openItem },
  stillAllowed?: () => Promise<boolean>
) {
  if (!token || !browsers.includes(browser) || deps.previewToken(id, port) !== token) return false;
  const url = await deps.readyUrl(id, port);
  if (
    (stillAllowed && !(await stillAllowed())) ||
    !url ||
    url !== 'http://127.0.0.1:' + port + '/' ||
    deps.previewToken(id, port) !== token
  )
    return false;
  return (
    (await (browser === 'Default' ? deps.openItem(url) : deps.openApp(bundle[browser], url))) ===
    true
  );
}

export async function requestBrowser(turn: LiveTurn, port?: number, browser: Browser = 'Default') {
  const s = turn.write?.session;
  if (!s || !port || !(await previewAllowed(turn)))
    return said('Select a running development server by port.');
  const token = previewToken(s.id, port);
  const url = token && (await readyUrl(s.id, port));
  if (!token || !url)
    return said('This session has no verified HTTP preview on that port. Check dev_server status.');
  const name = browser === 'Default' ? 'your default browser' : browser;
  const approved = await approvePreview(
    turn,
    {
      kind: 'open-preview',
      port,
      browser,
      token,
      single: previewRows().filter((row) => row.session === s.id).length === 1
    },
    'Open the preview in ' + name + '?',
    'The page will run in your browser and can make network requests.',
    { Address: url }
  );
  if (!approved) return said('Opening the page was declined or expired. Do not retry.');
  const ok = await openPreview(
    s.id,
    port,
    token,
    browser,
    {
      readyUrl,
      previewToken,
      openApp,
      openItem
    },
    () => previewAllowed(turn, approved === 'auto' ? 'open-preview' : undefined)
  );
  return ok
    ? actionResult('Sent the verified local preview to ' + name + '.', 'changed')
    : said(
        'Could not open the preview. Check server status and whether the requested browser is installed.'
      );
}
