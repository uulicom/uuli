// "Put it in": the draft goes only into the app the panel was opened over, never into a terminal,
// and never ends in a line break. Every process is the stand-in's, so no test touches the real
// clipboard or starts osascript.
import '../../../packages/platform/test/mac-fixtures.ts';
import assert from 'node:assert/strict';
import { calendarFromNodes } from './claims-seed.ts';
import { after, test } from 'node:test';
import { useThrowawayHome } from './home.ts';
import { byPlace } from './fake-embed.ts';

useThrowawayHome('overlay');

const { overlayAsk, insertInto, panelPrompt, pasteText, useProcessRunner } =
  await import('../src/lib/server/overlay.ts');
const { pasteNote } = await import('../src/routes/panel/paste.ts');
const { memory } = await import('@uuli/memory');
// One axis per text: no model loads, and the panel's recall still runs.
(await import('@uuli/models')).useEmbedder(byPlace);
const { useCliRunner } = await import('../src/lib/server/ai/run.ts');
const { fakeCli } = await import('./fake-cli.ts');

/** What the panel says for an answer on the Mac: the words the user reads after "Put it in". */
const said = (r: Awaited<ReturnType<typeof insertInto>>) => pasteNote(r, 'darwin', 'Notes');

/**
 * Records each process insertInto would start, and starts none. `pbpaste` prints `clipboard`, the
 * user's own; `osascript` answers `pasted`.
 */
function standIn({ pasted = { ok: true, out: '', err: '' }, clipboard = '' } = {}) {
  const started: { file: string; args: string[]; input?: string }[] = [];
  useProcessRunner(async (file, args, input) => {
    started.push({ file, args, input });
    if (file === '/usr/bin/osascript') return pasted;
    return { ok: true, out: file === '/usr/bin/pbpaste' ? clipboard : '', err: '' };
  });
  return started;
}
after(() => useProcessRunner(null));

test('Put it in refuses an app the panel was not opened over, and starts nothing', async () => {
  const started = standIn();
  // With no AI picked the ask answers at once, and it has still noted the panel's app.
  await overlayAsk('draft', { app: 'Notes', bundle: 'com.example.notes' });

  const r = await insertInto('com.example.other', 'hi');

  assert.equal(r, 'other-app');
  assert.deepEqual(said(r), {
    ok: false,
    note: 'Uuli only puts a draft into the app you opened the panel over.'
  });
  assert.deepEqual(started, []);
});

test('Put it in never pastes into a terminal: the draft goes on the clipboard and nothing types', async () => {
  const started = standIn();
  await overlayAsk('draft', { app: 'Terminal', bundle: 'com.apple.Terminal' });

  const r = await insertInto('com.apple.Terminal', 'git push --force\n');

  assert.equal(r, 'terminal');
  assert.deepEqual(said(r), {
    ok: false,
    note: 'Copied. Paste it yourself: Uuli never pastes into a terminal.'
  });
  assert.deepEqual(started, [{ file: '/usr/bin/pbcopy', args: [], input: 'git push --force' }]);
});

test('Put it in goes back to the app the panel was opened over, by System Events, with no line break at the end', async () => {
  const started = standIn();
  await overlayAsk('draft', { app: 'Notes', bundle: 'com.example.notes' });

  const r = await insertInto('com.example.notes', 'See you Friday\n');

  assert.equal(r, 'pasted');
  assert.deepEqual(
    started.map((s) => s.file),
    ['/usr/bin/pbpaste', '/usr/bin/pbcopy', '/usr/bin/osascript']
  );
  assert.equal(started[1].input, 'See you Friday');
  // Brought forward only as a running process; `activate` would launch a closed app.
  const script = started[2].args.join(' ');
  assert.match(
    script,
    /set frontmost of first process whose bundle identifier is "com\.example\.notes" to true/
  );
  assert.doesNotMatch(script, /activate/);
});

test("Put it in puts the user's own clipboard back after a paste that worked", async (t) => {
  const started = standIn({ clipboard: 'their own words' });
  await overlayAsk('draft', { app: 'Notes', bundle: 'com.example.notes' });
  t.mock.timers.enable({ apis: ['setTimeout'] });

  const r = await insertInto('com.example.notes', 'See you Friday');
  t.mock.timers.runAll();

  assert.equal(r, 'pasted');
  assert.deepEqual(
    started.map((s) => [s.file, s.input]),
    [
      ['/usr/bin/pbpaste', undefined],
      ['/usr/bin/pbcopy', 'See you Friday'],
      ['/usr/bin/osascript', undefined],
      ['/usr/bin/pbcopy', 'their own words']
    ]
  );
});

test('a paste that failed leaves the draft on the clipboard, as the message says', async (t) => {
  for (const [err, message] of [
    [
      'execution error: osascript is not allowed assistive access. (-1719)',
      'Uuli needs Accessibility to type for you: System Settings, Privacy & Security, Accessibility.'
    ],
    [
      'execution error: something else went wrong',
      'Uuli could not paste into that app. The draft is on your clipboard; press Command V.'
    ]
  ]) {
    const started = standIn({ pasted: { ok: false, out: '', err }, clipboard: 'their own words' });
    await overlayAsk('draft', { app: 'Notes', bundle: 'com.example.notes' });
    t.mock.timers.enable({ apis: ['setTimeout'] });

    const r = await insertInto('com.example.notes', 'See you Friday');
    // Past the moment a paste that worked would have put their clipboard back.
    t.mock.timers.runAll();
    t.mock.timers.reset();

    assert.deepEqual(said(r), { ok: false, note: message });
    assert.deepEqual(
      started.map((s) => [s.file, s.input]),
      [
        ['/usr/bin/pbpaste', undefined],
        ['/usr/bin/pbcopy', 'See you Friday'],
        ['/usr/bin/osascript', undefined]
      ]
    );
  }
});

test('Put it in never launches a closed app: the draft stays on the clipboard and says so', async (t) => {
  const started = standIn({ pasted: { ok: true, out: 'closed\n', err: '' } });
  await overlayAsk('draft', { app: 'Notes', bundle: 'com.example.notes' });
  t.mock.timers.enable({ apis: ['setTimeout'] });

  const r = await insertInto('com.example.notes', 'See you Friday');

  assert.equal(r, 'closed');
  assert.deepEqual(said(r), {
    ok: false,
    note: 'That app is closed. The draft is on your clipboard.'
  });
  // No clipboard put back over the draft.
  t.mock.timers.runAll();
  assert.deepEqual(
    started.map((s) => s.file),
    ['/usr/bin/pbpaste', '/usr/bin/pbcopy', '/usr/bin/osascript']
  );
});

test('a draft put in never ends in a line break, and keeps its inner ones', () => {
  assert.equal(pasteText('Thanks, see you Friday\n\n'), 'Thanks, see you Friday');
  assert.equal(pasteText('ok\r\n'), 'ok');
  assert.equal(pasteText('line one\nline two'), 'line one\nline two');
});

// What the panel sends its AI. Each case picks an AI and a fake app that records the prompt, on a
// memory emptied of what the case before it added.
after(() => useCliRunner(null));

async function panelAi() {
  const mem = await memory();
  await mem.db.exec('delete from keepers; delete from moments; delete from guardrails');
  await mem.setSetting('access', {
    aiReadsText: true,
    sources: {},
    folders: [],
    agent: { cli: 'claude' }
  });
  const fake = fakeCli(() => ({ value: { text: 'ok' } }));
  useCliRunner(fake.runner);
  return { mem, fake, prompt: (i = 0) => fake.runs[i].input };
}

test('a panel question asks recall with what the user typed, not what they selected', async () => {
  const { prompt } = await panelAi();
  await overlayAsk('ask', { app: 'Notes', selection: 'Pears: 12 crates' }, 'What is on tomorrow?');
  // Only the typed question names a time ahead, so the selection was not what recall heard.
  assert.match(prompt(), /The time asked about: tomorrow/);
});

test("a choice about a day ahead weighed in the panel carries that day's coming events", async () => {
  const { mem } = await panelAi();
  await mem.upsertNodes([
    {
      id: 'u:mira-party',
      type: 'item',
      source: 'calendar',
      kind: 'upcoming',
      label: "Mira's party",
      text: `Coming up on 2026-11-28: "Mira's party" (celebration).`,
      at: new Date(2026, 10, 28, 13).toISOString(),
      weight: 1,
      facts: { kind: 'celebration', allDay: false, invited: false }
    }
  ]);
  // The calendar ahead holds the same occurrence, as the calendar's processor writes it.
  await calendarFromNodes(new Date(2026, 10, 26, 10));
  // Thursday 26 November: Saturday is the 28th, two days ahead.
  const { request } = await panelPrompt(
    'ask',
    { app: 'Notes' },
    'Should I take the Saturday shift, 9 till 2?',
    new Date(2026, 10, 26, 10)
  );
  await mem.db.query(`delete from nodes where id = 'u:mira-party'`);
  await mem.db.query(`delete from calendar_ahead`);
  assert.match(request.prompt.text, /^Calendar, Sat 28 Nov, 1 PM: Mira's party$/m);
});

test('the panel prompt opens with the date it is asked on', async () => {
  await panelAi();
  const now = new Date(2026, 10, 26, 10);
  const { request } = await panelPrompt(
    'explain',
    { app: 'Notes', selection: 'The pears are ripe' },
    undefined,
    now
  );
  const { todayLine } = await import('../src/lib/server/today.ts');
  assert.equal(request.prompt.text.split('\n')[0], todayLine(now));
});

test("the panel goes by the user's latest word and adds no line after a draft it pastes", async () => {
  await panelAi();
  const { LATEST_WORD_RULE, WRITE_LIMITS_RULE } = await import('../src/lib/server/answer-rules.ts');
  const now = new Date(2026, 10, 26, 10);
  for (const mode of ['draft', 'ask'] as const) {
    const { request } = await panelPrompt(mode, { app: 'Notes' }, 'Lunch on Sunday?', now);
    assert.ok(request.system.text.includes(LATEST_WORD_RULE), mode);
    assert.ok(!request.system.text.includes(WRITE_LIMITS_RULE), mode);
  }
});

// A draft signed with the AI login's name, not the user's.
test("a panel draft says the user's name is unknown, so the AI never signs with its own", async () => {
  await panelAi();
  const now = new Date(2026, 10, 26, 10);
  const draft = await panelPrompt(
    'draft',
    { app: 'Notes', selection: 'Can you pay me back?' },
    undefined,
    now
  );
  assert.match(draft.request.prompt.text, /write no name for them/);
  const explain = await panelPrompt('explain', { app: 'Notes', selection: 'Hi' }, undefined, now);
  assert.ok(!explain.request.prompt.text.includes('write no name'), 'only a draft carries it');
});
