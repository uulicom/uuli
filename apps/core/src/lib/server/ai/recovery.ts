// An interrupted request has no recipient. Keep the question with its original
// user line, outside chat history. Only an explicit reply can start a new turn.
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { memory, type Tx } from '@uuli/memory';
import type { PermitAsk } from '#lib/permits/types.ts';
import { markedPrivate } from '../chat-privacy.ts';
import { recoveredCard, removeRecoveredQuestions, showRecoveredQuestion } from './permits.ts';

const providers = new Set(['Claude', 'Codex', 'Antigravity', 'Grok Build', 'ACP', 'Workflow']);
const words = (max: number) =>
  z
    .string()
    .max(max)
    .refine((s) => !!s.trim() && !/[\p{Cf}\p{Cc}]/u.test(s.replace(/[\n\r\t]/g, '')));
// Rebuild the display on both write and read. Workflow detail can be a second
// 4,000 character line. Never copy provider IDs, tool arguments or response codes.
const display = z
  .array(
    z.object({
      question: words(8001),
      detail: words(4000).optional(),
      multiple: z.boolean(),
      isSecret: z.literal(false).optional(),
      choices: z
        .array(
          z.object({
            label: words(4000),
            description: z.union([z.literal(''), words(4000)]),
            isSecret: z.literal(false).optional()
          })
        )
        .max(12)
    })
  )
  .min(1)
  .max(4)
  .transform((qs) =>
    qs.map(({ question, detail, multiple, choices }, i) => ({
      id: String(i + 1),
      question,
      ...(detail && { detail }),
      multiple,
      choices: choices.map(({ label, description }) => ({ label, description }))
    }))
  );

async function visible(db: Tx, chat: string, lock = false) {
  const { rows } = await db.query<{ id: string; title_private: boolean | null }>(
    'select id,title_private from chats where id=$1 and archived_at is null' +
      (lock ? ' for update' : ''),
    [chat]
  );
  return rows.length > 0 && !(await markedPrivate(rows, db)).has(chat);
}

async function discard(id: string) {
  await (await memory()).db.query('delete from chat_questions where id=$1', [id]);
}

export async function saveQuestion(
  line: string,
  chat: string,
  provider: string,
  questions: NonNullable<PermitAsk['questions']>,
  stop?: AbortSignal
) {
  if (!providers.has(provider)) return;
  const checked = display.safeParse(questions);
  if (!checked.success) return;
  const { db } = await memory();
  const id = 'recovered-' + randomUUID();
  // Serialize with a title privacy change or deletion. If privacy changes
  // during this write, its cleanup must see the committed question too.
  const saved = await db.transaction(async (tx) => {
    if (!(await visible(tx, chat, true)) || stop?.aborted) return false;
    const { rows } = await tx.query(
      `insert into chat_questions(id,source,provider,questions)
       select $1,id,$4,$5::jsonb from chat_messages
       where id=$2 and chat_id=$3 and role='you' returning id`,
      [id, line, chat, provider, JSON.stringify(checked.data)]
    );
    return rows.length > 0;
  });
  if (!saved) return;
  return (settled: boolean) => (settled ? discard(id) : restoreQuestions(id, stop));
}

// Called once at startup, or for a single request after its connection ends.
export async function restoreQuestions(id?: string, stop?: AbortSignal) {
  const { db } = await memory();
  const { rows } = await db.query<{
    id: string;
    chat: string;
    provider: string;
    questions: unknown;
    created_at: Date;
  }>(
    `select q.id,m.chat_id as chat,q.provider,q.questions,q.created_at
     from chat_questions q join chat_messages m on m.id=q.source
     where m.role='you' and ($1::text is null or q.id=$1) order by q.created_at`,
    [id ?? null]
  );
  let restored = false;
  for (const row of rows) {
    const checked = display.safeParse(row.questions);
    if (
      !checked.success ||
      !row.id.startsWith('recovered-') ||
      !providers.has(row.provider) ||
      !(await visible(db, row.chat)) ||
      stop?.aborted
    ) {
      await discard(row.id);
      continue;
    }
    showRecoveredQuestion(row.id, row.chat, row.provider, checked.data, row.created_at.getTime());
    restored = true;
  }
  return restored;
}

// A new request supersedes disconnected questions. Parallel live questions
// still need their own recovery rows if the provider disconnects.
export async function forgetQuestions(chat: string, recoveredOnly = false) {
  if (recoveredOnly) {
    const { permitAsks } = await import('./permits.ts');
    for (const card of permitAsks()) {
      if (card.chat === chat && card.recovered) {
        await discard(card.id);
        removeRecoveredQuestions(chat, card.id);
      }
    }
    return;
  }
  const { db } = await memory();
  await db.query(
    'delete from chat_questions where source in (select id from chat_messages where chat_id=$1)',
    [chat]
  );
  removeRecoveredQuestions(chat);
}

// Becoming private also removes questions saved before the change.
export async function forgetPrivateQuestions(chat: string) {
  const { db } = await memory();
  const hidden = await db.transaction(async (tx) => {
    if (await visible(tx, chat, true)) return false;
    await tx.query(
      'delete from chat_questions where source in (select id from chat_messages where chat_id=$1)',
      [chat]
    );
    return true;
  });
  if (hidden) removeRecoveredQuestions(chat);
  const { restoreWorkflowInputs } = await import('../workflows/input.ts');
  await restoreWorkflowInputs(db);
}

// Recheck the original chat on every click. Concurrent clicks, even from
// separate windows, may submit at most one turn. A rejected turn can be retried.
const claims = ((globalThis as { uuliQuestionClaims?: Set<string> }).uuliQuestionClaims ??=
  new Set());
export async function consumeQuestion(
  id: string,
  code: string,
  chat: string,
  accept?: (card: PermitAsk) => Promise<boolean>
): Promise<boolean> {
  const card = recoveredCard(id, code, chat);
  if (!card || claims.has(id)) return false;
  claims.add(id);
  try {
    const { db } = await memory();
    const { rows } = await db.query(
      `select q.id from chat_questions q join chat_messages m on m.id=q.source
       where q.id=$1 and m.chat_id=$2 and m.role='you'`,
      [id, chat]
    );
    if (!rows.length || !(await visible(db, chat)) || recoveredCard(id, code, chat) !== card) {
      removeRecoveredQuestions(chat, id);
      return false;
    }
    if (accept && !(await accept(card))) return false;
    await discard(id);
    removeRecoveredQuestions(chat, id);
    return true;
  } finally {
    claims.delete(id);
  }
}
