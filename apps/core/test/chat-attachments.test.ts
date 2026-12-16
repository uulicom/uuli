import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PNG } from 'pngjs';
import { strToU8, zipSync } from 'fflate';
import { useThrowawayHome } from './home.ts';
import {
  insertFiles,
  withoutMarkers,
  withMarkers,
  attachmentForm
} from '#lib/chats/attachments.ts';

const root = useThrowawayHome('attachments', { tmp: true });
const { fakeCli } = await import('./fake-cli.ts');
const { ownAxes } = await import('./fake-embed.ts');
const { memory } = await import('@uuli/memory');
const models = await import('@uuli/models');
const { useCliRunner } = await import('#lib/server/ai/run.ts');
const { createChat, getChat } = await import('#lib/server/chats.ts');
const { POST } = await import('../src/routes/api/chats/[id]/+server.ts');

test('insert at the caret, preserve the other numbers and leave only user text for draft storage', async () => {
  const note = new File(['text'], 'Private.txt');
  const image = new File(['image'], 'clipboard.png', { type: 'image/png' });
  const r = insertFiles('Compare and explain', [], [note, image, note], 7, 7);
  assert.equal(r.text, 'Compare [#File 1] [#Image 1] [#File 2] and explain');
  assert.equal(r.text.slice(r.caret), ' and explain');
  assert.equal(withoutMarkers(r.text, r.files), 'Compare and explain');
  assert.equal(withoutMarkers(r.text, [r.files[0]]), 'Compare [#Image 1] [#File 2] and explain');
  assert.equal(withMarkers('Review', [r.files[2]]), 'Review [#File 2]');
  assert.throws(() => insertFiles('', [], Array(9).fill(note), 0, 0));
  const form = await attachmentForm(r.text, false, [r.files[0]]);
  assert.equal((form.get('[#File 1]') as File).name, 'item.txt');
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
    request: new Request('http://localhost/api/chats/' + id, { method: 'POST', body })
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
  await assert.rejects(post(id, formOf('API key: invented-credential')), (err: unknown) => {
    const e = err as { status: number; body: { hint: { attachment?: string } } };
    assert.equal(e.status, 422);
    assert.equal(e.body.hint.attachment, '[#File 1]');
    assert.ok(!JSON.stringify(e.body).includes('invented-credential'));
    return true;
  });
  const bad = formOf();
  bad.set('[#File 1]', new Blob(['test']), '../../other.txt');
  await assert.rejects(post(id, bad), { status: 415 });
  await assert.rejects(post(id, formOf('\0bad')), { status: 415 });
  assert.equal(fake.runs.length, 0);
  assert.equal((await getChat(id))!.messages.length, 0);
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
    const png = PNG.sync.write(new PNG({ width: 12, height: 12 }));
    form.append('[#Image 2]', new Blob([new Uint8Array(png)]), 'item.png');
    return form;
  };
  await set('grok');
  await assert.rejects(post(id, picture()), { status: 409 });
  if (process.platform !== 'darwin') return;
  const helper = join(root, 'scan.sh');
  const stub = (text: string) =>
    writeFileSync(
      helper,
      "#!/bin/sh\ncat >/dev/null\nprintf '%s' '" +
        JSON.stringify({ ok: true, kind: 'image', pageCount: 1, pages: [{ page: 1, text }] }) +
        "'\n",
      { mode: 0o700 }
    );
  process.env.UULI_SCAN_HELPER = helper;
  await set('codex');
  await assert.rejects(post(id, picture()), { status: 424 });
  stub('Your verification code is 777777');
  await assert.rejects(post(id, picture()), { status: 422 });
  stub('Green leaves');
  for (const cli of ['codex', 'claude']) {
    await set(cli);
    const start: number = fake.runs.length;
    const answer = await (await post(id, picture())).json();
    assert.equal(answer.reply.failed, false);
    const got: import('#lib/server/ai/run.ts').CliRun | undefined = fake.runs
      .slice(start)
      .find((r) => r.input.includes('Garden plant list'));
    assert.ok(got);
    assert.match(got.input, /Review \[#Image 2\] against \[#File 1\]/);
    assert.match(got.input, /\[#Image 2\] is attached image 1/);
    if (cli === 'codex') {
      assert.ok(got.args.includes('--image'));
      assert.equal(got.images?.length, 1);
      assert.equal(existsSync(got.images![0]), false);
    } else {
      assert.equal(JSON.parse(got.input).message.content[0].type, 'image');
    }
  }
  assert.ok(!JSON.stringify(await getChat(id)).includes('Garden plant list'));
  assert.equal(existsSync(join(process.env.UULI_HOME!, 'scans')), false);
});
