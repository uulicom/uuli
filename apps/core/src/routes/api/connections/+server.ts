import { error, json } from '@sveltejs/kit';
import { memory } from '@uuli/memory';
import { z } from 'zod';
import { folderKey, resolvedFolder } from '#lib/server/folder-defaults.ts';
import {
  accounts,
  add,
  CredentialStoreUnavailable,
  remove,
  save,
  vault,
  CredentialTooLarge
} from '#lib/server/connections/store.ts';
import { run, stop, serial } from '#lib/server/connections/hub.ts';
import { oauthClient, supportedConfig } from '#lib/server/connections/catalog.ts';
import { localUrl } from '#lib/server/live/turn.ts';
import { SignIn } from '#lib/server/connections/oauth.ts';
import { macDesktop, installedWindows, installedLinux } from '#lib/server/homes.ts';
import { record } from '#lib/server/diagnostics.ts';
import { draft, slug, keys } from '#lib/connections.ts';
import type { FolderDefaults } from '#lib/chats/models.ts';

export async function GET() {
  const db = (await memory()).db;
  const folders = (
    await db.query<{
      id: string;
      name: string;
      parent_id: string | null;
      mcp: FolderDefaults['mcp'];
    }>(
      "select f.id,f.name,f.parent_id,f.position,f.created_at,s.value->'mcp' as mcp from chat_folders f left join settings s on s.key='folder-defaults:'||f.id order by f.position, f.created_at"
    )
  ).rows;
  return json(
    {
      redirectUrl: new URL('/api/connections/callback', localUrl()).href,
      accounts: await accounts(),
      folders: await Promise.all(
        folders.map(async (f) => ({
          ...f,
          resolved: (await resolvedFolder(db, f.id)).grants
        }))
      )
    },
    { headers: { 'cache-control': 'no-store' } }
  );
}
export async function POST({ request }) {
  if (!macDesktop() && !installedWindows() && !installedLinux()) error(403);
  const body = await request.json();
  const parsed = z
    .enum(['create', 'sync', 'remove', 'bind', 'override', 'rename', 'auth'])
    .safeParse(body?.action);
  if (!parsed.success) error(400);
  const operation = parsed.data;
  const start = Date.now();
  let ok = false;
  let failure = 400;
  try {
    const db = (await memory()).db;
    const id = operation === 'create' ? await add(body.account) : z.uuid().parse(body.id);
    if (operation !== 'create' && operation !== 'sync') {
      await serial(id, async () => {
        const [a] = await accounts(id);
        if (!a || (operation !== 'remove' && !supportedConfig(a.config))) throw Error();
        if (operation === 'remove') {
          await stop(id);
          await remove(id);
        }
        if (operation === 'bind') {
          const folder = z.string().min(1).parse(body.folder);
          const access = z.enum(['inherit', 'off', 'read', 'write']).parse(body.access);
          await db.transaction(async (tx) => {
            if (
              !(await tx.query('select id from chat_folders where id=$1 for update', [folder])).rows
                .length
            )
              throw Error();
            const name = folderKey(folder);
            const d =
              (
                await tx.query<{ value: FolderDefaults }>(
                  'select value from settings where key=$1 for update',
                  [name]
                )
              ).rows[0]?.value ?? {};
            // Invalidate remembered writes, including inherited ones, after any binding change.
            await tx.query('update mcp_connections set updated_at=now() where id=$1', [id]);
            await tx.query('delete from settings where key like $1', [
              'connection-write:' + id + ':%'
            ]);
            d.mcp ??= {};
            if (access === 'inherit') delete d.mcp[id];
            else d.mcp[id] = access;
            await tx.query(
              'insert into settings(key,value) values($1,$2) on conflict(key) do update set value=excluded.value',
              [name, JSON.stringify(d)]
            );
          });
        }
        if (operation === 'rename')
          await db.query(
            'update mcp_connections set label=$2,slug=$3,updated_at=now() where id=$1',
            [id, draft.shape.label.parse(body.label), slug.parse(body.slug)]
          );
        if (operation === 'override') {
          const tool = a.tools.find((t) => t.name === body.tool);
          if (!tool) throw Error();
          tool.accessOverride = z
            .enum(['read', 'write'])
            .optional()
            .parse(body.access || undefined);
          await db.query('update mcp_connections set tools=$2,updated_at=now() where id=$1', [
            id,
            JSON.stringify(a.tools)
          ]);
        }
        if (operation === 'auth') {
          const values = z
            .record(
              z.string(),
              z
                .string()
                .min(1)
                .regex(/^[^\r\n\0]*$/)
            )
            .parse(body.values);
          if (
            keys(a.config).length !== Object.keys(values).length ||
            !keys(a.config).every((k) => Object.hasOwn(values, k))
          )
            throw Error();
          await stop(id);
          if ('auth' in a.config && a.config.auth === 'oauth') {
            const client = oauthClient.optional().parse(body.client);
            const prior = client ? undefined : await vault(id);
            await save(id, {
              values,
              client: client ?? prior?.client,
              preregistered: !!client || prior?.preregistered
            });
          } else await save(id, { values });
          await db.query(
            "update mcp_connections set status='needs_auth',updated_at=now() where id=$1",
            [id]
          );
        }
      });
    }
    if (['create', 'sync', 'auth'].includes(operation)) {
      try {
        await run(id);
      } catch (e) {
        if (e instanceof SignIn && e.link) {
          ok = true;
          return json({ id, link: e.link }, { headers: { 'cache-control': 'no-store' } });
        }
        failure = 502;
        if (operation === 'create')
          await serial(id, async () => {
            await stop(id);
            await remove(id);
          });
        throw e;
      }
    }
    ok = true;
    return json({ id });
  } catch (cause) {
    if (cause instanceof CredentialTooLarge) error(413);
    if (cause instanceof CredentialStoreUnavailable) error(503);
    if ((cause as { code?: string })?.code === '23505') error(409);
    error(failure);
  } finally {
    record('connection.action', { operation, ok, ms: Date.now() - start });
  }
}
