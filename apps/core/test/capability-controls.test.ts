import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AccessChoice } from '@uuli/contract';
import { useThrowawayHome } from './home.ts';

useThrowawayHome('capability-controls', { scan: true, closeMemory: true });
const { memory } = await import('@uuli/memory');
const sources = await import('../src/routes/api/sources/+server.ts');
const writing = await import('../src/routes/api/writing/+server.ts');

const request = (path: string, body: unknown, method = 'POST') =>
  new Request('http://localhost/api/' + path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body)
  });
const change = (body: unknown) => sources.PATCH({ request: request('sources', body, 'PATCH') });

test('Settings changes one source or detail without touching login, folders, other permissions or learned data', async () => {
  const mem = await memory();
  const before = {
    sources: { browser: true, files: true, agents: true },
    folders: ['/synthetic/notes'],
    agent: { cli: 'codex', profileDir: '/synthetic/agent' },
    liveWrites: false,
    deep: {
      documents: true,
      searches: true,
      fullDisk: true,
      aiPrompts: true,
      aiTurns: true,
      calendar: true
    }
  } satisfies AccessChoice;
  await mem.setSetting('access', before);
  await mem.setSetting('unrelated', 'untouched');
  const responses = await Promise.all([
    change({ source: 'browser', on: false }),
    change({ source: 'files', on: false }),
    change({ detail: 'searches', on: false })
  ]);
  assert(responses.every((r) => r.ok));
  let view = await (
    await sources.GET({ url: new URL('http://localhost/api/sources?choices') })
  ).json();
  assert.equal(view.selected.browser, false);
  assert.equal(view.selected.files, false);
  assert.equal(view.searches, false);
  assert.ok(view.options.some((s: { kind: string }) => s.kind === 'files'));
  assert.ok(!view.options.some((s: { kind: string }) => s.kind === 'mail'));
  assert.equal(view.agents, undefined);
  assert.equal(view.saved, undefined);
  for (const bad of [
    { detail: 'mail', on: true },
    { source: 'messages', on: true },
    { source: 'missing', on: false },
    { source: 'files', detail: 'documents', on: true },
    { on: 'false' }
  ])
    assert.equal((await change(bad)).status, 400);
  assert.deepEqual(await mem.getSetting('access'), {
    ...before,
    sources: { ...before.sources, browser: false, files: false },
    deep: { ...before.deep, searches: false }
  });
  assert.equal(await mem.getSetting('unrelated'), 'untouched');
  await mem.setSetting('access', { sources: {}, folders: [] });
  assert.ok((await change({ detail: 'documents', on: true })).ok);
  view = await (await sources.GET({ url: new URL('http://localhost/api/sources?choices') })).json();
  assert.equal(view.documents, true);
  assert.equal(view.searches, false);
  assert.deepEqual(await mem.getSetting('access'), {
    sources: {},
    folders: [],
    deep: { documents: true }
  });
});

test('voice controls keep explicit guide edits and corrections with studying off, and let the user remove them', async () => {
  const post = (body: unknown) =>
    writing.POST({ request: request('writing', body) } as Parameters<typeof writing.POST>[0]);
  assert.ok((await post({ action: 'study', on: false })).ok);
  assert.ok((await post({ action: 'edit', part: 'overall', text: 'Use direct sentences.' })).ok);
  let view = (
    await (
      await post({
        action: 'correct',
        kind: 'note',
        text: 'End with the date.',
        register: 'texting'
      })
    ).json()
  ).status;
  assert.equal(view.study, false);
  assert.equal(view.guide.overall, 'Use direct sentences.');
  assert.equal(view.guide.corrections.at(-1).text, 'End with the date.');
  const id = view.guide.corrections.at(-1).id;
  assert.ok((await post({ action: 'uncorrect', id })).ok);
  const fb = await (await post({ action: 'not-like-me', what: 'Use fewer adjectives.' })).json();
  assert.equal(fb.refined, false);
  assert.equal(fb.status.guide.feedback.at(-1).what, 'Use fewer adjectives.');
  await post({ action: 'uncorrect', id: fb.status.guide.feedback.at(-1).id });
  await post({ action: 'edit', part: 'overall', text: '' });
  view = await (await writing.GET()).json();
  assert.equal(view.guide.overall, null);
  assert.equal(view.guide.corrections.length, 0);
  assert.equal(view.guide.feedback.length, 0);
  assert.equal((await post({ action: 'correct', text: 'My one-time code is 483920' })).status, 422);
});
