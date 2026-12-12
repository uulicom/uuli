import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Observation, SourceKind } from '@uuli/contract';
import { ROAST_CAPTION, ROASTS, roastFor, roastPost, type RoastId } from '#lib/reveal/roast.ts';
import { useThrowawayHome } from './home.ts';

useThrowawayHome('reveal-roast', { closeMemory: true });
const { POST } = await import('../src/routes/api/reveal/roast/+server.ts');
const { memory } = await import('@uuli/memory');

const privateWords = 'Robin, pilot at Juniper Kites, robin@example.test, /Users/robin/Flight plan';
const observation = (source: SourceKind): Observation => ({
  id: 'r1',
  claim: privateWords,
  highlights: [privateWords],
  bucket: 'work',
  why: privateWords,
  confidence: 'high',
  evidence: [{ source, detail: privateWords }]
});

test('only broad source choices reach the roast, even when every text field identifies someone', () => {
  const obs = [observation('git'), observation('browser')];
  assert.equal(roastFor(obs), 'tabsAndCode');
  assert.equal(roastFor([...obs].reverse()), 'tabsAndCode');
  assert.equal(roastFor([observation('calendar'), observation('messages')]), 'meetingsAndMessages');
  assert.equal(
    roastFor([
      { ...obs[0], confidence: 'low' },
      { ...obs[1], open: true }
    ]),
    'general'
  );
  assert.equal(roastFor([]), 'general');
  for (const id of Object.keys(ROASTS) as RoastId[]) {
    const post = roastPost(id);
    assert.equal(post, `${ROAST_CAPTION}\n\n“${ROASTS[id]}”`);
    assert.ok(post.length < 280);
    assert.doesNotMatch(post, /Robin|Juniper|example\.test|\/Users\//i);
  }
});

const share = (id: unknown) =>
  POST({
    request: new Request('http://localhost/api/reveal/roast', {
      method: 'POST',
      body: JSON.stringify({ id, text: privateWords })
    })
  } as Parameters<typeof POST>[0]);

test('Share prepares only the displayed fixed joke and records its size before giving the link', async () => {
  const mem = await memory();
  for (const bad of [privateWords, '__proto__', 'toString', null])
    assert.equal((await share(bad)).status, 400);
  assert.deepEqual(await mem.egress({ limit: 10 }), []);
  const res = await share('tabs');
  assert.equal(res.status, 200);
  const url = new URL((await res.json()).url);
  assert.equal(url.origin + url.pathname, 'https://x.com/intent/tweet');
  assert.deepEqual([...url.searchParams], [['text', roastPost('tabs')]]);
  const [row] = await mem.egress({ limit: 10 });
  assert.equal(row.purpose, 'roast');
  assert.equal(row.to, 'web:x.com');
  assert.equal(row.bytes, Buffer.byteLength(roastPost('tabs')));
  assert.doesNotMatch(JSON.stringify(row), /Got Roasted|Juniper/);
  await mem.db.query('alter table egress rename to egress_away');
  try {
    const refused = await share('tabs');
    assert.equal(refused.status, 503);
    assert.equal((await refused.json()).url, undefined);
  } finally {
    await mem.db.query('alter table egress_away rename to egress');
  }
});
