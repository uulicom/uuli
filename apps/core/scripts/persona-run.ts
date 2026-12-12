// The voice run, on a synthetic person built by tools/persona-env/build.ts: Uuli scans them and
// notes their day (preparePersona), then drafts each of their writing requests three ways (before:
// the old question prompt; writing mode without "Let my AI study how I write"; writing mode after
// studying their writing), and a blind judge scores each for "sounds like them" against held-out
// samples the home never held. Writes <out>/voice-report.md. The reveal's score, the questions and
// their judge moved to the memory eval: `npm run eval -w @uuli/core -- --judge`.
//
//   node scripts/persona-run.ts /tmp/uuli-personas/priya [--writing-only]
//
// Uses its own memory (<out>/uuli) and reads only <out>/home. Calls the default Claude Code
// profile for the reveal, the drafts and the judge. --writing-only skips the scan and the sweep
// when a reveal is already in <out>/uuli.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { childHome } from './child-home.ts';

const out = process.argv[2];
if (!out || !existsSync(join(out, 'persona.json'))) {
  console.error('Usage: node scripts/persona-run.ts <folder built by tools/persona-env/build.ts>');
  process.exit(1);
}
// Before any import that reaches memory or the home readers.
childHome(out);

const { memory } = await import('@uuli/memory');
const { preparePersona } = await import('../src/lib/server/evals/persona.ts');
const { answerQuestion } = await import('../src/lib/server/ask.ts');
const { callAi } = await import('../src/lib/server/ai/call.ts');
const { openGate } = await import('../src/lib/server/gate/index.ts');

const persona = JSON.parse(readFileSync(join(out, 'persona.json'), 'utf8')) as {
  name: string;
  voice?: { about: string; heldOut: { register: string; text: string }[]; requests: string[] };
};
const writingOnly = process.argv.includes('--writing-only');
const mem = await memory();
if (!writingOnly || !(await mem.latestReveal())) {
  const t0 = Date.now();
  const { generatedBy } = await preparePersona(out, { agent: true });
  console.log(
    `Scanned and swept in ${Math.round((Date.now() - t0) / 1000)} s; reveal by ${generatedBy}`
  );
}
if (persona.voice) await voiceRun(persona.voice);
process.exit(0);

async function voiceRun(voice: NonNullable<typeof persona.voice>) {
  const { saveChoice, writingState, forgetState } =
    await import('../src/lib/server/writing/state.ts');
  const { studyNow } = await import('../src/lib/server/writing/study.ts');
  const t1 = Date.now();
  type Way = 'before' | 'writing mode' | 'studied';
  const drafts: { req: string; way: Way; text: string; ms: number; examples: number }[] = [];
  const draft = async (req: string, way: Way) => {
    const t = Date.now();
    const a = await answerQuestion({ question: req });
    drafts.push({
      req,
      way,
      text: a.answer,
      ms: Date.now() - t,
      examples: a.writing?.examples ?? 0
    });
  };
  // Before, and writing mode alone: the switch off, nothing of theirs studied.
  await saveChoice({ study: false });
  await forgetState();
  for (const req of voice.requests) {
    await draft(req, 'before');
    await draft(req, 'writing mode');
  }
  // After: study their writing (the corpus, the numbers, the guide), then draft again.
  await saveChoice({ study: true });
  const ts = Date.now();
  const studied = await studyNow();
  const studyMs = Date.now() - ts;
  const counts = await mem.writingCounts();
  const state = await writingState();
  console.log(
    `Studied ${studied.kept} pieces in ${Math.round(studyMs / 1000)} s; guide ${studied.guide ? 'written' : 'not written'}`
  );
  for (const req of voice.requests) await draft(req, 'studied');

  // The judge: blind, per request, against held-out samples the home never held.
  const samples = voice.heldOut.map((h) => `[${h.register}] ${h.text}`).join('\n');
  const scored: Record<string, { score: number; why: string }> = {};
  for (const [i, req] of voice.requests.entries()) {
    const set = drafts.filter((d) => d.req === req);
    const order = [...set].sort((a, b) => (a.way + i).localeCompare(b.way + i) * (i % 2 ? -1 : 1));
    const labels = order.map((_, k) => String.fromCharCode(65 + k));
    // One fixed key per label, so every draft gets a score (a free list once dropped two).
    const one = {
      type: 'object',
      required: ['score', 'why'],
      properties: { score: { type: 'number' }, why: { type: 'string' } }
    };
    const request = await (
      await openGate('dev-judge')
    ).seal({
      system: [
        "You judge whether drafts sound like one particular person wrote them. You get real samples of that person's own writing (the drafts' writer never saw these) and several drafts written for them, labelled. Score each draft 0 to 10 only on how much it sounds like this person: their rhythm, sentence length, punctuation, capitalisation, emoji, word choice and the right length for the kind of piece. Not on quality. A draft that is not the requested piece itself (an answer about it, or advice) scores 0 to 2. One short reason each. No em-dashes."
      ],
      prompt: [
        `The person: ${persona.name}.\n\nTheir own writing:\n${samples}\n\nWhat was asked for: ${req}\n\n${order.map((d, k) => `Draft ${labels[k]}:\n"""${d.text}"""`).join('\n\n')}`
      ]
    });
    const j = await callAi<Record<string, { score: number; why: string }>>({
      ...request,
      agent: { cli: 'claude' },
      schema: {
        type: 'object',
        required: labels,
        properties: Object.fromEntries(labels.map((l) => [l, one]))
      },
      ms: 240_000
    });
    labels.forEach((l, k) => {
      const v = j.ok ? j.value[l] : undefined;
      if (v) scored[`${order[k].req}\u0000${order[k].way}`] = { score: v.score, why: v.why };
    });
  }
  const ways: Way[] = ['before', 'writing mode', 'studied'];
  const mean = (way: Way) => {
    const xs = voice.requests
      .map((r) => scored[`${r}\u0000${way}`]?.score)
      .filter((x): x is number => typeof x === 'number');
    return xs.length ? Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 10) / 10 : null;
  };
  const report = [
    `# Your voice: ${persona.name}`,
    '',
    `Sounds like them, 0 to 10, judged blind against held-out samples:`,
    '',
    ...ways.map((w) => `- **${w}**: ${mean(w) ?? 'not judged'}`),
    '',
    `Studied ${studied.kept} pieces in ${Math.round(studyMs / 1000)} s. Kept by register and source: ${counts.map((c) => `${c.register} ${c.source} ${c.n}`).join(', ')}.`,
    '',
    '## The guide',
    '',
    state.guide ? `Overall: ${state.guide.overall}` : 'No guide was written.',
    '',
    ...(state.guide?.registers ?? []).flatMap((r) => [
      `**${r.register}**: ${r.guide}`,
      '',
      `Do: ${r.dos.join('; ')}`,
      '',
      `Don't: ${r.donts.join('; ')}`,
      ''
    ]),
    '## Drafts',
    '',
    ...voice.requests.flatMap((req) => [
      `### ${req}`,
      '',
      ...drafts
        .filter((d) => d.req === req)
        .flatMap((d) => {
          const s = scored[`${req}\u0000${d.way}`];
          return [
            `**${d.way}** (${s ? `${s.score}/10, ${s.why}` : 'not judged'}; ${Math.round(d.ms / 1000)} s${d.examples ? `, ${d.examples} examples` : ''})`,
            '',
            d.text,
            ''
          ];
        })
    ])
  ].join('\n');
  writeFileSync(
    join(out, 'voice-report.md'),
    report.replaceAll(String.fromCharCode(0x2014), ', ') + '\n'
  );
  console.log(
    `Voice: before ${mean('before')}, writing mode ${mean('writing mode')}, studied ${mean('studied')} (${Math.round((Date.now() - t1) / 1000)} s). ${join(out, 'voice-report.md')}`
  );
}
