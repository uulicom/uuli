import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { GuestRead } from '#lib/server/workflows/guest-read.ts';
import { useThrowawayHome } from './home.ts';

const home = realpathSync(join(useThrowawayHome('guest-read', { scan: true }), 'home'));
const { guestRead, guestReceipts, guestStatus } =
  await import('#lib/server/workflows/guest-read.ts');
const { memory } = await import('@uuli/memory');
const project = join(home, 'studio');
const access = {
  liveReads: true,
  aiReadsText: true,
  folders: [],
  sources: {},
  titlesOnly: ['~/studio/names']
};
const read = (q: GuestRead) => guestRead('~/studio', access, q);

test('a guest can inspect project files, with no inherited access to the rest of the home', async () => {
  mkdirSync(join(project, 'names'), { recursive: true });
  writeFileSync(join(project, 'gallery.ts'), 'first\nconst gallery = "swallow";\n');
  writeFileSync(join(project, 'names', 'paper.txt'), 'swallow: titles only');
  writeFileSync(join(project, '.env'), 'swallow: env only');
  writeFileSync(join(home, 'outside.txt'), 'swallow: outside');
  symlinkSync(join(home, 'outside.txt'), join(project, 'linked.txt'));
  symlinkSync(home, join(project, 'elsewhere'));
  const list = await read({ tool: 'list_folder', depth: 2 });
  assert.match(list.lines[0].passage!.passage, /gallery\.ts/);
  assert.doesNotMatch(JSON.stringify(list), /\.env|outside|linked\.txt/);
  const search = await read({ tool: 'search_files', query: 'swallow' });
  assert.equal(search.lines.length, 1);
  assert.equal(search.lines[0].passage?.file, true);
  assert.equal(search.lines[0].passage?.mine, false);
  assert.match(search.lines[0].passage!.passage, /gallery\.ts, line 2: const gallery/);
  for (const path of ['gallery.ts', '~/studio/gallery.ts', join(project, 'gallery.ts')]) {
    const file = await read({ tool: 'read_file', path, from_line: 2, lines: 1 });
    assert.equal(file.lines[0].passage?.passage, 'const gallery = "swallow";');
  }
  for (const path of [
    '.env',
    'names/paper.txt',
    '../outside.txt',
    '~/outside.txt',
    join(home, 'outside.txt'),
    'linked.txt',
    'elsewhere/outside.txt'
  ]) {
    assert.deepEqual((await read({ tool: 'read_file', path })).lines, []);
  }
  assert.deepEqual(
    (await read({ tool: 'search_files', query: 'swallow', in: 'elsewhere' })).lines,
    []
  );
  assert.deepEqual((await read({ tool: 'list_folder', path: '..' })).lines, []);
  for (const opts of [{ privateMode: true }, { liveReads: false }, { aiReadsText: false }]) {
    assert.deepEqual(
      (await guestRead(project, { ...access, ...opts }, { tool: 'list_folder' })).lines,
      []
    );
  }
  symlinkSync(project, join(home, 'alias'));
  for (const path of [undefined, '~', '~/alias']) {
    assert.deepEqual((await guestRead(path, access, { tool: 'list_folder' })).lines, []);
  }
});

test(
  'Git is limited to the approved checkout, with no external drivers or index writes',
  { skip: process.platform !== 'darwin' },
  async () => {
    const root = join(home, 'checkout');
    mkdirSync(root);
    const git = (...args: string[]) =>
      execFileSync('/usr/bin/git', ['-C', root, '-c', 'core.hooksPath=/dev/null', ...args], {
        encoding: 'utf8'
      });
    git('init', '-b', 'main');
    writeFileSync(join(root, 'main.ts'), 'before\n');
    git('add', 'main.ts');
    git(
      '-c',
      'user.name=Tester',
      '-c',
      'user.email=test@example.invalid',
      'commit',
      '-m',
      'Fixture'
    );
    git('config', 'diff.external', 'touch called');
    writeFileSync(join(root, 'main.ts'), 'after\n');
    writeFileSync(join(root, '.env'), 'unavailable');
    mkdirSync(join(root, 'sub'));
    const index = readFileSync(join(root, '.git', 'index'));
    const inspect = (
      what: 'status' | 'changes' | 'diff' | 'worktrees',
      file?: string,
      ref?: string
    ) => guestRead(root, access, { tool: 'repo_history', what, file, ref });
    const status = await inspect('status');
    assert.match(status.lines[0]?.passage?.passage ?? JSON.stringify(status.notes), /main\.ts/);
    assert.doesNotMatch(JSON.stringify(status), /\.env/);
    assert.match((await inspect('changes')).lines[0].passage!.passage, /main\.ts/);
    const patch = await inspect('diff', 'main.ts');
    assert.match(patch.lines[0].passage!.passage, /-before\n\+after/);
    const trees = await inspect('worktrees');
    assert.match(trees.lines[0].passage!.passage, /refs\/heads\/main/);
    assert.ok(!JSON.stringify(trees).includes(home));
    assert.equal((await inspect('diff', '*')).lines[0].passage!.passage, 'No differences.');
    for (const file of [undefined, '../outside.txt', '.env', '.git/config', 'sub']) {
      assert.deepEqual((await inspect('diff', file)).lines, []);
    }
    assert.deepEqual((await inspect('diff', 'main.ts', '--help')).lines, []);
    assert.deepEqual(
      (await guestRead(join(root, 'sub'), access, { tool: 'repo_history', what: 'status' })).lines,
      []
    );
    assert.deepEqual(index, readFileSync(join(root, '.git', 'index')));
    assert.equal(existsSync(join(root, 'called')), false);
  }
);

test('only attached, visible results reach a guest, as bounded complete records', async () => {
  const { db } = await memory();
  await db.query(`insert into chats(id,title,context) values ('parent','Studio',null),('other','Other',null),
    ('worker','Worker','handoff:parent'),('private','Private','handoff:parent'),
    ('archived','Archived','handoff:parent'),('detached','Detached','handoff:other')`);
  await db.query("update chats set title_private=true where id='private'");
  await db.query("update chats set archived_at=now() where id='archived'");
  await db.query(
    "insert into chat_messages(id,chat_id,role,text) values ('child-text','worker','uuli','RAW TRANSCRIPT')"
  );
  const token = 'P2-' + 'QXKV';
  for (const id of ['worker', 'private', 'detached', 'archived']) {
    await db.query(
      `insert into workflow_runs(id,parent_chat_id,title,status,stages,artifacts)
      values ($1,'parent',$2,'waiting_gate','[{"id":"stage","name":"Review"}]','{"secret":"RAW ARTIFACT"}')`,
      [id, id === 'worker' ? 'Build gallery ' + token : 'HIDDEN ' + id]
    );
    const findings = [
      { severity: 'blocking', file: 'gallery.ts', line: 2, summary: 'Missing bounds ' + token },
      { severity: 'suggestion', summary: 'Use a helper', resolution: { status: 'fixed' } },
      ...Array.from({ length: 15 }, () => ({
        severity: 'suggestion',
        summary: 'left out '.repeat(100)
      }))
    ];
    const receipt = {
      branch: 'feature/gallery',
      summary: 'Gallery added',
      findings,
      worktreePath: '/RAW PATH',
      checks: [{ detail: 'RAW OUTPUT' }]
    };
    await db.query(
      `insert into workflow_tasks(id,run_id,stage_id,agent_id,child_chat_id,title,brief,target,workspace,status,receipt)
      values ($1,$1,'stage','scout',$1,'Review','RAW BRIEF','{}','{}','completed',$2)`,
      [id, JSON.stringify(receipt)]
    );
  }
  const text = await guestReceipts(db, 'parent');
  assert.ok(text.length <= 8000);
  assert.doesNotMatch(text, /P2-|RAW|HIDDEN/);
  const run = JSON.parse(text);
  assert.equal(run.status, 'waiting_gate');
  assert.match(run.title, /Build gallery/);
  assert.equal(run.stages[0].stage, 'Review');
  assert.equal(run.stages[0].agent, 'scout');
  assert.equal(run.stages[0].branch, 'feature/gallery');
  assert.match(run.stages[0].findings[0].summary, /Missing bounds/);
  assert.equal(run.stages[0].findings[1].severity, 'suggestion');
  assert.ok(run.stages[0].moreFindings > 0);
  const status = await guestStatus(db, 'parent');
  assert.equal(status.lines.length, 1);
  assert.equal(status.lines[0].passage?.mine, false);
  assert.doesNotMatch(JSON.stringify(status), /P2-|RAW|HIDDEN/);
  assert.equal(await guestReceipts(db, 'other'), '');
  await db.query(`insert into workflow_runs(id,parent_chat_id,title,status,stages)
    select 'run-'||n,'parent','Feature '||n,'completed','[]'::jsonb from generate_series(1,4)n`);
  await db.query(`insert into workflow_tasks(id,run_id,stage_id,child_chat_id,title,brief,target,workspace,status,receipt)
    select r.id,r.id,'build','worker','Feature','RAW BRIEF','{}','{}','completed',
      jsonb_build_object('summary',repeat('sample',1000),'branch','feature/'||r.id)
    from workflow_runs r where r.id like 'run-%'`);
  const batch = await guestReceipts(db, 'parent');
  assert.equal(batch.split('\n').map((row) => JSON.parse(row)).length, 5);
  assert.match(batch, /Missing bounds/);
  assert.ok(batch.length <= 8000);
  await db.query("update chats set title_private=true where id='parent'");
  assert.equal(await guestReceipts(db, 'parent'), '');
});
