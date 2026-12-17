import { lstatSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { memory } from '@uuli/memory';
import type { AccessChoice } from '@uuli/contract';
import { launchNames, launchOnMac, os, isSandboxed, type LaunchName } from '@uuli/platform';
import { askLaunch } from '../ai/permits.ts';
import { record } from '../diagnostics.ts';
import { isScratchCopy, readHome } from '../homes.ts';
import { check, expand, shown, titlesOnlyAt } from './scope.ts';
import { tainted } from './taint.ts';
import type { LiveTurn } from './turn.ts';
import { said, type LiveRead } from './lines.ts';

const key = (app: LaunchName) => 'chat-launch:' + app;
const session = new Map<LaunchName, Set<string>>();
const asked = new WeakMap<LiveTurn, Set<LaunchName>>();
const aliases: Partial<Record<LaunchName, string>> = {
  'Microsoft Edge': 'Edge',
  'Visual Studio Code': 'VS Code',
  'Google Chrome': 'Chrome'
};
export const canLaunch = () =>
  os === 'darwin' &&
  !isScratchCopy() &&
  !isSandboxed() &&
  !process.env.UULI_SCAN_HOME &&
  !!readHome();

export async function launchGrants() {
  const mem = await memory();
  const grants = await Promise.all(
    launchNames.map(async (app) => ({
      app,
      always: (await mem.getSetting<boolean>(key(app))) === true
    }))
  );
  return grants.filter((g) => g.always || session.has(g.app));
}
export async function forgetLaunch(app: LaunchName) {
  await (await memory()).setSetting(key(app), false);
  session.delete(app);
  record('chat.launch', { outcome: 'revoked' });
}

// Narrow matching only decides whether to skip the card. Never infer approval from a mention.
export function explicitLaunch(typed: string, app: LaunchName, target?: string) {
  const request = typed
    .trim()
    .replace(/^(?:please |can you |could you )/i, '')
    .replace(/[?.!]$/, '');
  return [app, aliases[app]].some((name) => {
    if (!name) return false;
    const choices = target
      ? [
          'open ' + target + ' in ' + name,
          'open ' + target + ' with ' + name,
          'show ' + target + ' in ' + name
        ]
      : ['open ' + name, 'launch ' + name, 'focus ' + name, 'bring ' + name + ' to the front'];
    return choices.some(
      (choice) =>
        choice.toLowerCase() === request.toLowerCase() && (!target || request.includes(target))
    );
  });
}

const browsers = new Set<LaunchName>(['Safari', 'Microsoft Edge', 'Google Chrome', 'Firefox']);
const editors = new Set<LaunchName>(['Visual Studio Code', 'Cursor']);
function destination(app: LaunchName, raw: string | undefined, access: AccessChoice) {
  if (raw === undefined) return { path: undefined, target: undefined, stamp: '' };
  if (
    !access.liveReads ||
    !/^([~]\/|\/)/.test(raw) ||
    /[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(raw) ||
    raw.split('/').some((p) => p.startsWith('.'))
  )
    return null;
  const c = check(raw, access);
  if (!c.ok || titlesOnlyAt(c.path, access)) return null;
  const written = resolve(expand(raw, c.home));
  if (c.path !== written && c.path !== join(c.homeReal, relative(c.home, written))) return null;
  const info = lstatSync(c.path);
  if (info.isDirectory()) {
    if (!editors.has(app) && app !== 'Finder') return null;
    if (c.path === c.homeReal || /\.(app|bundle|plugin|framework|pkg|workflow)(\/|$)/i.test(c.path))
      return null;
  } else {
    if (!info.isFile() || (info.mode & 0o111) !== 0) return null;
    const text = /\.(txt|md|csv|json|css|html?|ts|js|svelte|tsx|jsx|py|rs|go|swift)$/i;
    const media = /\.(pdf|png|jpe?g|webp|gif)$/i;
    const allowed =
      app === 'Finder' ||
      (browsers.has(app) && (/\.(html?|txt)$/i.test(c.path) || media.test(c.path))) ||
      ((editors.has(app) || app === 'TextEdit') && text.test(c.path)) ||
      (app === 'Preview' && media.test(c.path));
    if (!allowed) return null;
  }
  return {
    path: c.path,
    target: shown(c.path, c.home),
    stamp: [info.dev, info.ino, info.size, info.ctimeMs].join(':')
  };
}

function fail(outcome: 'blocked' | 'declined' | 'failed', message: string): LiveRead {
  record('chat.launch', { outcome });
  return { ...said(message), failed: true };
}

export async function launch(
  turn: LiveTurn,
  app: LaunchName,
  path?: string,
  run = launchOnMac
): Promise<LiveRead> {
  const chat = turn.chat;
  const stopped = () => turn.signal.aborted || turn.closed;
  if (
    !chat ||
    stopped() ||
    !launchNames.includes(app) ||
    turn.tools.makeIdea ||
    asked.get(turn)?.has(app)
  )
    return fail('blocked', 'This app request is unavailable. Do not retry it.');
  const apps = asked.get(turn) ?? new Set<LaunchName>();
  apps.add(app);
  asked.set(turn, apps);
  try {
    const mem = await memory();
    async function current() {
      const access = await mem.getSetting<AccessChoice>('access');
      return access && !access.privateMode ? destination(app, path, access) : null;
    }
    const target = await current();
    if (!target)
      return fail(
        'blocked',
        'This app or target is unavailable. Check file access and the kind of file.'
      );
    const allowed = async () =>
      session.get(app)?.has(chat) || (await mem.getSetting<boolean>(key(app))) === true;
    const direct = () => !tainted(turn) && explicitLaunch(turn.typed, app, target.target);
    const auto = direct() && (await allowed());
    const choice = auto
      ? { allow: true, launchScope: undefined }
      : await askLaunch(chat, { app, target: target.target }, turn.signal);
    if (!choice.allow || stopped())
      return fail('declined', 'The app request was declined or expired. Do not try again.');
    if (auto && !(await allowed())) return fail('blocked', 'App permission was revoked.');
    const fresh = await current();
    if (
      !fresh ||
      fresh.path !== target.path ||
      fresh.stamp !== target.stamp ||
      stopped() ||
      (auto && !direct())
    )
      return fail('blocked', 'The request changed. Ask again before opening.');
    if (!(await run(app, fresh.path)))
      return fail(
        'failed',
        'macOS could not open the requested app or item. Check that the app is installed.'
      );
    record('chat.launch', { outcome: 'opened' });
    const receipt: LiveRead = {
      heading: 'App request',
      lines: [{ cite: 'change:app', text: 'macOS accepted the request to open or focus the app.' }],
      notes: []
    };
    if (choice.launchScope === 'chat') {
      const chats = session.get(app) ?? new Set<string>();
      chats.add(chat);
      session.set(app, chats);
    } else if (choice.launchScope === 'always') {
      try {
        await mem.setSetting(key(app), true);
      } catch {
        record('chat.launch', { outcome: 'failed' });
        receipt.notes.push('The permission did not save.');
      }
    }
    return receipt;
  } catch {
    return fail('failed', 'Uuli could not complete this app request.');
  }
}
