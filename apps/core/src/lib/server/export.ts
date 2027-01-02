// Export and restore with a password (docs/decisions/2026-12-01_export-with-a-password.md).
// What the user made and chose (what they told Uuli and corrected, their list, what matters to
// them, their answers, their rules and settings) goes into one file on this Mac, encrypted with
// a key made from their password, so the file is unreadable to anyone without it. Nothing leaves
// the Mac. A lost password cannot be recovered: Uuli never keeps it.
//
// The file: a small JSON header (format, version, the scrypt settings and salt, the AES-256-GCM
// nonce and tag) and the encrypted body. Restore puts every row back that is not there already,
// and re-embeds what it brings back on this Mac.
import { dayOf, type AccessChoice } from '@uuli/contract';
import { createCipheriv, createDecipheriv, randomBytes, scrypt } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { BUILTIN_GUARDRAILS } from '@uuli/funnel';
import { memory, uuliHome } from '@uuli/memory';
import { embed } from '@uuli/models';
import { FEES, restoreFees } from './ai/subscription-value.ts';
import { isScratchCopy, readHome } from './homes.ts';
import { EXPORTED_TRUTH } from './truth/sweep.ts';
import { logYou } from './you.ts';

export const EXPORT_FORMAT = 'uuli-export';
export const EXPORT_VERSION = 1;
/** scrypt settings: about 32 MB and a fraction of a second on a current Mac. */
const KDF = { N: 2 ** 15, r: 8, p: 1, keylen: 32 };
/** The shortest password Uuli accepts. */
export const MIN_PASSWORD = 8;

/** The tables an export carries, and which rows of each. */
const TABLES: { table: string; where: string }[] = [
  ...EXPORTED_TRUTH,
  { table: 'keepers', where: 'true' },
  { table: 'task_details', where: 'true' },
  { table: 'task_entries', where: 'true' },
  { table: 'cares', where: 'true' },
  { table: 'answers', where: 'true' },
  { table: 'lessons', where: 'true' },
  { table: 'guardrails', where: 'true' }
];
/** The settings the user chose. */
const SETTINGS = ['access', 'people', 'voice', 'writing-choice', 'ai-thoughts', FEES];

interface Envelope {
  format: typeof EXPORT_FORMAT;
  version: number;
  made: string;
  kdf: { name: 'scrypt'; N: number; r: number; p: number; salt: string };
  cipher: 'aes-256-gcm';
  iv: string;
  tag: string;
  data: string;
}

interface Body {
  rows: Record<string, Record<string, unknown>[]>;
  settings: Record<string, unknown>;
}

function key(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) =>
    scrypt(
      password.normalize('NFC'),
      salt,
      KDF.keylen,
      { N: KDF.N, r: KDF.r, p: KDF.p, maxmem: 64 * 1024 * 1024 },
      (e, k) => (e ? reject(e) : resolve(k))
    )
  );
}

/** Encrypts a body with the password. */
export async function seal(body: unknown, password: string, now = new Date()): Promise<string> {
  if (password.length < MIN_PASSWORD)
    throw new Error(`Use a password of at least ${MIN_PASSWORD} characters.`);
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', await key(password, salt), iv);
  const data = Buffer.concat([c.update(JSON.stringify(body), 'utf8'), c.final()]);
  const env: Envelope = {
    format: EXPORT_FORMAT,
    version: EXPORT_VERSION,
    made: now.toISOString(),
    kdf: { name: 'scrypt', N: KDF.N, r: KDF.r, p: KDF.p, salt: salt.toString('base64') },
    cipher: 'aes-256-gcm',
    iv: iv.toString('base64'),
    tag: c.getAuthTag().toString('base64'),
    data: data.toString('base64')
  };
  return JSON.stringify(env);
}

/** Decrypts a file's text. Throws a plain sentence for a wrong password or a file that is not one. */
export async function open(text: string, password: string): Promise<unknown> {
  let env: Envelope;
  try {
    env = JSON.parse(text) as Envelope;
  } catch {
    throw new Error('This is not a Uuli export.');
  }
  if (env.format !== EXPORT_FORMAT || env.cipher !== 'aes-256-gcm')
    throw new Error('This is not a Uuli export.');
  if (env.version > EXPORT_VERSION)
    throw new Error('This export was made by a newer Uuli. Update Uuli, then restore it.');
  try {
    const d = createDecipheriv(
      'aes-256-gcm',
      await key(password, Buffer.from(env.kdf.salt, 'base64')),
      Buffer.from(env.iv, 'base64'),
      { authTagLength: 16 }
    );
    d.setAuthTag(Buffer.from(env.tag, 'base64'));
    const plain = Buffer.concat([d.update(Buffer.from(env.data, 'base64')), d.final()]);
    return JSON.parse(plain.toString('utf8'));
  } catch {
    throw new Error('That password does not open this export.');
  }
}

/** Everything the export carries, unencrypted, in memory only. */
export async function exportBody(): Promise<Body> {
  const mem = await memory();
  const rows: Body['rows'] = {};
  for (const t of TABLES) {
    const r = await mem.db.query<{ row: Record<string, unknown> }>(
      `select to_jsonb(x) - 'embedding' as row from ${t.table} x where ${t.where}`
    );
    rows[t.table] = r.rows.map((x) => x.row);
  }
  const settings: Body['settings'] = {};
  for (const k of SETTINGS) {
    const v = await mem.getSetting(k);
    if (v !== null && v !== undefined) settings[k] = v;
  }
  return { rows, settings };
}

/** The default folder an export is written to. */
export const exportFolder = (): string =>
  join(isScratchCopy() ? (readHome() ?? uuliHome()) : homedir(), 'Documents');

/** Writes an encrypted export and returns its path and what it holds, by table. */
export async function writeExport(
  password: string,
  folder = exportFolder(),
  now = new Date()
): Promise<{ file: string; counts: Record<string, number> }> {
  const body = await exportBody();
  const text = await seal(body, password, now);
  await mkdir(folder, { recursive: true });
  // Repeating an export on the same day must leave the previous copy intact.
  // Claim each name in the write so concurrent exports cannot pick the same one.
  const stem = `Uuli-export-${dayOf(now)}`;
  let file: string;
  for (let copy = 1; ; copy++) {
    file = join(folder, `${stem}${copy === 1 ? '' : ' (' + copy + ')'}.uuli`);
    try {
      await writeFile(file, text, { mode: 0o600, flag: 'wx' });
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
  }
  await logYou('export', { file });
  return {
    file,
    counts: Object.fromEntries(Object.entries(body.rows).map(([t, r]) => [t, r.length]))
  };
}

/**
 * Restores an export: every row not there already comes back, settings the user chose are set,
 * and restored claims are embedded again on this Mac. Returns how many rows came back, by table.
 */
export async function restoreExport(
  from: { content?: string; path?: string },
  password: string
): Promise<Record<string, number>> {
  const text = from.content ?? (from.path ? await readFile(from.path, 'utf8') : '');
  const body = (await open(text, password)) as Body;
  const mem = await memory();
  const back: Record<string, number> = {};
  for (const t of TABLES) {
    let n = 0;
    for (const row of body.rows?.[t.table] ?? []) {
      const r = await mem.db.query(
        `insert into ${t.table} select * from jsonb_populate_record(null::${t.table}, $1::jsonb)
         on conflict do nothing`,
        [JSON.stringify(row)]
      );
      n += r.affectedRows ?? 0;
    }
    back[t.table] = n;
  }
  // A built-in category's switch comes back as the user left it, saved even on a fresh Mac.
  for (const g of body.rows?.guardrails ?? []) {
    const known = BUILTIN_GUARDRAILS.find((b) => b.id === g.id);
    if (known && g.builtin === true && typeof g.enabled === 'boolean')
      await mem.saveGuardrail({ ...known, enabled: g.enabled });
  }
  // Only the settings an export writes come back: an edited file cannot set a token or a path.
  for (const [k, v] of Object.entries(body.settings ?? {})) {
    if (!SETTINGS.includes(k)) continue;
    if (k === 'access') {
      // An older export cannot silently reconnect an AI after the user chose Private.
      const previous = await mem.getSetting<AccessChoice>('access');
      if (previous?.privateMode) continue;
      if ((v as { privateMode?: boolean })?.privateMode)
        await (await import('./remote/lifetime.ts')).pausePhones();
      await mem.mergeSetting('access', v as Record<string, unknown>);
      await (
        await import('./coordination.ts')
      ).coordinationAccessChanged(previous, await mem.getSetting<AccessChoice>('access'));
    } else if (k === FEES) await restoreFees(v);
    else await mem.setSetting(k, v);
  }
  // Restored claims and rules get their vectors again, made on this Mac.
  for (const table of ['claims', 'guardrails']) {
    const col = table === 'claims' ? 'text' : 'phrase';
    const missing = await mem.db.query<{ id: string; t: string }>(
      `select id, ${col} as t from ${table} where embedding is null${table === 'guardrails' ? ' and not builtin' : ''}`
    );
    for (let i = 0; i < missing.rows.length; i += 64) {
      const batch = missing.rows.slice(i, i + 64);
      const vs = await embed(batch.map((b) => b.t));
      for (const [j, b] of batch.entries())
        await mem.db.query(`update ${table} set embedding = $2::vector where id = $1`, [
          b.id,
          JSON.stringify(vs[j])
        ]);
    }
  }
  await logYou('restore', { tables: JSON.stringify(back) });
  return back;
}
