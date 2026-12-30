import { clearFacePreviews } from './face-cache.ts';
import { memory } from '@uuli/memory';
import { validLimit, type Limits, type TextSource } from '#lib/retention.ts';
import { clearTraces } from './chat/debug.ts';
import { inRunTurn } from './run-turn.ts';

const LIMITS = 'text-retention';
export const RESET = 'clear-memory-on-start';

export async function retention() {
  const mem = await memory();
  return {
    limits: (await mem.getSetting<Limits>(LIMITS)) ?? {},
    pending: (await mem.getSetting(RESET)) === true
  };
}

// Only install the row checks for people who set a limit. A replay must never bring
// expired words back. Keep the event id and its cursor so it stays processed.
const guard = `
create or replace function limit_text_age() returns trigger language plpgsql as $f$
declare
  origin text := split_part(new.source, '.', 1);
  days int;
  stamp timestamptz := new.at;
begin
  if tg_table_name = 'writing' then
    origin := case origin when 'documents' then 'files' when 'videos' then 'files'
      when 'commits' then 'git' when 'prompts' then 'agents' else origin end;
  end if;
  select (value ->> origin)::int into days from settings where key = 'text-retention';
  if days in (7,30,90,365) then
    if tg_table_name in ('writing','passages') then stamp := least(stamp, new.added); end if;
    if stamp < now() - days * interval '24 hours' then
      if tg_table_name = 'events' then new.body := new.body - 'text';
      else return null; end if;
    end if;
  end if;
  return new;
end $f$;`;

export function expireText(change?: { source: TextSource; days: number }) {
  return inRunTurn(async () => {
    const mem = await memory();
    const { limits } = await retention();
    if (change) {
      if (!validLimit(change.source, change.days)) throw new Error('Unknown age limit');
      if (change.days) limits[change.source] = change.days;
      else delete limits[change.source];
    }
    const entries = Object.entries(limits);
    if (!entries.length && !change) return 0;
    return mem.db.transaction(async (tx) => {
      if (change) {
        await tx.query(
          `insert into settings(key,value) values ($1,$2::jsonb) on conflict(key) do update set value=excluded.value`,
          [LIMITS, JSON.stringify(limits)]
        );
      }
      if (entries.length) await tx.exec(guard);
      for (const table of ['passages', 'writing', 'moments', 'events']) {
        await tx.exec(`drop trigger if exists expire_words on ${table}`);
        if (entries.length)
          await tx.exec(
            `create trigger expire_words before insert or update of at, ${table === 'events' ? 'body' : table === 'moments' ? 'detail' : 'text'} on ${table} for each row execute function limit_text_age()`
          );
      }
      let count = 0;
      for (const [source, days] of entries) {
        if (!validLimit(source, days) || !days) continue;
        const writing =
          source === 'files'
            ? ['documents', 'videos']
            : source === 'git'
              ? ['commits']
              : source === 'agents'
                ? ['prompts']
                : [source];
        const cutoff = new Date(Date.now() - days * 86_400_000).toISOString();
        count +=
          (
            await tx.query('delete from passages where source=$1 and least(at, added)<$2', [
              source,
              cutoff
            ])
          ).affectedRows ?? 0;
        count +=
          (
            await tx.query('delete from writing where source=any($1) and least(at, added)<$2', [
              writing,
              cutoff
            ])
          ).affectedRows ?? 0;
        count +=
          (await tx.query('delete from moments where source=$1 and at<$2', [source, cutoff]))
            .affectedRows ?? 0;
        count +=
          (
            await tx.query(
              `update events set body=body-'text' where split_part(source,'.',1)=$1 and at<$2 and body ? 'text'`,
              [source, cutoff]
            )
          ).affectedRows ?? 0;
      }
      return count;
    });
  });
}

/** Before clocks and requests start, so no earlier work can write the old memory back. */
export async function maintainMemory() {
  const mem = await memory();
  const reset = (await mem.getSetting(RESET)) === true;
  const pending = new Set((await mem.getSetting<string[]>('clear-connections')) ?? []);
  if (reset) {
    const accounts = await mem.db.query<{ id: string }>('select id from mcp_connections');
    for (const { id } of accounts.rows) pending.add(id);
  }
  if (pending.size) {
    const { remove } = await import('./connections/store.ts');
    const retry: string[] = [];
    for (const id of pending) {
      try {
        await remove(id);
      } catch {
        retry.push(id);
      }
    }
    // Keep only opaque IDs across the reset so a locked keychain can be retried.
    if (retry.length) await mem.setSetting('clear-connections', retry);
    else await mem.db.query("delete from settings where key='clear-connections'");
  }
  if (reset) {
    await clearTraces();
    let retry = false;
    try {
      clearFacePreviews();
    } catch {
      retry = true;
    }
    await mem.resetGathered({ personal: true });
    if (retry) await mem.setSetting('clear-face-previews', true);
  } else if ((await mem.getSetting('clear-face-previews')) === true) {
    try {
      clearFacePreviews();
      await mem.setSetting('clear-face-previews', false);
    } catch {
      // Never prevent startup or restore collection if a cache file is temporarily locked.
      console.error('uuli: face preview cleanup pending');
    }
  }
  await expireText();
}
