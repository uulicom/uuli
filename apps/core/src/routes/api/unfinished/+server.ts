import { error, json } from '@sveltejs/kit';
import { memory } from '@uuli/memory';
import { inputIssue, refuseInput, reviewChatText } from '#lib/server/direct-input.ts';

// Only the signed-in app can read these. No draft words in URLs or chat history.
export async function GET() {
  const { db } = await memory();
  const { rows } = await db.query('select slot, body, original from unfinished');
  return json(rows, { headers: { 'cache-control': 'no-store' } });
}

export async function POST({ request }) {
  const data = await request.json().catch(() => null);
  const { slot, body, original = null } = data ?? {};
  if (
    typeof slot !== 'string' ||
    !slot ||
    slot.length > 512 ||
    /[\x00-\x1f]/.test(slot) ||
    (body !== null && typeof body !== 'string') ||
    (original !== null && typeof original !== 'string')
  )
    error(400);
  const [kind, id] = slot.split(':');
  const chat = ['chat', 'card', 'feedback', 'correction'].includes(kind) ? id : null;
  if (chat !== null && !chat) error(400);
  if (
    !/^(home|make|add-task|add-task-notes)$/.test(slot) &&
    !/^(chat|card|feedback|correction|note|message|recipient|instructions|change|ready|to|words|revise|piece|piece-feedback|guide|guide-correction):.+$/.test(
      slot
    )
  )
    error(400);
  const { db } = await memory();
  const revision =
    kind === 'piece' && typeof original === 'string' && /^[a-f0-9]{64}$/.test(original);
  const reviewText =
    kind === 'chat' && typeof data.reviewText === 'string' ? data.reviewText : body;
  const issue =
    body === null
      ? undefined
      : (inputIssue('draft', reviewText) ??
        (reviewText !== body ? inputIssue('draft', body) : undefined) ??
        (original && !revision ? inputIssue('original', original) : undefined));
  if (body === null || issue) {
    await db.query('delete from unfinished where slot=$1', [slot]);
    if (issue) {
      if (kind === 'chat' && body && !original)
        refuseInput(reviewChatText(id, reviewText, issue) ?? issue);
      refuseInput(issue);
    }
  } else {
    await db.query(
      `insert into unfinished(slot, chat_id, body, original) values ($1,$2,$3,$4)
       on conflict (slot) do update set body=excluded.body, original=excluded.original`,
      [slot, chat, body, original]
    );
  }
  return json({ ok: true });
}
