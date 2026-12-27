import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { TeamLibrary } from '../src/lib/chats/team.ts';
import { useThrowawayHome } from './home.ts';

useThrowawayHome('returning', { scan: true, closeMemory: true });
const { memory } = await import('@uuli/memory');
const { returningWork } = await import('#lib/server/projects.ts');
const { createChat } = await import('#lib/server/chats.ts');
const { treeKey, projectKey } = await import('#lib/server/folder-defaults.ts');
const { findRecent, homeHighlights, highlights, recentWork } =
  await import('#lib/ideas/returning.ts');
const { showControl, readLayout } = await import('#lib/chats/composer-controls.ts');
const { reviewSuggestion } = await import('#lib/chats/mentions.ts');

test('Home keeps only visible parent work and reveals neither private paths nor unsent drafts', async () => {
  const mem = await memory();
  const access = { privateMode: false, liveReads: true, liveWrites: true };
  await mem.setSetting('access', access);
  const { id } = await createChat({ title: 'Pick herbs' });
  await mem.setSetting(projectKey(id), '~/unlisted-folder');
  await mem.setSetting(treeKey(id), { branch: 'garden', folder: '~/unlisted-tree' });
  await mem.db.query('insert into unfinished (slot,chat_id,body) values ($1,$2,$3)', [
    'chat:' + id,
    id,
    'Unsent secret'
  ]);
  for (const [i, where] of [
    'title_private=true',
    "context='handoff:abc'",
    'archived_at=now()',
    'title_private=null'
  ].entries()) {
    const c = await createChat({ title: 'Hidden ' + i });
    await mem.db.query('update chats set ' + where + ' where id=$1', [c.id]);
    await mem.db.query(
      "insert into chat_messages(id,chat_id,role,text,rules) values ($1,$2,'uuli','private', $3::jsonb)",
      [c.id, c.id, i === 3 ? '[{"act":"new"}]' : '[]']
    );
  }
  const result = await returningWork();
  assert.equal(result.enabled, true);
  assert.equal(result.chats.length, 1);
  assert.equal(result.chats[0].id, id);
  assert.equal(result.chats[0].draft, true);
  assert.equal(result.chats[0].branch, 'garden');
  assert.equal(result.chats[0].project?.length, 64);
  assert.doesNotMatch(JSON.stringify(result), /unlisted|Unsent secret|Hidden/);
  await mem.setSetting('access', { ...access, liveWrites: false });
  assert.equal((await returningWork()).chats[0].branch, undefined);
  await mem.setSetting('access', { ...access, privateMode: true });
  assert.deepEqual(await returningWork(), { enabled: false, chats: [] });
});

test('Home prefers recent unfinished work while retaining all matches and original destinations', () => {
  const now = Date.now();
  const rows = recentWork(
    [{ id: 'a', title: 'Garden', updatedAt: now - 3000, branch: 'layout', draft: false }],
    [],
    [
      {
        id: 'b',
        familyId: 'original',
        chatId: 'a',
        title: 'My garden',
        saved: new Date(now).toISOString(),
        live: true
      },
      {
        id: 'original',
        chatId: 'a',
        title: 'Original garden',
        saved: new Date(now - 5000).toISOString(),
        live: true
      }
    ],
    ['first', 'second'].map((token) => ({
      token,
      name: 'Garden',
      path: '~/summer/Garden',
      provider: 'Claude Code',
      updatedAt: now - 1000,
      title: 'Garden',
      location: 'verified'
    }))
  );
  assert.deepEqual(
    homeHighlights(
      rows.filter((r) => r.session),
      now
    ),
    []
  );
  assert.deepEqual(
    homeHighlights(rows, now).map((r) => r.key),
    ['chat:a', 'ai:first']
  );
  assert.deepEqual(homeHighlights(rows, now + 31 * 86400000), []);
  const draft = {
    ...rows[0],
    origin: 'Uuli' as const,
    owner: 'd',
    key: 'chat:d',
    title: 'New chat',
    unfinished: true
  };
  assert.deepEqual(
    homeHighlights([draft, ...rows], now).map((r) => r.key),
    ['chat:a', 'ai:first']
  );
  assert.equal(homeHighlights([draft], now)[0].key, 'chat:d');
  assert.equal(rows[0].href, '/artifacts#b');
  assert.equal(findRecent(rows, 'My Artifacts', '').length, 1);
  assert.deepEqual(
    highlights(rows, now).map((r) => r.key),
    ['chat:a', 'ai:first']
  );
  assert.equal(highlights(rows, now)[0].href, '/chats/a?continueWork=1');
  assert.equal(highlights(rows, now + 31 * 86400000).length, 0);
  assert.equal(findRecent(rows, 'AI sessions', 'garden CLAUDE summer').length, 2);
  assert.equal(findRecent(rows, 'My Artifacts', 'Claude').length, 0);
  assert.equal(findRecent(rows, 'All', 'garden').length, 4);
});

test('pinning only affects layout, with explicit overrides and elevated access always visible', () => {
  const compact = readLayout('{');
  assert.equal(showControl('Model', compact, false), false);
  assert.equal(showControl('Reasoning', compact, true), true);
  assert.equal(showControl('Model', compact, false, { model: 'm' }), true);
  for (const mode of ['auto', 'plan', 'build'])
    assert.equal(showControl('Mode', compact, false, {}, mode), true);
  const pinned = readLayout(
    '{"pinned":["Reasoning","other","Reasoning"],"advanced":"yes","mode":"auto"}'
  );
  assert.deepEqual(pinned, { pinned: ['Reasoning'], advanced: false });
  assert.equal(showControl('Reasoning', pinned, false), true);
  assert.equal(showControl('Mode', pinned, false, {}, 'ask'), false);
  assert.equal(showControl('Mode', { ...pinned, advanced: true }, false, {}, 'ask'), true);
});

test('review prompts require a single available reviewer and never guess between matching names', () => {
  const a = {
    id: 'builtin-reviewer',
    role: 'review',
    name: 'Scout',
    slug: 'scout',
    target: { profileId: 'p' }
  };
  const lib = { profiles: [{ id: 'p' }], agents: [a] } as TeamLibrary;
  assert.match(reviewSuggestion(lib)?.message ?? '', /^@Scout review/);
  assert.equal(reviewSuggestion(lib, a.id), undefined);
  for (const unavailable of [{ limited: true }, { signInId: 'missing' }, { id: 'other' }])
    assert.equal(
      reviewSuggestion({ ...lib, profiles: [{ ...lib.profiles[0], ...unavailable }] }),
      undefined
    );
  assert.equal(
    reviewSuggestion({ ...lib, agents: [...lib.agents, { ...lib.agents[0], id: 'ambiguous' }] }),
    undefined
  );
});
test('typed continuation requests narrow only local suggestions, including ambiguous titles and dates', async () => {
  const { resumeMatches } = await import('#lib/ideas/returning.ts');
  const now = new Date(2026, 3, 7, 14);
  const date = new Date(2026, 3, 6, 10).getTime();
  const rows = recentWork(
    [],
    [],
    [],
    ['Claude Code', 'Codex', 'Claude Code', 'Claude Code'].map((provider, index) => ({
      provider,
      token: String(index),
      updatedAt: index === 3 ? now.getTime() : date,
      title: 'Home redesign',
      location: 'verified',
      name: 'Project'
    }))
  );
  const request = 'Can you pick up what I was doing with Claude on the Home redesign yesterday?';
  assert.deepEqual(
    resumeMatches(rows, request, now).map((r) => r.key),
    ['ai:0', 'ai:2']
  );
  assert.equal(resumeMatches(rows, 'Make a Home redesign', now).length, 0);
  assert.equal(resumeMatches(rows, 'Resume with Antigravity', now).length, 0);
});
test('the linked draft keeps one inspectable session reference on edits, never on clear, detach or near matches', async () => {
  const { referenceLine, sessionComposer, splitReference } =
    await import('#lib/chats/project-discovery.ts');
  const line = referenceLine('Claude Code', 'a'.repeat(40));
  const draft = {
    text: 'Continue my work' + line,
    files: [],
    attach(body: string) {
      draft.text = body;
    }
  } as unknown as Parameters<typeof sessionComposer>[0];
  const composer = sessionComposer(draft);
  assert.equal(composer.text, 'Continue my work');
  assert.equal(composer.reference?.line, line);
  composer.text = 'Review my work';
  assert.equal(draft.text, 'Review my work' + line);
  composer.attach('Check the file', []);
  assert.equal(draft.text, 'Check the file' + line);
  composer.detach();
  assert.equal(draft.text, 'Check the file');
  draft.text = 'Try again' + line;
  composer.text = '';
  assert.equal(draft.text, '');
  assert.equal(splitReference('hello' + line + ' extra'), undefined);
  assert.equal(
    splitReference('hello' + line.replace('read_ai_session', 'another_tool')),
    undefined
  );
});
