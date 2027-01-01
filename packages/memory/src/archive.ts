// Local recovery rehearsal only. No profile path, account, upload, or live restore.
import { constants } from 'node:fs';
import { open as createFile, link, unlink } from 'node:fs/promises';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { promisify } from 'node:util';
import { gzip, gunzip } from 'node:zlib';
import type { Db, Tx } from './db.ts';
import { Memory } from './index.ts';

const compress = promisify(gzip);
const decompress = promisify(gunzip);
const version = Buffer.from('Uuli logical archive 1\n');
const limit = 64 * 1024 * 1024;
const tagBytes = 16;
const nonceBytes = 12;

// Fixed fields prevent new columns from silently entering recovery. Parents precede children.
// Operational settings, provider connections, execution state and approvals stay out.
const fields = {
  guardrails:
    'id kind phrase category builtin enabled created_at also audience people stand_in exceptions related groups ai screens may_say words dropped',
  settings: 'key value',
  chat_folders: 'id name position created_at parent_id',
  chats:
    'id title created_at updated_at archived_at folder_id title_private title_renamed interacted last_viewed_at',
  chat_messages:
    'id chat_id role text created_at inbox_unread cites refs reaction failed others_read',
  chat_attachments: 'message_id position_in_message marker body png',
  chat_questions: 'id source provider questions created_at',
  saved_artifacts: 'id chat_id line title source live saved revision data',
  keepers:
    'id kind title detail who app conversation due due_text subject status confidence evidence history found checked ask_again sorter committed reply reply_at reply_id not_replies added catchup title_by aim channel reason about about_key quiet_until due_day person rests_on waiting_on event_ref quote unsure',
  task_details: 'item_id priority started',
  task_entries: 'item_id id note created',
  cares:
    'id area statement question who evidence score status answer your_words skips ask_after by found updated answered every_days last_done last_seen rest_until words_claim',
  answers: 'item value at',
  lessons: 'id kind key text why effect count status at undone_at',
  claims:
    'id subject about slot value text words words_by source origin force bound status said_at valid_from valid_to over question confidence evidence receipts seq handle keys',
  open_brain_rows: 'key claim_id base pending independent',
  claim_links: 'from_id to_id kind',
  agents:
    'id name slug scope folder_id builtin created_at updated_at role icon summary instructions target personality deleted_at',
  workflows:
    'id name slug scope folder_id builtin created_at updated_at description stages soft_token_alert',
  reveals: 'id run_id created_at payload onboarding_beat',
  app_history: 'id start_at end_at bundle app',
  calendar_ahead:
    'id series title at end_at all_day day calendar location invited cancelled people read_at node',
  moments: 'id at source app kind title detail who conversation from_me minutes created_at',
  events: 'seq id at seen source kind handles body',
  nodes:
    'id type source kind key label text bucket weight at facts tokens fingerprint hidden category first_seen last_seen',
  edges: 'src dst kind weight',
  passages: 'id source kind item title text at from_me who conversation app added url',
  writing:
    'id source register text origin words at added app conversation conversation_name is_group from_me native_id'
};
type Table = keyof typeof fields;
const tables = Object.keys(fields) as Table[];

// Expose a copy for the schema coverage test. Never accept table names from an archive.
export function archiveColumns() {
  return Object.fromEntries(tables.map((table) => [table, fields[table].split(' ')]));
}
const names = (t: Table) =>
  fields[t]
    .split(' ')
    .map((c) => '"' + c + '"')
    .join(',');
const settingFilter = "key in ('text-retention','forgotten-at','reset-floors','calendar-ahead')";
const condition = (table: Table) => (table === 'settings' ? ' where ' + settingFilter : '');
const check = (ok: boolean) => {
  if (!ok) throw Error('Invalid or incomplete recovery archive.');
};

// Compress before encryption. Bind each block to a random archive, ordinal and expected
// table. An authenticated empty page ends each table, including the final one.
function seal(key: Buffer, header: Buffer, ordinal: number, table: Table, plain: Buffer) {
  const nonce = randomBytes(nonceBytes);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(Buffer.concat([header, Buffer.from(ordinal + '/' + table)]));
  return Buffer.concat([nonce, cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
}
function open(key: Buffer, header: Buffer, ordinal: number, table: Table, block: Buffer) {
  check(block.length >= nonceBytes + tagBytes && block.length <= limit + 1024 * 1024);
  const cipher = createDecipheriv('aes-256-gcm', key, block.subarray(0, nonceBytes));
  cipher.setAAD(Buffer.concat([header, Buffer.from(ordinal + '/' + table)]));
  cipher.setAuthTag(block.subarray(-tagBytes));
  return Buffer.concat([cipher.update(block.subarray(nonceBytes, -tagBytes)), cipher.final()]);
}

// Caller owns the 32-byte secret and the local encrypted blocks. No persistent key here.
export async function snapshot(db: Db, key: Buffer) {
  check(key.length === 32);
  const header = Buffer.concat([version, randomBytes(16)]);
  const blocks: Buffer[] = [header];
  let size = header.length + 4;
  const append = (block: Buffer) => {
    size += block.length + 4;
    check(size <= maxFileBytes && blocks.length < maxBlocks);
    blocks.push(block);
  };
  await db.transaction(async (tx) => {
    await tx.query('set transaction isolation level repeatable read, read only');
    for (const table of tables) {
      const order = table === 'chat_folders' ? ' order by parent_id nulls first' : '';
      await tx.query(
        `declare backup_rows cursor for select row_to_json(x)::text as line from (select ${names(table)} from "${table}"${condition(table)}${order}) x`
      );
      while (true) {
        const { rows } = await tx.query<{ line: string }>(
          `fetch forward ${table === 'chat_attachments' ? 1 : 128} from backup_rows`
        );
        if (!rows.length) break;
        const page = Buffer.from('[' + rows.map((r) => r.line).join(',') + ']');
        check(page.length <= limit);
        append(seal(key, header, blocks.length, table, await compress(page)));
      }
      await tx.query('close backup_rows');
      append(seal(key, header, blocks.length, table, Buffer.alloc(0)));
    }
  });
  return blocks;
}

async function insert(tx: Tx, table: Table, page: string) {
  const cols = names(table);
  // Preserve bigint and jsonb values in Postgres without a JavaScript number round trip.
  const override = table === 'events' ? ' overriding system value' : '';
  const selection = table === 'chat_folders' ? cols.replace('"parent_id"', 'null::text') : cols;
  const result = await tx.query(
    `insert into "${table}" (${cols})${override}
 select ${selection} from jsonb_populate_recordset(null::"${table}",$1::jsonb)${condition(table)}`,
    [page]
  );
  const expected = await tx.query<{ n: number }>('select jsonb_array_length($1::jsonb) n', [page]);
  check(result.affectedRows === expected.rows[0].n);
}

// Always build a disposable database. Never overwrite, merge with or launch a profile.
// Restored data is untrusted. No actions, indexing or network calls run here.
export async function rehearse(blocks: readonly Buffer[], key: Buffer) {
  const header = blocks[0];
  check(
    key.length === 32 &&
      header?.length === version.length + 16 &&
      header.subarray(0, version.length).equals(version)
  );
  const m = await Memory.temporary();
  try {
    await m.db.transaction(async (tx) => {
      let offset = 1;
      for (const table of tables) {
        const first = offset;
        async function read(i: number) {
          check(i < blocks.length);
          const compressed = open(key, header, i, table, blocks[i]);
          return compressed.length
            ? (await decompress(compressed, { maxOutputLength: limit })).toString('utf8')
            : null;
        }
        for (;;) {
          const page = await read(offset++);
          if (page === null) break;
          await insert(tx, table, page);
        }
        // Folder depth and physical row order are independent. Resolve parents after all inserts.
        if (table === 'chat_folders')
          for (let i = first; i < offset - 1; i++) {
            await tx.query(
              `update chat_folders f set parent_id=x.parent_id from jsonb_populate_recordset(null::chat_folders,$1::jsonb) x where f.id=x.id and x.parent_id is not null`,
              [await read(i)]
            );
          }
        if (table === 'events' || table === 'claims')
          await tx.query(
            `select setval(pg_get_serial_sequence('${table}','seq'),max(seq),true) from ${table} having max(seq) is not null`
          );
      }
      check(offset === blocks.length);
    });
    return m;
  } catch {
    await m.close();
    throw Error('Could not verify the local recovery archive.');
  }
}

// Internal v1 rehearsal has a hard memory budget. Reject larger archives until the
// reader can verify a stream without retaining every encrypted block.
const maxFileBytes = 256 * 1024 * 1024;
const maxBlocks = 100000;

export async function writeLocalArchive(db: Db, key: Buffer, path: string) {
  const blocks = await snapshot(db, key);
  const bytes = blocks.reduce((sum, b) => sum + 4 + b.length, 0);
  check(bytes <= maxFileBytes && blocks.length <= maxBlocks);
  const temporary = path + '.' + randomBytes(16).toString('hex') + '.partial';
  const file = await createFile(temporary, 'wx', 0o600);
  try {
    try {
      for (const block of blocks) {
        const size = Buffer.alloc(4);
        size.writeUInt32BE(block.length);
        await file.writeFile(size);
        await file.writeFile(block);
      }
      await file.sync();
    } finally {
      await file.close();
    }
    // Link without replacement so a repeated name cannot destroy a good archive.
    await link(temporary, path);
    return bytes;
  } finally {
    await unlink(temporary);
  }
}

export async function readLocalArchive(path: string, key: Buffer) {
  const file = await createFile(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
  );
  const blocks: Buffer[] = [];
  try {
    const stat = await file.stat();
    check(stat.isFile() && stat.size > 0 && stat.size <= maxFileBytes);
    let pos = 0;
    async function take(n: number) {
      check(n > 0 && n <= limit + 1024 * 1024 && n <= stat.size - pos);
      const buf = Buffer.alloc(n);
      let done = 0;
      while (done < n) {
        const { bytesRead } = await file.read(buf, done, n - done, pos);
        check(bytesRead > 0);
        done += bytesRead;
        pos += bytesRead;
      }
      return buf;
    }
    while (pos < stat.size) {
      check(blocks.length < maxBlocks);
      blocks.push(await take((await take(4)).readUInt32BE()));
    }
    check((await file.stat()).size === stat.size);
  } finally {
    await file.close();
  }
  return rehearse(blocks, key);
}
