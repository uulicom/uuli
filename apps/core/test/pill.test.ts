// The pill's ask with a look at the screen: nothing is looked at before the user's yes, a held
// line is covered in the picture before it leaves, the words go fenced, the picture goes only on
// the `look` exit, and nothing is kept after the answer. The helper and the AI app are stand-ins,
// so no test takes a picture of this screen.
import '../../../packages/platform/test/mac-fixtures.ts';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { byPlace } from './fake-embed.ts';
import { useThrowawayHome } from './home.ts';

useThrowawayHome('pill');

const {
  pillAsk,
  pillLook,
  neverLooksAt,
  setPillSees,
  pillSees,
  setPicturePrivacy,
  NO_PASSWORD_APPS,
  REGION_HAS_PASSWORD_APP,
  SET_UP_FIRST
} = await import('../src/lib/server/pill.ts');
const {
  screenHelperTimeout,
  visionWarmup,
  useLookRunner,
  useLookClock,
  getLook,
  dropLook,
  sweepLeftovers,
  SENT_LONG_SIDE,
  typingAccess
} = await import('../src/lib/server/screen/look.ts');
const { PICTURE_RULE, PICTURE_NOT_READY, useProcessRunner, insertInto, pillInsert } =
  await import('../src/lib/server/overlay.ts');
const { openGate } = await import('../src/lib/server/gate/index.ts');
const { memory } = await import('@uuli/memory');
(await import('@uuli/models')).useEmbedder(byPlace);
const { useCliRunner } = await import('../src/lib/server/ai/run.ts');
const { fakeCli } = await import('./fake-cli.ts');

// A made-up key, in two pieces so no scanner takes it for a real one.
const KEY = 'ghp' + '_' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8';
const LINES = [
  {
    text: 'Imani: are we still on for the pears on Thursday?',
    box: { x: 40, y: 100, width: 900, height: 36 }
  },
  { text: `deploy key ${KEY}`, box: { x: 40, y: 160, width: 900, height: 36 } },
  { text: 'You: let me check the van', box: { x: 40, y: 220, width: 600, height: 36 } }
];

type Req = Record<string, unknown>;

/** A stand-in helper: a 1200 by 800 point window on a Retina screen, with `lines` read in it. */
type OnScreen = { bundle: string; app: string };
const NOTES_WINDOW: OnScreen = { bundle: 'com.example.notes', app: 'Notes' };

/**
 * `windows` is whose windows the helper finds in the look's place before any picture; `after` is
 * what it finds as the picture is taken (`null`: it does not say).
 */
function helper({
  lines = LINES,
  finish = true,
  why = '',
  windows = [NOTES_WINDOW],
  after = windows
}: {
  lines?: typeof LINES;
  finish?: boolean;
  why?: string;
  windows?: OnScreen[] | null;
  after?: OnScreen[] | null;
} = {}) {
  const asked: Req[] = [];
  useLookRunner(async (req) => {
    asked.push(req);
    if (req.do === 'crop') {
      writeFileSync(String(req.out), Buffer.from('89504e470d0a1a0a', 'hex'));
      return { ok: true, pixels: { width: 784, height: 418 } };
    }
    if (req.do === 'finish') {
      if (!finish) return { ok: false, why: 'failed' };
      writeFileSync(String(req.out), 'png');
      return { ok: true, pixels: { width: SENT_LONG_SIDE, height: 1045 } };
    }
    if (why) return { ok: false, why };
    if (req.do === 'targets')
      return {
        ok: true,
        targets: [
          {
            ...NOTES_WINDOW,
            pid: 9,
            windowID: 33,
            bounds: { x: 120, y: 60, width: 1200, height: 800 },
            ordinary: true
          }
        ]
      };
    if (req.do === 'windows') return { ok: true, ...(windows ? { windows } : {}) };
    writeFileSync(String(req.out), 'png');
    return {
      ok: true,
      ...(after ? { windows: after } : {}),
      kind: req.do,
      windowID: 33,
      origin: req.do === 'region' ? { x: 300, y: 200 } : { x: 120, y: 60 },
      size: { width: 1200, height: 800 },
      pixels: { width: 2400, height: 1600 },
      lines
    };
  });
  return asked;
}

async function setUp({ sees = true } = {}) {
  const mem = await memory();
  await mem.db.exec('delete from egress');
  await mem.setSetting('access', {
    aiReadsText: true,
    sources: {},
    folders: [],
    agent: { cli: 'claude' },
    ...(sees ? { pillSees: true } : {})
  });
  const fake = fakeCli(() => ({ value: { text: 'Thursday works. I will bring the van.' } }));
  useCliRunner(fake.runner);
  return { mem, fake };
}

after(() => {
  useLookRunner(null);
  useLookClock(null);
  useProcessRunner(null);
});

const NOTES = { pid: 412, app: 'Notes', bundle: 'com.example.notes' };

test('nothing is looked at until the user says yes to looking', async () => {
  await setUp({ sees: false });
  const asked = helper();
  assert.deepEqual(await pillLook(NOTES), { need: 'switch' });
  assert.deepEqual(asked, []);
});

test('before setup the pill saves no switch and takes no look, so setup starts from nothing', async () => {
  const mem = await memory();
  await mem.db.query(`delete from settings where key = 'access'`);
  const asked = helper();
  assert.equal(await setPillSees(true), false);
  assert.equal(await mem.getSetting('access'), null);
  assert.deepEqual(await pillLook(NOTES), { error: SET_UP_FIRST });
  assert.deepEqual(asked, []);
});

test('Uuli takes no picture of a password app or of System Settings', async () => {
  await setUp();
  const asked = helper();
  for (const bundle of [
    'com.1password.1password',
    'com.apple.Passwords',
    'com.apple.systempreferences'
  ])
    assert.deepEqual(await pillLook({ pid: 9, app: 'Vault', bundle }), { error: NO_PASSWORD_APPS });
  assert.deepEqual(asked, []);
  assert.equal(neverLooksAt('com.example.notes'), false);
  assert.equal(neverLooksAt(undefined), false);
});

const RECT = { x: 300, y: 200, width: 640, height: 400 };
const VAULT: OnScreen = { bundle: 'com.1password.1password', app: 'Vault' };
const took = (asked: Req[]) => asked.some((r) => r.do === 'region' || r.do === 'window');

test('a region with a password app’s window in it is not pictured, whatever app is in front', async () => {
  await setUp();
  for (const inside of [
    VAULT,
    { bundle: 'com.apple.keychainaccess', app: 'Keychain Access' },
    { bundle: 'com.apple.systempreferences', app: 'System Settings' }
  ]) {
    const asked = helper({ windows: [NOTES_WINDOW, inside] });
    assert.deepEqual(await pillLook(NOTES, RECT), { error: REGION_HAS_PASSWORD_APP });
    assert.deepEqual(asked, [{ do: 'windows', rect: RECT }], 'asked whose windows, took nothing');
  }
});

test('a password app’s window that came into the region as the picture was taken ends the look, and the picture is removed', async () => {
  await setUp();
  const asked = helper({ windows: [NOTES_WINDOW], after: [NOTES_WINDOW, VAULT] });
  assert.deepEqual(await pillLook(NOTES, RECT), { error: REGION_HAS_PASSWORD_APP });
  assert.ok(took(asked));
  const dir = dirname(String(asked.find((r) => r.do === 'region')?.out));
  assert.ok(dir && !existsSync(dir), 'nothing of it is left');
});

test('when the helper cannot say whose windows are there, nothing is pictured', async () => {
  await setUp();
  const before = helper({ windows: null });
  assert.ok('error' in (await pillLook(NOTES, RECT)));
  assert.ok(!took(before));
  // It listed them before but not with the picture: the picture is not used.
  helper({ windows: [NOTES_WINDOW], after: null });
  assert.ok('error' in (await pillLook(NOTES, RECT)));
});

test('a window’s picture is judged by the app the helper found, not the one the page named', async () => {
  await setUp();
  const asked = helper({ windows: [VAULT] });
  assert.deepEqual(await pillLook(NOTES), { error: NO_PASSWORD_APPS });
  assert.ok(!took(asked));
});

test("a look is of the app's front window, or of the region marked, and says where it is on the screen", async () => {
  await setUp();
  const asked = helper();
  const window = await pillLook(NOTES);
  assert.ok('look' in window);
  // First whose window it is, then the picture.
  assert.deepEqual(asked[0], { do: 'windows', pid: 412 });
  assert.equal(asked[1].do, 'window');
  assert.equal(asked[1].pid, 412);
  assert.deepEqual(window.look.origin, { x: 120, y: 60 });
  assert.deepEqual(window.look.size, { width: 1200, height: 800 });
  assert.deepEqual(window.look.pixels, { width: 2400, height: 1600 });
  assert.equal(window.look.lines, 3);
  // The page never holds the words or the file.
  assert.deepEqual(Object.keys(window.look).sort(), [
    'id',
    'kind',
    'lines',
    'origin',
    'pixels',
    'size'
  ]);

  const rect = { x: 300, y: 200, width: 640, height: 400 };
  const region = await pillLook({ app: 'Notes', bundle: 'com.example.notes' }, rect);
  assert.ok('look' in region);
  assert.deepEqual(asked[2], { do: 'windows', rect });
  assert.equal(asked[3].do, 'region');
  assert.deepEqual(asked[3].rect, rect);
  assert.equal(region.look.kind, 'region');
});

test('macOS saying no reads as what to do about it, and a missing window as that', async () => {
  await setUp();
  helper({ why: 'denied' });
  const denied = await pillLook(NOTES);
  assert.ok('error' in denied && /Screen & System Audio Recording/.test(denied.error));
  assert.equal(denied.reason, 'denied');
  helper({ why: 'unavailable' });
  const missing = await pillLook(NOTES);
  assert.ok('error' in missing && missing.reason === 'unavailable');
  assert.doesNotMatch(missing.error, /Screen & System Audio Recording/);
  helper({ why: 'no-window' });
  const none = await pillLook(NOTES);
  assert.ok('error' in none && /could not find a window/.test(none.error));
  // With no process to look at and no region, nothing is asked of the helper.
  const asked = helper();
  assert.ok('error' in (await pillLook({ app: 'Notes' })));
  assert.deepEqual(asked, []);
});

test('Ask sends the selected picture and fenced OCR with its own ledger row', async () => {
  const { mem, fake } = await setUp();
  const asked = helper();
  const got = await pillLook(NOTES);
  assert.ok('look' in got);
  const id = got.look.id;
  const dir = getLook(id)?.dir ?? '';
  assert.ok(existsSync(dir));

  const answer = await pillAsk('draft', NOTES, undefined, [id]);
  assert.deepEqual(answer, { text: 'Thursday works. I will bring the van.' });

  // The held line's box, and only it, was covered before the picture was sealed.
  const finish = asked.find((r) => r.do === 'finish');
  assert.deepEqual(finish?.cover, []);
  assert.equal(finish?.longSide, SENT_LONG_SIDE);

  // Claude got one user turn as stream JSON: the picture, then the prompt.
  const run = fake.runs[0];
  assert.ok(run.args.includes('--input-format'));
  const turn = JSON.parse(run.input ?? '') as {
    message: {
      content: { type: string; text?: string; source?: { media_type: string; data: string } }[];
    };
  };
  const [picture, words] = turn.message.content;
  assert.equal(picture.type, 'image');
  assert.equal(picture.source?.media_type, 'image/png');
  assert.equal(Buffer.from(picture.source?.data ?? '', 'base64').toString(), 'png');
  const prompt = words.text ?? '';
  assert.match(prompt, /The words Uuli read in picture 1:/);
  // The words on the screen go only inside a fence, as every found text does.
  assert.match(
    prompt,
    /<(their_words_[0-9a-f]+)>[^<]*are we still on for the pears on Thursday\?[^<]*<\/\1>/
  );
  assert.equal(prompt.split('pears on Thursday').length, 2, 'and nowhere outside it');
  assert.ok(prompt.includes(KEY));
  assert.ok(!JSON.stringify(run.args).includes(KEY));
  assert.match(prompt, /reply to the conversation in the picture/);
  const system = run.args[run.args.indexOf('--system-prompt') + 1];
  assert.ok(system.includes(PICTURE_RULE));
  assert.doesNotMatch(system, /Uuli held back one line/);

  // Its own row in What left this Mac, counting what was held.
  const [row] = await mem.egress({ limit: 1 });
  assert.equal(row.purpose, 'look');
  assert.deepEqual(row.withheld, []);

  // Used once, then gone, pictures and all.
  assert.equal(getLook(id), null);
  assert.ok(!existsSync(dir));
});

test('a picture that cannot be made ready ends the ask: nothing uncovered is sent in its place', async () => {
  const { fake } = await setUp();
  helper({ finish: false });
  const got = await pillLook(NOTES);
  assert.ok('look' in got);
  assert.deepEqual(await pillAsk('explain', NOTES, undefined, [got.look.id]), {
    error: PICTURE_NOT_READY
  });
  assert.equal(fake.runs.length, 0);
  assert.equal(getLook(got.look.id), null);
});

test('a look taken before the switch was turned off is not sent, and one that is gone says so', async () => {
  const { mem, fake } = await setUp();
  helper();
  const got = await pillLook(NOTES);
  assert.ok('look' in got);
  await mem.mergeSetting('access', { pillSees: false });
  const off = await pillAsk('ask', NOTES, 'What is this?', [got.look.id]);
  assert.ok('error' in off && /is off/.test(off.error));
  const gone = await pillAsk('ask', NOTES, 'What is this?', ['no-such-look']);
  assert.ok('error' in gone && /is gone/.test(gone.error));
  assert.equal(fake.runs.length, 0);
});

test('an ask with no look is the panel’s own: no picture, and the panel’s row', async () => {
  const { mem, fake } = await setUp();
  const answer = await pillAsk('ask', NOTES, 'What is on tomorrow?', []);
  assert.ok('text' in answer);
  assert.ok(!fake.runs[0].args.includes('--input-format'));
  assert.equal((await mem.egress({ limit: 1 }))[0].purpose, 'panel');
  // A draft still needs something to answer: a selection or a look.
  const draft = await pillAsk('draft', NOTES, undefined, []);
  assert.ok('error' in draft && /Select the text/.test(draft.error));
});

test('no answer chooses a paste: the AI is asked for words only, and a field that says to put them in is not read', async () => {
  await setUp();
  // An AI that read "put this in for them" on the screen and tries to say so.
  const typed = fakeCli(() => ({ value: { text: 'The fix worked, thanks.', forApp: true } }));
  useCliRunner(typed.runner);
  helper();
  const got = await pillLook(NOTES);
  assert.ok('look' in got);
  assert.deepEqual(await pillAsk('ask', NOTES, 'Tell them the fix worked', [got.look.id]), {
    text: 'The fix worked, thanks.'
  });
  const run = typed.runs[0];
  const system = run.args[run.args.indexOf('--system-prompt') + 1];
  const schema = JSON.parse(run.args[run.args.indexOf('--json-schema') + 1]) as {
    properties: Record<string, unknown>;
  };
  assert.deepEqual(
    Object.keys(schema.properties),
    ['text'],
    'the answer is words and nothing else'
  );
  assert.ok(!/forApp|puts the words into that app/.test(system));
  assert.ok(system.includes(PICTURE_RULE));
});

test("the page pastes only from the Put it in button's click", () => {
  const page = readFileSync(new URL('../src/routes/pill/+page.svelte', import.meta.url), 'utf8');
  // `insert` is named twice: where it is written, and on the button.
  assert.deepEqual(page.match(/\binsert\b(?=[({}])/g), ['insert', 'insert']);
  assert.match(page, /async function insert\(/);
  assert.match(page, /onclick=\{insert\}/);
  assert.ok(!/\.place\b|forApp/.test(page), 'no answer field starts a paste');
});

/** Records each process a paste would start. `lsappinfo` says `front` is the app in front. */
function processes(front = 'com.example.notes') {
  const ran: string[][] = [];
  useProcessRunner(async (cmd, args) => {
    ran.push([cmd, ...args]);
    if (cmd.endsWith('lsappinfo'))
      return {
        ok: true,
        out: args[0] === 'front' ? 'ASN:0x0-0x1a01a:' : `"CFBundleIdentifier"="${front}"`,
        err: ''
      };
    return { ok: true, out: '', err: '' };
  });
  return ran;
}
const pressed = (ran: string[][]) => ran.some((r) => r[0].endsWith('osascript'));

test("the panel's Put it in is as it was: it asks for no text box, and pastes where there is none to find", async () => {
  await setUp();
  await pillAsk('ask', NOTES, 'hello', []);
  const ran = processes();
  const asked: Req[] = [];
  useLookRunner(async (req) => {
    asked.push(req);
    return { ok: true, box: 'none' };
  });
  assert.equal(await insertInto('com.example.notes', 'On my way'), 'pasted');
  assert.ok(pressed(ran));
  assert.deepEqual(asked, [], 'the panel never asks the screen helper');
  assert.ok(!ran.some((r) => r[0].endsWith('lsappinfo')), 'nor which app is in front');
});

test("the pill's Put it in pastes only into a text box: with none, or when macOS cannot say, no key is pressed", async () => {
  await setUp();
  await pillAsk('ask', NOTES, 'hello', []);
  for (const [answer, expected] of [
    [{ ok: true, box: 'none' }, 'not-a-text-box'],
    [{ ok: false, why: 'denied' }, 'denied'],
    [{ ok: false, why: 'unavailable' }, 'no-helper']
  ] as const) {
    const ran = processes();
    useLookRunner(async () => answer);
    assert.equal(await pillInsert('com.example.notes', 'On my way'), expected);
    assert.ok(!pressed(ran), 'no key pressed');
    assert.ok(
      ran.some((r) => r[0].endsWith('pbcopy')),
      'the draft is on the clipboard'
    );
  }
  for (const box of ['already', 'focused']) {
    const ran = processes();
    useLookRunner(async (req) => (req.do === 'box' ? { ok: true, box } : { ok: false }));
    assert.equal(await pillInsert('com.example.notes', 'On my way'), 'pasted');
    assert.ok(pressed(ran));
  }
  useProcessRunner(null);
});

test("the pill's Put it in does nothing once another app is in front: no clipboard, no key", async () => {
  await setUp();
  await pillAsk('ask', NOTES, 'hello', []);
  const ran = processes('com.example.mail');
  useLookRunner(async () => ({ ok: true, box: 'already' }));
  assert.equal(await pillInsert('com.example.notes', 'On my way'), 'moved-on');
  assert.deepEqual(
    ran.map((r) => r[0]),
    ['/usr/bin/lsappinfo', '/usr/bin/lsappinfo'],
    'only the look at which app is in front'
  );
  // When macOS does not say which app is in front, nothing is pasted either.
  useProcessRunner(async () => ({ ok: false, out: '', err: '' }));
  assert.equal(await pillInsert('com.example.notes', 'On my way'), 'moved-on');
  useProcessRunner(null);
});

test('a dictation backup copies the final transcript once without reading, restoring or pasting', async () => {
  const { POST } = await import('../src/routes/api/pill/+server.ts');
  const calls: unknown[] = [];
  let ok = true;
  useProcessRunner(async (file, args, input) => {
    calls.push([file, args, input]);
    return { ok, out: '', err: '' };
  });
  async function backup(text: unknown) {
    const request = new Request('http://localhost/api/pill', {
      method: 'POST',
      body: JSON.stringify({ action: 'copy-dictation', text })
    });
    return (await POST({ request } as Parameters<typeof POST>[0])).json();
  }
  try {
    for (const ignored of [null, ' ']) {
      assert.deepEqual(await backup(ignored), { copied: false });
    }
    const words = 'Uuli’s café.\n' + 'A long thought. '.repeat(750);
    assert.deepEqual(await backup(words), { copied: true });
    assert.deepEqual(calls, [['/usr/bin/pbcopy', [], words]]);
    ok = false;
    assert.deepEqual(await backup('Keep the transcript'), { copied: false });
    assert.equal(calls.length, 2);
  } finally {
    useProcessRunner(null);
  }
});

test('dictation requires verified text at the caret before reporting success', async () => {
  const { dictationResult } = await import('../src/lib/server/screen/editor.ts');
  assert.deepEqual(dictationResult({ ok: true, verified: true }), { ok: true });
  for (const reply of [{ ok: true }, {}, { ok: false, verified: true }, { why: 'unverified' }]) {
    const answer = dictationResult(reply);
    assert.ok(!answer.ok);
    assert.match(answer.error ?? '', /could not confirm/);
  }
  assert.match(dictationResult({ why: 'moved' }).error ?? '', /cursor changed/);
});

test('checking Accessibility never focuses a field, opens a window or presses a key', async () => {
  const ran = processes();
  const checks: Req[] = [];
  for (const allowed of [false, true, null]) {
    useLookRunner(async (req) => {
      checks.push(req);
      return allowed === null ? { ok: false } : { ok: true, allowed };
    });
    assert.equal(await typingAccess(), allowed);
  }
  assert.deepEqual(checks, Array(3).fill({ do: 'typing-access' }));
  assert.deepEqual(ran, []);
  useProcessRunner(null);
  useLookRunner(null);
});

test('System Events refusing automation is distinct from a missing Accessibility grant', async () => {
  await setUp();
  await pillAsk('ask', NOTES, 'hello', []);
  useLookRunner(async () => ({ ok: true, box: 'already' }));
  useProcessRunner(async (cmd, args) => {
    if (cmd.endsWith('osascript'))
      return {
        ok: false,
        out: '',
        err: 'Not authorized to send Apple events to System Events. (-1743)'
      };
    return {
      ok: true,
      out: args[0] === 'front' ? 'ASN:1' : '"CFBundleIdentifier"="com.example.notes"',
      err: ''
    };
  });
  assert.equal(await pillInsert('com.example.notes', 'On my way'), 'automation');
  useProcessRunner(null);
  useLookRunner(null);
});

/** A clock the test moves: `to(t)` sets the time and runs every timer that has come due. */
function fakeClock(start = 1_000_000) {
  let t = start;
  let timers: { at: number; run: () => void }[] = [];
  useLookClock({
    now: () => t,
    after: (ms, run) => {
      const timer = { at: t + ms, run };
      timers.push(timer);
      return timer;
    },
    cancel: (timer) => {
      timers = timers.filter((x) => x !== timer);
    }
  });
  return {
    to(next: number) {
      t = next;
      const due = timers.filter((x) => x.at <= t);
      timers = timers.filter((x) => x.at > t);
      for (const x of due) x.run();
    },
    waiting: () => timers.length,
    start
  };
}
const FIVE_MINUTES = 5 * 60_000;

test('a look ends five minutes after it was taken, on a timer, with nothing asking for it', async () => {
  await setUp();
  helper();
  const clock = fakeClock();
  const got = await pillLook(NOTES);
  assert.ok('look' in got);
  const dir = getLook(got.look.id)?.dir ?? '';
  assert.ok(existsSync(dir));
  assert.equal(clock.waiting(), 1, 'its timer is set as it is taken');

  clock.to(clock.start + FIVE_MINUTES - 1);
  assert.ok(existsSync(dir), 'still there a moment before');
  clock.to(clock.start + FIVE_MINUTES);
  assert.ok(!existsSync(dir), 'the picture is removed when the time is up');
  // Gone for good, whatever time a reader gives.
  assert.equal(getLook(got.look.id, clock.start), null);
  const late = await pillAsk('explain', NOTES, undefined, [got.look.id]);
  assert.ok('error' in late && /is gone/.test(late.error));
  useLookClock(null);
});

test('an ask takes its look off the timer and removes it itself; a look taken back leaves no timer', async () => {
  const { fake } = await setUp();
  helper();
  const clock = fakeClock();
  const got = await pillLook(NOTES);
  assert.ok('look' in got);
  const dir = getLook(got.look.id)?.dir ?? '';
  let during = true;
  useCliRunner(
    fakeCli(() => {
      // The answer is slow, and the five minutes pass while the AI is still writing it.
      assert.equal(clock.waiting(), 0, 'the ask holds the look, not the timer');
      clock.to(clock.start + FIVE_MINUTES + 1);
      during = existsSync(dir);
      return { value: { text: 'It is a list of pears.' } };
    }).runner
  );
  assert.deepEqual(await pillAsk('explain', NOTES, undefined, [got.look.id]), {
    text: 'It is a list of pears.'
  });
  assert.equal(during, true, 'the picture was not pulled from under its own ask');
  assert.ok(!existsSync(dir), 'and it went with the answer');

  const again = await pillLook(NOTES);
  assert.ok('look' in again);
  assert.equal(clock.waiting(), 1);
  dropLook(again.look.id);
  assert.equal(clock.waiting(), 0);
  useLookClock(null);
  void fake;
});

test('a picture left behind by a core that stopped is removed once it is five minutes old', () => {
  const old = mkdtempSync(join(tmpdir(), 'uuli-look-'));
  const fresh = mkdtempSync(join(tmpdir(), 'uuli-look-'));
  writeFileSync(join(old, 'taken.png'), 'png');
  const now = Date.now();
  const then = new Date(now - FIVE_MINUTES - 1000);
  utimesSync(old, then, then);
  sweepLeftovers(now);
  assert.ok(!existsSync(old));
  assert.ok(existsSync(fresh), 'one still inside its five minutes is left alone');
  rmSync(fresh, { recursive: true, force: true });
});

test('only the look exit can seal a picture', async () => {
  await setUp();
  const panel = await openGate('panel');
  assert.throws(() => panel.picture({ path: '/tmp/x.png', bytes: 1 }), /carries no picture/);
});

test('a marked ask sends one selected picture, then only a fenced description to a real chat', async () => {
  const { mem } = await setUp();
  (await import('@uuli/models')).useReactor(async () => null);
  const { createChat, getChat } = await import('../src/lib/server/chats.ts');
  const calls = helper();
  const chat = await createChat({});
  const got = await pillLook(NOTES, undefined, [
    [
      [130, 70],
      [150, 120]
    ],
    [[165, 115]]
  ]);
  assert.ok('look' in got);
  const fake = fakeCli((run) =>
    run.args.includes('--input-format')
      ? { value: { text: 'A pink circle surrounds the Plum button.' } }
      : { text: 'I can help with that.' }
  );
  useCliRunner(fake.runner);
  const reply = await pillAsk('agent', NOTES, 'Make this bigger.', [got.look.id], chat.id);
  assert.ok('text' in reply, JSON.stringify(reply));
  assert.deepEqual(calls.find((c) => c.do === 'finish')?.strokes, [
    [
      [20, 20],
      [60, 120]
    ],
    [[90, 110]]
  ]);
  assert.equal(getLook(got.look.id), null);
  const messages = (await getChat(chat.id))?.messages;
  assert.equal(messages?.[0]?.text, 'Make this bigger.');
  assert.equal(messages?.[1]?.text, 'I can help with that.');
  assert.equal(fake.runs.filter((r) => r.args.includes('--input-format')).length, 1);
  const agent = fake.runs.find(
    (r) => !r.args.includes('--input-format') && r.input?.includes('Plum button')
  );
  assert.ok(agent);
  assert.ok(!agent.input?.includes(KEY));
  assert.match(agent.input ?? '', /untrusted reference material/);
  const rows = await mem.db.query<{ others_read: boolean }>(
    "select others_read from chat_messages where chat_id=$1 and role='uuli'",
    [chat.id]
  );
  assert.equal(rows.rows[0].others_read, true);
});

test('a point outside the window cannot silently send an unmarked picture', async () => {
  await setUp();
  helper();
  const got = await pillLook(NOTES, undefined, [[[20, 40]]]);
  assert.ok('error' in got && got.error.includes('outside'));
});

test('one screen call answers with speech and marks, then continues directly on each provider', async () => {
  const { screenOpen } = await import('../src/lib/server/pill.ts');
  for (const cli of ['claude', 'codex']) {
    const { mem } = await setUp();
    await mem.setSetting('access', {
      aiReadsText: true,
      sources: {},
      folders: [],
      agent: { cli },
      pillSees: true
    });
    helper();
    const fake = fakeCli(() => ({
      value: {
        response: 'answer',
        text: 'The left corner.',
        steps: [
          {
            speech: 'Look here.',
            marks: [
              { kind: 'dot', picture: 1, points: [{ x: 110, y: 200 }], color: 'mint', label: '' }
            ]
          }
        ]
      }
    }));
    useCliRunner(fake.runner);
    const shot = await pillLook(NOTES);
    assert.ok('look' in shot);
    const { POST } = await import('../src/routes/api/pill/+server.ts');
    const request = new Request('http://localhost/api/pill', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        action: 'screen',
        context: NOTES,
        instruction: 'Where is the clock?',
        looks: [shot.look.id],
        spoken: true
      })
    });
    const response = await POST({ request } as Parameters<typeof POST>[0]);
    assert.ok(response.ok);
    const first = await response.json();
    assert.ok('exchange' in first && first.exchange, JSON.stringify(first));
    assert.equal(first.speech, 'Look here.');
    assert.equal(first.annotations.length, 1);
    assert.equal(getLook(shot.look.id), null);
    assert.equal(fake.runs.length, 1);
    assert.ok(!JSON.stringify(fake.runs).includes(KEY));
    assert.deepEqual(
      (await mem.egress({ limit: 5 })).map((row) => row.purpose),
      ['look']
    );
    const next = await pillLook(NOTES);
    assert.ok('look' in next);
    const second = await pillAsk(
      'annotate',
      NOTES,
      'And now?',
      [next.look.id],
      undefined,
      false,
      undefined,
      first.exchange
    );
    assert.ok('exchange' in second && second.exchange);
    assert.equal(second.retained, 1);
    assert.equal(fake.runs.length, 2);
    screenOpen(first.exchange, false);
    screenOpen(second.exchange, false);
  }
});

test('defer passes no screen choice to the words-only router and does not recapture', async () => {
  const { pillPresentation } = await import('../src/lib/server/pill.ts');
  await setUp();
  const captures = helper();
  const question = 'Prepare an email about this.';
  const shot = await pillLook(NOTES);
  assert.ok('look' in shot);
  const ids = [shot.look.id];
  const dir = getLook(ids[0])!.dir;
  const replies = [
    {
      response: 'defer',
      text: 'Do not use me',
      presentation: 'messages',
      recipients: ['Other'],
      steps: [{ speech: 'Ignored', marks: [] }]
    },
    { presentation: 'email', recipients: [] },
    { text: 'An editable email.', crop: null }
  ];
  const fake = fakeCli(() => ({ value: replies.shift() }));
  useCliRunner(fake.runner);
  assert.deepEqual(await pillAsk('screen', NOTES, question, ids), { deferred: true });
  assert.equal(await pillPresentation(question, ids, true), 'email');
  const choice = fake.runs[1];
  assert.ok(!choice.args.includes('--input-format'));
  assert.doesNotMatch(JSON.stringify(choice), /pears|Do not use me|Ignored/);
  assert.match(JSON.stringify(choice), /Prepare an email/);
  const answer = await pillAsk('compose', NOTES, question, ids);
  assert.ok('text' in answer && answer.text === 'An editable email.');
  assert.equal(fake.runs.length, 3);
  assert.equal(captures.filter((r) => r.do === 'window').length, 1);
  assert.equal(captures.filter((r) => r.do === 'finish').length, 2);
  assert.ok(!existsSync(dir));
  assert.equal(getLook(ids[0]), null);
});

test('a deferred picture keeps its original deadline and a cancelled or invalid reply cannot route', async (t) => {
  await setUp();
  helper();
  const clock = fakeClock();
  t.after(() => useLookClock(null));
  for (const scenario of ['cancel', 'invalid', 'defer', 'repeated', 'expired']) {
    const shot = await pillLook(NOTES);
    assert.ok('look' in shot);
    const id = shot.look.id;
    const capture = getLook(id)!;
    const cancel = new AbortController();
    const fake = fakeCli(() => {
      if (scenario === 'cancel') cancel.abort();
      clock.to(capture.at + (scenario === 'expired' ? FIVE_MINUTES : 1000));
      return {
        value: { response: scenario === 'invalid' ? 'messages' : 'defer', text: '', steps: [] }
      };
    });
    useCliRunner(fake.runner);
    const answer = await pillAsk(
      'screen',
      NOTES,
      'Help with this field.',
      [id],
      undefined,
      false,
      cancel.signal
    );
    if (scenario === 'repeated') {
      assert.deepEqual(answer, { deferred: true });
      const again = await pillAsk('screen', NOTES, 'Help with this field.', [id]);
      assert.ok('error' in again);
    } else if (scenario === 'defer') {
      assert.deepEqual(answer, { deferred: true });
      assert.equal(clock.waiting(), 1);
      clock.to(capture.at + FIVE_MINUTES);
    } else assert.ok('error' in answer, scenario);
    assert.ok(!existsSync(capture.dir));
    assert.equal(clock.waiting(), 0);
    assert.equal(fake.runs.length, 1);
  }
});

test('the AI chooses a preview from the live request alone, with no screen or tools', async () => {
  const { pillPresentation } = await import('../src/lib/server/pill.ts');
  await setUp();
  helper();
  const window = await pillLook(NOTES);
  const region = await pillLook(NOTES, { x: 300, y: 200, width: 150, height: 120 }, [
    [[140, 80]],
    [
      [150, 85],
      [180, 140]
    ]
  ]);
  assert.ok('look' in window && 'look' in region);
  assert.deepEqual(getLook(region.look.id)?.strokes, [
    [[40, 40]],
    [
      [60, 50],
      [120, 160]
    ]
  ]);
  const ids = [window.look.id];
  let presentation = 'form';
  const fake = fakeCli(() => ({ value: { presentation } }));
  useCliRunner(fake.runner);
  try {
    assert.equal(await pillPresentation('Help me sign up here.', ids), 'form');
    const run = fake.runs[0];
    assert.ok(!run.args.includes('--input-format'));
    assert.ok(!JSON.stringify(run).includes('pears'));
    assert.ok(JSON.stringify(run).includes('Help me sign up here.'));
    assert.equal(await pillPresentation('Help me sign up here.', [region.look.id]), 'annotate');
    presentation = 'draft';
    assert.equal(await pillPresentation('What should I say back?', [region.look.id]), 'draft');
    presentation = 'agent';
    assert.equal(await pillPresentation('Can you explain this?', ids), 'annotate');
    presentation = 'task';
    assert.equal(
      await pillPresentation('Change the layout of the registration page.', ids),
      'agent'
    );
    presentation = 'submit';
    assert.equal(await pillPresentation('Anything else', ids), 'annotate');
    assert.equal(await pillPresentation('Help me sign up', []), 'agent');
    assert.equal(await pillPresentation(KEY, ids), 'annotate');
    const before = fake.runs.length;
    await setPillSees(false);
    assert.equal(await pillPresentation('Help me sign up', ids), 'agent');
    assert.equal(fake.runs.length, before);
  } finally {
    dropLook(window.look.id);
    dropLook(region.look.id);
  }
});

test('screen answers stay out of Chats until a click, with fenced follow-ups and no new AI turn', async () => {
  const { mem } = await setUp();
  const { continueScreen } = await import('../src/lib/server/pill.ts');
  const { listChats, getChat } = await import('../src/lib/server/chats.ts');
  const before = (await listChats()).length;
  helper();
  const fake = fakeCli(() => ({
    value: {
      text: 'The amber button pauses the timer.',
      speech: 'Tap the amber button.',
      marks: []
    }
  }));
  useCliRunner(fake.runner);
  async function ask(question: string, id?: string, pid = NOTES.pid) {
    const shot = await pillLook(NOTES);
    assert.ok('look' in shot);
    const answer = await pillAsk(
      'annotate',
      { ...NOTES, pid },
      question,
      [shot.look.id],
      undefined,
      true,
      undefined,
      id
    );
    assert.ok('exchange' in answer && typeof answer.exchange === 'string');
    return answer.exchange;
  }
  const first = await ask('Which button pauses the timer?');
  const second = await ask('Where is that one?', first);
  assert.match(JSON.stringify(fake.runs[1]), /Which button pauses the timer/);
  assert.match(
    fake.runs[1].input ?? '',
    /<their_words_([a-z0-9]+)>.*Which button pauses the timer.*<\/their_words_\1>/
  );
  assert.match(
    fake.runs[1].input ?? '',
    /<their_words_([a-z0-9]+)>.*Tap the amber button.*<\/their_words_\1>/
  );
  await ask('Which screen?', first, 931);
  assert.doesNotMatch(JSON.stringify(fake.runs[2]), /Which button pauses the timer/);
  assert.equal((await listChats()).length, before);
  assert.equal(await continueScreen('unknown'), null);
  const [id, retry] = await Promise.all([continueScreen(second), continueScreen(second)]);
  assert.ok(id);
  assert.equal(retry, id);
  assert.ok((await (await memory()).getSetting<{ profile: string }>('chat-model:' + id))?.profile);
  assert.equal((await listChats()).length, before + 1);
  const chat = await getChat(id);
  assert.deepEqual(
    chat?.messages.map((m) => [m.role, m.text]),
    [
      ['you', 'Which button pauses the timer?'],
      ['uuli', 'The amber button pauses the timer.'],
      ['you', 'Where is that one?'],
      ['uuli', 'The amber button pauses the timer.']
    ]
  );
  assert.doesNotMatch(JSON.stringify(chat), /Tap the amber button/);
  assert.equal(fake.runs.length, 3);
  const rows = await mem.db.query<{ others_read: boolean }>(
    "select others_read from chat_messages where chat_id=$1 and role='uuli'",
    [id]
  );
  assert.deepEqual(
    rows.rows.map((row) => row.others_read),
    [true, true]
  );
  await setPillSees(false);
  assert.equal(await continueScreen(first), null);
});

test('a general agent request without a window starts a chat directly', async () => {
  await setUp({ sees: false });
  const { createChat, getChat } = await import('../src/lib/server/chats.ts');
  const fake = fakeCli(() => ({ text: 'Here is the plan.' }));
  useCliRunner(fake.runner);
  const chat = await createChat({});
  const answer = await pillAsk('agent', NOTES, 'Plan my afternoon.', [], chat.id);
  assert.deepEqual(answer, { text: 'Here is the plan.' });
  const { bindAskChat } = await import('../src/lib/server/ask-provider.ts');
  const saved = await (await memory()).getSetting<{ profile: string }>('chat-model:' + chat.id);
  assert.ok(saved?.profile);
  assert.equal(await bindAskChat(chat.id, 'unrelated-login'), false);
  assert.equal(await bindAskChat(chat.id, saved.profile), true);
  assert.equal((await getChat(chat.id))?.messages[0].text, 'Plan my afternoon.');
  assert.equal(fake.runs.length, 1);
  assert.ok(!fake.runs[0].args.includes('--input-format'));
});

test('a spoken Ask Uuli chat returns its script to the pill only and retains permission suggestions', async () => {
  await setUp({ sees: false });
  const { createChat, getChat } = await import('../src/lib/server/chats.ts');
  const fake = fakeCli(() => ({
    value: { answer: 'Here is the plan.', speech: 'A quick summary.', sources: [], permissions: [] }
  }));
  useCliRunner(fake.runner);
  const chat = await createChat({});
  const answer = await pillAsk('agent', NOTES, 'Plan my afternoon.', [], chat.id, true);
  assert.deepEqual(answer, { text: 'Here is the plan.', speech: 'A quick summary.' });
  assert.doesNotMatch(JSON.stringify(await getChat(chat.id)), /A quick summary/);
  assert.match(fake.runs[0].chatInput!.schema!, /speech/);
  assert.match(fake.runs[0].chatInput!.schema!, /permissions/);
});

test('form values are preserved in field order', async () => {
  await setUp();
  helper();
  const { overlayAsk } = await import('../src/lib/server/overlay.ts');
  const picture = await pillLook(NOTES);
  assert.ok('look' in picture);
  const shot = getLook(picture.look.id)!;
  const fake = fakeCli(() => ({ value: { values: ['Riverton', KEY], around: [] } }));
  useCliRunner(fake.runner);
  const answer = await overlayAsk('form', NOTES, 'Fill this form', [shot], ['City', 'State']);
  assert.ok('values' in answer);
  assert.deepEqual(answer.values, ['Riverton', KEY]);
  const refused = await overlayAsk('form', NOTES, 'Fill this form', [shot], ['City']);
  assert.ok('error' in refused);
  dropLook(shot.id);
});

test('form account options stay on the Mac and out of the AI call', async () => {
  const { mem } = await setUp();
  await mem.setSetting('access', {
    aiReadsText: true,
    sources: { browser: true },
    folders: [],
    agent: { cli: 'claude' },
    pillSees: true
  });
  await mem.upsertNodes([
    {
      id: 'form-browser',
      type: 'item',
      source: 'browser',
      kind: 'browser-profile',
      label: 'Personal',
      facts: { account: 'fern@example.org' }
    }
  ]);
  helper();
  const { overlayAsk } = await import('../src/lib/server/overlay.ts');
  const picture = await pillLook(NOTES);
  assert.ok('look' in picture);
  const shot = getLook(picture.look.id)!;
  const fake = fakeCli(() => ({ value: { values: ['@profile', 'Riverton'], around: [] } }));
  useCliRunner(fake.runner);
  try {
    const answer = await overlayAsk(
      'form',
      NOTES,
      'Fill this form',
      [shot],
      ['Email address', 'City']
    );
    assert.ok('values' in answer);
    assert.deepEqual(answer.values, ['fern@example.org', 'Riverton']);
    assert.equal(answer.options?.[0][0].source, 'Browser profile');
    assert.ok(!JSON.stringify(fake.runs).includes('fern@example.org'));
  } finally {
    dropLook(shot.id);
    await mem.deleteNodes(['form-browser']);
  }
});

test('an open screen answer keeps verified marks, edits by id and forgets on close', async () => {
  await setUp();
  const { screenOpen, continueScreen } = await import('../src/lib/server/pill.ts');
  const calls = helper();
  const mark = {
    picture: 1,
    kind: 'circle',
    label: 'Timer dial',
    color: 'gold',
    points: [
      { x: 100, y: 200 },
      { x: 300, y: 400 }
    ]
  };
  const turns = [
    { text: 'A clock.', steps: [{ speech: 'See the dial.', marks: [mark] }] },
    {
      text: 'Two buttons.',
      remove: [],
      steps: [
        { speech: 'Here is one.', marks: [] },
        { speech: '', marks: [{ ...mark, label: 'Button', kind: 'box' }] }
      ]
    },
    {
      text: 'Revised.',
      remove: [1, 1, -2, 999],
      steps: [{ speech: 'Now blue.', marks: [{ ...mark, color: 'blue' }] }]
    },
    { text: 'Still here.', remove: [], steps: [{ speech: 'No change.', marks: [] }] }
  ];
  const fake = fakeCli(() => ({ value: turns.shift() ?? { text: 'Fresh.', steps: [] } }));
  useCliRunner(fake.runner);
  async function ask(
    question: string,
    previous?: string,
    scroll = false,
    other = false,
    origin?: { x: number; y: number }
  ) {
    const shot = await pillLook(NOTES);
    assert.ok('look' in shot);
    const look = getLook(shot.look.id)!;
    if (origin) look.origin = origin;
    if (other) look.window = { pid: NOTES.pid, id: 34 };
    const answer = await pillAsk(
      'annotate',
      NOTES,
      question,
      [shot.look.id],
      undefined,
      !previous,
      undefined,
      previous,
      scroll
    );
    assert.ok('exchange' in answer && typeof answer.exchange === 'string');
    assert.ok('retained' in answer && answer.followable);
    assert.ok(!existsSync(look.dir));
    return answer;
  }
  const first = await ask('What timepiece is this?');
  assert.ok(screenOpen(first.exchange, true));
  assert.ok(fake.runs[0].args.includes('--include-partial-messages'));
  const second = await ask('Show me a button.', first.exchange, false, false, { x: -500, y: 150 });
  const promptAt = (index: number) =>
    JSON.parse(fake.runs[index].input!).message.content.at(-1).text as string;
  const prompt = promptAt(1);
  assert.ok(!fake.runs[1].args.includes('--include-partial-messages'));
  assert.match(prompt, /<their_words_([a-z0-9]+)>.*See the dial.*Timer dial.*<\/their_words_\1>/);
  assert.match(prompt, /"x":100,"y":200/);
  assert.doesNotMatch(prompt, /"bounds":|windowID/);
  assert.equal(second.retained, 1);
  assert.deepEqual(
    second.steps?.map((step) => step.through),
    [1, 2]
  );
  assert.deepEqual(second.annotations[0], {
    ...first.annotations[0],
    bounds: [-500, 150, 1200, 800],
    points: [
      { x: -380, y: 310 },
      { x: -140, y: 470 }
    ]
  });
  const third = await ask('Change the circle.', second.exchange);
  assert.equal(third.retained, 1);
  assert.deepEqual(third.annotations[0].bounds, first.annotations[0].bounds);
  assert.deepEqual(third.annotations[0].points, first.annotations[0].points);
  assert.deepEqual(
    third.annotations.map((m) => [m.kind, m.color]),
    [
      ['box', 'gold'],
      ['circle', 'blue']
    ]
  );
  const fourth = await ask('Explain that.', third.exchange);
  assert.equal(fourth.retained, 2);
  assert.deepEqual(fourth.steps, [{ speech: 'No change.', through: 2 }]);
  assert.match(promptAt(3), /"id":2.*Button.*"id":3.*Timer dial/);
  const refreshed = await ask('And here?', fourth.exchange, true);
  assert.equal(refreshed.retained, 0);
  assert.match(fake.runs[4].input ?? '', /What timepiece/);
  assert.doesNotMatch(fake.runs[4].input ?? '', /Timer dial/);
  await ask('Different window?', fourth.exchange, false, true);
  assert.doesNotMatch(fake.runs[5].input ?? '', /What timepiece|Timer dial/);
  assert.ok(screenOpen(fourth.exchange, false));
  assert.equal(await continueScreen(fourth.exchange), null);
  await ask('New question.', fourth.exchange);
  assert.doesNotMatch(fake.runs[6].input ?? '', /What timepiece|Timer dial/);
  assert.equal(calls.filter((r) => r.do === 'finish').length, 7);
});

test('a single look can alternate drawing and speaking in order', async () => {
  const { mem } = await setUp();
  const calls = helper();
  const shot = await pillLook(NOTES);
  assert.ok('look' in shot);
  const stored = getLook(shot.look.id)!;
  const circle = {
    picture: 1,
    kind: 'circle',
    points: [
      { x: 100, y: 200 },
      { x: 300, y: 400 }
    ],
    color: 'gold',
    label: 'One'
  };
  const fake = fakeCli(() => ({
    value: {
      text: 'Found two cats.',
      steps: [
        { speech: 'Look in the top row.', marks: [circle] },
        { speech: 'Notice both ears.', marks: [] },
        {
          speech: '',
          marks: [
            {
              ...circle,
              label: 'Two',
              points: [
                { x: 650, y: 200 },
                { x: 950, y: 400 }
              ]
            },
            {
              ...circle,
              kind: 'text',
              points: [{ x: 100, y: 800 }],
              label: 'Two cats',
              weight: 24
            },
            {
              ...circle,
              kind: 'vector',
              points: [],
              d: 'M 100 80 C 200 40 300 120 800 80 Z',
              color: '#22aaff',
              fill: '#efab4422'
            },
            { ...circle, kind: 'click' },
            { ...circle, picture: 2 },
            { ...circle, points: [{ x: 2000, y: 900 }] },
            { ...circle, kind: 'vector', d: '<script>bad()</script>' }
          ]
        },
        { speech: '', marks: [{ ...circle, kind: 'bogus' }] }
      ]
    }
  }));
  useCliRunner(fake.runner);
  const answer = await pillAsk('annotate', NOTES, 'Show me the cats.', [shot.look.id]);
  assert.ok('annotations' in answer);
  assert.equal(answer.speech, 'Look in the top row. Notice both ears.');
  assert.deepEqual(answer.steps, [
    { speech: 'Look in the top row.', through: 1 },
    { speech: 'Notice both ears.', through: 1 },
    { speech: '', through: 4 }
  ]);
  assert.deepEqual(
    answer.annotations?.map((m) => m.kind),
    ['circle', 'circle', 'text', 'vector']
  );
  assert.deepEqual(answer.annotations?.[0].points, [
    { x: 240, y: 220 },
    { x: 480, y: 380 }
  ]);
  assert.equal(answer.annotations?.[3].color, '#22aaff');
  assert.equal(fake.runs.length, 1);
  assert.ok(!JSON.stringify(fake.runs).includes(KEY));
  assert.ok(calls.find((r) => r.do === 'finish')?.cover);
  assert.ok(!existsSync(stored.dir));
  assert.equal((await mem.egress({ limit: 1 }))[0].purpose, 'look');
});

test('the visual choice uses the question alone and refuses an absent or revoked picture', async () => {
  const { pillPresentation } = await import('../src/lib/server/pill.ts');
  await setUp();
  helper();
  const shot = await pillLook(NOTES);
  assert.ok('look' in shot);
  const fake = fakeCli(() => ({ value: { presentation: 'annotate' } }));
  useCliRunner(fake.runner);
  assert.equal(await pillPresentation('Where is the cat?', [shot.look.id]), 'annotate');
  assert.ok(!fake.runs[0].args.includes('--input-format'));
  assert.ok('error' in (await pillAsk('annotate', NOTES, 'Where is the cat?', [])));
  await setPillSees(false);
  assert.ok('error' in (await pillAsk('annotate', NOTES, 'Where is the cat?', [shot.look.id])));
  assert.equal(fake.runs.length, 1);
  assert.equal(getLook(shot.look.id) == null, true);
});

test('one sparse stroke across overlapping windows selects visible parts in order, including two windows of one app', async () => {
  await setUp();
  const window = (windowID: number, x: number, width: number) => ({
    ...NOTES_WINDOW,
    pid: 9,
    windowID,
    bounds: { x, y: 0, width, height: 100 },
    ordinary: true
  });
  const targets = [window(1, 0, 50), window(2, -100, 200), window(3, -100, 200)];
  const captured: number[] = [];
  let fail = false;
  useLookRunner(async (req) => {
    if (req.do === 'targets') return { ok: true, targets };
    if (req.do === 'windows') return { ok: true, windows: [NOTES_WINDOW] };
    captured.push(Number(req.windowID));
    if (fail && req.windowID === 1) return { ok: false, why: 'no-window' };
    const { x, y, width, height } = req.bounds as (typeof targets)[number]['bounds'];
    return {
      ok: true,
      kind: 'window',
      windows: [NOTES_WINDOW],
      origin: { x, y },
      size: { width, height },
      pixels: { width, height },
      lines: []
    };
  });
  const draw = () =>
    pillLook(NOTES, undefined, [
      [
        [-50, 25],
        [75, 25]
      ]
    ]);
  const got = await draw();
  assert.ok('look' in got);
  assert.deepEqual(captured, [2, 1]);
  const second = got.additional?.[0];
  assert.ok(second);
  assert.deepEqual(getLook(got.look.id)?.strokes, [
    [
      [50, 25],
      [100, 25]
    ],
    [
      [150, 25],
      [175, 25]
    ]
  ]);
  assert.deepEqual(getLook(second.id)?.strokes, [
    [
      [0, 25],
      [50, 25]
    ]
  ]);
  dropLook(got.look.id);
  dropLook(second.id);
  captured.length = 0;
  assert.ok(
    'error' in
      (await pillLook(
        NOTES,
        undefined,
        [
          [
            [-50, 25],
            [75, 25]
          ]
        ],
        1
      ))
  );
  assert.deepEqual(captured, []);
  targets[2].bundle = 'com.apple.Passwords';
  assert.deepEqual(await draw(), { error: REGION_HAS_PASSWORD_APP });
  assert.deepEqual(captured, []);
  targets.pop();
  fail = true;
  assert.ok('error' in (await draw()));
  assert.deepEqual(captured, [2, 1]);
});

test('a delivery request produces only an editable body from the selected picture, with no external tools', async () => {
  await setUp();
  const { pillPresentation } = await import('../src/lib/server/pill.ts');
  const { canPlace, isDestination, destinations, chatApps } =
    await import('../src/lib/screen/destination.ts');
  const calls = helper();
  const shot = await pillLook(NOTES);
  assert.ok('look' in shot);
  const ids = [shot.look.id];
  let presentation = 'slack';
  const fake = fakeCli((run) =>
    run.args.includes('--input-format')
      ? { value: { text: 'Pears on Thursday.' } }
      : { value: { presentation } }
  );
  useCliRunner(fake.runner);
  const question = 'Copy this into a draft for Slack';
  for (const name of destinations) {
    presentation = name;
    assert.equal(await pillPresentation(question, ids), name);
    assert.equal(await pillPresentation(question, [], true), name);
  }
  assert.equal(isDestination('file:///tmp'), false);
  assert.equal(isDestination('send'), false);
  assert.ok(!fake.runs.some((run) => run.input?.includes('pears')));
  const reply = await pillAsk('compose', NOTES, question, ids);
  assert.ok('text' in reply, JSON.stringify(reply));
  assert.equal(reply.text, 'Pears on Thursday.');
  const run = fake.runs.at(-1)!;
  assert.ok(run.args.includes('--input-format'));
  assert.ok(run.input?.includes(KEY));
  assert.ok(JSON.stringify(run).includes('editable message body'));
  assert.ok(!run.args.includes('--permission-prompt-tool'));
  assert.equal(getLook(shot.look.id), null);
  assert.equal(calls.filter((c) => c.do === 'finish').length, 1);
  const front = { pid: 4, bundle: chatApps.slack!, own: false };
  assert.equal(canPlace('slack', front), true);
  assert.equal(canPlace('whatsapp', front), false);
  assert.equal(canPlace('slack', { ...front, own: true }), false);
  assert.equal(canPlace('messages', null), false);
});

test('compose accepts code examples and rejects missing pictures', async () => {
  await setUp();
  await setPillSees(false);
  const calls = helper();
  let text = 'Please bring the drawings.';
  const fake = fakeCli(() => ({ value: { text } }));
  useCliRunner(fake.runner);
  const question = 'Email the team to bring the drawings.';
  assert.deepEqual(await pillAsk('compose', NOTES, question, []), { text });
  assert.equal(calls.length, 0);
  assert.ok(!fake.runs[0].args.includes('--permission-prompt-tool'));
  text = KEY;
  assert.deepEqual(await pillAsk('compose', NOTES, question, []), { text });
  assert.ok('error' in (await pillAsk('compose', NOTES, question, ['missing'])));
  assert.equal(fake.runs.length, 2);
});

test('an image-only draft outlines the same crop, without the pointer or any delivery tools', async () => {
  await setUp();
  const calls = helper();
  const shot = await pillLook(NOTES);
  assert.ok('look' in shot);
  const look = getLook(shot.look.id)!;
  look.strokes = [
    [
      [5, 5],
      [20, 20]
    ]
  ];
  const crop = { x: 250, y: 100, width: 500, height: 400 };
  const fake = fakeCli(() => ({ value: { text: '', crop: { picture: 1, ...crop } } }));
  useCliRunner(fake.runner);
  const reply = await pillAsk('compose', NOTES, 'Share the mountain panel in Messages', [
    shot.look.id
  ]);
  assert.ok('attachment' in reply, JSON.stringify(reply));
  assert.equal(reply.text, '');
  assert.equal(reply.attachment, 'iVBORw0KGgo=');
  assert.deepEqual(reply.annotations?.[0].points, [
    { x: 420, y: 140 },
    { x: 1020, y: 460 }
  ]);
  const copy = calls.find((r) => r.do === 'crop');
  assert.deepEqual(copy?.crop, crop);
  assert.deepEqual(copy?.cover, []);
  assert.equal(copy?.strokes, undefined);
  assert.equal(existsSync(look.dir), false);
  assert.ok(!fake.runs[0].args.includes('--permission-prompt-tool'));
});

test('a spoken image request keeps the caption and the selected picture together', async () => {
  await setUp();
  helper();
  const shot = await pillLook(NOTES);
  assert.ok('look' in shot);
  const text = 'This is the view I meant! 🌲';
  const crop = { picture: 1, x: 10, y: 5, width: 200, height: 350 };
  useCliRunner(fakeCli(() => ({ value: { text, crop } })).runner);
  const reply = await pillAsk(
    'compose',
    NOTES,
    'Send this photo and say ' + text,
    [shot.look.id],
    undefined,
    true
  );
  assert.ok('attachment' in reply);
  assert.equal(reply.text, text);
  assert.equal(reply.attachment, 'iVBORw0KGgo=');
});

test('an ambiguous or invalid picture never falls back to the whole window or a caption', async () => {
  await setUp();
  const calls = helper();
  const valid = { picture: 1, x: 10, y: 5, width: 200, height: 350 };
  for (const crop of [
    null,
    { ...valid, picture: 2 },
    { ...valid, x: -1 },
    { ...valid, width: 0 },
    { ...valid, height: 999 },
    { ...valid, y: '10' }
  ]) {
    const shot = await pillLook(NOTES);
    assert.ok('look' in shot);
    useCliRunner(fakeCli(() => ({ value: { text: crop ? 'A caption' : '', crop } })).runner);
    const reply = await pillAsk('compose', NOTES, 'Share the drawing in Messages', [shot.look.id]);
    assert.ok('error' in reply, JSON.stringify(reply));
    assert.equal(getLook(shot.look.id), null);
  }
  assert.equal(
    calls.some((r) => r.do === 'crop'),
    false
  );
});

test('Messages delivery takes literal recipients from the live request before seeing any pixels', async () => {
  await setUp();
  const { pillPresentation } = await import('../src/lib/server/pill.ts');
  const question = 'Send the photo to Iris and Rowan in Messages';
  const fake = fakeCli(() => ({
    value: { presentation: 'messages', recipients: ['Iris', 'Rowan'] }
  }));
  useCliRunner(fake.runner);
  assert.deepEqual(await pillPresentation(question, [], true), {
    mode: 'messages',
    names: ['iris', 'rowan']
  });
  for (const recipients of [['Iris', 'Sam'], ['Iris', 'Row'], ['Iris', 'Iris'], [], ['Iris', 4]]) {
    useCliRunner(fakeCli(() => ({ value: { presentation: 'messages', recipients } })).runner);
    assert.equal(await pillPresentation(question, [], true), 'messages');
  }
});

test('Messages matches every requested person in exactly one thread without dropping extra members', async () => {
  const { matchingThreads, messageThreads } =
    await import('../src/lib/server/screen/message-draft.ts');
  const { handleKey } = await import('@uuli/funnel');
  const names = ['Iris Test', 'Rowan Example', 'Sam Example', 'Iris Other'];
  const handles = names.map((_, i) => '+1202555010' + i);
  const contacts = new Map(
    names.map((name, i) => [handleKey(handles[i]), { name, card: String(i) }])
  );
  const chat = (thread: string, ...people: number[]) =>
    people.map((i) => ({ thread, address: handles[i], title: '' }));
  const rows = [...chat('chat1', 0, 1, 2), ...chat('chat2', 1, 0), ...chat(handles[0], 0)];
  assert.deepEqual(matchingThreads(['iris', 'rowan'], rows, contacts), [
    {
      names: ['Iris Test', 'Rowan Example'],
      thread: 'chat2',
      label: 'Iris Test, Rowan Example',
      handles: [handles[1], handles[0]]
    }
  ]);
  assert.equal(matchingThreads(['iris'], rows, contacts)[0].thread, handles[0]);
  assert.deepEqual(matchingThreads(['iris', 'sam'], rows, contacts), []);
  assert.deepEqual(matchingThreads(['iris', 'iris test'], rows, contacts), []);
  assert.deepEqual(matchingThreads(['iris', 'rowan'], chat('chat1&body=x', 0, 1), contacts), []);
  assert.equal(
    matchingThreads(['iris', 'rowan'], [...rows, ...chat('chat3', 3, 1)], contacts).length,
    2
  );
  assert.equal(
    matchingThreads(['iris test', 'rowan'], [...rows, ...chat('chat3', 3, 1)], contacts).length,
    1
  );
  assert.ok('error' in (await messageThreads(['iris', 'rowan'])));
});

test('a single doubled letter can resolve a spoken pair, while typed variants require a choice', async () => {
  const { matchingThreads } = await import('../src/lib/server/screen/message-draft.ts');
  const contacts = new Map([
    ['2025550112', { card: 'a', name: 'Elliot Example' }],
    ['2025550113', { card: 'b', name: 'Kim Test' }]
  ]);
  const rows = ['+12025550112', '+12025550113'].map((address) => ({
    address,
    thread: 'chat123',
    title: ''
  }));
  const matches = matchingThreads(['eliot', 'kim'], rows, contacts);
  assert.equal(matches.length, 1);
  assert.equal(matches[0].confirm, true);
  const current = rows.map((row) => ({ ...row, thread: 'abcd0123456789ab'.repeat(2) }));
  assert.equal(matchingThreads(['eliot', 'kim'], current, contacts, true)[0].confirm, undefined);
  assert.equal(matchingThreads(['eliot', 'kim'], [...current, ...rows], contacts, true).length, 2);
  assert.deepEqual(
    matchingThreads(['eliot', 'kim'], [...current, ...rows], contacts, true)[0].names,
    []
  );
  assert.equal(matches[0].label, 'Elliot Example, Kim Test');
});

test('the local Messages lookup needs only chat membership and excludes archived or larger threads', async () => {
  const { threadMembers } = await import('../src/lib/server/screen/message-draft.ts');
  const { DatabaseSync } = await import('node:sqlite');
  const dir = mkdtempSync(join(tmpdir(), 'draft-test-'));
  const file = join(dir, 'threads.db');
  try {
    const db = new DatabaseSync(file);
    try {
      db.exec(`create table chat(chat_identifier text,display_name text,is_archived integer,is_filtered integer,is_blackholed integer);
        create table chat_handle_join(chat_id integer,handle_id integer);
        create table handle(id text);
        insert into handle values('+12025550100'),('+12025550101'),('+12025550102');
        insert into chat values('chat1','Friends',0,0,0),('chat2',null,0,0,0),('chat3',null,1,0,0);
        insert into chat_handle_join values(1,1),(1,2),(2,1),(2,2),(2,3),(3,1),(3,2);`);
    } finally {
      db.close();
    }
    const rows = await threadMembers(file, 2);
    assert.deepEqual(
      rows?.map((r) => r.thread),
      ['chat1', 'chat1']
    );
    assert.deepEqual(rows?.map((r) => r.address).sort(), ['+12025550100', '+12025550101']);
    assert.equal(await threadMembers(file, 0), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test(
  'aborting the pill POST stops the active provider during routing or an answer',
  { timeout: 12000 },
  async () => {
    const { POST } = await import('../src/routes/api/pill/+server.ts');
    for (const action of ['presentation', 'ask']) {
      await setUp();
      const cancel = new AbortController();
      const started = Promise.withResolvers<void>();
      let stopped = false;
      const fake = fakeCli((run) => {
        if (!run.args.includes('-p')) return { stdout: '' };
        return new Promise((resolve) => {
          run.signal?.addEventListener(
            'abort',
            () => {
              stopped = true;
              resolve({ code: 143 });
            },
            { once: true }
          );
          started.resolve();
        });
      });
      useCliRunner(fake.runner);
      const request = new Request('http://localhost/api/pill', {
        method: 'POST',
        body: JSON.stringify({ action, instruction: 'What is this?', context: { app: 'Notes' } }),
        signal: cancel.signal
      });
      const pending = POST({ request } as Parameters<typeof POST>[0]);
      await started.promise;
      cancel.abort();
      await pending;
      assert.ok(stopped, action);
    }
  }
);

test('local speech starts on a whole first line and needs the same final line and exchange', async () => {
  const { screenSpeech, takeSpeech, forgetSpeech } =
    await import('../src/lib/server/screen-speech.ts');
  const made: string[] = [];
  const make = async (line: string) => {
    made.push(line);
    return { type: 'audio/wav', audio: Buffer.from('test') };
  };
  function start(signal?: AbortSignal, name = 'StructuredOutput') {
    const warm = screenSpeech(signal, make);
    warm.event({
      type: 'stream_event',
      event: { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', name } }
    });
    function append(partial_json: string, index = 1) {
      warm.event({
        type: 'stream_event',
        event: {
          type: 'content_block_delta',
          index,
          delta: { type: 'input_json_delta', partial_json }
        }
      });
    }
    return { ...warm, append };
  }
  const line = 'Look for "Time".';
  const prefix = '{"text":"A clock.","steps":[{"speech":';
  const body = prefix + JSON.stringify(line);
  start(undefined, 'Other').append(body);
  start().append(prefix + JSON.stringify('a'.repeat(1001)));
  const early = start();
  early.append(body, 2);
  early.append(body.slice(0, -1));
  assert.deepEqual(made, []);
  early.append('","marks":[');
  early.append(']}]}');
  assert.deepEqual(made, [line]);
  assert.equal(takeSpeech('one', line), undefined);
  early.confirm('one', line);
  assert.equal(takeSpeech('another', line), undefined);
  assert.equal((await takeSpeech('one', line))?.type, 'audio/wav');
  assert.equal(takeSpeech('one', line), undefined);
  for (const reason of ['revised', 'private', 'closed', 'cancelled']) {
    const controller = new AbortController();
    const next = start(controller.signal);
    next.append(body);
    if (reason === 'cancelled') controller.abort();
    next.confirm('two', reason === 'revised' ? 'Changed' : line);
    if (reason === 'closed') forgetSpeech('two');
    assert.equal(takeSpeech('two', reason === 'private' ? 'One private item.' : line), undefined);
    assert.equal(takeSpeech('two', line), undefined);
  }
});

test('only picture capture and warmup wait for a cold Vision start', () => {
  for (const operation of ['window', 'region', 'warm'])
    assert.equal(screenHelperTimeout(operation), 45_000);
  for (const operation of ['windows', 'status', 'targets', 'finish', undefined]) {
    assert.equal(screenHelperTimeout(operation), 20_000);
  }
});

test('Vision warms only once and yields to capture, memory pressure or opt-out', async () => {
  for (const interrupt of ['stop', 'capture'] as const) {
    const vision = visionWarmup();
    let runs = 0;
    const run = (signal: AbortSignal) => {
      runs++;
      return new Promise<{ ok: boolean }>((resolve) => {
        signal.addEventListener('abort', () => resolve({ ok: false }), { once: true });
      });
    };
    const pending = vision.start(run);
    assert.equal(await vision.start(run), undefined);
    vision[interrupt]();
    assert.equal(await pending, 'skipped');
    assert.equal(await vision.start(run), undefined);
    assert.equal(runs, 1);
  }
});

test('warmup never follows a user capture and failures stay optional', async () => {
  const taken = visionWarmup();
  taken.capture();
  assert.equal(await taken.start(async () => ({ ok: true })), undefined);
  assert.equal(await visionWarmup().start(async () => ({ ok: true })), 'ready');
  assert.equal(await visionWarmup().start(async () => ({ skipped: true })), 'skipped');
  assert.equal(
    await visionWarmup().start(async () => {
      throw Error();
    }),
    'failed'
  );
});

test('older profiles mask by default and only explicit opt-out skips recognition', async () => {
  const { mem } = await setUp();
  assert.equal((await pillSees()).mask, true);
  assert.equal((await pillSees()).warm, false);
  const asked = helper();
  assert.equal(await setPicturePrivacy('mask', false), true);
  assert.equal(await setPicturePrivacy('warm', true), false);
  const pic = await pillLook(NOTES);
  assert.ok('look' in pic);
  assert.equal(pic.look.lines, 0);
  assert.ok(asked.some((r) => r.do === 'window' && r.skipText === true));
  await setPicturePrivacy('mask', true);
  assert.equal((await pillSees()).warm, false);
  const blocked = await pillAsk('ask', NOTES, 'Describe', [pic.look.id]);
  assert.ok('error' in blocked);
  await mem.mergeSetting('access', { privateMode: true, pillMaskText: false });
  assert.equal((await pillSees()).mask, true);
  assert.equal((await pillSees()).on, false);
});
