import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { writeFileSync, readFileSync, mkdirSync, realpathSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { useThrowawayHome } from './home.ts';

const home = realpathSync(join(useThrowawayHome('creations', { scan: true }), 'home'));
mkdirSync(join(home, 'Documents'), { recursive: true });
const { memory } = await import('@uuli/memory');
const mem = await memory();
const { createChat, getChat } = await import('#lib/server/chats.ts');
const { restoredSources } = await import('#lib/server/inline-creations.ts');
const {
  creations,
  creationPreview,
  saveCreation,
  promoteCreation,
  createDraftProject,
  canCopyOutput,
  saveOutputCopy
} = await import('#lib/server/creations.ts');
const { projectKey } = await import('#lib/server/folder-defaults.ts');
const { chatChoiceKey } = await import('#lib/server/chat-models.ts');
const { setsOf, newSet, applied, undoItem } = await import('#lib/server/live/changes.ts');
const { applyFile, hashOf } = await import('#lib/server/live/journal.ts');
const { createRoot } = await import('#lib/server/projects.ts');
const access = { liveReads: true, liveWrites: true, folders: [], aiReadsText: true };
await mem.setSetting('access', access);
const poll = (n: number, title = 'Orchard poll') =>
  '<html><head><title>' + title + '</title></head><body>' + n + '</body></html>';
async function reply(chat: string, id: string, body: string, failed = false) {
  await mem.db.query(
    "insert into chat_messages (chat_id,id,role,text,failed,created_at) values ($1,$2,'uuli',$3,$4,clock_timestamp())",
    [chat, id, '~~~html\n' + body + '\n~~~', failed]
  );
}

test('Inline versions are scoped to this chat and title, and selecting one leaves the original answer intact', async () => {
  const { id } = await createChat({});
  await reply(id, 'one', poll(1));
  await reply(id, 'two', poll(2));
  await reply(id, 'another', poll(0, 'Tea'));
  await reply(id, 'failed', poll(3), true);
  const anchor = { line: 'one', index: 0 };
  const [latest, first, ...other] = await creations(id, anchor);
  assert.equal(latest.version, 2);
  assert.equal(first.name, 'Orchard poll');
  assert.equal(first.current, false);
  assert.equal(other.length, 0);
  assert.equal((await creations(id)).length, 3);
  assert.equal((await creationPreview(id, first.id)).source, poll(1));
  const second = await createChat({});
  await assert.rejects(saveCreation(second.id, first.id), { status: 409 });
  await assert.rejects(createDraftProject(second.id, 'Other', first.id), { status: 409 });
  await saveCreation(id, first.id, latest.id);
  assert.equal((await creations(id, anchor))[1].current, true);
  const past = (await getChat(id))!.messages;
  assert.ok(restoredSources(past).get('two')?.includes(poll(1)));
  assert.equal(restoredSources(past.filter((m) => m.id !== 'one')).size, 0);
  assert.equal(past.find((m) => m.id === 'two')!.text.includes(poll(2)), true);
  await assert.rejects(saveCreation(id, latest.id, latest.id), { status: 409 });
  assert.equal((await creationPreview(id, latest.id)).source, poll(2));
  await saveCreation(id, latest.id, first.id);
  assert.equal((await creations(id, anchor))[0].current, true);
});

test('A placeholder title, a different format, and a skipped answer never merge unrelated versions', async () => {
  const { id } = await createChat({});
  await reply(id, 'docA', poll(3, 'Document'));
  await reply(id, 'docB', poll(4, 'Document'));
  await reply(id, 'page', poll(2));
  await reply(id, 'partial', '<html><head><title>Orchard poll</title></head>');
  await mem.db.query(
    "insert into chat_messages (chat_id,id,role,text,failed) values ($1,'drawing','uuli',$2,false)",
    [id, '~~~svg\n<svg><title>Orchard poll</title></svg>\n~~~']
  );
  const versions = await creations(id);
  assert.equal(versions.length, 4);
  assert.ok(versions.every((v) => v.current && v.version === 1));
  const svg = versions.find((v) => v.line === 'drawing')!;
  assert.equal(svg.file, 'draft.svg');
  await assert.rejects(saveCreation(id, svg.id, versions.find((v) => v.line === 'page')!.id), {
    status: 409
  });
});

test('Export creates a separate, undoable file with no AI calls. Disabled writing, occupied names and stale restores are safe', async () => {
  const { id } = await createChat({});
  await reply(id, 'export', poll(1));
  const [first] = await creations(id);
  await mem.setSetting('access', { ...access, liveWrites: false });
  await assert.rejects(saveCreation(id, first.id), { status: 403 });
  await mem.setSetting('access', access);
  const { name } = await saveCreation(id, first.id);
  const path = join(home, 'Documents', 'Uuli Drafts', name);
  assert.equal(readFileSync(path, 'utf8'), poll(1));
  assert.notEqual((await saveCreation(id, first.id)).name, name);
  const firstSet = setsOf(id)[0];
  const anchor = { item: firstSet.items[0].id };
  const set = newSet(id, 'ask');
  set.message = 'export';
  const result = applyFile({
    set: set.id,
    chat: id,
    kind: 'edit',
    path,
    text: poll(2),
    expect: hashOf(poll(1))
  });
  assert.ok(result.ok);
  applied(set, {
    kind: 'edit',
    path,
    shown: path,
    root: join(home, 'Documents'),
    step: result.step
  });
  const [v2, v1] = await creations(id, anchor);
  assert.equal(v2.version, 2);
  await saveCreation(id, v1.id, v2.id);
  assert.equal(readFileSync(path, 'utf8'), poll(1));
  const latest = setsOf(id).at(-1)!;
  assert.ok((await undoItem(latest, latest.items[0])).ok);
  assert.equal(readFileSync(path, 'utf8'), poll(2));
  writeFileSync(path, 'My version');
  await assert.rejects(saveCreation(id, v1.id, v2.id), { status: 409 });
  assert.equal(readFileSync(path, 'utf8'), 'My version');
});
test('A promoted draft survives the first checkout and keeps the chat history. Launch seeds without attaching.', async () => {
  const { id } = await createChat({});
  await reply(id, 'promote', poll(1));
  const [draft] = await creations(id);
  await createDraftProject(id, 'Working copy', draft.id);
  assert.ok(!(await mem.getSetting(projectKey(id))));
  const choice = { profile: 'test', mode: 'auto', autoProject: '~/Other' };
  await mem.setSetting(chatChoiceKey(id), choice);
  await assert.rejects(
    promoteCreation(id, draft.id, 'Orchard poll'),
    (e: unknown) => (e as { body: { needsAskMode?: boolean } }).body.needsAskMode === true
  );
  assert.deepEqual(await mem.getSetting(chatChoiceKey(id)), choice);
  await promoteCreation(id, draft.id, 'Orchard poll', true);
  assert.deepEqual(await mem.getSetting(chatChoiceKey(id)), { profile: 'test', mode: 'ask' });
  assert.equal(await mem.getSetting(projectKey(id)), '~/Uuli/Projects/orchard-poll');
  const cwd = join(home, 'Uuli', 'Projects', 'orchard-poll');
  assert.equal(
    execFileSync('git', ['show', 'HEAD:index.html'], { cwd, encoding: 'utf8' }),
    poll(1)
  );
  assert.equal((await creationPreview(id, draft.id)).source, poll(1));
  await assert.rejects(promoteCreation(id, draft.id, 'Another'), { status: 409 });
  await assert.rejects(
    createRoot('Escape', null, { name: '../bad.html', bytes: Buffer.from('x') }),
    { status: 400 }
  );
});

test('Copies of a team output are new, undoable files, with no child review source', async () => {
  const { id } = await createChat({});
  await reply(id, 'result', poll(5));
  const [first] = await creations(id);
  const original = await saveCreation(id, first.id);
  const item = setsOf(id)[0].items[0];
  assert.ok(canCopyOutput(item));
  assert.ok(!canCopyOutput({ ...item, state: 'waiting' }));
  assert.ok(!canCopyOutput({ ...item, path: join(home, 'Documents', 'AGENTS.md') }));
  const copy = await saveOutputCopy(id, 'result', {
    ...item,
    doc: { bytes: 1, name: 'HTML', source: 'child-source' }
  });
  assert.notEqual(copy.name, original.name);
  const parent = setsOf(id).at(-1)!;
  assert.equal(parent.message, 'result');
  assert.equal(parent.items[0].doc?.source, '');
  assert.equal(readFileSync(parent.items[0].path, 'utf8'), poll(5));
  assert.ok((await undoItem(parent, parent.items[0])).ok);
  assert.equal(readFileSync(item.path, 'utf8'), poll(5));
  await assert.rejects(saveOutputCopy(id, 'result', { ...item, last: '0'.repeat(64) }), {
    status: 409
  });
});

test('The endpoint requires an explicit UI click and refuses arbitrary paths or commands', async () => {
  const { id } = await createChat({});
  await reply(id, 'guard', poll(1));
  const [draft] = await creations(id);
  const { POST } = await import('../src/routes/api/chats/[id]/creations/+server.ts');
  const send = (payload: object, header = true) =>
    POST({
      params: { id },
      request: new Request('http://localhost/', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(header ? { 'x-uuli-save': 'creation' } : {})
        },
        body: JSON.stringify(payload)
      })
    } as Parameters<typeof POST>[0]);
  await assert.rejects(send({ id: draft.id, action: 'save' }, false), { status: 400 });
  await assert.rejects(send({ id: draft.id, action: 'save', path: '/somewhere' }), { status: 400 });
  await assert.rejects(send({ id: draft.id, action: 'project', name: 'Poll', commands: true }), {
    status: 400
  });
  assert.equal(setsOf(id).length, 0);
  assert.equal((await send({ id: draft.id, action: 'save' })).status, 200);
  assert.equal(setsOf(id).length, 1);
});
