import { zonedClockParts } from '@uuli/contract';
import { memory } from '@uuli/memory';
import { telemetryTarget } from './telemetry-release.ts';
import { postActivity } from './ai/telemetry-upload.ts';

function mode() {
  if (process.env.UULI_SCAN_HOME || process.env.UULI_TELEMETRY_URL) return 'off';
  if (['fresh', 'daily'].includes(process.env.VITE_UULI_DESKTOP_DEV ?? '')) return 'preview';
  // Independent release gate. Existing installations never inherit the onboarding default.
  return process.env.UULI_DAILY_COUNT === 'enabled' && telemetryTarget()?.channel === 'stable'
    ? 'live'
    : 'off';
}
// The dashboard can open while the first reveal is still being prepared.
const eligible = `exists(select 1 from settings where key='access' and value->>'privateMode' is distinct from 'true')
  and exists(select 1 from (select onboarding_beat from reveals order by created_at desc limit 1) latest
    where onboarding_beat is null)`;

export async function dailyNotice() {
  const channel = mode();
  if (channel === 'off') return null;
  const db = await memory();
  const result = await db.db.query(
    `select 1 where not exists(select 1 from settings where key='dailyCount') and ${eligible}`
  );
  return result.rows.length ? channel : null;
}

export async function answerDailyNotice(enabled: boolean) {
  if (mode() === 'off') return false;
  const db = await memory();
  // An older window cannot override a decision already made elsewhere.
  const result = await db.db.query(
    `insert into settings(key,value) select 'dailyCount',$1::jsonb where ${eligible}
     on conflict(key) do nothing returning key`,
    [JSON.stringify(enabled)]
  );
  return result.rows.length === 1;
}

export async function dailyStatus() {
  const db = await memory();
  const value = await db.getSetting<boolean>('dailyCount');
  return {
    mode: mode(),
    enabled: value === true,
    fresh: value === null && (await db.getSetting('access')) === null,
    today: (await db.getSetting<string>('dailyCountDay')) === zonedClockParts(Date.now(), 'UTC').day
  };
}
async function allowed() {
  const db = await memory();
  const access = await db.getSetting<{ privateMode?: boolean }>('access');
  return !!access && !access.privateMode;
}
export async function setDaily(enabled: boolean, initial: boolean) {
  const db = await memory();
  if (mode() === 'off' || (enabled && !initial && !(await allowed()))) return false;
  if (initial) {
    const result = await db.db.query(
      `insert into settings(key,value)
       select 'dailyCount',$1::jsonb
       where not exists(select 1 from settings where key='access')
       and ($1::jsonb='false'::jsonb or exists(
         select 1 from settings where key='onboarding-draft'
         and value @> '{"mode":"connected","daily":true,"scanning":true}'::jsonb
       ))
       on conflict(key) do nothing returning key`,
      [JSON.stringify(enabled)]
    );
    return result.rows.length === 1;
  }
  await db.setSetting('dailyCount', enabled);
  return true;
}
export async function countDay(now = new Date()) {
  const channel = mode();
  if (channel === 'off' || !(await allowed())) return false;
  const db = await memory();
  // Claim before sending, even offline. Restart, clock rollback and concurrent windows cannot replay it.
  const day = zonedClockParts(now, 'UTC').day;
  const result = await db.db.query(
    `insert into settings(key,value)
 select 'dailyCountDay',$1::jsonb where exists(select 1 from settings where key='dailyCount' and value='true'::jsonb)
 on conflict(key) do update set value=excluded.value where settings.value < excluded.value returning key`,
    [JSON.stringify(day)]
  );
  if (!result.rows.length) return false;
  if (channel === 'live')
    await postActivity(
      async () => mode() === 'live' && (await allowed()) && (await dailyStatus()).enabled
    );
  return true;
}
