// The voice guide: one background call to the user's AI with the measured style and a small
// guarded sample of their lines, writing a short guide per register. Only with the study switch
// on. The user's corrections win over the AI's guide; "Not like me" on a draft refines it.
import type { AccessChoice } from '@uuli/contract';
import { memory, type WritingRow } from '@uuli/memory';
import { callAi } from '../ai/call.ts';
import { openGate, type Gate } from '../gate/index.ts';
import { noDash } from '../no-dash.ts';
import { numberedExamples } from './cite.ts';
import { REGISTERS, REGISTER_LABEL, type Register } from './register.ts';
import {
  appendChoice,
  editChoice,
  inWritingTurn,
  newId,
  removeChoice,
  saveState,
  writingChoice,
  writingState,
  type Correction,
  type Feedback,
  type RegisterGuide,
  type VoiceGuide,
  type WritingChoice
} from './state.ts';
import { describeStyle } from './style.ts';
import type { Words } from '../../platform.ts';
import { here } from '../words.ts';

/** The sample per register, and how long each line may be. */
const SAMPLE_PER_REGISTER = 10;
const SAMPLE_CHARS = 300;

/**
 * Kept text about their writing as it leaves: each line passes the call's gate (so a newer rule
 * still holds, and holds are counted). Held lines are left out; blank lines keep the shape.
 */
export async function guardedLines(gate: Gate, text: string): Promise<string> {
  const lines = text.split('\n').map((t) => ({ text: t }));
  const kept = new Set(await gate.keep(lines.filter((l) => l.text.trim())));
  return lines
    .filter((l) => !l.text.trim() || kept.has(l))
    .map((l) => l.text)
    .join('\n');
}

/** The stored guide as it leaves: lines through `guardedLines`; a held do or don't is left out. */
async function guardedGuide(
  gate: Gate,
  { overall, registers }: Pick<VoiceGuide, 'overall' | 'registers'>
): Promise<Pick<VoiceGuide, 'overall' | 'registers'>> {
  const guarded = (text: string) => guardedLines(gate, text);
  const kept = async (lines: string[]) =>
    (await Promise.all(lines.map(guarded))).filter((l) => l.trim());
  return {
    overall: await guarded(overall),
    registers: await Promise.all(
      registers.map(async (r) => ({
        register: r.register,
        guide: await guarded(r.guide),
        dos: await kept(r.dos),
        donts: await kept(r.donts)
      }))
    )
  };
}

/** A sample of one register, across short and long pieces. Only picked pieces meet the gate. */
export function pickSample(pieces: WritingRow[]): WritingRow[] {
  const usable = pieces.filter((p) => p.words >= 3 && p.words <= 160);
  const byLength = [...usable].sort((a, b) => a.words - b.words || a.id.localeCompare(b.id));
  const out: WritingRow[] = [];
  const n = Math.min(SAMPLE_PER_REGISTER, byLength.length);
  const seen = new Set<string>();
  for (let i = 0; i < n; i++) {
    const p = byLength[Math.floor((i * byLength.length) / n)];
    const key = p.text.slice(0, 40).toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(p);
  }
  return out;
}

export const guideSystem = (w: Words): string =>
  `You study how one person writes, from numbers measured on their ${w.computer} and a small sample of their own words, and write a short, practical voice guide another writer could follow to sound exactly like them. One guide per register they have (texting, team chat, long form, spoken), plus an overall line. Be concrete and specific to this person: how they open and close, sentence length and rhythm, punctuation and capitalisation, emoji, sign-offs, humour, the words they reach for, and what they never do. Quote a few of their own words where it helps (a short phrase, never a whole message, never a name, number or place). Where the numbers and the sample disagree, trust the numbers. Plain words. Never use em-dashes in what you write; if they never use them, say so.`;
const GUIDE_SYSTEM = guideSystem(here);

const GUIDE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['overall', 'registers'],
  properties: {
    overall: { type: 'string' },
    registers: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['register', 'guide', 'dos', 'donts'],
        properties: {
          register: { type: 'string', enum: [...REGISTERS] },
          guide: { type: 'string' },
          dos: { type: 'array', items: { type: 'string' } },
          donts: { type: 'array', items: { type: 'string' } }
        }
      }
    }
  }
};

// `callAi` already takes every em-dash out of the AI's answer, so this only trims it to shape.
function tidyGuide(v: { overall: string; registers: RegisterGuide[] }) {
  return {
    overall: v.overall,
    registers: v.registers
      .filter((r) => (REGISTERS as readonly string[]).includes(r.register))
      .map((r) => ({
        register: r.register,
        guide: r.guide,
        dos: r.dos.slice(0, 6),
        donts: r.donts.slice(0, 6)
      }))
  };
}

/**
 * Writes the guide with the user's AI. What leaves: the measured numbers and at most ten guarded
 * lines per register, 300 characters each. Only with the switch on.
 */
export async function writeGuide(): Promise<VoiceGuide | null> {
  const mem = await memory();
  const choice = await writingChoice();
  const access = await mem.getSetting<AccessChoice>('access');
  if (!choice.study || !access?.agent) return null;
  // Each read and save of the state takes the writing turn, so a refresh or Forget in between is
  // not saved over. The AI's call does not hold the turn.
  const state = await inWritingTurn(async () => {
    // The switch may have gone off since the check above; then nothing is saved or sent.
    if (!(await writingChoice()).study) return null;
    const s = await writingState();
    s.working = 'guide';
    await saveState(s);
    return s;
  });
  if (!state) return null;
  try {
    // One gate for the call: it judges the picked lines and the measures, and counts what it held.
    const gate = await openGate('guide');
    const parts: string[] = [];
    const sample: VoiceGuide['sample'] = {};
    let next = 1;
    for (const r of REGISTERS) {
      const m = state.profile?.registers[r];
      if (!m) continue;
      const picked = await gate.keep(
        pickSample(await mem.writingPieces({ register: r, limit: 3_000 }))
      );
      // Numbered, each with its source (app, who or which thread, the day), so nothing is guessed.
      const { lines } = numberedExamples(picked, SAMPLE_CHARS, next);
      next += lines.length;
      sample[r] = lines.length;
      const style = await guardedLines(gate, describeStyle(m, r));
      parts.push(`## ${REGISTER_LABEL[r]}\n${style}\nTheir own lines:\n${lines.join('\n')}`);
    }
    if (parts.length === 0) return null;
    const prompt = `Write their voice guide. For each register below: a guide of three to six short lines, up to six dos and up to six don'ts. Their lines are numbered, each with its source, so you know where it came from: never guess a source, and do not put the numbers in the guide.\n\n${parts.join('\n\n')}`;
    // The switch may have gone off while the sample was read; then nothing is sent.
    if (!(await writingChoice()).study) return null;
    // Every line in the prompt already passed the gate above; sealing adds the held line.
    const sealed = await gate.seal({ system: [GUIDE_SYSTEM], prompt: [prompt] });
    const r = await callAi<{ overall: string; registers: RegisterGuide[] }>({
      ...sealed,
      agent: access.agent,
      schema: GUIDE_SCHEMA,
      ms: 180_000
    });
    if (!r.ok) return null;
    const guide: VoiceGuide = {
      at: new Date().toISOString(),
      ...tidyGuide(r.value),
      sample,
      tokens: r.tokens ?? undefined
    };
    const kept = await inWritingTurn(async () => {
      // The switch may have gone off while the AI wrote: then the guide is not kept.
      if (!(await writingChoice()).study) return false;
      const now = await writingState();
      now.guide = guide;
      now.working = null;
      await saveState(now);
      return true;
    });
    return kept ? guide : null;
  } finally {
    await inWritingTurn(async () => {
      const s = await writingState();
      if (s.working !== 'guide') return;
      s.working = null;
      if ((await writingChoice()).study) await saveState(s);
    });
  }
}

const REFINE_SYSTEM = `You keep one person's voice guide up to date. They read a draft written in their voice and said it was not like them, and why. Change the guide so the next draft avoids that: rewrite the lines that led to it and add a don't where it helps. Keep everything else as it is. Return the whole guide. Plain words. Never use em-dashes.`;

/**
 * "Not like me": keeps the user's words as a correction at once, then, with the switch on and a
 * guide written, has their AI fold them in. What leaves: the gated guide, their note, the start
 * of the draft. The AI's rewrite is stored, so a line the rules held is gone.
 */
export async function notLikeMe(input: {
  what: string;
  request?: string;
  draft?: string;
  register?: Register;
}): Promise<{ ok: boolean; refined: boolean }> {
  const what = input.what.trim().slice(0, 600);
  if (!what) return { ok: false, refined: false };
  const choice = await writingChoice();
  const fb: Feedback = {
    id: newId(),
    at: new Date().toISOString(),
    what,
    request: input.request?.slice(0, 400),
    draft: input.draft?.slice(0, 600),
    register: input.register
  };
  await appendChoice('feedback', fb, 30);
  const mem = await memory();
  const access = await mem.getSetting<AccessChoice>('access');
  const state = await writingState();
  if (!choice.study || !access?.agent || !state.guide) return { ok: true, refined: false };
  const gate = await openGate('guide-fix');
  const sent = await guardedGuide(gate, state.guide);
  const prompt = [
    `Their guide now:\n${JSON.stringify(sent)}`,
    fb.register ? `The draft was ${REGISTER_LABEL[fb.register]}.` : '',
    fb.request ? `What they asked for: ${fb.request}` : '',
    fb.draft ? `The draft (its start):\n"""${fb.draft}"""` : '',
    `What they said was not like them: ${what}`
  ]
    .filter(Boolean)
    .join('\n\n');
  // The switch may have gone off since it was read above; then the guide is not sent.
  if (!(await writingChoice()).study) return { ok: true, refined: false };
  // The guide passed the gate above, and the note and the draft are the user's own words.
  const sealed = await gate.seal({ system: [REFINE_SYSTEM], prompt: [prompt] });
  const r = await callAi<{ overall: string; registers: RegisterGuide[] }>({
    ...sealed,
    agent: access.agent,
    schema: GUIDE_SCHEMA,
    ms: 120_000
  });
  if (!r.ok) return { ok: true, refined: false };
  // In the writing turn, so a refresh or Forget meanwhile is not saved over.
  const refined = await inWritingTurn(async () => {
    const now = await writingState();
    if (!now.guide || !(await writingChoice()).study) return false;
    now.guide = { ...now.guide, ...tidyGuide(r.value), at: new Date().toISOString() };
    await saveState(now);
    return true;
  });
  return { ok: true, refined };
}

/** Adds a correction: "that's me", "never say that", or a note. */
export async function addCorrection(
  kind: Correction['kind'],
  text: string,
  register?: Register
): Promise<WritingChoice> {
  const t = text.trim().slice(0, 400);
  if (t)
    await appendChoice(
      'corrections',
      { id: newId(), at: new Date().toISOString(), kind, text: t, register },
      60
    );
  return writingChoice();
}

export async function removeCorrection(id: string): Promise<WritingChoice> {
  await removeChoice(id);
  return writingChoice();
}

/** The user's own words for a register's guide (or the overall line); empty text clears it. */
export async function editGuide(part: Register | 'overall', text: string): Promise<WritingChoice> {
  await editChoice(part, noDash(text.trim()).slice(0, 2_000) || null);
  return writingChoice();
}

/** The guide as a draft reads it: register guide, style, and the user's words (which win). */
export function guideText(
  register: Register,
  choice: WritingChoice,
  guide: VoiceGuide | undefined,
  style?: string
): string {
  const parts: string[] = [];
  const overall = choice.edits.overall ?? guide?.overall;
  const reg = guide?.registers.find((r) => r.register === register);
  const own = choice.edits[register];
  if (overall || reg || own) {
    const lines = [`How they write (their voice guide):`];
    if (overall) lines.push(`Overall: ${overall}`);
    if (own) lines.push(`${REGISTER_LABEL[register]}, in their own words: ${own}`);
    else if (reg) {
      lines.push(`${REGISTER_LABEL[register]}: ${reg.guide}`);
      if (reg.dos.length) lines.push(`Do: ${reg.dos.join('; ')}`);
      if (reg.donts.length) lines.push(`Don't: ${reg.donts.join('; ')}`);
    }
    parts.push(lines.join('\n'));
  }
  if (style) parts.push(`Measured on their ${here.computer}:\n${style}`);
  const told = [
    ...choice.corrections
      .filter((c) => !c.register || c.register === register)
      .map(
        (c) =>
          `- ${c.kind === 'me' ? "That's me" : c.kind === 'never' ? 'Never' : 'Note'}: ${c.text}`
      ),
    ...choice.feedback
      .filter((f) => !f.register || f.register === register)
      .slice(-8)
      .map((f) => `- A draft was not like them: ${f.what}`)
  ];
  if (told.length)
    parts.push(
      `What they told Uuli about their writing (this wins over everything above):\n${told.join('\n')}`
    );
  return parts.join('\n\n');
}

/** The guide for the API: the AI's, with the user's edits laid over it. */
export async function guideView() {
  const choice = await writingChoice();
  const state = await writingState();
  return {
    at: state.guide?.at ?? null,
    overall: choice.edits.overall ?? state.guide?.overall ?? null,
    registers: REGISTERS.map((r) => {
      const g = state.guide?.registers.find((x) => x.register === r);
      return {
        register: r,
        label: REGISTER_LABEL[r],
        guide: choice.edits[r] ?? g?.guide ?? null,
        edited: r in choice.edits,
        dos: g?.dos ?? [],
        donts: g?.donts ?? [],
        style: state.profile?.registers[r] ? describeStyle(state.profile.registers[r], r) : null
      };
    }),
    corrections: choice.corrections,
    feedback: choice.feedback.map((f) => ({
      id: f.id,
      at: f.at,
      what: f.what,
      register: f.register
    }))
  };
}
