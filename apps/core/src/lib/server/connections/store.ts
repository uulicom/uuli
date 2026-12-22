import { memory, uuliHome } from '@uuli/memory';
import { pathList } from '@uuli/platform';
import { randomUUID } from 'node:crypto';
import { mkdir, rm, chmod } from 'node:fs/promises';
import { join } from 'node:path';
import { readSecret, saveSecret, deleteSecret } from '../secrets.ts';
import type { Account } from '../../connections.ts';
import { create } from './catalog.ts';
import type { OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';
import { z } from 'zod';
export type Vault = {
  values: Record<string, string>;
  client?: Parameters<NonNullable<OAuthClientProvider['saveClientInformation']>>[0];
  tokens?: Parameters<OAuthClientProvider['saveTokens']>[0];
  expires?: number;
};
export const key = (id: string) => ({
  service: 'ai.uuli.connection',
  account: z.uuid().parse(id),
  label: 'Uuli connection'
});
export async function vault(id: string): Promise<Vault> {
  const raw = await readSecret(key(id), { strict: true });
  if (typeof raw !== 'string') throw Error();
  return JSON.parse(raw);
}
export async function save(id: string, data: Vault) {
  if ((await saveSecret(key(id), JSON.stringify(data))) !== true) throw Error();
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
export async function accounts(id?: string) {
  return (
    await (
      await memory()
    ).db.query<Account>(
      'select * from mcp_connections ' + (id ? 'where id=$1' : 'order by kind,label'),
      id ? [id] : []
    )
  ).rows;
}
export async function add(input: unknown) {
  const { slug, kind, label, description, config, secrets } = create.parse(input);
  const id = randomUUID();
  await save(id, { values: secrets });
  try {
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
    await deleteSecret(key(id));
    throw cause;
  }
}
export async function remove(id: string) {
  const db = (await memory()).db;
  await db.query("update mcp_connections set status='disabled' where id=$1", [id]);
  if (
    (await readSecret(key(id), { strict: true })) !== null &&
    (await deleteSecret(key(id))) !== true
  )
    throw Error();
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
