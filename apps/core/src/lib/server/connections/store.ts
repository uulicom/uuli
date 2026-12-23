import { memory, uuliHome } from '@uuli/memory';
import { pathList } from '@uuli/platform';
import { randomUUID } from 'node:crypto';
import { mkdir, rm, chmod } from 'node:fs/promises';
import { join } from 'node:path';
import { CredentialStoreUnavailable, readSecret, saveSecret, deleteSecret } from '../secrets.ts';
import type { Account } from '../../connections.ts';
import { create, oauthClient, supportedConfig } from './catalog.ts';
import type { OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';
import { z } from 'zod';
import { readWindowsVault, saveWindowsVault, removeWindowsVault } from './windows-vault.ts';
export { CredentialTooLarge } from './windows-vault.ts';
export type Vault = {
  values: Record<string, string>;
  client?: Parameters<NonNullable<OAuthClientProvider['saveClientInformation']>>[0];
  preregistered?: boolean;
  tokens?: Parameters<OAuthClientProvider['saveTokens']>[0];
  expires?: number;
};
export const key = (id: string) => ({
  service: 'ai.uuli.connection',
  account: z.uuid().parse(id),
  label: 'Uuli connection'
});
// Base64 keeps each part ASCII, without quotes or backslashes. Leave room for
// the Keychain command and names. The account UUID holds the only active pointer.
const partSize = 3200;
type Item = ReturnType<typeof key>;
// Do not carry a keyring diagnostic or credential into logs or an HTTP response.
export { CredentialStoreUnavailable };

function unavailable(): never {
  throw new CredentialStoreUnavailable();
}
async function read(item: Item) {
  const value = await readSecret(item, { strict: true }).catch(unavailable);
  if (value !== null && typeof value !== 'string') unavailable();
  return value;
}
async function write(item: Item, value: string) {
  if ((await saveSecret(item, value).catch(unavailable)) !== true) unavailable();
}
function parts(root: Item, raw: string | null) {
  if (!raw?.startsWith('parts:')) return [];
  const [, generation, count] = raw.split(':');
  z.uuid().parse(generation);
  const length = z.coerce.number().int().positive().max(10000).parse(count);
  return Array.from({ length }, (_, i) => ({
    ...root,
    account: root.account + ':' + generation + ':' + i
  }));
}
async function erase(items: Item[]) {
  for (const item of items)
    if ((await deleteSecret(item).catch(unavailable)) !== true && (await read(item)) !== null)
      unavailable();
}
async function clearVault(id: string) {
  const root = key(id);
  if (process.platform === 'win32') return removeWindowsVault(root);
  const raw = await read(root);
  // Keep the pointer until deletion finishes so removal can be retried.
  if (raw !== null) await erase([...parts(root, raw), root]);
}
export async function vault(id: string): Promise<Vault> {
  const root = key(id);
  const raw = process.platform === 'win32' ? await readWindowsVault(root) : await read(root);
  if (!raw) throw Error();
  if (raw.startsWith('{')) {
    // Older Gmail and Slack accounts stored their registered client in values.
    const data: Vault = JSON.parse(raw);
    if (!data.client && data.values.client_id && data.values.client_secret) {
      data.client = oauthClient.parse({
        client_id: data.values.client_id,
        client_secret: data.values.client_secret
      });
      data.preregistered = true;
    }
    return data;
  }
  let encoded = '';
  if (raw.startsWith('data:')) encoded = raw.slice(5);
  else {
    for (const item of parts(root, raw)) {
      const chunk = await read(item);
      if (!chunk) throw Error();
      encoded += chunk;
    }
  }
  return JSON.parse(Buffer.from(encoded, 'base64').toString('utf8'));
}
export async function save(id: string, data: Vault) {
  const root = key(id);
  if (process.platform === 'win32') return saveWindowsVault(root, JSON.stringify(data));
  const old = parts(root, await read(root));
  const encoded = Buffer.from(JSON.stringify(data)).toString('base64');
  const next =
    encoded.length <= partSize
      ? 'data:' + encoded
      : `parts:${randomUUID()}:${Math.ceil(encoded.length / partSize)}`;
  const staged: Item[] = [];
  let switching = false;
  try {
    for (const item of parts(root, next)) {
      const offset = staged.length * partSize;
      staged.push(item);
      await write(item, encoded.slice(offset, offset + partSize));
    }
    switching = true;
    await write(root, next);
  } catch (cause) {
    // A timeout can follow a successful switch. Never erase the active parts.
    if (!switching || (await read(root)) !== next) {
      await erase(staged);
      throw cause;
    }
  }
  await erase(old);
}
const path = (id: string) => join(uuliHome(), 'connections', key(id).account);
export async function environment(id: string, values: Record<string, string>) {
  const home = path(id);
  await mkdir(home, { recursive: true, mode: 0o700 });
  await chmod(home, 0o700);
  return {
    ...values,
    PATH: await pathList(),
    HOME: home,
    XDG_CONFIG_HOME: home,
    XDG_DATA_HOME: home,
    XDG_CACHE_HOME: home
  };
}
export type StoredAccount = Account & { last_synced_at: string | null };
export async function accounts(id?: string) {
  return (
    await (
      await memory()
    ).db.query<StoredAccount>(
      'select * from mcp_connections ' + (id ? 'where id=$1' : 'order by kind,label'),
      id ? [id] : []
    )
  ).rows;
}
export async function add(input: unknown) {
  const { slug, kind, label, description, config, secrets, client } = create.parse(input);
  if (!supportedConfig(config)) throw Error();
  const id = randomUUID();
  try {
    await save(id, { values: secrets, client, preregistered: !!client });
    await (
      await memory()
    ).db.query(
      "insert into mcp_connections(id,slug,kind,label,description,transport,config,status) values($1,$2,$3,$4,$5,$6,$7,'needs_auth')",
      [
        id,
        slug,
        kind,
        label,
        description,
        'url' in config ? 'remote' : 'stdio',
        JSON.stringify(config)
      ]
    );
    return id;
  } catch (cause) {
    await clearVault(id);
    throw cause;
  }
}
export async function remove(id: string) {
  const db = (await memory()).db;
  await db.query("update mcp_connections set status='disabled' where id=$1", [id]);
  await clearVault(id);
  await rm(path(id), { recursive: true, force: true });
  await db.transaction(async (tx) => {
    await tx.query(
      "update settings set value=jsonb_set(value,'{mcp}',(value->'mcp')-$1::text) where key like 'folder-defaults:%' and value->'mcp' ? $1",
      [id]
    );
    await tx.query('delete from settings where key like $1', ['connection-write:' + id + ':%']);
    await tx.query('delete from mcp_connections where id=$1', [id]);
  });
}
