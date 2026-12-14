// Resolve only the user's own fields, locally, after the AI returns the preview.
import { join } from 'node:path';
import type { AccessChoice } from '@uuli/contract';
import { IMESSAGE_DB } from '@uuli/funnel';
import { memory } from '@uuli/memory';
import { available, queryRows } from '@uuli/platform';
import { sensitiveInput } from './direct-input.ts';
import { readHome } from './homes.ts';
import { gitEmail, gitIdentity, ownName } from './writing/name.ts';

export type FormOption = { value: string; source: string };

function field(label: string) {
  const key = label
    .toLowerCase()
    .replace(/\s*\((optional|required)\)\s*$/, '')
    .replace(/[\s*:_-]/g, '')
    .replace(/^your/, '');
  if (/^(first|given)name$/.test(key)) return 'first name';
  if (/^(lastname|familyname|surname)$/.test(key)) return 'last name';
  if (/^(full)?name$/.test(key)) return 'full name';
  if (/^email(address)?$/.test(key)) return 'email address';
  if (/^(phone|mobile(phone)?|cell(phone)?|telephone|tel)(number)?$/.test(key))
    return 'phone number';
  return null;
}

// Only fixed search terms. A page cannot supply instructions to recall.
export function formRecall(labels: string[]) {
  const terms = new Set(labels.map(field).filter(Boolean));
  return terms.size ? ' My ' + [...terms].join(', ') + '.' : '';
}

const email = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;
const phone = /^\+[1-9]\d{7,14}$/;

async function sendingLines(access: AccessChoice) {
  const home = readHome();
  if (
    !home ||
    !access.deep?.messages ||
    access.sources?.messages === false ||
    !available('messages') ||
    !available('imessage')
  )
    return [];
  // Only the outgoing line. No recipients, message bodies or chat handles.
  const result = await queryRows(
    join(home, IMESSAGE_DB),
    `select destination_caller_id as line from message
      where is_from_me = 1 and is_sent = 1 and service = 'iMessage'
        and date >= (strftime('%s','now','-30 days') - 978307200) * 1000000000
        and destination_caller_id is not null
      order by rowid desc limit 200`,
    { timeoutMs: 1200 }
  );
  return result.ok ? result.rows.map((r) => r.line) : [];
}

async function accounts(access: AccessChoice) {
  const browser = !!access.sources?.browser;
  const calendar = !!access.deep?.calendar && access.sources?.calendar !== false;
  if (!browser && !calendar) return [];
  return (
    await (
      await memory()
    ).db.query<{ source: string; address: string }>(
      `select distinct source, facts->>'account' as address from nodes
     where type = 'item' and not hidden and facts->>'account' is not null
       and (($1 and source = 'browser' and kind = 'browser-profile')
         or ($2 and source = 'calendar' and kind = 'calendar'))
     order by source, address`,
      [browser, calendar]
    )
  ).rows;
}

export async function formPreview(labels: string[], values: string[], profileDefaults: boolean) {
  const fields = labels.map((label, i) =>
    profileDefaults || values[i] === '@profile' ? field(label) : null
  );
  const options: FormOption[][] = labels.map(() => []);
  const preview = values.map((v) => (v === '@profile' ? '' : v));
  if (!fields.some(Boolean)) return { values: preview };
  const access = await (await memory()).getSetting<AccessChoice>('access');
  if (!access) return { values: preview };
  const needName = fields.some((f) => f?.endsWith('name'));
  const needEmail = fields.includes('email address');
  const needPhone = fields.includes('phone number');
  const [name, lines, addresses] = await Promise.all([
    needName ? ownName().catch(() => null) : null,
    needPhone || needEmail ? sendingLines(access).catch(() => []) : [],
    needEmail ? accounts(access).catch(() => []) : []
  ]);
  let full = name;
  if (needName && !name?.includes(' ')) {
    const git = gitIdentity(access);
    if (git && (!name || git.toLowerCase().startsWith(name.toLowerCase() + ' '))) full = git;
  }
  const codeEmail = needEmail ? gitEmail(access) : null;
  const parts = full?.split(/\s+/) ?? [];
  for (const [i, key] of fields.entries()) {
    if (!key) continue;
    const list = options[i];
    function add(value: unknown, source: string) {
      if (typeof value !== 'string' || !value || value.length > 254 || sensitiveInput(value))
        return;
      if (!list.some((o) => o.value.toLowerCase() === value.toLowerCase()))
        list.push({ value, source });
    }
    if (key === 'phone number' || key === 'email address') {
      const valid = key === 'phone number' ? phone : email;
      for (const line of lines) {
        if (typeof line === 'string' && valid.test(line)) add(line, 'Recent iMessage');
      }
      if (key === 'email address') {
        if (codeEmail && email.test(codeEmail)) add(codeEmail, 'Git');
        for (const row of addresses) {
          if (email.test(row.address))
            add(row.address, row.source === 'browser' ? 'Browser profile' : 'Calendar');
        }
      }
      // No guessing from someone else's signature or picking between accounts.
      preview[i] = list.length === 1 ? list[0].value : '';
    } else if (!preview[i]) {
      if (key === 'full name') add(full, 'Your name');
      if (key === 'first name') add(parts[0], 'Your name');
      if (key === 'last name' && parts.length === 2) add(parts[1], 'Your name');
      preview[i] = list[0]?.value ?? '';
    }
  }
  return { values: preview, options };
}
