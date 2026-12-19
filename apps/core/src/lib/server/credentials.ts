import { privateVariable } from '../chats/development.ts';
import { randomUUID } from 'node:crypto';
import { openSync, constants, readFileSync, fstatSync, closeSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { sensitiveInput } from './direct-input.ts';
import { localName } from './ai/page.ts';
import { memory } from '@uuli/memory';
import { readSecret, saveSecret, deleteSecret } from './secrets.ts';
import { listFolders } from './chat-folders.ts';
import { logApproval } from './approval-history.ts';
import {
  validCliTarget,
  registryAddress,
  services,
  type Credential,
  type Service,
  type CredentialChoice
} from '../credentials.ts';

const key = 'project-credentials-v1';
const item = (id: string) => ({ service: 'ai.uuli.project.dev', account: id });
// Preserve early Dev grants at exactly their original registry and package scopes.
// No credentials are moved, read or reissued when the settings page opens.
export const credentials = async (): Promise<Credential[]> => {
  const rows = (await (await memory()).getSetting<Credential[]>(key)) ?? [];
  return rows.map((row) =>
    String(row.service) === 'fontawesome' && !row.target
      ? {
          ...row,
          service: 'npm',
          target: 'https://npm.fontawesome.com/',
          packageScopes: ['@fortawesome', '@awesome.me']
        }
      : row
  );
};
export async function context(chat: string) {
  const { rows } = await (
    await memory()
  ).db.query<{ folder_id: string | null }>(
    'select folder_id from chats where id=$1 and archived_at is null',
    [chat]
  );
  if (!rows[0]) return null;
  const folders = await listFolders();
  const path: { id: string; name: string }[] = [];
  let parent = rows[0].folder_id;
  while (parent) {
    const f = folders.find((x) => x.id === parent);
    if (!f || path.some((x) => x.id === parent)) return null;
    path.push({ id: f.id, name: f.name });
    parent = f.parent_id;
  }
  return { chat, path, stamp: path.map((x) => x.id).join('/') };
}
type Context = NonNullable<Awaited<ReturnType<typeof context>>>;
export function resolveCredential(
  rows: Credential[],
  service: Service,
  ctx: Context,
  target?: string
) {
  const options = rows.filter((r) => r.service === service && r.target === target);
  const exact = options.find((r) => r.chat === ctx.chat && r.chatPath === ctx.stamp);
  if (exact) return exact;
  for (const [i, f] of ctx.path.entries()) {
    const match = options.find((r) => r.folder === f.id && (!i || r.children));
    if (match) return match;
  }
  return undefined;
}

export function validTarget(service: Service, target?: string) {
  if (service === 'preview') return !!target && privateVariable(target);
  if (service === 'cli') return validCliTarget(target);
  if (service === 'api') {
    if (
      typeof target !== 'string' ||
      target.length > 500 ||
      !/^(Bearer|Token|X-API-Key) https:\/\/[a-z0-9.-]+\.[a-z]{2,}\/[\w.\/~-]*$/.test(target)
    )
      return false;
    try {
      const raw = target.split(' ')[1];
      const url = new URL(raw);
      return raw === url.href && !localName(url.hostname);
    } catch {
      return false;
    }
  }
  if (service === 'npm' && typeof target === 'string')
    return registryAddress(target) === target && !localName(new URL(target).hostname);
  return false;
}
// Only the exact user-level registry entry, on an explicit import. Never parse a project or shell file.
function importRegistryToken(registry: string) {
  const fd = openSync(
    join(homedir(), '.npmrc'),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
  );
  try {
    const s = fstatSync(fd);
    if (!s.isFile() || s.size > 65536 || s.uid !== process.getuid?.()) return;
    const key = registry.slice('https:'.length) + ':_authToken';
    const matches = readFileSync(fd, 'utf8')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.slice(0, line.indexOf('=')).trim() === key);
    if (matches.length !== 1) return;
    const value = matches[0].slice(matches[0].indexOf('=') + 1).trim();
    return /^[a-zA-Z0-9._~+\/=-]+$/.test(value) ? value : undefined;
  } finally {
    closeSync(fd);
  }
}
export function validChoice(service: Service, c: CredentialChoice | undefined) {
  if (!c || typeof c !== 'object' || !['once', 'chat', 'folder'].includes(c.scope)) return false;
  if (c.scope === 'folder' && typeof c.folder !== 'string') return false;
  if (service === 'preview' && (c.scope !== 'folder' || c.children)) return false;
  if (c.source === 'saved') return typeof c.id === 'string';
  if (c.source !== 'npm' && c.source !== 'new') return false;
  if (
    typeof c.label !== 'string' ||
    !c.label.trim() ||
    sensitiveInput(c.label) ||
    c.label.length > 48 ||
    /[\p{C}]/u.test(c.label)
  )
    return false;
  if (c.source === 'npm') return service === 'npm';
  return (
    typeof c.token === 'string' &&
    /^[\x21-\x7e]{6,2048}$/.test(c.token) &&
    !c.label.includes(c.token)
  );
}
let pending = Promise.resolve();
function locked<T>(fn: () => Promise<T>) {
  const next = pending.then(fn);
  pending = next.then(
    () => {},
    () => {}
  );
  return next;
}
export async function saveBinding(
  service: Service,
  c: CredentialChoice,
  ctx?: Context,
  stillValid: () => boolean = () => true,
  target?: string,
  reconnect?: Credential
) {
  return locked(async () => {
    if (
      !Object.hasOwn(services, service) ||
      !validTarget(service, target) ||
      !validChoice(service, c)
    )
      return;
    const list = await credentials();
    if (
      reconnect &&
      (!ctx ||
        reconnect.keychain ||
        reconnect.target !== target ||
        reconnect.service !== service ||
        resolveCredential(list, service, ctx, target)?.id !== reconnect.id ||
        c.source === 'saved')
    )
      return;
    const previous =
      c.source === 'saved'
        ? list.find((r) => r.id === c.id && r.service === service && r.target === target)
        : undefined;
    if (
      c.source === 'saved' &&
      (!previous?.keychain || (ctx && (previous.folder || previous.chat)))
    )
      return;
    if (c.scope === 'chat' && !ctx) return;
    const folder = c.scope === 'folder' ? c.folder : undefined;
    if (
      c.scope === 'folder' &&
      (!folder || !(ctx?.path ?? (await listFolders())).some((x) => x.id === folder))
    )
      return;
    if (ctx && folder && ctx.path[0]?.id !== folder && !c.children) return;
    const row: Credential = {
      id: previous?.id ?? randomUUID(),
      service,
      target,
      keychain: true,
      ...((previous ?? reconnect)?.packageScopes
        ? { packageScopes: (previous ?? reconnect)?.packageScopes }
        : {}),
      label: previous?.label ?? c.label!.trim(),
      ...(folder ? { folder, children: c.children === true } : {}),
      ...(c.scope === 'chat' && ctx ? { chat: ctx.chat, chatPath: ctx.stamp } : {})
    };
    if (
      list.some(
        (r) =>
          r.id !== row.id &&
          r.id !== reconnect?.id &&
          r.service === service &&
          r.target === target &&
          ((folder && r.folder === folder) ||
            (row.chat && r.chat === row.chat) ||
            r.label.toLowerCase() === row.label.toLowerCase())
      )
    )
      return;
    const valid = async () =>
      (!ctx || (await context(ctx.chat))?.stamp === ctx.stamp) && stillValid();
    if (!(await valid())) return;
    if (!previous) {
      const token = c.source === 'npm' ? importRegistryToken(target!) : c.token;
      if (
        !token ||
        target?.includes(token) ||
        !validChoice(service, { ...c, source: 'new', token })
      )
        return;
      if (
        (await saveSecret(
          { ...item(row.id), label: 'Uuli Dev · ' + services[service] + ' · ' + row.label },
          token
        )) !== true
      )
        return;
    }
    let kept = false;
    try {
      if (!(await valid())) return;
      if (
        !ctx &&
        !(await logApproval(
          null,
          `credential:${service}`,
          c.scope === 'once' && previous ? 'revoked' : 'allowed',
          folder ? 'folder' : 'once'
        ))
      )
        return;
      await (
        await memory()
      ).setSetting(key, [...list.filter((x) => x.id !== row.id && x.id !== reconnect?.id), row]);
      kept = true;
      return row;
    } finally {
      if (!kept && !previous) await deleteSecret(item(row.id));
    }
  });
}
export async function removeCredential(id: string) {
  return locked(async () => {
    const list = await credentials();
    const row = list.find((x) => x.id === id);
    if (!row) return false;
    const mem = await memory();
    await mem.setSetting(key, [
      ...list.filter((x) => x.id !== id),
      {
        id,
        service: row.service,
        target: row.target,
        label: row.label,
        packageScopes: row.packageScopes
      }
    ]);
    await logApproval(null, `credential:${row.service}`, 'revoked', 'always');
    if (
      (await deleteSecret(item(id))) !== true &&
      (await readSecret(item(id), { strict: true })) !== null
    )
      return false;
    await mem.setSetting(
      key,
      list.filter((x) => x.id !== id)
    );
    return true;
  });
}
export async function readBoundSecret(row: Credential) {
  const value = await readSecret(item(row.id));
  return typeof value === 'string' && /^[\x21-\x7e]{6,2048}$/.test(value) ? value : null;
}
