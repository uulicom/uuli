import assert from 'node:assert/strict';
import { test } from 'node:test';
import { retryImage } from '../src/lib/chats/image-recovery.ts';
import { useThrowawayHome } from './home.ts';
useThrowawayHome('image-recovery', { scan: true, closeMemory: true });
const { reviewState, beginImageReview, holdVisualApproval, reviewStatus } =
  await import('../src/lib/server/image-review.ts');
test('one missing screen retries independently, stops on success and respects cancellation', async () => {
  const counts = Array(21).fill(0);
  const c = new AbortController();
  const results = await Promise.all(
    counts.map((_, i) =>
      retryImage(
        async () => {
          counts[i]++;
          if (i === 9 && counts[i] < 3) throw Error();
          return true;
        },
        c.signal,
        [1, 1, 1]
      )
    )
  );
  assert.ok(results.every(Boolean));
  assert.equal(counts[9], 3);
  assert.equal(
    counts.reduce((a, b) => a + b),
    23
  );
  let tries = 0;
  assert.equal(
    await retryImage(
      async () => {
        tries++;
        return false;
      },
      c.signal,
      [1, 1]
    ),
    false
  );
  assert.equal(tries, 3);
  assert.equal(
    await retryImage(async () => {
      c.abort();
      return true;
    }, c.signal),
    false
  );
});
test('visual approvals wait for every requested screen and survive reload', async () => {
  const { createChat, deleteChat } = await import('../src/lib/server/chats.ts');
  const { memory } = await import('@uuli/memory');
  const { id } = await createChat({});
  const run = crypto.randomUUID();
  const current = beginImageReview(id);
  const ask = () => holdVisualApproval(id, 'Approve these mockups?', run);
  current.track(run, 'missing', false);
  assert.equal(await ask(), true);
  assert.equal(await holdVisualApproval(id, 'Approve a package install?', run), false);
  for (let i = 0; i < 21; i++)
    current.batch.images.push({ id: crypto.randomUUID(), mime: 'image/png', delivery: 'rendered' });
  assert.equal(await ask(), true);
  current.track(run, 'missing', true);
  assert.equal(await ask(), false);
  current.batch.images[3].delivery = 'pending';
  assert.equal(await ask(), true);
  current.batch.images[3].delivery = 'failed';
  assert.equal((await reviewStatus(id, run))?.failed, 1);
  current.close();
  const { db } = await memory();
  await db.query(
    "insert into chat_messages(id,chat_id,role,text,trail) values($1,$2,'uuli','Screens',$3)",
    [crypto.randomUUID(), id, JSON.stringify({ images: current.batch.images, imageReviewRun: run })]
  );
  assert.equal(await ask(), true);
  assert.equal(await reviewStatus(id, crypto.randomUUID()), undefined);
  assert.equal(reviewState([], 0).ready, false);
  await deleteChat(id);
});

test('unconfirmed visuals hold the review request and retain progress', async () => {
  const { reviewMessage } = await import('../src/lib/server/image-review.ts');
  const text = 'Backend tests passed.\nThe mockups are ready for your review.\nCan we proceed?';
  const held = reviewMessage(text, reviewState([], 1));
  assert.match(held, /on hold/);
  assert.match(held, /Backend tests passed/);
  assert.doesNotMatch(held, /ready for|proceed/);
  assert.equal(
    reviewMessage(text, reviewState([{ id: 'ok', mime: 'image/png', delivery: 'rendered' }], 0)),
    text
  );
});
