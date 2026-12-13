// A masked number has a way back (docs/decisions/2026-12-09_a-masked-number-comes-back-to-you.md).
// In someone's words on their way to an AI, a code, a run of 8 or more digits and a link become
// stand-in tokens; an amount, a date and a short number stay. The answer's tokens are put back:
// the real words on the person's own screen, and a code or link stays neutral in a piece for
// someone else. Every message, number, code and address here is generated or made up.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { looksLikeAccessCode, looksLikeOneTimeCode } from '@uuli/funnel';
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
const CODE_LINES: ((code: string) => string)[] = [
  (c) => `Your verification code is ${c}. Don't share it.`,
  (c) => `${c} is your Tidewell login code`,
  (c) => `Side gate code ${c}, then round the back`,
  (c) => `Alarm code: ${c}`,
  (c) => `Her PIN is ${c}`,
  (c) => `Code: ${c}. It expires in 10 minutes. Do not share this code.`
];
const codeNumber = (r: Rng) =>
  r.pick([
    () => digits(r, 4 + r.int(5)),
    () => `${digits(r, 3)} ${digits(r, 3)}`,
    () => `${digits(r, 3)}-${digits(r, 3)}`,
    () => `G-${digits(r, 6)}`,
    () => `G-${digits(r, 3)} ${digits(r, 3)}`,
    () => `${digits(r, 2)} ${digits(r, 2)} ${digits(r, 2)}`,
    () => `${digits(r, 4)}-${digits(r, 4)}`
  ])();

interface Case {
  text: string;
  masked: string[];
  kept: string[];
  code: boolean;
}

function message(r: Rng): Case {
  if (r.int(5) === 0) {
    const c = codeNumber(r);
    const text = `${r.pick(AROUND)} ${r.pick(CODE_LINES)(c)}`.trim();
    return { text, masked: [c], kept: [], code: true };
  }
  const masked: string[] = [];
  const kept: string[] = [];
  const bits: string[] = [r.pick(AROUND)];
  for (let i = 0; i < 1 + r.int(4); i++) {
    const kind = r.int(4);
    const piece = kind === 0 ? longRun(r) : kind === 1 ? link(r) : kind === 2 ? date(r) : amount(r);
    (kind < 2 ? masked : kept).push(piece);
    bits.push(r.pick(['and', 'then', 'or', 'y', 'et', ',']), piece);
  }
  return { text: bits.join(' ').trim(), masked, kept, code: false };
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
    if (c.code) continue;
    // Not held, so the narrowing is measured: what is not a code or a long run reaches the AI.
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

test('a code in any common format (spaced, dashed, lettered) is masked as a code', async () => {
  const r = rng(91202);
  for (let i = 0; i < 200; i++) {
    const c = codeNumber(r);
    const text = r.pick(CODE_LINES)(c);
    // Judged as the funnel's checks judge "537514": a run split by one space or dash is one run.
    assert.ok(
      looksLikeOneTimeCode(text.replace(/(\d)[ -](?=\d)/g, '$1')) ||
        looksLikeAccessCode(text.replace(/(\d)[ -](?=\d)/g, '$1')),
      `not a code line: ${text}`
    );
    const kinds: string[] = [];
    const out = maskRuns(text, (kind) => (kinds.push(kind), '[x]'));
    assert.ok(!out.includes(c), `case ${i}: ${text} -> ${out}`);
    assert.ok(kinds.includes('code'), `case ${i}: ${text}`);
  }
});

test('the funnel’s code lines are all masked; amounts, dates and times are not (both rates shown)', () => {
  // The positive lines of the funnel's code tests, and amounts and plain numbers that are not codes.
  const codes: [string, string][] = [
    ['G-482913 is your Google verification code.', '482913'],
    ['Your Google verification code is 482913. Don’t share it with anyone.', '482913'],
    ["482913 is your Instagram code. Don't share it.", '482913'],
    ['Your WhatsApp code: 482-913', '482-913'],
    ['Your Chase one-time passcode is 48291367. It expires in 10 minutes.', '48291367'],
    ['Use 4821 to sign in to Uber.', '4821'],
    ['Your login code is 482 913', '482 913'],
    ['Your door code is 4821', '4821'],
    ['Side gate code 2580, then round the back', '2580'],
    ['Alarm code: 9134', '9134'],
    ['Her PIN is 7731', '7731'],
    ['Her PIN is 537 514', '537 514'],
    ['Use 220 759 to sign in', '220 759'],
    ['Your code: 537-514', '537-514'],
    ['G-537 514 is your Parcelo code', '537 514'],
    ['Card 4111 1111 1111 1111 exp 09/29', '4111 1111 1111 1111'],
    ['Ring me on +44 7700 900123 after six', '+44 7700 900123'],
    ['Account 31926819, sort code 40-11-62', '31926819']
  ];
  const plain: [string, string][] = [
    ['Un acompte de 350 000 forints avant le 12', '350 000'],
    ['The invoice for $4821 is attached', '4821'],
    ['Deposit is 400 000, balance on the day', '400 000'],
    ['Meeting moved to 14:30, room 204', '204'],
    ['Delivery on 2026-12-14 between 8 and 12', '2026-12-14'],
    ['Order 557201 shipped', '557201'],
    ['That comes to £1,250.00 all in', '£1,250.00'],
    ['Population 1 250 000 at the last count', '1 250 000']
  ];
  const masked = (t: string, run: string) => !scrubWords(t).includes(run);
  const codesMasked = codes.filter(([t, run]) => masked(t, run)).length;
  const plainMasked = plain.filter(([t, run]) => masked(t, run));
  console.log(
    `number mask: ${codesMasked} of ${codes.length} codes and long runs masked; ${plainMasked.length} of ${plain.length} amounts, dates and short numbers masked${plainMasked.length ? `: ${plainMasked.map(([t]) => JSON.stringify(t)).join(', ')}` : ''}`
  );
  assert.equal(codesMasked, codes.length);
  assert.equal(plainMasked.length, 0);
});

test('on the MCP server a mask says what was there, never its words, and has no token', async () => {
  const text = 'call +44 7700 900123 or see https://pay.example/x, the deposit is 350 000';
  assert.equal(
    scrubWords(text),
    'call [number kept on this Mac] or see [link kept on this Mac] the deposit is 350 000'
  );
  assert.equal(scrubWords(text, KEPT_ON_MAC), scrubWords(text));
  const gate = await openGate('mcp:my_list');
  const sealed = (await gate.sealValue({ their_words: theirs(text) })).text;
  assert.ok(!hasToken(sealed), sealed);
  assert.ok(!sealed.includes('7700'), sealed);
});

test('a number or code shown in an answer is masked again in the next turn’s request', async () => {
  const { conversationPart } = await import('../src/lib/server/chat/history.ts');
  const card = '4111 1111 1111 1111';
  const pin = '537 514';
  const page = 'https://shed-parts.example/hinges';
  // Turn one: someone's message, masked; the answer writes the tokens; the person sees the real words.
  const first = await openGate('chat');
  const asked = await first.seal({
    system: [],
    prompt: [{ theirs: `Card ${card}. Her PIN is ${pin}.`, who: 'Lucie Fabre' }]
  });
  const tokens = [...asked.prompt.text.matchAll(/\bP\d{1,3}-[A-Z0-9]{4}\b/g)].map((m) => m[0]);
  assert.equal(tokens.length, 2, asked.prompt.text);
  const shown = first.standIns.final(
    `The card is ${tokens[0]} and her PIN is ${tokens[1]}. The hinges are at ${page}`,
    OWN
  );
  assert.ok(shown.includes(card) && shown.includes(pin), shown);
  // Turn two: the conversation so far carries that answer, masked again; its link stays.
  const next = await openGate('chat');
  const sent = await next.seal({
    system: [],
    prompt: [
      ...(await conversationPart(
        [
          { role: 'you', text: 'What was on that message?' },
          { role: 'uuli', text: shown },
          { role: 'you', text: 'Read it back to me' }
        ],
        next
      ))
    ]
  });
  const text = untagged(sent.prompt.text);
  assert.ok(!text.includes(card) && !text.includes(pin), text);
  assert.ok(text.includes(page), text);
  const again = [...text.matchAll(/\bP\d{1,3}-[A-Z0-9]{4}\b/g)].map((m) => m[0]);
  assert.ok(again.length >= 1, text);
  const back = next.standIns.final(`It said ${again.join(' and ')}.`, OWN);
  assert.ok(!hasToken(back), back);
  assert.ok(back.includes(card), back);
});
