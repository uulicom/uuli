import assert from 'node:assert/strict';
import { test, mock } from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, realpathSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { useThrowawayHome } from './home.ts';
const root = useThrowawayHome('direct-preview', { scan: true, closeMemory: true });
const home = realpathSync(join(root, 'home'));
const source = join(home, 'Orchard');
mkdirSync(join(source, '.git'), { recursive: true });
const trees = await import('#lib/server/live/worktree.ts');
const defaults = await import('#lib/server/folder-defaults.ts');
let began = 0;
mock.module('#lib/server/live/worktree.ts', {
  exports: {
    ...trees,
    preferredBase: async () => 'head',
    beginWork: async () => {
      began++;
      return {
        ok: true,
        session: { id: crypto.randomUUID(), folder: join(home, 'Copy'), worktree: { source } }
      };
    }
  }
});
mock.module('#lib/server/folder-defaults.ts', {
  exports: { ...defaults, developerFolder: async () => ({ saved: { scope: 'folder' } }) }
});
const { prepareAutoProject, requestsDevelopment } = await import('#lib/server/live/mode.ts');
const { memory } = await import('@uuli/memory');
const { chatChoiceKey, idOf } = await import('#lib/server/chat-models.ts');
test('a linked Developer folder waits to isolate until code changes, tests or PR checkout', async () => {
  const mem = await memory();
  const agent = { cli: 'codex' as const };
  const chat = crypto.randomUUID(),
    project = '~/Orchard';
  await mem.setSetting('access', {
    agent,
    liveReads: true,
    liveWrites: true,
    aiReadsText: true,
    sources: {},
    folders: []
  });
  await mem.setSetting(defaults.projectKey(chat), project);
  await mem.setSetting(defaults.isolationKey(chat), true);
  await mem.setSetting(chatChoiceKey(chat), {
    profile: idOf(agent),
    mode: 'auto',
    autoProject: project
  });
  const ask = (q: string) =>
    prepareAutoProject(chat, q, agent, project, new AbortController().signal);
  for (const text of [
    'Can you launch my moog?',
    'Start the dev server',
    'Open the preview',
    'Launch configuration Moog keyboard',
    'Stop the server'
  ]) {
    assert.equal(requestsDevelopment(text), false, text);
    await ask(text);
    assert.equal(began, 0, text);
  }
  for (const text of [
    'Now add a reverb knob',
    'Run the tests',
    'Check out PR #42 and start the server',
    'Build and launch the app'
  ]) {
    const previous = began;
    assert.ok((await ask(text))?.worktree, text);
    assert.equal(began, previous + 1);
  }
});

test('project approval rechecks the real revision, private files, checkout and chat', async (t) => {
  if (process.platform !== 'darwin') return t.skip('Mac trusted previews');
  const { linkedPreview, previewClean, previewRevision, ownsProjectPreview } =
    await import('#lib/server/live/preview-session.ts');
  const { projectPreviewFiles } = await import('#lib/server/live/preview-files.ts');
  const { createChat, stopChatWork } = await import('#lib/server/chats.ts');
  const { projectIntent } = await import('#lib/server/live/preview-intent.ts');
  assert.equal(
    projectIntent('Can you launch my moog?', ['Synth', 'Moog keyboard']).configuration,
    'Moog keyboard'
  );
  assert.equal(
    projectIntent('Can you launch my moog?', ['Moog drum', 'Moog keyboard']).configuration,
    undefined
  );
  const git = (...args: string[]) =>
    execFileSync('/usr/bin/git', ['-C', source, '-c', 'core.hooksPath=/dev/null', ...args], {
      encoding: 'utf8'
    }).trim();
  git('init', '-q');
  writeFileSync(join(source, '.gitignore'), '.env.local\n');
  git('add', '.gitignore');
  git(
    '-c',
    'user.name=Orchard',
    '-c',
    'user.email=orchard@example.test',
    'commit',
    '--no-gpg-sign',
    '-qm',
    'initial'
  );
  const agent = { cli: 'codex' as const };
  const mem = await memory();
  const chat = (await createChat({})).id;
  const project = '~/Orchard';
  await mem.setSetting('access', {
    agent,
    liveReads: true,
    liveWrites: true,
    aiReadsText: true,
    sources: {},
    folders: []
  });
  await mem.setSetting(defaults.isolationKey(chat), true);
  await mem.setSetting(defaults.projectKey(chat), project);
  await mem.setSetting(chatChoiceKey(chat), {
    profile: idOf(agent),
    mode: 'auto',
    autoProject: project
  });
  const lease = await linkedPreview(chat, agent);
  assert.ok(lease);
  assert.equal(await previewRevision(lease), git('rev-parse', 'HEAD'));
  assert.equal(await previewClean(lease), true);
  const original = join(source, '.env.local');
  writeFileSync(original, 'COLOR=green');
  assert.deepEqual(await projectPreviewFiles(source, ['.env.local']), [original]);
  writeFileSync(join(source, '.env'), 'COLOR=yellow');
  await assert.rejects(projectPreviewFiles(source, ['.env']));
  assert.equal(await previewClean(lease), false);
  assert.ok(
    (
      await prepareAutoProject(
        chat,
        'Now add a reverb knob',
        agent,
        project,
        new AbortController().signal
      )
    )?.worktree
  );
  assert.ok(await ownsProjectPreview(chat, lease.id));
  await mem.setSetting(defaults.projectKey(chat), '~/Other');
  assert.ok(!(await ownsProjectPreview(chat, lease.id)));
  await mem.setSetting(defaults.projectKey(chat), project);
  await stopChatWork([chat]);
  assert.ok(!(await ownsProjectPreview(chat, lease.id)));
  assert.equal(readFileSync(original, 'utf8'), 'COLOR=green');
});
