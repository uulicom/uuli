import assert from 'node:assert/strict';
import { test } from 'node:test';
import { attachmentLimits, fitsChat } from '#lib/server/attachment-limits.ts';
import { existsSync, writeFileSync, readFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { PNG } from 'pngjs';
import { strToU8, zipSync } from 'fflate';
import { useThrowawayHome } from './home.ts';
import {
  attachmentReasons,
  isFileDrag,
  droppedFiles,
  insertFiles,
  withoutMarkers,
  withMarkers,
  attachmentForm
} from '#lib/chats/attachments.ts';

useThrowawayHome('attachments', { tmp: true });
process.env.UULI_SCAN_HOME = process.env.HOME;
delete process.env.XAI_API_KEY;
const { fakeCli } = await import('./fake-cli.ts');
const { ownAxes } = await import('./fake-embed.ts');
const { memory } = await import('@uuli/memory');
const models = await import('@uuli/models');
const { useCliRunner } = await import('#lib/server/ai/run.ts');
const { createChat, getChat } = await import('#lib/server/chats.ts');
const { POST, GET } = await import('../src/routes/api/chats/[id]/+server.ts');

test('file drags preserve order, reject folders and leave text drags alone', () => {
  const note = new File(['brief'], 'brief.txt');
  const image = new File(['image'], 'flyer.png', { type: 'image/png' });
  const drag = (types: string[], files: File[] = [], items: unknown[] = []) =>
    ({ types, files, items }) as unknown as DataTransfer;
  assert.equal(isFileDrag(null), false);
  assert.equal(isFileDrag(drag(['text/plain', 'text/uri-list'])), false);
  assert.equal(isFileDrag(drag(['Files'])), true);
  const batch = drag(['Files'], [note, image]);
  assert.deepEqual(droppedFiles(batch), [note, image]);
  const dir = { webkitGetAsEntry: () => ({ isDirectory: true }) };
  assert.throws(() => droppedFiles(drag(['Files'], [note], [{}, dir])), /folder/);
  assert.throws(() => droppedFiles(drag(['Files'])), /paperclip/);
});

test('insert at the caret, preserve the other numbers and leave only user text for draft storage', async () => {
  const note = new File(['text'], 'Private.txt');
  const image = new File(['image'], 'clipboard.png', { type: 'image/png' });
  const r = insertFiles('Compare and explain', [], [note, image, note], 7, 7);
  assert.equal(r.text, 'Compare [#File 1] [#Image 1] [#File 2] and explain');
  assert.equal(r.text.slice(r.caret), ' and explain');
  assert.equal(withoutMarkers(r.text, r.files), 'Compare and explain');
  assert.equal(withoutMarkers(r.text, [r.files[0]]), 'Compare [#Image 1] [#File 2] and explain');
  assert.equal(withMarkers('Review', [r.files[2]]), 'Review [#File 2]');
  const batch = insertFiles('', [], Array(12).fill(note), 0, 0);
  assert.equal(batch.files.at(-1)?.marker, '[#File 12]');
  assert.throws(() => insertFiles('', [], [{ size: 49 * 1024 * 1024 } as File], 0, 0));
  const form = await attachmentForm(r.text, false, [r.files[0]]);
  assert.equal((form.get('[#File 1]') as File).name, 'item.txt');
});

test('Send now keeps matching numbers from different messages distinct for the AI', async () => {
  const { joinQuestions } = await import('#lib/server/chat-attachments.ts');
  const first = { text: 'Compare [#File 1]', attachments: [{ marker: '[#File 1]', text: 'A' }] };
  const second = { text: 'with [#File 1]', attachments: [{ marker: '[#File 1]', text: 'B' }] };
  assert.equal(joinQuestions([first]).question, first.text);
  const joined = joinQuestions([first, second]);
  assert.equal(joined.question, 'Compare [#File 1 in message 1]\n\nwith [#File 1 in message 2]');
  assert.deepEqual(joined.attachments, [
    { marker: '[#File 1 in message 1]', text: 'A' },
    { marker: '[#File 1 in message 2]', text: 'B' }
  ]);
  assert.equal(first.attachments[0].marker, '[#File 1]');
});

test('empty files and images the browser cannot open keep their own errors', async () => {
  const { files, text } = insertFiles(
    '',
    [],
    [
      new File(['hello'], 'notes.txt'),
      new File([], 'blank.txt'),
      new File(['<svg/>'], 'graphic.svg', { type: 'image/svg+xml' })
    ],
    0,
    0
  );
  await assert.rejects(attachmentForm(text, false, files), /2 attachments/);
  assert.deepEqual(
    files.map((item) => item.problem),
    [undefined, attachmentReasons.empty, attachmentReasons.image]
  );
  const good = await attachmentForm('Read [#File 1]', false, [files[0]]);
  assert.equal(good.has('[#File 1]'), true);
});

const formOf = (text = 'Garden plant list', ext = 'txt') => {
  const form = new FormData();
  form.append('text', 'Read [#File 1] please.');
  form.append('[#File 1]', new Blob([text]), 'item.' + ext);
  return form;
};
const post = (id: string, body: FormData) =>
  POST({
    params: { id },
    request: new Request('http://localhost/api/chats/' + id, {
      method: 'POST',
      body
    })
  } as never);

test('current files reach the selected provider, with no filename, local path or raw attachment in history', async (t) => {
  const mem = await memory();
  const fake = fakeCli(() => ({ text: 'Received.' }));
  useCliRunner(fake.runner);
  models.useEmbedder(ownAxes());
  models.useReactor(async () => null);
  t.after(() => {
    useCliRunner(null);
    models.useEmbedder(null);
    models.useReactor(null);
  });
  const set = (cli: string, aiReadsText = true) =>
    mem.setSetting('access', { sources: {}, folders: [], aiReadsText, agent: { cli } });
  await set('claude', false);
  const { id } = await createChat({ title: 'Review' });
  await assert.rejects(post(id, formOf()), { status: 403 });
  await set('claude');
  const sample = insertFiles('', [], [new File(['EXAMPLE=true'], '.env.example')], 0, 0);
  assert.equal(sample.files.length, 1);
  const flagged = formOf('API key: invented-credential');
  flagged.set('text', 'Review aB79pLm0F8VhJc5rD42KxZ3q [#File 1]');
  assert.equal(fake.runs.length, 0);
  const bad = formOf();
  bad.set('[#File 1]', new Blob(['test']), '../../other.txt');
  await assert.rejects(post(id, bad), { status: 415 });
  await assert.rejects(post(id, formOf('\0bad')), { status: 415 });
  const mixed = formOf();
  mixed.set('text', 'Read [#File 1] [#File 3] [#File 4] [#Image 1]');
  mixed.append('[#File 3]', new Blob(['\0private binary']), 'item.bin');
  mixed.append('[#File 4]', new Blob(['   ']), 'item.txt');
  mixed.append('[#Image 1]', new Blob(['broken']), 'item.png');
  await assert.rejects(post(id, mixed), {
    status: 415,
    body: {
      status: 415,
      message: 'Unreadable attachments',
      issues: [
        { marker: '[#File 3]', reason: 'document' },
        { marker: '[#File 4]', reason: 'document' },
        { marker: '[#Image 1]', reason: 'image' }
      ]
    }
  });
  assert.equal(fake.runs.length, 0);
  assert.equal((await getChat(id))!.messages.length, 0);
  await post(id, flagged);
  assert.ok(fake.runs.some((r) => r.input.includes('invented-credential')));
  const saved = (await getChat(id))!.messages;
  const { earlierFiles } = await import('#lib/server/chat-files.ts');
  assert.equal(
    (
      await earlierFiles(
        id,
        saved.map((m) => m.id)
      )
    ).length,
    1
  );
  const batch = insertFiles(
    '',
    [],
    Array.from({ length: 12 }, (_, i) => new File(['Sample ' + i], 'item.txt')),
    0,
    0
  );
  await post(id, await attachmentForm(batch.text, false, batch.files));
  assert.ok(fake.runs.some((r) => r.input.includes('[#File 12]') && r.input.includes('Sample 11')));
  const before = fake.runs.length;
  await assert.rejects(post(id, formOf('x '.repeat(360000))), { status: 413 });
  assert.equal(fake.runs.length, before);
  const slide = zipSync({
    'ppt/slides/slide1.xml': strToU8('<root><a:t>Garden club slides</a:t></root>')
  });
  const deck = formOf();
  deck.set('[#File 1]', new Blob([new Uint8Array(slide)]), 'item.pptx');
  assert.equal((await post(id, deck)).status, 200);
  assert.ok(fake.runs.some((r) => r.input.includes('Garden club slides')));
  assert.ok(!JSON.stringify((await getChat(id))!.messages).includes('Garden club slides'));
  const picture = () => {
    const form = formOf();
    form.set('text', 'Review [#Image 2] against [#File 1].');
    const png = PNG.sync.write(new PNG({ width: 32, height: 32 }));
    form.append('[#Image 2]', new Blob([new Uint8Array(png)]), 'item.png');
    return form;
  };
  if (process.platform !== 'darwin') return;
  await set('codex');
  const startImage = fake.runs.length;
  await post(id, picture());
  assert.ok(fake.runs.slice(startImage).some((r) => r.images?.length === 1));
  for (const cli of ['codex', 'claude']) {
    await set(cli);
    const start: number = fake.runs.length;
    const answer = await (await post(id, picture())).json();
    assert.equal(answer.reply.failed, false);
    const got: import('#lib/server/ai/run.ts').CliRun | undefined = fake.runs
      .slice(start)
      .find((r) => r.input.includes('Garden plant list'));
    assert.ok(got);
    if (cli === 'claude') {
      const { earlierFiles } = await import('#lib/server/chat-files.ts');
      const lines = (await getChat(id))!.messages.map((m) => m.id);
      const files = await earlierFiles(id, lines);
      const n = files.findIndex((f) => f.marker === '[#Image 2]') + 1;
      assert.ok(n > 0);
      const image = (await reopen(id, lines, n)).find((c) => c.type === 'image');
      assert.equal(image?.mimeType, 'image/png');
      assert.ok(image?.data);
    }
    assert.match(got.input, /Review \[#Image 2\] against \[#File 1\]/);
    assert.match(got.input, /\[#Image 2\] is attached image 1/);
    const instructions = [got.chatInput?.system, got.input, ...got.args].join('\n');
    assert.match(instructions, /spawn_worker/);
    assert.match(
      instructions,
      /Each worker receives the approved images and extracted document text directly/
    );
    if (cli === 'codex') {
      assert.ok(got.driver);
      assert.equal(got.images?.length, 1);
      assert.equal(existsSync(got.images![0]), false);
    } else {
      assert.ok(got.driver);
      assert.equal(got.images?.length, 1);
      assert.equal(existsSync(got.images![0]), false);
    }
  }
  const { GET: media } = await import('../src/routes/api/chats/[id]/media/[image]/+server.ts');
  const { deleteChat } = await import('#lib/server/chats.ts');
  const gallery = await createChat({ title: 'Examples' });
  const body = picture();
  body.set('text', 'Compare [#Image 2] and [#Image 5] with [#File 1].');
  const second = PNG.sync.write(new PNG({ width: 48, height: 36 }));
  body.append('[#Image 5]', new Blob([new Uint8Array(second)]), 'item.png');
  await post(gallery.id, body);
  const history = await (
    await GET({ params: { id: gallery.id } } as Parameters<typeof GET>[0])
  ).json();
  assert.doesNotMatch(JSON.stringify(history), /item\.png|iVBOR|Garden plant list/);
  const [prompt, answer] = history.messages;
  assert.equal(answer.attachedImages, undefined);
  assert.deepEqual(
    prompt.attachedImages.map((i: { alt: string }) => i.alt),
    ['Attached image 2', 'Attached image 5']
  );
  const key = prompt.attachedImages[1].id;
  const read = (chat: string, image = key) =>
    media({
      params: { id: chat, image },
      url: new URL('http://localhost/api/chats/' + chat + '/media/' + image)
    } as Parameters<typeof media>[0]);
  const photo = await read(gallery.id);
  assert.equal(photo.headers.get('content-type'), 'image/png');
  assert.equal(photo.headers.get('cache-control'), 'private, no-store');
  assert.deepEqual(Buffer.from(await photo.arrayBuffer()), second);
  assert.equal((await read(id)).status, 404);
  assert.equal((await read(gallery.id, 'upload-' + prompt.id + '-0')).status, 404);
  await deleteChat(gallery.id);
  assert.equal((await read(gallery.id)).status, 404);
  await set('grok');
  const profile = join(process.env.HOME!, '.grok');
  mkdirSync(profile, { recursive: true });
  writeFileSync(
    join(profile, 'auth.json'),
    JSON.stringify({ fixture: { expires_at: '2099-01-01T00:00:00Z' } })
  );
  let promptFile = '';
  useCliRunner(async (run) => {
    const ok = (stdout: string) => ({ stdout, stderr: '', timedOut: false, code: 0 });
    if (run.args[0] === '--version') return ok('grok 1.0.77');
    assert.equal(run.args[0], '--prompt-file');
    promptFile = run.args[1];
    const blocks = JSON.parse(readFileSync(promptFile, 'utf8'));
    assert.equal(blocks[0].type, 'image');
    assert.equal(blocks[0].mimeType, 'image/png');
    assert.equal(PNG.sync.read(Buffer.from(blocks[0].data, 'base64')).width, 32);
    assert.match(blocks[1].text, /Garden plant list/);
    return ok(
      JSON.stringify({
        type: 'result',
        result: JSON.stringify({ answer: 'Received.', sources: [] })
      })
    );
  });
  const grok = await (await post(id, picture())).json();
  assert.equal(grok.reply.failed, false);
  assert.ok(promptFile && !existsSync(promptFile));
  assert.ok(!JSON.stringify(await getChat(id)).includes('Garden plant list'));
  assert.equal(existsSync(join(process.env.UULI_HOME!, 'scans')), false);
});

test('attachment budgets reflect the agent, image size and remaining context', () => {
  const claude = { cli: 'claude' } as const;
  const codex = { cli: 'codex' } as const;
  const grok = { cli: 'grok' } as const;
  const small = { width: 64, height: 64, bytes: 200 };
  const large = { width: 2048, height: 2048, bytes: 500000 };
  const images = Array(101).fill(small);
  assert.equal(fitsChat(claude, 200, images), false);
  assert.equal(fitsChat({ ...claude, model: 'sonnet[1m]' }, 200, images), true);
  assert.equal(fitsChat(codex, 200, images), true);
  assert.equal(fitsChat(grok, 200, images), true);
  assert.equal(attachmentLimits(grok).images, Infinity);
  assert.equal(fitsChat(claude, 200, [{ ...large, bytes: 8000000 }]), false);
  assert.equal(fitsChat(grok, 200, [{ ...large, bytes: 8000000 }]), true);
  assert.equal(fitsChat(grok, 200, Array(9).fill(large)), true);
  assert.equal(fitsChat(grok, 300000, Array(9).fill(large)), false);
  assert.equal(fitsChat(codex, 100, Array(30).fill(large)), false);
  assert.equal(fitsChat(codex, 100, Array(30).fill(small)), true);
  assert.equal(fitsChat(codex, 100, Array(4).fill({ ...small, bytes: 13 * 1024 * 1024 })), false);
});

async function reopen(chat: string, lines: string[], number: number, owner = chat) {
  const { earlierFiles } = await import('#lib/server/chat-files.ts');
  const { handleLocalMcp } = await import('#lib/server/live/server.ts');
  const { closeTurn, openTurn } = await import('#lib/server/live/turn.ts');
  const { ownWords } = await import('#lib/server/chat/own-words.ts');
  const agent = { cli: 'claude' as const };
  const access = { agent, sources: {}, folders: [], aiReadsText: true };
  const question = 'Check the original attachment';
  const turn = openTurn({
    agent,
    access,
    firstLine: 1,
    now: new Date(),
    chat,
    question,
    list: { chat, line: 'line-now', own: ownWords(question), done: [] }
  })!;
  turn.snapshots = await earlierFiles(owner, lines);
  try {
    const response = await handleLocalMcp(
      new Request('http://127.0.0.1/mcp/local', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          authorization: 'Bearer ' + turn.token,
          'mcp-protocol-version': '2025-06-18'
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'read_attachment', arguments: { number } }
        })
      })
    );
    const { result } = await response.json();
    assert.ok(result);
    return result.content as { type: string; text?: string; mimeType?: string; data?: string }[];
  } finally {
    closeTurn(turn);
  }
}

test('follow-ups reuse results, read a checked snapshot only on demand and respect current access', async (t) => {
  const { earlierFiles } = await import('#lib/server/chat-files.ts');
  const { deleteChat } = await import('#lib/server/chats.ts');
  const mem = await memory();
  const fake = fakeCli(() => ({ text: 'Damage $32, size $30, delay $8. Total $70.' }));
  useCliRunner(fake.runner);
  models.useEmbedder(ownAxes());
  models.useReactor(async () => null);
  t.after(() => {
    useCliRunner(null);
    models.useEmbedder(null);
    models.useReactor(null);
  });
  const access = { sources: {}, folders: [], aiReadsText: true, agent: { cli: 'claude' } };
  await mem.setSetting('access', access);
  const { id } = await createChat({ title: 'Refunds' });
  const csv = 'id,reason,amount\nr2,damage,18\nr4,damage,14';
  const answer = await (await post(id, formOf(csv, 'csv'))).json();
  assert.equal(answer.reply.failed, false);
  const start = fake.runs.length;
  const follow = await POST({
    params: { id },
    request: new Request('http://localhost/api/chats/' + id, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'Add another size refund of $7.' })
    })
  } as never);
  assert.equal((await follow.json()).reply.failed, false);
  const prompts = fake.runs
    .slice(start)
    .map((r) => [r.chatInput?.system, r.input].join('\n'))
    .join('\n');
  assert.match(prompts, /read_attachment/);
  assert.match(prompts, /\$70/);
  assert.match(prompts, /newer corrections/);
  assert.match(prompts, /up-to-date source/);
  assert.doesNotMatch(prompts, /r2,damage,18|item\.csv/);
  const messages = (await getChat(id))!.messages;
  assert.doesNotMatch(JSON.stringify(messages), /r2,damage,18|item\.csv/);
  const lines = messages.map((m) => m.id);
  const files = await earlierFiles(id, lines);
  assert.equal(files.length, 1);
  assert.match(JSON.stringify(await reopen(id, lines, 1)), /r2,damage,18/);
  const other = await createChat({ title: 'Other' });
  assert.deepEqual(await earlierFiles(other.id, lines), []);
  assert.doesNotMatch(JSON.stringify(await reopen(other.id, lines, 1, id)), /r2,damage,18/);
  await mem.setSetting('access', { ...access, aiReadsText: false });
  assert.doesNotMatch(JSON.stringify(await reopen(id, lines, 1)), /r2,damage,18/);
  await mem.setSetting('access', access);
  await mem.db.query('update chat_attachments set body=$1 where message_id=$2', [
    csv + '\nAPI key: invented-credential',
    files[0].line
  ]);
  assert.match(JSON.stringify(await reopen(id, lines, 1)), /invented-credential/);
  await deleteChat(id);
  assert.equal(
    (await mem.db.query('select 1 from chat_attachments where message_id=$1', [files[0].line])).rows
      .length,
    0
  );
});
