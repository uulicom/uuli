// What a chat does beside the list tools: a note never closes an item it does not name; a list line
// names only the buttons its item has; a draft the draft tool asked to save goes to Uuli Drafts.
// Every clock is pinned and every row runs in London. No AI is called. Everyone here is made up.
process.env.TZ = 'Europe/London';

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { beforeEach, test } from 'node:test';
import { useThrowawayHome } from './home.ts';

useThrowawayHome('chat-acts', { scan: true, tmp: true, closeMemory: true });

const { memory } = await import('@uuli/memory');
const { useEmbedder } = await import('@uuli/models');
const { byPlace } = await import('./fake-embed.ts');
useEmbedder(byPlace);
const { keepNotes } = await import('#lib/server/noted.ts');
const { buttonsOf } = await import('#lib/server/watch/context.ts');
const { BUTTONS_RULE, saveFromChat, saveOn, savedOf } = await import('#lib/server/chat-saves.ts');
const { sourcesRule } = await import('#lib/server/answer-rules.ts');
const { here } = await import('#lib/server/words.ts');

const db = (await memory()).db;
const now = new Date(2026, 11, 2, 0, 5);
const chat = 'c-acts';
const line = 'l-acts';

beforeEach(async () => {
  await db.query(`delete from keepers`);
  await db.query(`delete from chat_messages`);
  await db.query(`delete from chats`);
  await db.query(`insert into chats (id, title) values ($1, 'acts')`, [chat]);
  await db.query(
    `insert into chat_messages (id, chat_id, role, text) values ($1, $2, 'you', 'tick those off')`,
    [line, chat]
  );
});

/** An open list item, from a made-up person unless `who` is null. */
const item = (id: string, title: string, who: string | null = 'Dev Okafor', status = 'open') =>
  db.query(
    `insert into keepers (id, kind, title, who, status, evidence, found, committed)
     values ($1, 'ask', $2, $3, $4, '[]', $5, true)`,
    [id, title, who, status, now.toISOString()]
  );
const statusOf = async (id: string) =>
  (await db.query<{ status: string }>(`select status from keepers where id = $1`, [id])).rows[0]
    ?.status;

test('a numbered note for an item already ticked off closes nothing else', async () => {
  await item(
    'k:gears',
    'Any chance you can look at my gears Saturday? Rear mech is making a noise'
  );
  await item(
    'k:cable',
    "Cable's stretched. Bring it round and I'll sort it.",
    'Dev Okafor',
    'done'
  );
  await keepNotes(line, [{ text: "I sorted Dev's cable." }], now);
  assert.equal(await statusOf('k:gears'), 'open');
});

test('a saved draft goes to Uuli Drafts through the journal, and the line says where', async () => {
  const said = await saveFromChat({ title: 'Harbour notes', body: 'Two lines.' }, now);
  const m = /as "([^"]+)"/.exec(said);
  assert.ok(m, said);
  assert.match(said, /^Saved in .*Uuli Drafts.*Undo is in Settings, under What Uuli changed\.$/);
  const { draftsDir } = await import('#lib/server/drafts.ts');
  const file = `${(await draftsDir()).dir}/${m[1]}`;
  assert.ok(existsSync(file));
  assert.equal(readFileSync(file, 'utf8'), '# Harbour notes\n\nTwo lines.\n');
});

test('a plan whose day is over says so on its list line, so no plan moves it to a day ahead', async () => {
  await db.query(
    `insert into keepers (id, kind, title, who, status, evidence, found, due_day, confidence)
     values ('k:match', 'plan', 'Sunday match on the canal: draw at 8', 'Bryn Cole', 'open', '[]', $1,
       '2026-11-29', 'confirmed')`,
    [now.toISOString()]
  );
  const { keepersContext } = await import('#lib/server/watch/context.ts');
  const { openGate } = await import('#lib/server/gate/index.ts');
  const { rows } = await keepersContext(await openGate('chat'), true, now);
  const match = rows.find((r) => r.id === 'k:match');
  assert.match(match?.text ?? '', /29 Nov, already over/);
  assert.doesNotMatch(match?.text ?? '', /Add to Calendar/);
});

test('a chat reads its other chats, and never says Uuli did not say something', async () => {
  // Since eval 11 (gap 3.2) a chat reads the nearest lines of the user's other chats: it never
  // says it cannot see one (docs/decisions/2026-12-08_what-is-settled-in-one-chat-counts-in-every-chat.md).
  const { SYSTEM } = await import('#lib/server/ask.ts');
  assert.doesNotMatch(SYSTEM, /You see only this conversation, never Uuli's other chats/);
  assert.match(SYSTEM, /Never say you cannot see another chat/);
  assert.match(SYSTEM, /Never say Uuli did not say something only because/);
});

test('a list line names Get it ready and Add to Calendar only where Your list shows them', () => {
  const k = {
    id: 'k:x',
    kind: 'ask',
    title: 'Can Evie sleep over on Friday?',
    who: 'Sian Doyle',
    status: 'open',
    committed: false,
    reply: null,
    history: [],
    due: null,
    due_day: null,
    confidence: 'heard'
  } as unknown as Parameters<typeof buttonsOf>[0];
  assert.equal(
    buttonsOf(k, { section: 'waiting' }),
    '. Buttons: Get it ready (writes a reply to send)'
  );
  // Dates ahead shows a date's own buttons, never Get it ready.
  assert.equal(buttonsOf(k, { section: 'dates' }), '');
  // A promise gets a plan, a checklist or a payment note, never a message to send.
  assert.match(
    buttonsOf({ ...k, kind: 'promise', title: "I'll bring it Sunday" }, { section: 'on-it' }),
    /Get it ready \(makes a plan, checklist or payment note, not a message\)/
  );
  // Answered already: what is left is doing it, so no reply is got ready.
  assert.equal(
    buttonsOf({ ...k, committed: true, reply: 'Yes, that works' }, { section: 'on-it' }),
    ''
  );
  const plan = { ...k, kind: 'plan', who: null, due_day: '2026-12-12' } as typeof k;
  assert.equal(buttonsOf(plan, { section: 'dates' }, now), '. Buttons: Add to Calendar');
  assert.equal(buttonsOf({ ...plan, confidence: 'on-calendar' }, { section: 'dates' }, now), '');
  // A plan whose day is over is something that happened: no button sends it to the calendar.
  assert.equal(
    buttonsOf({ ...plan, due_day: '2026-11-29' } as typeof k, { section: 'dates' }, now),
    ''
  );
});

test('the draft tool keeps the piece to save on its own turn, the last call winning', () => {
  const turn = {};
  assert.deepEqual(savedOf(turn), []);
  assert.match(saveOn(turn, { title: 'Harbour notes', body: '' }, 1, true), /Nothing to save/);
  assert.deepEqual(savedOf(turn), []);
  saveOn(turn, { title: 'Harbour notes', body: 'One line.' }, 1, true);
  saveOn(turn, { title: 'Harbour notes', body: 'Two lines.' }, 1, true);
  saveOn(turn, { title: 'Other draft', body: 'Another reader.' }, 2, true);
  assert.deepEqual(savedOf(turn), [
    { title: 'Harbour notes', body: 'Two lines.' },
    { title: 'Other draft', body: 'Another reader.' }
  ]);
  assert.deepEqual(savedOf({}), [], 'another turn saves nothing');
});

test("the chat's rules name a button only for an item whose line has it, and never refuse a save", () => {
  assert.match(BUTTONS_RULE, /call draft with save true/);
  assert.match(BUTTONS_RULE, /press Add to Calendar/);
  assert.match(
    BUTTONS_RULE,
    /open Chats on that item in Tasks and press Draft a reply or Get it ready/
  );
  assert.match(BUTTONS_RULE, /Send in Messages/);
  assert.match(BUTTONS_RULE, /Name a button only for an item whose line names it/);
  assert.match(BUTTONS_RULE, /never say it cannot be saved/);
  assert.doesNotMatch(sourcesRule(null, here), /save a file/);
});

test('editing a chat draft keeps its siblings and rejects stale edits', async () => {
  const { editChatDraft } = await import('#lib/server/chats.ts');
  const { withDrafts } = await import('#lib/draft-cards.ts');
  const drafts = ['First version', 'Other reader'].map((text, i) => ({
    n: i + 1,
    to: null,
    as: 'note',
    text
  }));
  await db.query(
    "insert into chat_messages (id,chat_id,role,text,trail) values ('answer',$1,'uuli','',$2::jsonb)",
    [chat, JSON.stringify({ drafts })]
  );
  assert.equal(
    await editChatDraft('different chat', 'answer', 1, 'First version', 'Wrong chat'),
    false
  );
  assert.equal(await editChatDraft(chat, 'answer', 1, 'First version', 'Edited version'), true);
  assert.equal(await editChatDraft(chat, 'answer', 1, 'First version', 'Stale overwrite'), false);
  const { rows } = await db.query<{ trail: unknown }>(
    "select trail from chat_messages where id = 'answer'"
  );
  const reopened = withDrafts('', rows[0].trail);
  assert.match(reopened, /Edited version/);
  assert.match(reopened, /Other reader/);
  assert.doesNotMatch(reopened, /First version|Stale overwrite/);
});

test('a requested file tracks its own revisions and an explicit cancellation', () => {
  const turn = {};
  saveOn(turn, { title: 'First', body: 'Original' }, 1, true);
  saveOn(turn, { title: '', body: 'Final' }, 1, undefined);
  saveOn(turn, { title: 'Second', body: 'Chat only' }, 2, undefined);
  assert.deepEqual(savedOf(turn), [{ title: 'First', body: 'Final' }]);
  saveOn(turn, { title: '', body: 'Keep here' }, 1, false);
  assert.deepEqual(savedOf(turn), []);
});
