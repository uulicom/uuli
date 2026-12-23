import { after, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import * as platform from '@uuli/platform';
import type { PasteResult, Unavailable } from '@uuli/platform';
import {
  pasteNote,
  pasteThroughCore,
  pasteThroughShell,
  type Shell
} from '../src/routes/panel/paste.ts';
import { useThrowawayHome } from './home.ts';

// The Mac's path runs for real from the panel's call through /api/overlay to the core's
// `insertInto`, whose processes (pbpaste, pbcopy, osascript) go to a stand-in that records them,
// so this runs on every system and touches no clipboard. The platform is swapped only to say
// pasting does not work here, for the one answer that needs it.
useThrowawayHome('panel');

let pastingOff: Unavailable | null = null;
mock.module('@uuli/platform', {
  exports: {
    ...platform,
    os: 'darwin',
    unavailable: (id: platform.FeatureId) =>
      id === 'panel-paste' && pastingOff ? pastingOff : platform.unavailable(id, 'darwin')
  }
});
const { POST } = await import('../src/routes/api/overlay/+server.ts');
const { overlayAsk, useProcessRunner } = await import('../src/lib/server/overlay.ts');

/** What the stand-in was asked to run, and what osascript answers. */
const started: { file: string; input?: string }[] = [];
let osascript = { ok: true, out: '', err: '' };
useProcessRunner(async (file, _args, input) => {
  started.push({ file, input });
  return file === '/usr/bin/osascript' ? osascript : { ok: true, out: '', err: '' };
});
after(() => useProcessRunner(null));

/** The page's fetch, answered by the route itself. */
mock.method(globalThis, 'fetch', async (input: string, init: RequestInit) =>
  POST({
    request: new Request(new URL(input, 'http://127.0.0.1:4600'), init)
  } as Parameters<typeof POST>[0])
);

/** The panel was opened over `bundle`: with no AI picked the ask answers at once, and notes it. */
const openedOver = (bundle: string) => overlayAsk('draft', { app: 'Chat', bundle });

test('on the Mac, Put it in posts the draft to the core, which pastes it into that app', async () => {
  await openedOver('com.example.chat');
  started.length = 0;
  osascript = { ok: true, out: '', err: '' };
  const draft = 'Hi Sam\nI’d enjoy “café” and 東京 🎵';
  const answer = await pasteThroughCore({ bundle: 'com.example.chat', text: draft });
  assert.equal(answer, 'pasted');
  assert.deepEqual(
    started.map((s) => s.file),
    ['/usr/bin/pbpaste', '/usr/bin/pbcopy', '/usr/bin/osascript']
  );
  assert.equal(started[1].input, draft);
});

test("on the Mac, the core's answer reaches the panel as it is", async () => {
  await openedOver('com.example.chat');
  const cases: [PasteResult | Unavailable, () => void, string][] = [
    [
      'denied',
      () => (osascript = { ok: false, out: '', err: 'not allowed assistive access' }),
      'com.example.chat'
    ],
    [
      'failed',
      () => (osascript = { ok: false, out: '', err: 'something else' }),
      'com.example.chat'
    ],
    ['closed', () => (osascript = { ok: true, out: 'closed\n', err: '' }), 'com.example.chat'],
    ['other-app', () => {}, 'com.example.other'],
    ['no-app', () => {}, 'not a bundle id']
  ];
  for (const [answer, arrange, bundle] of cases) {
    arrange();
    assert.deepEqual(await pasteThroughCore({ bundle, text: 'x' }), answer);
  }
  pastingOff = { unavailable: true, reason: 'Not available here yet' };
  try {
    assert.deepEqual(await pasteThroughCore({ bundle: 'com.example.chat', text: 'x' }), pastingOff);
  } finally {
    pastingOff = null;
  }
});

function shellAnswering(answer: () => Promise<unknown>) {
  const calls: [string, Record<string, unknown>][] = [];
  const shell: Shell = {
    invoke: (command, args) => {
      calls.push([command, args]);
      return answer();
    }
  };
  return { shell, calls };
}

test('on Windows the panel asks the shell to paste the draft, once', async () => {
  const { shell, calls } = shellAnswering(async () => 'pasted');
  assert.equal(await pasteThroughShell('Hi Sam', shell), 'pasted');
  assert.deepEqual(calls, [['paste_draft', { text: 'Hi Sam' }]]);
});

test("the shell's answer passes only when it is a paste result", async () => {
  for (const known of [
    'no-app',
    'denied',
    'not-a-text-box',
    'terminal',
    'clipboard-kept',
    'failed'
  ])
    assert.equal(await pasteThroughShell('x', shellAnswering(async () => known).shell), known);
  assert.equal(await pasteThroughShell('x', shellAnswering(async () => 'done').shell), 'failed');
});

test('a shell that refuses, or no shell at all, counts as a failed paste', async () => {
  const error = console.error;
  console.error = () => {};
  try {
    const refused = shellAnswering(() => Promise.reject(new Error('not allowed')));
    assert.equal(await pasteThroughShell('x', refused.shell), 'failed');
  } finally {
    console.error = error;
  }
  assert.equal(await pasteThroughShell('x', undefined), 'failed');
});

test('the Mac keeps the sentences it had', () => {
  assert.deepEqual(pasteNote('pasted', 'darwin', 'Slack'), {
    ok: true,
    note: "In Slack's text box. Read it, then send it yourself."
  });
  assert.deepEqual(pasteNote('no-app', 'darwin', 'Slack'), {
    ok: false,
    note: 'Uuli does not know which app to go back to.'
  });
  assert.deepEqual(pasteNote('denied', 'darwin', 'Slack'), {
    ok: false,
    note: 'Uuli needs Accessibility to type for you: System Settings, Privacy & Security, Accessibility.'
  });
  assert.deepEqual(pasteNote('failed', 'darwin', 'Slack'), {
    ok: false,
    note: 'Uuli could not paste into that app. The draft is on your clipboard; press Command V.'
  });
  assert.deepEqual(pasteNote('not-a-text-box', 'darwin', 'Slack'), {
    ok: false,
    note: 'Uuli puts a draft only into a text box you can type in, never into a terminal. Press Copy, then paste it there yourself.'
  });
});

test('on Windows a paste that did not happen says to press Copy, never Command', () => {
  for (const miss of [
    'no-app',
    'denied',
    'not-a-text-box',
    'terminal',
    'clipboard-kept',
    'failed'
  ] as const) {
    const { ok, note } = pasteNote(miss, 'win32', 'notepad');
    assert.equal(ok, false);
    assert.match(note, /Press Copy/, miss);
    assert.doesNotMatch(note, /Command|Accessibility/, miss);
  }
  assert.match(pasteNote('denied', 'win32', 'notepad').note, /administrator/);
});

test('on Windows each refusal names its own cause, and only a terminal says terminal', () => {
  const note = (miss: Parameters<typeof pasteNote>[0]) => pasteNote(miss, 'win32', 'app').note;
  assert.match(note('terminal'), /never puts a draft into a terminal/);
  assert.match(note('not-a-text-box'), /only into a text box you can type in/);
  assert.match(note('clipboard-kept'), /clipboard holds something Uuli could not put back/);
  for (const miss of ['no-app', 'denied', 'not-a-text-box', 'clipboard-kept', 'failed'] as const)
    assert.doesNotMatch(note(miss), /terminal/, miss);
  assert.doesNotMatch(note('clipboard-kept'), /that app/, 'the app is not to blame');
});

test('where pasting does not work, the panel says why', () => {
  const off = { unavailable: true, reason: 'Not available on Linux yet' } as const;
  assert.deepEqual(pasteNote(off, 'linux', 'gedit'), {
    ok: false,
    note: 'Not available on Linux yet'
  });
});
