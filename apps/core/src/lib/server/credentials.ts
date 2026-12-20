import { installedMac } from './homes.ts';
import { cliTarget } from '../credentials.ts';
import { actionSpec, type ActionInput } from '../cli-actions.ts';
import { privateVariable } from '../chats/development.ts';
import { createHash, randomUUID } from 'node:crypto';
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
  cliVariable,
  validExecutable,
  type CliSettings,
  accountVariable,
  validCliTarget,
  registryAddress,
  services,
  type Credential,
  type Service,
  type CredentialChoice
} from '../credentials.ts';

const key = 'project-credentials-v1';
const item = (id: string) => ({
  service: installedMac() ? 'ai.uuli.project' : 'ai.uuli.project.dev',
  account: id
});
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
    if (previous?.variables) return;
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
    await logApproval(row.chat ?? null, `credential:${row.service}`, 'revoked', 'always');
    for (const action of row.actions ?? [])
      await logApproval(null, `cli:${action.kind}`, 'revoked', 'folder');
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
// Serialize changes with Keychain bindings. Replacing or moving a binding
// discards its grant IDs, even if its label and executable are unchanged.
export async function changeCliAction(
  id: string,
  folder: string,
  project: string,
  input?: ActionInput,
  revoke?: string
) {
  return locked(async () => {
    const list = await credentials();
    const row = list.find((r) => r.id === id);
    if (!row?.keychain || row.service !== 'cli' || !row.target || !folder || row.folder !== folder)
      return false;
    const actions = row.actions ?? [];
    if (revoke) {
      const old = actions.find((a) => a.id === revoke);
      if (!old) return false;
      if (!(await logApproval(null, `cli:${old.kind}`, 'revoked', 'folder'))) return false;
      row.actions = actions.filter((a) => a !== old);
    } else {
      if (
        !input ||
        !actionSpec(row.target, input) ||
        row.variables?.some(
          (n) => n !== cliTarget(row.target)[1] && n !== accountVariable(row.target)
        ) ||
        (accountVariable(row.target) && !row.accountHash) ||
        sensitiveInput(input.destination, input.directory)
      )
        return false;
      const { projectRoot, actionPin } = await import('./live/cli-trust.ts');
      const root = await projectRoot(folder, project);
      const pin = root && actionPin(root, root, row.target, input, row.accountHash);
      if (!pin || actions.some((a) => a.pin === pin)) return false;
      const { kind, destination, directory } = input;
      if (!(await logApproval(null, `cli:${kind}`, 'allowed', 'folder'))) return false;
      row.actions = [...actions, { id: randomUUID(), kind, destination, directory, pin, project }];
    }
    await (await memory()).setSetting(key, list);
    return true;
  });
}
export async function readBoundSecret(row: Credential) {
  const value = await readSecret(item(row.id));
  return typeof value === 'string' && /^[\x21-\x7e]{6,2048}$/.test(value) ? value : null;
}

// The database holds the names. Keychain holds the complete set in one item.
// A new item ID invalidates pending uses and action grants on every edit.
function validValue(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && !/[\p{C}\p{Zl}\p{Zp}]/u.test(value);
}
export async function readCliVariables(row: Credential) {
  if (row.service !== 'cli' || !row.target) return null;
  const [tool, name] = cliTarget(row.target);
  if (!validExecutable(tool)) return null;
  if (!row.variables) {
    const secret = await readBoundSecret(row);
    return secret && validCliTarget(row.target) ? { [name]: secret } : null;
  }
  try {
    const raw = await readSecret(item(row.id));
    if (typeof raw !== 'string') return null;
    const values = JSON.parse(raw);
    if (
      !Array.isArray(values) ||
      !row.variables.includes(name) ||
      values.length !== row.variables.length ||
      !values.every(validValue) ||
      !row.variables.every(cliVariable)
    )
      return null;
    const env: Record<string, string> = Object.fromEntries(
      row.variables.map((n, i) => [n, values[i]])
    );
    if (row.accountHash) {
      const id = env[accountVariable(row.target)];
      if (!id || createHash('sha256').update(id).digest('hex') !== row.accountHash) return null;
    }
    return env;
  } catch {
    return null;
  }
}

export async function saveCliVariables(
  c: CliSettings,
  approvedCard?: () => Promise<boolean>,
  savedId?: (id: string) => void,
  approvedRoot?: string
) {
  return locked(async () => {
    if (
      !c ||
      !validExecutable(c.executable) ||
      typeof c.label !== 'string' ||
      !c.label.trim() ||
      c.label.length > 48 ||
      /\p{C}/u.test(c.label) ||
      sensitiveInput(c.label) ||
      c.executable.split('/').some((part) => sensitiveInput(part)) ||
      typeof c.folder !== 'string' ||
      (!c.folder && !(approvedCard && c.chat)) ||
      typeof c.children !== 'boolean' ||
      (c.chat !== undefined && (typeof c.chat !== 'string' || !c.chat || c.children)) ||
      !Array.isArray(c.variables) ||
      !c.variables.length ||
      !c.variables.every((v) => v && cliVariable(v.name))
    )
      return false;
    const names = c.variables.map((v) => v.name);
    if (new Set(names).size !== names.length || names.some((n) => sensitiveInput(n))) return false;
    const ctx = c.chat ? await context(c.chat) : null;
    if (
      c.chat
        ? !ctx || (ctx.path[0]?.id ?? '') !== c.folder
        : !(await listFolders()).some((f) => f.id === c.folder)
    )
      return false;
    const list = await credentials();
    const previous = list.find((r) => r.id === c.id);
    const same = (r: Credential) =>
      r.service === 'cli' &&
      cliTarget(r.target)[0] === c.executable &&
      (c.chat ? r.chat === c.chat && r.chatPath === ctx?.stamp : r.folder === c.folder);
    if (c.id && (!previous || !same(previous))) return false;
    if (list.some((r) => r !== previous && same(r))) return false;
    const kept =
      previous && c.variables.some((v) => v.value === undefined)
        ? await readCliVariables(previous)
        : null;
    const values = c.variables.map((v) => (v.value === undefined ? kept?.[v.name] : v.value));
    if (
      !values.every(validValue) ||
      values.some(
        (v) => v.length >= 6 && [c.label, c.executable, ...names].some((n) => n.includes(v))
      )
    )
      return false;
    const primary = names.find((n) => validCliTarget(c.executable + ' ' + n)) ?? names[0];
    const target = c.executable + ' ' + primary;
    const index = names.indexOf(accountVariable(target));
    if (index >= 0 && !/^[0-9a-f]{32}$/i.test(values[index])) return false;
    let localPin: string | undefined;
    const { folderDefaults } = await import('./folder-defaults.ts');
    const source =
      approvedRoot ?? (c.folder ? (await folderDefaults(c.folder)).project : undefined);
    const root = source?.replace(/^~\//, homedir() + '/').replace(/\/$/, '');
    if (
      (root && c.executable.startsWith(root + '/')) ||
      previous?.projectToolPin ||
      c.executable.includes('/node_modules/')
    ) {
      if (!root) return false;
      const { projectToolPin } = await import('./live/cli-trust.ts');
      localPin = projectToolPin(c.executable, root);
      if (!localPin) return false;
    }
    const row: Credential = {
      id: randomUUID(),
      label: c.label.trim(),
      service: 'cli',
      ...(localPin ? { projectToolPin: localPin } : {}),
      keychain: true,
      target,
      variables: names,
      ...(index >= 0
        ? { accountHash: createHash('sha256').update(values[index]).digest('hex') }
        : {}),
      ...(ctx
        ? { chat: ctx.chat, chatPath: ctx.stamp }
        : { folder: c.folder, children: c.children })
    };
    const value = JSON.stringify(values);
    if (
      (await saveSecret(
        { ...item(row.id), label: 'Uuli Dev · Command line tool · ' + row.label },
        value
      )) !== true
    )
      return false;
    let saved = false;
    try {
      if ((await readSecret(item(row.id))) !== value) return false;
      if (ctx && (await context(ctx.chat))?.stamp !== ctx.stamp) return false;
      // The private card was audited at answer time. Check its context again after Keychain access.
      if (
        approvedCard
          ? !(await approvedCard())
          : !(await logApproval(
              ctx?.chat ?? null,
              'credential:cli',
              'allowed',
              ctx ? 'chat' : 'folder'
            ))
      )
        return false;
      await (await memory()).setSetting(key, [...list.filter((r) => r !== previous), row]);
      saved = true;
    } finally {
      if (!saved) await deleteSecret(item(row.id));
    }
    savedId?.(row.id);
    if (previous) {
      await deleteSecret(item(previous.id));
      for (const action of previous.actions ?? [])
        await logApproval(null, `cli:${action.kind}`, 'revoked', 'folder');
    }
    return true;
  });
}
