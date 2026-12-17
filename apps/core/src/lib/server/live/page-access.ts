import { memory } from '@uuli/memory';
import { record } from '../diagnostics.ts';

const key = (profile: string) => 'web-pages:' + profile;
export type PageScope = 'chat' | 'always';

export async function pageAccess(profile: string, chat?: string): Promise<PageScope | undefined> {
  const saved = await (await memory()).getSetting<Record<string, boolean>>(key(profile));
  if (saved?.all === true) return 'always';
  if (chat && saved?.['chat:' + chat] === true) return 'chat';
}

// A profile grant replaces individual chat grants so revoking it restores the prompts.
export async function allowPages(
  profile: string,
  chat: string,
  scope: PageScope,
  pending: () => boolean
) {
  const db = (await memory()).db;
  if (!pending()) return false;
  const saved = await db
    .transaction(async (tx) => {
      if (!pending()) return false;
      const row = await tx.query('select 1 from chats where id=$1 for update', [chat]);
      if (!row.rows.length || !pending()) return false;
      await tx.query(
        `insert into settings (key,value) values ($1,$2::jsonb)
       on conflict (key) do update set value=case when excluded.value ? 'all' then excluded.value
       when settings.value ? 'all' then settings.value else settings.value || excluded.value end`,
        [
          key(profile),
          JSON.stringify(scope === 'always' ? { all: true } : { ['chat:' + chat]: true })
        ]
      );
      if (!pending()) throw new Error('Page permission expired');
      return true;
    })
    .catch(() => false);
  record('chat.pagePermission', { scope, outcome: saved ? 'saved' : 'missed' });
  return saved;
}

export async function revokePages(profile: string, chat: string | undefined, scope: PageScope) {
  const db = (await memory()).db;
  const result =
    scope === 'always'
      ? await db.query("delete from settings where key=$1 and value ? 'all' returning key", [
          key(profile)
        ])
      : await db.query(
          'update settings set value=value - $2::text where key=$1 and value ? $2 returning key',
          [key(profile), 'chat:' + chat]
        );
  const ok = !!result.rows.length;
  record('chat.pagePermission', { scope, outcome: ok ? 'revoked' : 'missed' });
  return ok;
}
