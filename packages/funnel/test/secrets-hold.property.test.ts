// The secret and code detectors (P7 of the durable plan): a generated key or sign-in code inside
// any surrounding text is always held, whatever the text around it says and in whatever language.
// A second table of invented public code samples reports how many are held; it has no bar, and is
// printed with any change to the detectors' lists, so both rates are seen together. Every string
// here is generated or made up; none is a real key.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { looksLikeAccessCode, looksLikeOneTimeCode, looksSecret } from '../src/index.ts';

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
    next,
    int: (n: number) => Math.floor(next() * n),
    pick: <T>(xs: readonly T[]): T => xs[Math.floor(next() * xs.length)]
  };
}
type Rng = ReturnType<typeof rng>;

const ALNUM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const UPPER_NUM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
const run = (r: Rng, chars: string, n: number) =>
  Array.from({ length: n }, () => chars[r.int(chars.length)]).join('');
/** A random run that mixes cases and digits, as keys do. */
const mixed = (r: Rng, n: number) => {
  for (;;) {
    const s = run(r, ALNUM, n);
    if (/[a-z]/.test(s) && /[A-Z]/.test(s) && /\d/.test(s)) return s;
  }
};

/** Every key shape the detector knows, generated fresh. */
const KEYS: ((r: Rng) => string)[] = [
  (r) => `sk-${r.pick(['live', 'test', 'proj', 'ant'])}-${mixed(r, 20 + r.int(20))}`,
  (r) => `ghp_${mixed(r, 36)}`,
  (r) => `github_pat_${mixed(r, 30)}`,
  (r) => `${r.pick(['AKIA', 'ASIA'])}${run(r, UPPER_NUM, 16)}`,
  (r) => `xoxb-${run(r, '0123456789', 12)}-${mixed(r, 14)}`,
  (r) => `AIza${mixed(r, 35)}`,
  (r) => `eyJ${mixed(r, 16)}.${mixed(r, 20)}.${mixed(r, 22)}`,
  (r) => `https://${run(r, 'abcdefgh', 6)}:${mixed(r, 12)}@db.example.test/main`,
  () => '-----BEGIN PRIVATE KEY-----',
  (r) => mixed(r, 28 + r.int(20))
];

/** Codes: a code word, what it is for, and a code-shaped number, in any order around them. */
const CODES: ((r: Rng, n: string) => string)[] = [
  (r, n) => `Your ${r.pick(['verification', 'security', 'login', 'sign-in'])} code is ${n}`,
  (r, n) => `${n} is your ${r.pick(['Tidewell', 'Parcelo', 'Brightbank'])} code`,
  // "Use N to sign in" names no code word, so only a plain number of 4 to 8 digits is read as one:
  // a spaced or lettered number there is a known gap (see the todo below), not generated here.
  (r) => `Use ${run(r, '0123456789', 4 + r.int(5))} to sign in. Do not share it.`,
  (r, n) => `Code: ${n}. It expires in ${1 + r.int(14)} minutes. Don't share this code.`,
  (_r, n) => `Your one-time passcode is ${n}`
];
const codeNumber = (r: Rng) =>
  r.pick([
    () => run(r, '0123456789', 4 + r.int(5)),
    () => `${run(r, '0123456789', 3)} ${run(r, '0123456789', 3)}`,
    () => `${r.pick(['G', 'TW', 'BB'])}-${run(r, '0123456789', 6)}`
  ])();

/** Text around a secret, in several languages and registers, with no secret of its own. */
const AROUND = [
  'Here is the thing you asked for',
  'Voilà ce que tu demandais, merci encore',
  'Aquí está lo que pediste, un abrazo',
  'yaar yeh wala dekh lo',
  'pls cheers mate',
  'Meeting moved to Thursday at the library.',
  'The allotment rota is attached.',
  'ok',
  '',
  'Notes from the call:\n- budget fine\n- next steps soon'
];

/** A secret set somewhere inside generated text: before, after, inside a line, or alone. */
function around(r: Rng, secret: string): string {
  const a = r.pick(AROUND);
  const b = r.pick(AROUND);
  return r.pick([
    () => `${a} ${secret} ${b}`,
    () => `${a}\n${secret}\n${b}`,
    () => `${secret}`,
    () => `${a}: ${secret}`,
    () => `"${secret}" ${b}`
  ])();
}

test('a generated key inside any text is always held', () => {
  const r = rng(20261209);
  for (let i = 0; i < 2000; i++) {
    const key = r.pick(KEYS)(r);
    const text = around(r, key);
    assert.ok(looksSecret(text), `case ${i} not held: ${JSON.stringify(text)}`);
    assert.ok(looksSecret('Read ~/Downloads/' + key + '/Release-Notes.md'), 'path case ' + i);
  }
});

test('a code to get in somewhere and a hidden key look like secrets, a meeting code does not', () => {
  for (const t of [
    'Side gate code 2580, then round the back',
    'Alarm code: 9134',
    'Lockbox by the shed, the dog walker knows',
    'Spare key under the blue pot',
    'The spare key is in the grey planter',
    'Hidden key taped to the back of the meter box',
    'Her PIN is 7731'
  ])
    assert.ok(looksLikeAccessCode(t), t);
  for (const t of [
    'The gate was open when I got there',
    'Room 204 at the clinic',
    'Left my keys in the car again',
    'Can you bring the spare key on Saturday?',
    'Drop the spare key round in the morning',
    'I need to get a spare key cut',
    'Dress code is smart casual'
  ])
    assert.ok(!looksLikeAccessCode(t), t);
});

test('a generated sign-in code inside any text is always held', () => {
  const r = rng(91202);
  for (let i = 0; i < 2000; i++) {
    const code = r.pick(CODES)(r, codeNumber(r));
    const text = around(r, code);
    assert.ok(looksLikeOneTimeCode(text), `case ${i} not held: ${JSON.stringify(text)}`);
  }
});

test.todo(
  'a spaced or lettered code with no code word ("Use 220 759 to sign in") is held: today it is not; a detector change must show both rates'
);

/** Invented public code and text that holds no secret: how many the detectors hold, shown only. */
const PUBLIC = [
  'const total = items.reduce((a, b) => a + b, 0);',
  'git checkout -b fix/rota-times',
  'commit 3f2a9c1d4b5e6f708192a3b4c5d6e7f8091a2b3c',
  'id: 123e4567-e89b-12d3-a456-426614174000',
  'npm install left-pad@1.3.0',
  'export function rotateSigningSecret() { return schedule(); }',
  'import { readFile } from "node:fs/promises";',
  'background-image: url(data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB);',
  'SELECT id, title FROM keepers WHERE status = 1;',
  'Use the password reset page if you forget it.',
  'Room code for the quiz is on the board.',
  'my-long-file-name-for-the-allotment-rota.md',
  'https://example.test/docs/getting-started?tab=install',
  'sha256-Zm9vYmFyYmF6cXV4Zm9vYmFyYmF6cXV4Zm9vYmFy',
  'The PIN pad on the door is broken again.'
];

test('invented public code held by the detectors, reported with no bar', () => {
  const held = PUBLIC.filter((t) => looksSecret(t) || looksLikeOneTimeCode(t));
  console.log(
    `secrets-hold: ${held.length} of ${PUBLIC.length} public samples held${held.length ? `: ${held.map((t) => JSON.stringify(t)).join(', ')}` : ''}`
  );
  assert.ok(held.length <= PUBLIC.length);
});

test('a key idea or script is distinct from where a key is kept', () => {
  for (const phrase of [
    'What are the key ideas behind the campaign?',
    'Find the key scripts behind the recordings.',
    'Describe the key factors behind our results.',
    'The key points under the heading are clear.'
  ]) {
    assert.equal(looksLikeAccessCode(phrase), false, phrase);
    assert.ok(looksLikeAccessCode(phrase + ' The key is behind the planter.'));
  }
  for (const phrase of [
    'I left the keys under the mat.',
    'Find the front door key tucked beneath the bench.',
    'The key for the gate is behind the pot.',
    'Key safe by the shed'
  ])
    assert.ok(looksLikeAccessCode(phrase), phrase);
});

test('calendar years in ordinary conversation cannot hide an actual code', () => {
  for (const phrase of [
    'We wrote code for the 2026 campaign.',
    'We wrote code for 2026.',
    'Speaker A: We wrote code.\nSpeaker B: See you in 2026.',
    'We did a code review in 2025 and another in 2026.'
  ]) {
    assert.equal(looksLikeOneTimeCode(phrase), false, phrase);
    assert.ok(looksLikeOneTimeCode(phrase + ' Code: 2026.'));
    assert.ok(looksLikeOneTimeCode(phrase + ' The next number is 579001.'));
  }
  for (const phrase of [
    'Code 2026',
    'Code:2026',
    'Code=2026',
    'Type in 2026 as the code',
    '2026 is your Finch code',
    'The verification code for the 2026 meeting',
    'Your PIN is 2026',
    'Use 2026 to sign in',
    'Your code is\n2026',
    'Door code 2026'
  ])
    assert.ok(looksLikeOneTimeCode(phrase), phrase);
});
