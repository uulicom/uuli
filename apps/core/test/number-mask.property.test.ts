// Third-party links and long numeric runs still use stand-ins.
import assert from 'node:assert/strict';
import { machine } from '@uuli/platform';
import { test } from 'node:test';
import { useThrowawayHome } from './home.ts';

useThrowawayHome('number-mask', { closeMemory: true });
await (await (await import('@uuli/memory')).memory()).mergeSetting('access', { aiReadsText: true });

const { openGate, theirs } = await import('../src/lib/server/gate/index.ts');
const { hasToken } = await import('../src/lib/server/gate/stand-ins.ts');
const { OWN, ANYONE } = await import('../src/lib/server/gate/audience.ts');
const { maskRuns, scrubWords, KEPT_ON_MAC } = await import('../src/lib/server/their-words.ts');

/** A small seeded random source, so a failure names a case that runs again the same. */
function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    int: (n: number) => Math.floor(next() * n),
    pick: <T>(xs: readonly T[]): T => xs[Math.floor(next() * xs.length)]
  };
}
type Rng = ReturnType<typeof rng>;

const digits = (r: Rng, n: number) =>
  Array.from({ length: n }, (_, i) => String(i === 0 ? 1 + r.int(9) : r.int(10))).join('');

/** A run of 8 to 16 digits as people write one: a card, an account, a phone number. */
const longRun = (r: Rng): string =>
  r.pick([
    () => digits(r, 8 + r.int(9)),
    () => `${digits(r, 4)} ${digits(r, 4)} ${digits(r, 4)} ${digits(r, 4)}`,
    () => `+${1 + r.int(9)}${digits(r, 1)} ${digits(r, 4)} ${digits(r, 6)}`,
    () => `${digits(r, 2)}-${digits(r, 2)}-${digits(r, 2)} ${digits(r, 8)}`
  ])();

/** An amount or a short number: 1 to 7 digits, with the separators languages use. */
const amount = (r: Rng): string =>
  r.pick([
    () => digits(r, 1 + r.int(4)),
    () => `${digits(r, 3)} 000`,
    () => `${digits(r, 1)} ${digits(r, 3)} ${digits(r, 3)}`,
    () => `£${digits(r, 1)},${digits(r, 3)}.${digits(r, 2)}`,
    () => `${digits(r, 2)}.${digits(r, 3)},${digits(r, 2)} €`
  ])();

const date = (r: Rng) =>
  `${2020 + r.int(9)}-${String(1 + r.int(12)).padStart(2, '0')}-${String(1 + r.int(28)).padStart(2, '0')}`;

const link = (r: Rng) =>
  r.pick([
    () => `https://pay-${digits(r, 3)}.example/claim/${digits(r, 6)}`,
    () => `www.parcel${digits(r, 2)}.example/track`,
    () => `shortlink.ly/${digits(r, 4)}x`
  ])();

/** Words around the numbers, in several languages and registers, holding none of their own. */
const AROUND = [
  'Le devis est arrivé, un acompte de',
  'Hola, te paso los datos:',
  'ok so the thing is',
  'Morning! Quick one about the shed:',
  'pls sort by fri,',
  'Notes from the call:\n- budget fine\n-',
  'Ta for yesterday.',
  ''
];

/** A code message the funnel calls a sign-in or access code, with the code's own number. */
interface Case {
  text: string;
  masked: string[];
  kept: string[];
}

function message(r: Rng): Case {
  const masked: string[] = [];
  const kept: string[] = [];
  const bits: string[] = [r.pick(AROUND)];
  for (let i = 0; i < 1 + r.int(4); i++) {
    const kind = r.int(4);
    const piece = kind === 0 ? longRun(r) : kind === 1 ? link(r) : kind === 2 ? date(r) : amount(r);
    (kind < 2 ? masked : kept).push(piece);
    bits.push(r.pick(['and', 'then', 'or', 'y', 'et', ',']), piece);
  }
  return { text: bits.join(' ').trim(), masked, kept };
}

/** A prompt's text with the fence tags out, whose hex may hold a run of digits. */
const untagged = (s: string) => s.replace(/their_words_[0-9a-f]{24}/g, 'their_words');

test('the request holds no run the mask covers, and the answer holds no token', async () => {
  const r = rng(20261209);
  for (let i = 0; i < 300; i++) {
    const c = message(r);
    const gate = await openGate('chat');
    const sealed = await gate.seal({
      system: [],
      prompt: [{ theirs: c.text, who: 'Lucie Fabre' }]
    });
    const sent = untagged(sealed.prompt.text);
    const where = `case ${i}: ${JSON.stringify(c.text)}\nsent: ${sent}`;
    for (const m of c.masked) assert.ok(!sent.includes(m), `${where}\nleft: ${m}`);
    assert.ok(sent.includes('<their_words>'), where);
    for (const k of c.kept) assert.ok(sent.includes(k), `${where}\nmasked: ${k}`);
    // The AI writes every token back; each comes back whole, and no token is left.
    const tokens = [...sent.matchAll(/\bP\d{1,3}-[A-Z0-9]{4}\b/g)].map((m) => m[0]);
    assert.equal(tokens.length, c.masked.length, where);
    const answer = `Here they are: ${tokens.join('; ')}.`;
    const own = gate.standIns.final(answer, OWN);
    const other = gate.standIns.final(answer, ANYONE);
    assert.ok(!hasToken(own) && !hasToken(other), `${where}\n${own}\n${other}`);
    for (const m of c.masked) {
      assert.ok(own.includes(m), `${where}\nnot put back: ${m}\n${own}`);
      // A link from someone's message is the person's own to see; a piece for others says "a link".
      assert.equal(other.includes(m), !/[a-z]/i.test(m), `${where}\n${other}`);
    }
  }
});

test('short codes pass through third-party fences', () =>
  assert.equal(scrubWords('Your code is 123456'), 'Your code is 123456'));
test('on the MCP server a mask says what was there, never its words, and has no token', async () => {
  const text = 'call +44 7700 900123 or see https://pay.example/x, the deposit is 350 000';
  assert.equal(
    scrubWords(text),
    `call [number kept on this ${machine}] or see [link kept on this ${machine}] the deposit is 350 000`
  );
  assert.equal(scrubWords(text, KEPT_ON_MAC), scrubWords(text));
  const gate = await openGate('mcp:my_list');
  const sealed = (await gate.sealValue({ their_words: theirs(text) })).text;
  assert.ok(!hasToken(sealed), sealed);
  assert.ok(!sealed.includes('7700'), sealed);
});
