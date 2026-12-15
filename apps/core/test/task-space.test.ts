import assert from 'node:assert/strict';
import { test } from 'node:test';
import { useThrowawayHome } from './home.ts';
useThrowawayHome('tasks', { scan: true, closeMemory: true });
const { memory } = await import('@uuli/memory');
const { taskIndex, changeTask, taskSpace, taskMessages, contacts } =
  await import('#lib/server/tasks.ts');
const ready = await import('#lib/server/ready/index.ts');
const { listRow } = await import('#lib/server/truth/list.ts');
const mem = await memory();
const { db } = mem;
const id = 'dinner';
const to = '+12025550101';
const text = 'Can you pick up dessert?';
await db.query(`insert into keepers(id,kind,title,who,conversation,committed)values
('dinner','ask','Find dessert','Dee','+12025550102',true),('later','remember','Later',null,null,false)`);

test('task fields are independent, notes stay local and attachments require a real file id', async () => {
  assert.equal(await changeTask({ id: 'missing', started: true }), null);
  assert.equal(await changeTask({ id, priority: 5 }), null);
  assert.equal(await changeTask({ id, started: 'yes' }), null);
  await changeTask({ id, started: true });
  await changeTask({ id, priority: 1 });
  assert.deepEqual((await taskIndex())[id], { priority: 1, started: true });
  await changeTask({ id, priority: -1 });
  assert.deepEqual((await taskIndex())[id], { priority: -1, started: true });
  assert.equal(await changeTask({ id, action: 'attach', entry: '/etc/no-file' }), null);
  assert.equal(await changeTask({ id, action: 'note', text: 'Your login code is 123456' }), null);
  await changeTask({ id, action: 'note', text: 'Ask about allergies' });
  const { exportBody } = await import('#lib/server/export.ts');
  const backup = await exportBody();
  assert.equal(backup.rows.task_details[0].priority, -1);
  assert.equal(backup.rows.task_entries[0].note, 'Ask about allergies');
  const note = (await taskSpace(id))!.notes[0];
  assert.equal(note.note, 'Ask about allergies');
  await changeTask({ id: 'later', action: 'remove', entry: note.id });
  assert.equal((await taskSpace(id))!.notes.length, 1);
  await changeTask({ id, action: 'remove', entry: note.id });
  assert.equal((await taskSpace(id))!.notes.length, 0);
});

test('a chat belongs to one task, with the private title concealed', async () => {
  await db.query(
    `insert into chats(id,context,title,title_private)values('c','task:dinner','Hidden title',true)`
  );
  assert.match((await taskSpace(id))!.chats[0].title, /Private chat/);
  assert.deepEqual((await taskSpace('later'))!.chats, []);
});

test('review, check, hold, undo, send to a helper, see only their next messages, keep the task open', async (t) => {
  const sent: string[] = [];
  ready.useSender(async (handle, body) => {
    sent.push(handle + body);
    return 'sent';
  });
  t.after(() => ready.useSender(null));
  const review = (to: string, text: string) => changeTask({ id, action: 'review', to, text });
  assert.equal(await review('not a handle', text), null);
  assert.equal(await review(to, 'Your login code is 123456'), null);
  const r = await review(to, text);
  assert.ok(r && 'id' in r && r.id);
  const key = r.id;
  assert.equal((await ready.readyList()).length, 0);
  assert.equal(await ready.editReady(key, 'Different'), null);
  assert.equal((await ready.approveSend(key, 'Different', true)).ok, false);
  assert.deepEqual(await ready.approveSend(key, text, false), { ok: false, why: 'unchecked' });
  const now = new Date();
  const approved = await ready.approveSend(key, text, true, now);
  assert.ok(approved.ok);
  assert.equal(Date.parse(approved.send_at), +now + 10000);
  assert.equal((await ready.readyList())[0].id, key);
  assert.equal(await ready.undoSend(key), true);
  assert.deepEqual(sent, []);
  assert.ok((await ready.approveSend(key, text, true, now)).ok);
  assert.equal(await ready.sendNow(key, now), 'sent');
  assert.deepEqual(sent, [to + text]);
  assert.equal((await listRow(id))?.status, 'open');
  const duplicate = await review(to, text);
  assert.ok(duplicate && 'id' in duplicate && duplicate.id);
  assert.deepEqual(await ready.approveSend(duplicate.id, text, true), {
    ok: false,
    why: 'said-already'
  });
  await ready.setReady(duplicate.id, 'dismissed');
  assert.equal((await ready.readyList()).length, 0);
  const line = async (n: number, from: boolean, body: string, handle = to, app = 'Messages') =>
    db.query(
      `insert into passages(id,source,kind,item,text,at,from_me,who,conversation,app)
 values($1,'messages','message','thread',$2,$3,$4,$5,$6,$7)`,
      ['p' + n, body, new Date(+now + n * 1000).toISOString(), from, nullIfMine(from), handle, app]
    );
  function nullIfMine(from: boolean) {
    return from ? null : 'Alex';
  }
  await line(-1, false, 'Earlier');
  await line(0, true, text);
  await line(1, false, 'Other person', '+12025550102');
  await line(2, false, 'Other app', to, 'Slack');
  await line(3, false, 'I can get a pie');
  await line(4, true, 'Another topic');
  await line(5, false, 'Unrelated');
  assert.deepEqual((await taskMessages(id)).messages[0].replies, []);
  assert.deepEqual(await contacts('Ale'), []);
  await mem.setSetting('access', {
    folders: [],
    sources: { messages: true },
    deep: { messages: true }
  });
  assert.deepEqual(
    (await taskMessages(id)).messages[0].replies.map((x) => x.text),
    ['I can get a pie']
  );
  assert.ok((await contacts('Ale')).some((x) => x.handle === to));
  await mem.setSetting('access', {
    folders: [],
    sources: { messages: true },
    deep: { messages: false }
  });
  assert.deepEqual((await taskMessages(id)).messages[0].replies, []);
});

test('task chats carry a fenced title when allowed, never local task notes', async (t) => {
  const { useEmbedder } = await import('@uuli/models');
  const { axis } = await import('./fake-embed.ts');
  useEmbedder(async (texts) => texts.map(() => axis(0)));
  t.after(() => useEmbedder(null));
  const { chatPrompt } = await import('#lib/server/ask.ts');
  const opts = { question: 'What is the next step?', context: 'task:dinner', chat: 'c' };
  await db.query("update keepers set title_by='them' where id='dinner'");
  await changeTask({ id, action: 'note', text: 'Clementines are in the cupboard' });
  for (const aiReadsText of [true, false]) {
    await mem.setSetting('access', {
      folders: [],
      sources: {},
      agent: { cli: 'claude' },
      aiReadsText
    });
    const built = await chatPrompt(opts);
    assert.doesNotMatch(built.text, /Clementines/);
    if (aiReadsText) assert.match(built.text, /<their_words_[0-9a-f]{24}>Find dessert</);
    else assert.doesNotMatch(built.text, /Find dessert/);
  }
});

test('a saved draft attaches once and detaching leaves its document in Make', async () => {
  const { saveDraft, savedDrafts } = await import('#lib/server/drafts.ts');
  const { batchId } = await saveDraft('Shopping plan', 'Apples and cherries');
  const entry = 'draft:' + batchId;
  await changeTask({ action: 'attach', id, entry });
  await changeTask({ action: 'attach', id, entry });
  const links = (await taskSpace(id))!.work;
  assert.equal(links.length, 1);
  assert.equal(links[0].link?.href, '/make?draft=' + encodeURIComponent(batchId));
  await changeTask({ action: 'remove', id, entry });
  assert.equal((await taskSpace(id))!.work.length, 0);
  assert.ok((await savedDrafts()).some((d) => d.id === batchId));
});

test('a replacement is checked before it replaces a reviewed message and needs its own approval', async (t) => {
  const original = await changeTask({ id, action: 'review', to, text: 'Can you bring plates?' });
  assert.ok(original && 'id' in original && original.id);
  const replace = original.id;
  const edit = (text: string, item = id) =>
    changeTask({ id: item, action: 'review', to, text, replace });
  assert.equal(await edit('My login code is 123456'), null);
  assert.equal(await edit('A different task', 'later'), null);
  assert.ok(
    (await taskMessages(id)).messages.some(
      (m) => m.id === replace && m.text === 'Can you bring plates?'
    )
  );
  const revised = 'I can send $25 for plates.';
  const saved = await edit(revised);
  assert.ok(saved && 'id' in saved && saved.id);
  assert.equal(await edit('Stale replacement'), null);
  assert.equal((await ready.approveSend(replace, undefined, true)).ok, false);
  assert.deepEqual(await ready.approveSend(saved.id, revised, false), {
    ok: false,
    why: 'unchecked'
  });
  const sent: string[] = [];
  ready.useSender(async (_, body) => {
    sent.push(body);
    return 'sent';
  });
  t.after(() => ready.useSender(null));
  assert.ok((await ready.approveSend(saved.id, revised, true)).ok);
  assert.equal(await ready.sendNow(saved.id), 'sent');
  assert.deepEqual(sent, [revised]);
});
