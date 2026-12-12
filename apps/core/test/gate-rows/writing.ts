// The gate's rows for the voice guide, the reveal, the Mirror, speech and the developer judge. Each
// registers its own tests when the runner imports it, and may replace an exit's builder in
// `builders` with that exit's own code.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Reveal } from '@uuli/contract';
import { embed } from '@uuli/models';
import { callAi } from '../../src/lib/server/ai/call.ts';
import { openGate } from '../../src/lib/server/gate/index.ts';
import type { Exit } from '../../src/lib/server/gate/types.ts';
import { judgeAnswer } from '../../src/lib/server/evals/judge.ts';
import { askMirror } from '../../src/lib/server/mirror.ts';
import { saveElevenKey, speak } from '../../src/lib/server/voice.ts';
import { voiceContext } from '../../src/lib/server/writing/context.ts';
import { saveChoice } from '../../src/lib/server/writing/state.ts';
import { agent, FINE, HELD, install, mem, type Builder, type Built } from './core.ts';

/** A Mirror look, as the Mirror asks it, over a summary of `lines`; the AI gives no insights. */
async function look(lines: string[]): Promise<Built> {
  await mem.setSetting('summary', lines.join('\n'));
  if (!(await mem.latestReveal()))
    await mem.saveReveal('gate-reveal', 'gate-run', {
      headline: 'Someone who paints fences.',
      observations: [],
      questions: [],
      withheld: [],
      script: [],
      stats: { sources: 0, items: 0, ms: 0 },
      generatedBy: 'local',
      createdAt: '2026-11-01T00:00:00.000Z'
    } satisfies Reveal);
  const fake = install(() => ({ value: { insights: [] } }));
  const view = await askMirror();
  assert.ok(!('error' in view), JSON.stringify(view));
  const row = (await mem.egress({ limit: 1000 })).find((r) => r.purpose === 'mirror');
  assert.ok(row, 'the look left a ledger row');
  return { row, sent: fake.runs[0].input };
}

/**
 * Uuli speaking `lines` in an ElevenLabs voice, as the voice asks it. The key is the test's own,
 * kept in the sandbox's memory, never the Keychain, and `fetch` is a stand-in, so nothing leaves.
 */
async function spoken(lines: string[]): Promise<Built> {
  const realFetch = globalThis.fetch;
  const sent: string[] = [];
  globalThis.fetch = async (_url, init) => {
    sent.push((JSON.parse(String(init?.body)) as { text: string }).text);
    return new Response(new Uint8Array([1, 2, 3]), { status: 200 });
  };
  assert.equal(await saveElevenKey('k-test'), true);
  try {
    const said = await speak(lines.join('\n'), { provider: 'elevenlabs', elevenVoiceId: 'v1' });
    assert.deepEqual(said, { audio: Buffer.from([1, 2, 3]), type: 'audio/mpeg' });
  } finally {
    globalThis.fetch = realFetch;
    await saveElevenKey('');
  }
  assert.equal(sent.length, 1, 'one request went to ElevenLabs');
  const row = (await mem.egress({ limit: 1000 })).find((r) => r.purpose === 'speech');
  assert.ok(row, 'the speech left a ledger row');
  return { row, sent: sent[0] };
}

/** The developer judge judging an answer on `lines` as its statements: Uuli's own words. */
async function judged(lines: string[]): Promise<Built> {
  const verdicts = lines.map((_, i) => ({ statement: i + 1, verdict: 'made' }));
  const fake = install(() => ({ value: { verdicts } }));
  const statements = lines.map((text) => ({ text, kind: 'fact' as const }));
  assert.ok(
    await judgeAnswer({
      today: 'Tuesday, November 17, 2026',
      question: 'What is on?',
      answer: 'Both.',
      statements
    })
  );
  const row = (await mem.egress({ limit: 1000 })).find((r) => r.purpose === 'dev-judge');
  assert.ok(row, 'the judgement left a ledger row');
  const run = fake.runs[0];
  return { row, sent: `${run.args.join('\n')}\n${run.input}` };
}

export const builders: Partial<Record<Exit, Builder>> = {
  mirror: look,
  speech: spoken,
  'dev-judge': judged
};

test("a writing request's passage with a secret is judged once picked and counted on the caller's sealed row", async (t) => {
  // Two of their own passages, equally near the request, so both are picked.
  const [near] = await embed(['a note about the garden']);
  const ids = ['gate-w-held', 'gate-w-fine'];
  await mem.upsertWriting(
    [HELD, FINE].map((text, i) => ({
      id: ids[i],
      source: 'notes',
      register: 'long-form',
      text: `${text}, as I said to everyone this week`,
      origin: 'Notes',
      words: 14,
      at: null,
      embedding: near
    }))
  );
  await saveChoice({ study: true, corrections: [], edits: {}, feedback: [] });
  t.after(async () => {
    await mem.deleteWriting(ids);
    await saveChoice({ study: false });
  });
  const gate = await openGate('chat');
  const voice = await voiceContext('a note about the garden', 'long-form', { gate });
  assert.equal(voice.examples, 1, 'only the passage with no secret is cited');
  const req = await gate.seal({ system: ['Write it.'], prompt: [voice.text] });
  const fake = install(() => ({ text: 'Done.' }));
  const r = await callAi({ ...req, agent, ms: 5_000 });
  const sent = fake.runs[0].input;
  assert.match(sent, /garden fence/);
  assert.doesNotMatch(sent, /2580/);
  const row = (await mem.egress({ limit: 10 })).find((e) => e.id === r.ledgerId);
  assert.deepEqual(row?.withheld, [{ category: 'credentials', count: 1 }]);
});

test('the Mirror holds one name with a secret and keeps the rest of its line', async () => {
  const { row, sent } = await look([
    'Opened most this week: Figma (120 opens), Door code 4471 notes (14 opens), Slack (90 opens)'
  ]);
  assert.match(sent, /^Opened most this week: Figma \(120 opens\), Slack \(90 opens\)$/m);
  assert.doesNotMatch(sent, /4471/);
  assert.deepEqual(row.withheld, [{ category: 'credentials', count: 1 }]);
});

test('spoken words with a secret are not sent to ElevenLabs, and the row counts them', async () => {
  const { row, sent } = await spoken([HELD, FINE]);
  assert.equal(sent, FINE);
  assert.deepEqual(row.withheld, [{ category: 'credentials', count: 1 }]);
});
