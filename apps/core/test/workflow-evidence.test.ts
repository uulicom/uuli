import assert from 'node:assert/strict';
import { test } from 'node:test';
import { join } from 'node:path';
import { writeFile, symlink, link, realpath } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { useThrowawayHome } from './home.ts';
const root = useThrowawayHome('workflow-evidence', { scan: true });
const { team, parentTurn, access, mem, db } = await import('./worker-fixture.ts');
const { orchestration } = await import('#lib/server/workflows/tools.ts');
const { relativeArtifact, textArtifact, comparison } =
  await import('#lib/server/workflows/evidence.ts');
const { saveGeneratedImage, localChatImage } = await import('#lib/server/chat-media.ts');
const { revokeWorkerPermissions } = await import('#lib/server/live/worker-grants.ts');
await mem.setSetting('access', access);
await mem.setSetting('maxConcurrentWorkers', 0);
test('reads bounded regular files and compares revisions', async () => {
  for (const p of [
    '../escape',
    'a/../b',
    '/tmp/file',
    'keychains/x',
    'a/.git/config',
    'C:\\x',
    '.env',
    'a//x'
  ])
    assert.equal(relativeArtifact(p), false);
  assert.ok(relativeArtifact('review/screen.png'));
  const path = join(await realpath(root), 'example.txt');
  await writeFile(path, 'one');
  assert.equal(await textArtifact(path), 'one');
  assert.match(comparison('one', 'two').patch, /\+two/);
  await symlink(path, path + '-link');
  await assert.rejects(textArtifact(path + '-link'));
  await link(path, path + '-hard');
  assert.equal(await textArtifact(path), undefined);
});
test('parent reads history and batches nine worker images without a copy or a new assignment', async (t) => {
  const a = await team(t, ['completed', 'completed']);
  const turn = await parentTurn(t, a.parent);
  const [first, other] = a.rows;
  const child = first.child_chat_id!;
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64'
  );
  const images = await Promise.all(Array.from({ length: 9 }, () => saveGeneratedImage(child, png)));
  await db.query(
    "insert into chat_messages(id,chat_id,role,text,trail) values($1,$2,'uuli','reviewed orchard',$3)",
    [
      randomUUID(),
      child,
      JSON.stringify({
        images,
        steps: [
          { kind: 'think', text: 'private thought' },
          { kind: 'command', text: 'test', native: { output: 'orchard passed' } }
        ]
      })
    ]
  );
  const call = (evidence: string, extra = {}) =>
    orchestration(turn, 'check_workers', { runId: a.id, resultFor: first.id, evidence, ...extra });
  const history = await call('history');
  assert.match(JSON.stringify(history), /reviewed orchard/);
  assert.doesNotMatch(JSON.stringify(history), /private thought/);
  assert.match(JSON.stringify(await call('logs')), /orchard passed/);
  assert.match(JSON.stringify(await call('artifacts')), new RegExp(images[0].id));
  const { localCatalog } = await import('#lib/server/ai/local-catalog.ts');
  turn.coordinating = true;
  turn.teamRun = a.id;
  const catalog = await localCatalog(turn, true);
  assert.ok(catalog);
  const throughGate = await catalog.call(
    'check_workers',
    { runId: a.id, resultFor: first.id, evidence: 'history' },
    turn.signal
  );
  assert.match(JSON.stringify(throughGate), /reviewed orchard/);
  assert.deepEqual((await call('file', { paths: [images[0].id] })).attachmentPng, png);
  assert.match(
    JSON.stringify(await call('compare', { compareWith: other.id })),
    new RegExp(images[0].id)
  );
  const staged: string[] = [];
  const saved = await saveGeneratedImage(a.parent, png);
  turn.showImage = (bytes, alt, team, receipt) => {
    assert.equal(team, true);
    if (!staged.length) receipt?.(saved.id);
    assert.deepEqual(bytes, png);
    staged.push(alt!);
    return true;
  };
  const paths = images.map((i) => i.id);
  await call('images', { paths, resultFor: other.id });
  assert.equal(staged.length, 0);
  assert.ok((await call('images', { paths, attempt: 999 })).refused);
  const result = await call('images', { paths });
  assert.deepEqual(staged, paths);
  assert.match(JSON.stringify(result), new RegExp(saved.id));
  assert.doesNotMatch(JSON.stringify(await call('delivery')), new RegExp(saved.id));
  await db.query(
    "insert into chat_messages(id,chat_id,role,text,trail) values($1,$2,'uuli','Saved review',$3)",
    [randomUUID(), a.parent, JSON.stringify({ images: [saved] })]
  );
  assert.match(JSON.stringify(await call('delivery')), new RegExp(saved.id));
  const { beginImageReview } = await import('#lib/server/image-review.ts');
  const review = beginImageReview(a.parent);
  review.track(a.id, 'screens', true);
  const ids = images.slice(0, 7).map(() => randomUUID());
  for (const id of ids) review.batch.images.push({ id, mime: 'image/png', delivery: 'rendered' });
  const report = async (paths: string[]) => {
    const result = await call('delivery', { paths });
    return JSON.parse(result.lines[0].passage!.passage).delivery;
  };
  assert.equal((await report(ids)).ready, true);
  assert.equal((await report(ids.slice(1))).ready, false);
  assert.equal((await report([saved.id])).matches, false);
  review.batch.images[0].delivery = 'pending';
  const incomplete = await report(ids);
  assert.equal(incomplete.pending, 1);
  assert.equal(incomplete.ready, false);
  review.close();
  assert.match(JSON.stringify(result), /batch.*2/);
  assert.ok((await call('history', { resultFor: randomUUID() })).refused);
  revokeWorkerPermissions([child]);
  assert.ok((await call('images', { paths })).refused);
  assert.equal(staged.length, 9);
  const outside = join(root, 'outside.png');
  await writeFile(outside, png);
  assert.equal(await localChatImage(join(root, 'checkout'), outside, true), undefined);
});
