import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { ownAxes } from './fake-embed.ts';
import { useThrowawayHome } from './home.ts';

useThrowawayHome('worker-cleanup', { scan: true, tmp: true });
const { withHistory } = await import('#lib/server/diagnostics.ts');
const { openHistory } = await import('#lib/server/diagnostic-store.ts');
const { memory } = await import('@uuli/memory');
const { useEmbedder, useReactor } = await import('@uuli/models');
const { createChat, say, waiting, stopChatWork } = await import('#lib/server/chats.ts');
const { initializeEmptyRoot } = await import('#lib/server/projects.ts');
const { beginWork, worktreeMissing } = await import('#lib/server/live/worktree.ts');
const { provisionWorker } = await import('#lib/server/workflows/git-handoff.ts');
const { waitForWork, workRequest } = await import('#lib/server/live/work-wait.ts');
const { openPermitCall, askLocal, permitAsks } = await import('#lib/server/ai/permits.ts');
const { fakeCli } = await import('./fake-cli.ts');
const { useCliRunner } = await import('#lib/server/ai/run.ts');
const { POST } = await import('../src/routes/api/chats/bulk/+server.ts');
const { DELETE } = await import('../src/routes/api/chats/[id]/+server.ts');

async function request(body: object) {
  const request = new Request('http://localhost/api/chats/bulk', {
    method: 'POST',
    body: JSON.stringify(body)
  });
  return (await POST({ request } as Parameters<typeof POST>[0])).json();
}

for (const [operation, permanent] of [
  ['Delete', false],
  ['Delete', true],
  ['Archive', true]
] as const) {
  test(
    operation +
      ' on a parent stops both active workers and ' +
      (permanent ? 'removes reviewed copies' : 'keeps all files'),
    async (t) => {
      if (worktreeMissing() || process.platform === 'win32')
        return t.skip('Needs sandboxed native Git');
      const mem = await memory();
      await mem.setSetting('access', {
        aiReadsText: true,
        liveReads: true,
        liveWrites: true,
        agent: { cli: 'claude' },
        folders: [],
        sources: {}
      });
      useEmbedder(ownAxes());
      useReactor(async () => null);
      const path = mkdtempSync(join(realpathSync(process.env.UULI_SCAN_HOME!), 'Gardens'));
      await initializeEmptyRoot(path);
      const parent = (await createChat({})).id;
      const child = async () => (await createChat({ context: 'handoff:' + parent })).id;
      const first = await child();
      const second = await child();
      const stop = new AbortController();
      t.after(async () => {
        stop.abort();
        await stopChatWork([parent, first, second]);
        useCliRunner(null);
        useEmbedder(null);
        useReactor(null);
      });
      const base = await beginWork(parent, path, 'head');
      assert.ok(base.ok);
      const runId = randomUUID();
      const project = { path, baseBranch: 'main' };
      const sessions = [base.session];
      await mem.db.query(
        `insert into workflow_runs(id,parent_chat_id,status,title,stages)
        values($1,$2,'running','Check gardens','[]')`,
        [runId, parent]
      );
      for (const chat of [first, second]) {
        const workerId = randomUUID();
        sessions.push(await provisionWorker({ chat, runId, workerId, project }));
        await mem.db.query(
          `insert into workflow_tasks(id,run_id,child_chat_id,stage_id,title,brief,status,target,workspace)
        values($1,$2,$3,'plan','Survey','Inspect','running','{}','{}')`,
          [workerId, runId, chat]
        );
      }
      for (const session of sessions) writeFileSync(join(session.folder, 'plan.txt'), 'draft');
      const signals: AbortSignal[] = [];
      const ready = Promise.withResolvers<void>();
      const fake = fakeCli(async (run) => {
        const chat = signals.length ? second : first;
        signals.push(run.signal!);
        const pending =
          chat === first
            ? waitForWork(chat, 'start', path, stop.signal, () => {})
            : askLocal(
                openPermitCall({ scope: 'chat:' + chat, chat, where: 'A chat' }, [], true),
                { preview: 'open-preview', title: 'Open preview?', detail: 'Local page' },
                {},
                stop.signal
              );
        if (signals.length === 2) ready.resolve();
        await pending;
        return { text: 'Stopped.' };
      });
      useCliRunner(fake.runner);
      const history = openHistory(join(process.env.UULI_HOME!, randomUUID()));
      t.after(() => history.close());
      const answers = withHistory(history, () =>
        Promise.all([say(first, 'Check paths'), say(second, 'Check gates')])
      );
      await Promise.race([ready.promise, answers]);
      assert.equal(signals.length, 2);
      assert.ok(workRequest(first, 'start', path));
      assert.ok(permitAsks().some((p) => p.chat === second));
      const selection = { ids: [parent], operation: 'Delete' };
      const archive = await request({
        ...selection,
        operation: 'Archive',
        action: 'review-trees'
      });
      assert.ok(archive.stop);
      await assert.rejects(request({ ...selection, action: 'stop-review', stop: archive.stop }), {
        status: 409
      });
      // Run the dialog's choices against the real routes, with plain state under Node.
      Object.defineProperty(globalThis, '$state', {
        configurable: true,
        value: (v: unknown) => v
      });
      t.after(() => {
        Reflect.deleteProperty(globalThis, '$state');
      });
      const { cleanup, reviewTrees, confirmCleanup, cancelCleanup, setAllChoice } =
        await import('#lib/chats/cleanup.svelte.ts');
      t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
        assert.equal(url, '/api/chats/bulk');
        return POST({ request: new Request('http://localhost' + url, init) } as Parameters<
          typeof POST
        >[0]);
      });
      const confirmation = reviewTrees([parent], operation);
      for (let i = 0; cleanup.busy && i < 500; i++) await new Promise((r) => setTimeout(r, 10));
      const review = cleanup.review;
      assert.ok(review);
      assert.equal(review.workers, 2);
      assert.equal(review.trees.length, 3);
      assert.ok(review.stop);
      await assert.rejects(request({ ...selection, action: 'stop-review', stop: 'stale' }), {
        status: 409
      });
      assert.ok(signals.every((signal) => !signal.aborted));
      const remove = () => DELETE({ params: { id: parent } } as Parameters<typeof DELETE>[0]);
      const started = performance.now();
      if (!permanent) {
        cancelCleanup();
        assert.equal(await confirmation, false);
        assert.ok(signals.every((signal) => !signal.aborted));
      }
      const result = permanent ? confirmCleanup() : remove();
      await Promise.race([result, answers]);
      assert.ok(signals.every((signal) => signal.aborted));
      assert.equal(workRequest(first, 'start', path), undefined);
      assert.ok(!permitAsks().some((p) => p.chat === second));
      assert.ok(performance.now() - started < 500);
      await result;
      const replies = await answers;
      if (permanent) assert.ok(replies.every((r) => r?.reply.trail?.stopped));
      else assert.deepEqual(replies, [null, null]);
      assert.ok(!waiting(first).thinking && !waiting(second).thinking);
      assert.deepEqual(
        history.read(0).filter((row) => row.event === 'chat.checkpoint' && row.level === 'warn'),
        []
      );
      if (permanent) {
        assert.equal(review.stop, undefined);
        assert.equal(review.trees.length, 3);
        assert.ok(
          review.trees.every((tree) => tree.choice === 'keep' && 'dirty' in tree && tree.dirty)
        );
        assert.ok(sessions.every((session) => existsSync(session.folder)));
        setAllChoice('permanent');
        await confirmCleanup();
        assert.equal(cleanup.error, '');
        assert.equal(await confirmation, true);
        if (operation === 'Archive') await request({ action: 'archive', ids: [parent] });
        else await remove();
      }
      for (const session of sessions) assert.equal(existsSync(session.folder), !permanent);
    }
  );
}
