import { createHash } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { basename, join, relative, resolve } from 'node:path';
import { memory } from '@uuli/memory';
import type { AccessChoice } from '@uuli/contract';
import { installedApps, launchOnMac, os, isSandboxed, type InstalledApp } from '@uuli/platform';
import { askLaunch } from '../ai/permits.ts';
import { record } from '../diagnostics.ts';
import { isScratchCopy, readHome } from '../homes.ts';
import { NEVER_OPEN } from './changes.ts';
import { check, expand, shown, titlesOnlyAt } from './scope.ts';
import { tainted } from './taint.ts';
import type { LiveTurn } from './turn.ts';
import { said, type LiveRead } from './lines.ts';

const setting = 'chat-launch-grants';
type Grant = { app: string; path: string };
type Grants = Record<string, Grant | null>;
const session = new Map<string, Grant & { chats: Set<string> }>();
const asked = new WeakMap<LiveTurn, Set<string>>();
const aliases: Record<string, string[]> = {
  'com.microsoft.edgemac': ['Edge'],
  'com.microsoft.VSCode': ['VS Code', 'VSCode'],
  'com.google.Chrome': ['Chrome'],
  'com.adobe.Photoshop': ['Photoshop']
};
const clean = (s: string) =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\.app$/, '')
    .replace(/[\s._-]+/g, ' ')
    .trim();
export const identity = (a: InstalledApp) =>
  createHash('sha256')
    .update(JSON.stringify([a.bundle, a.path, a.version]))
    .digest('hex');

export function matches(apps: InstalledApp[], query: string) {
  const q = clean(query);
  if (!q || /[\/\\\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(query)) return [];
  const exact = apps.filter((a) =>
    [
      a.name,
      basename(a.path),
      a.bundle,
      ...(Object.hasOwn(aliases, a.bundle) ? aliases[a.bundle] : [])
    ].some((n) => clean(n) === q)
  );
  if (exact.length || q.length < 3) return exact;
  return apps.filter((a) =>
    [a.name, basename(a.path)].some((n) => (' ' + clean(n) + ' ').includes(' ' + q + ' '))
  );
}
export const canLaunch = () =>
  os === 'darwin' &&
  !isScratchCopy() &&
  !isSandboxed() &&
  !process.env.UULI_SCAN_HOME &&
  !!readHome();

async function saved() {
  return (await (await memory()).getSetting<Grants>(setting)) ?? {};
}
export async function launchGrants() {
  const grants = await saved();
  return [...new Set([...Object.keys(grants), ...session.keys()])].flatMap((id) => {
    const g = grants[id] ?? session.get(id);
    return g ? [{ id, app: g.app, path: g.path, always: !!grants[id] }] : [];
  });
}
export async function forgetLaunch(id: string) {
  await (await memory()).mergeSetting(setting, { [id]: null });
  session.delete(id);
  record('chat.launch', { outcome: 'revoked' });
}
// Narrow matching only decides whether to skip the card. Never infer approval from a mention.
export function explicitLaunch(typed: string, app: InstalledApp, target?: string) {
  const request = typed
    .trim()
    .replace(/^(?:please |can you |could you )/i, '')
    .replace(/[?.!]$/, '');
  return [
    app.name,
    basename(app.path, '.app'),
    ...(Object.hasOwn(aliases, app.bundle) ? aliases[app.bundle] : [])
  ].some((name) => {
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

function destination(raw: string | undefined, access: AccessChoice) {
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
    if (c.path === c.homeReal || /\.(app|bundle|plugin|framework|pkg|workflow)(\/|$)/i.test(c.path))
      return null;
  } else {
    if (!info.isFile() || (info.mode & 0o111) !== 0) return null;
    if (NEVER_OPEN.test(c.path)) return null;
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
  query: string,
  path?: string,
  run = launchOnMac,
  discover = installedApps
): Promise<LiveRead> {
  const chat = turn.chat;
  const stopped = () => turn.signal.aborted || turn.closed;
  if (!chat || stopped() || turn.tools.makeIdea || asked.get(turn)?.has(clean(query)))
    return fail('blocked', 'This app request is unavailable. Do not retry it.');
  const apps = asked.get(turn) ?? new Set<string>();
  apps.add(clean(query));
  asked.set(turn, apps);
  try {
    const mem = await memory();
    async function current() {
      const access = await mem.getSetting<AccessChoice>('access');
      return access && !access.privateMode ? destination(path, access) : null;
    }
    const target = await current();
    if (!target)
      return fail('blocked', 'This target is unavailable. Check file access and the kind of file.');
    const available = matches(await discover(target.path), query);
    if (!available.length)
      return fail('blocked', 'No installed app matched. Ask for the exact application name.');
    const candidates = available.filter((a) => a.accepts);
    if (!candidates.length)
      return fail('blocked', 'macOS does not list that app as a handler for this item.');
    const allowed = async (id: string) =>
      !!session.get(id)?.chats.has(chat) || !!(await saved())[id];
    const direct = () =>
      !tainted(turn) &&
      available.length === 1 &&
      explicitLaunch(turn.typed, candidates[0], target.target);
    const auto = direct() && (await allowed(identity(candidates[0])));
    const card: { app: string; target?: string; choices: string[]; selected?: number } = {
      app: candidates.length === 1 ? candidates[0].name : query,
      choices: candidates.map((a) => a.name + ' · ' + a.path + ' (' + a.bundle + ')'),
      target: target.target
    };
    if (stopped()) return fail('declined', 'The chat ended.');
    const choice = auto
      ? { allow: true, launchScope: undefined }
      : await askLaunch(chat, card, turn.signal);
    if (!choice.allow || stopped())
      return fail('declined', 'The app request was declined or expired. Do not try again.');
    const app = candidates[card.selected ?? 0];
    const id = identity(app);
    const checked = matches(await discover(target.path), query);
    if (
      !checked.some((a) => a.accepts && identity(a) === id) ||
      (auto && (checked.length !== 1 || !(await allowed(id))))
    )
      return fail('blocked', 'The application or permission changed. Ask again before opening.');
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
      return fail('failed', 'macOS could not open the requested app or item.');
    record('chat.launch', { outcome: 'opened' });
    const receipt: LiveRead = {
      heading: 'App request',
      lines: [{ cite: 'change:app', text: 'macOS accepted the request to open or focus the app.' }],
      notes: []
    };
    const grant = { app: app.name, path: app.path };
    if (choice.launchScope === 'chat') {
      const chats = session.get(id)?.chats ?? new Set<string>();
      chats.add(chat);
      session.set(id, { ...grant, chats });
    } else if (choice.launchScope === 'always') {
      try {
        await mem.mergeSetting(setting, { [id]: grant });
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
