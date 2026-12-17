import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { afterEach, describe, mock, test } from 'node:test';
import { insertFiles, attachmentReasons } from '../src/lib/chats/attachments.ts';
import { api, CORRECTION_NOT_SAVED, KeychainRefused, Refused } from '../src/lib/api.ts';
import {
  createChat,
  doneButton,
  hasChatActivity,
  heldLine,
  heldLink,
  joinNow,
  type Line,
  bubbleText,
  lineActions,
  repeatPrompt,
  putBack,
  refresh,
  sendLine,
  sendWaitingNow,
  takeBack,
  type Thread,
  undoTakeBack
} from '../src/lib/chats/thread.ts';
import { heldReady } from '../src/lib/held.ts';
import {
  DONE_LINE,
  type ItemSave,
  itemSaves,
  NUDGE,
  ON_IT_LINE,
  SAVED_LINE,
  saveItem
} from '../src/lib/keepers/nudge.ts';
import {
  act,
  addToCalendar,
  answerAiChange,
  dueInLine,
  tellChange
} from '../src/lib/keepers/types.ts';
import { HELD_LINE } from '../src/lib/keepers/remember.ts';
import { answerQuestion, forgetAnswers } from '../src/lib/knowyou/questions.ts';
import { loadLessons } from '../src/lib/lessons/requests.ts';
// Aliased: `undo` names a toast's Undo throughout this file.
import {
  approve,
  copied,
  dismiss,
  noteCopied,
  undo as undoSend
} from '../src/lib/ready/requests.ts';
import { NOT_SENT, runSave, runUndo, SEND_NOW_WAITS, UNDO_FAILED } from '../src/lib/ui/undo.ts';
import { transcribe } from '../src/lib/voice/listen.ts';
import { wordsFor } from '../src/lib/platform.ts';

// Organize's client reads the computer's words from the page's store, which only Svelte's
// compiler can load; here it is a stand-in with the Mac's words, set before the client loads.
mock.module('#lib/platform.svelte.ts', { namedExports: { platform: { words: wordsFor('Mac') } } });
const { organize } = await import('../src/lib/organize/client.ts');

// What matters and the lessons say things through the toast store, which only Svelte's compiler
// can load; here it is a stand-in that keeps each line and its Undo.
const toasted: { text: string; undo?: () => unknown }[] = [];
mock.module('#lib/ui/toast.svelte.ts', {
  namedExports: { toast: (text: string, undo?: () => unknown) => void toasted.push({ text, undo }) }
});
const { addCare, removeCare, rewordCare } = await import('../src/lib/cares/cares.ts');
const { sayLearned } = await import('../src/lib/lessons/learned.ts');

// Your day's Discard, Your list's Clear, deleting a chat, the voice, the AI's tools switch and
// Add to Calendar each run their request through `runSave` with the toast as `fail`, and show
// their own line ("Forgotten.", "Cleared n") or keep their change only when it answers. So each
// request must throw on a refused answer: `fetch` resolves on a 409 too, which let a refused
// Discard say "Forgotten.". A breather, a chat's line, a new chat, Organize's Undo, Change... and
// hold to talk go the same way.

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

type Sent = { path: string; method: string | undefined; body: unknown };

const answering = (status: number, answer: object = { ok: status === 200 }) => {
  const sent: Sent[] = [];
  globalThis.fetch = (async (path: string, init?: RequestInit) => {
    sent.push({
      path,
      method: init?.method,
      body: init?.body ? JSON.parse(String(init.body)) : undefined
    });
    return new Response(JSON.stringify(answer), { status });
  }) as typeof fetch;
  return sent;
};

/** What the window shows when `run` is pressed: `null` and the lines, or the answer. */
async function pressed<T>(run: () => Promise<T>) {
  const shown: string[] = [];
  const saved = await runSave(run, (line) => shown.push(line));
  return { saved, shown };
}

/** As `pressed`, for an Undo: what it showed and what came back, through `runUndo`. */
async function undone<T>(run: () => Promise<T>) {
  const shown: string[] = [];
  const saved = await runUndo(run, (line) => shown.push(line));
  return { saved, shown };
}

test('forgetting a moment the core refuses says it did not save, not that it is forgotten', async () => {
  answering(409);
  const { saved, shown } = await pressed(() => api.discardMoments({ ids: ['m1'] }));
  assert.equal(saved, null);
  assert.deepEqual(shown, [CORRECTION_NOT_SAVED]);
});

test('forgetting an hour the core refuses says it did not save, not that it is forgotten', async () => {
  answering(500);
  const { saved, shown } = await pressed(() =>
    api.discardMoments({ from: '2026-11-24T09:00:00.000Z', to: '2026-11-24T10:00:00.000Z' })
  );
  assert.equal(saved, null);
  assert.deepEqual(shown, [CORRECTION_NOT_SAVED]);
});

test('forgetting goes through when the core takes it, and says which moments', async () => {
  const sent = answering(200, { ok: true, removed: 1 });
  const { saved, shown } = await pressed(() => api.discardMoments({ ids: ['m1'] }));
  assert.ok(saved);
  assert.deepEqual(shown, []);
  assert.deepEqual(sent, [{ path: '/api/moments', method: 'POST', body: { ids: ['m1'] } }]);
});

test('clearing a section of the list the core refuses says it did not save, not how many went', async () => {
  answering(409);
  const { saved, shown } = await pressed(() => act('all', 'clear-catchup'));
  assert.equal(saved, null);
  assert.deepEqual(shown, [CORRECTION_NOT_SAVED]);
});

test('clearing a section sends the whole section', async () => {
  const sent = answering(200);
  await act('all', 'clear-older');
  assert.deepEqual(sent, [
    { path: '/api/keepers', method: 'POST', body: { id: 'all', action: 'clear-older' } }
  ]);
});

test('deleting a chat the core refuses throws, so the chat stays in the list', async () => {
  answering(500);
  await assert.rejects(api.deleteChat('c1'));
});

test('deleting a chat the core takes asks it to delete that chat', async () => {
  const sent = answering(200);
  await api.deleteChat('c1');
  assert.deepEqual(sent, [{ path: '/api/chats/c1', method: 'DELETE', body: undefined }]);
});

test('a voice the core refuses throws, so the old voice comes back', async () => {
  answering(500);
  await assert.rejects(api.setVoice({ choice: { provider: 'uuli' } }));
});

test('removing the key when the Keychain keeps it throws, though the core answered', async () => {
  answering(200, { ok: false });
  await assert.rejects(api.setVoice({ key: '', choice: { provider: 'uuli' } }));
});

test('a key the Keychain refuses throws its own error, so Settings names the Keychain', async () => {
  answering(200, { ok: false });
  await assert.rejects(api.setVoice({ key: 'a-fictional-key' }), KeychainRefused);
});

test('a key the core refuses throws, but not as the Keychain, so Settings does not blame it', async () => {
  answering(500);
  await assert.rejects(
    api.setVoice({ key: 'a-fictional-key' }),
    (e) => e instanceof Error && !(e instanceof KeychainRefused)
  );
});

test('a voice the core takes is sent as picked', async () => {
  const sent = answering(200);
  await api.setVoice({ choice: { provider: 'elevenlabs' } });
  assert.deepEqual(sent, [
    { path: '/api/voice', method: 'POST', body: { choice: { provider: 'elevenlabs' } } }
  ]);
});

test("the AI's tools switch the core refuses throws, so the switch goes back", async () => {
  answering(500);
  await assert.rejects(api.setAgentTools(true));
});

test("the AI's tools switch the core takes is sent as set", async () => {
  const sent = answering(200);
  await api.setAgentTools(false);
  assert.deepEqual(sent, [{ path: '/api/agent-tools', method: 'POST', body: { on: false } }]);
});

test('the writing study switch the core refuses throws, so the switch goes back', async () => {
  answering(409);
  await assert.rejects(api.setWritingStudy(true), Refused);
});

test('the writing study switch the core takes is sent as set, says nothing, and answers what was saved', async () => {
  let sent = answering(200, { ok: true, status: { study: true } });
  assert.equal(await api.setWritingStudy(true), true);
  assert.deepEqual(sent, [
    { path: '/api/writing', method: 'POST', body: { action: 'study', on: true } }
  ]);

  answering(200, { ok: true, status: { study: true } });
  const failed: string[] = [];
  const saved = await runSave(
    () => api.setWritingStudy(true),
    (line) => failed.push(line)
  );
  assert.deepEqual(saved, { value: true });
  assert.deepEqual(failed, [], 'no toast');

  // The switch shows what the core saved, not what was pressed.
  sent = answering(200, { ok: true, status: { study: false } });
  assert.equal(await api.setWritingStudy(true), false);
  assert.deepEqual(sent, [
    { path: '/api/writing', method: 'POST', body: { action: 'study', on: true } }
  ]);
});

test('a refused writing study save whose answer still names a state says it did not save', async () => {
  answering(500, { ok: false, status: { study: true } });
  const failed: string[] = [];
  const saved = await runSave(
    () => api.setWritingStudy(true),
    (line) => failed.push(line)
  );
  assert.equal(saved, null);
  assert.deepEqual(failed, [CORRECTION_NOT_SAVED]);
});

test('a writing study save that cannot reach the core says it did not save', async () => {
  globalThis.fetch = (() => Promise.reject(new TypeError('offline'))) as typeof fetch;
  const failed: string[] = [];
  const saved = await runSave(
    () => api.setWritingStudy(true),
    (line) => failed.push(line)
  );
  assert.equal(saved, null);
  assert.deepEqual(failed, [CORRECTION_NOT_SAVED]);
});

test('Add to Calendar the core refuses says it did not save', async () => {
  answering(404);
  const { saved, shown } = await pressed(() => addToCalendar('k1'));
  assert.equal(saved, null);
  assert.deepEqual(shown, [CORRECTION_NOT_SAVED]);
});

test('Add to Calendar the core takes sends the plan and says where it went, with its Undo', async () => {
  const sent = answering(200, {
    ok: true,
    said: 'On your calendar, Fri 11 Dec, 3:00 PM.',
    change: 'c1'
  });
  assert.deepEqual(await addToCalendar('k1'), {
    said: 'On your calendar, Fri 11 Dec, 3:00 PM.',
    change: 'c1'
  });
  assert.deepEqual(sent, [{ path: '/api/keepers/calendar', method: 'POST', body: { id: 'k1' } }]);
});

test('Add to Calendar that could not add it says why, never nothing', async () => {
  answering(200, { ok: false, why: 'This is a test copy of Uuli, so it never changes this Mac.' });
  assert.deepEqual(await addToCalendar('k1'), {
    said: 'This is a test copy of Uuli, so it never changes this Mac.'
  });
  answering(200, { ok: false });
  assert.match((await addToCalendar('k1')).said, /did not go on your calendar/);
});

test('a breather the core refuses says it did not save, not that nothing is being read', async () => {
  answering(500);
  const { saved, shown } = await pressed(() => api.setWatch({ action: 'pause', minutes: 30 }));
  assert.equal(saved, null);
  assert.deepEqual(shown, [CORRECTION_NOT_SAVED]);
});

test('a breather the core takes is sent as asked', async () => {
  const sent = answering(200);
  const { saved, shown } = await pressed(() => api.setWatch({ action: 'pause', minutes: 30 }));
  assert.ok(saved);
  assert.deepEqual(shown, []);
  assert.deepEqual(sent, [
    { path: '/api/watch', method: 'POST', body: { action: 'pause', minutes: 30 } }
  ]);
});

const thread = (open: string): Thread => ({
  thinking: {},
  unread: {},
  lines: {},
  open
});

const shownLines = (t: Thread, id: string) =>
  (t.lines[id] ?? []).map((l) => ({ role: l.role, text: l.text, failed: l.failed }));

/**
 * A core that answers a chat's POST with `status` and `answer`, after `meanwhile` (a look the page
 * takes while the line is on its way), and a GET with the lines it keeps.
 */
const chatCore = (
  status: number,
  answer: object = {},
  kept: Line[] = [],
  meanwhile?: () => Promise<unknown>
) => {
  const sent: Sent[] = [];
  globalThis.fetch = (async (path: string, init?: RequestInit) => {
    if (!init?.method)
      return new Response(JSON.stringify({ messages: kept, thinking: false, queued: [] }));
    sent.push({ path, method: init.method, body: JSON.parse(String(init.body)) });
    await meanwhile?.();
    return new Response(JSON.stringify(answer), { status });
  }) as typeof fetch;
  return sent;
};

test('a new chat stays reachable on Home through a pending answer and a queued second message', async () => {
  const t = thread('c1');
  const row = { id: 'c1', count: 0 };
  assert.equal(hasChatActivity(t, row), false);
  assert.equal(hasChatActivity(t, { ...row, title_renamed: true }), true);
  const release = Promise.withResolvers<void>();
  const kept: Line[] = [
    { id: 'q', role: 'you', text: 'First' },
    { id: 'q2', role: 'you', text: 'Second' }
  ];
  const sent = chatCore(200, {}, kept, () => release.promise);
  const first = sendLine(t, row.id, 'First');
  const second = sendLine(t, row.id, 'Second');
  t.open = null;
  assert.equal(t.lines.c1[1].queued, true);
  assert.equal(hasChatActivity(t, row), true);
  assert.equal(hasChatActivity(t, { id: 'c2', count: 0 }), false);
  release.resolve();
  await Promise.all([first, second]);
  assert.equal(sent.length, 2);
  assert.equal(t.thinking.c1, undefined);
  assert.equal(hasChatActivity(t, row), true);
  t.lines.c1 = [{ id: 'local-blocked', role: 'you', text: '', blocked: true }];
  assert.equal(hasChatActivity(t, row), false);
});

test('a saved send keeps running off screen and a failed attachment answer restores its draft', async () => {
  const t = thread('c1');
  t.open = null;
  const { files, text } = insertFiles('', [], [new File(['notes'], 'brief.txt')], 0, 0);
  const messages: Line[] = [{ id: 'first', role: 'you', text: 'Review this' }];
  let thinking = true;
  globalThis.fetch = async (_, init) => {
    if (!init?.method) return Response.json({ messages, thinking });
    assert.equal(new Headers(init.headers).get('Prefer'), 'respond-async');
    return Response.json({ accepted: messages.at(-1)!.id }, { status: 202 });
  };
  assert.equal(await sendLine(t, 'c1', 'Review this'), true);
  assert.equal(t.thinking.c1, true);
  assert.equal(t.unread.c1, undefined);
  messages.push({ id: 'more', role: 'you', text });
  const sent = sendLine(t, 'c1', text, true, files);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(t.lines.c1.at(-1)?.id, 'more');
  thinking = false;
  messages.push({ id: 'response', role: 'uuli', text: 'Try again', failed: true });
  await refresh(t, 'c1');
  assert.equal(await sent, false);
  assert.equal(t.thinking.c1, undefined);
  assert.equal(t.unread.c1, true);
});

test('a delayed history read cannot replace a completed reply with a running chat', async () => {
  const t = thread('c1');
  const old = Promise.withResolvers<Response>();
  globalThis.fetch = () => old.promise;
  const opening = refresh(t, 'c1');
  const messages: Line[] = [{ id: 'a', role: 'uuli', text: 'Finished' }];
  globalThis.fetch = async () => Response.json({ messages, thinking: false });
  await refresh(t, 'c1');
  old.resolve(Response.json({ messages: [], thinking: true }));
  await opening;
  assert.equal(t.lines.c1.at(-1)?.text, 'Finished');
  assert.equal(t.thinking.c1, undefined);
});

test('only the refused attachment gets a frame, and retry clears it even when names match', async () => {
  const t = thread('c1');
  const { files, text } = insertFiles(
    '',
    [],
    [new File(['a'], 'same.pdf'), new File(['b'], 'same.pdf')],
    0,
    0
  );
  let refused = true;
  globalThis.fetch = async (_, init) => {
    if (!init?.method) return Response.json({ messages: [], thinking: false, queued: [] });
    if (!refused) return Response.json({ reply: { id: 'r', role: 'uuli', text: 'Done' } });
    return Response.json(
      {
        issues: [
          { marker: '[#File 1]', reason: 'arbitrary response text' },
          { marker: '[#File 2]', reason: 'pdf', detail: 'private document text' },
          { marker: '[#File 3]', reason: 'document' },
          null
        ]
      },
      { status: 415 }
    );
  };
  assert.equal(await sendLine(t, 'c1', text, false, files), false);
  assert.equal(files[0].problem, undefined);
  assert.equal(files[1].problem, attachmentReasons.pdf);
  assert.equal(t.lines.c1[0].failed, 'Check [#File 2]. ' + attachmentReasons.pdf);
  assert.equal(t.lines.c1[0].text, '');
  refused = false;
  assert.equal(await sendLine(t, 'c1', text, false, files), true);
  assert.equal(files[1].problem, undefined);
});

test('a chat line the core refuses stays with the failure under it, and the next one is answered', async () => {
  const t = thread('c1');
  chatCore(500);
  await sendLine(t, 'c1', 'What do I owe Sam?');
  assert.deepEqual(shownLines(t, 'c1'), [
    { role: 'you', text: 'What do I owe Sam?', failed: NOT_SENT }
  ]);
  assert.deepEqual(t.thinking, {});

  const reply = { id: 'r1', role: 'uuli' as const, text: 'Sam is waiting on the photos.' };
  const sent = chatCore(200, { reply, learned: [] }, [
    { id: 'm1', role: 'you', text: 'What do I owe Sam?' },
    reply
  ]);
  await sendLine(t, 'c1', 'What do I owe Sam?');
  assert.deepEqual(sent, [
    { path: '/api/chats/c1', method: 'POST', body: { text: 'What do I owe Sam?', now: false } }
  ]);
  assert.deepEqual(shownLines(t, 'c1'), [
    { role: 'you', text: 'What do I owe Sam?', failed: NOT_SENT },
    { role: 'you', text: 'What do I owe Sam?', failed: undefined },
    { role: 'uuli', text: 'Sam is waiting on the photos.', failed: undefined }
  ]);
  assert.deepEqual(t.thinking, {});
  assert.equal(
    t.lines.c1.some((line) => line.noted?.length),
    false
  );
});

test('a refused line sent to a chat not on screen shows its failure in that chat only', async () => {
  const t = thread('c2');
  t.lines.c2 = [{ id: 'l1', role: 'you', text: 'Plan the weekend' }];
  chatCore(500);
  await sendLine(t, 'c1', 'What do I owe Sam?');
  assert.deepEqual(shownLines(t, 'c1'), [
    { role: 'you', text: 'What do I owe Sam?', failed: NOT_SENT }
  ]);
  assert.deepEqual(shownLines(t, 'c2'), [
    { role: 'you', text: 'Plan the weekend', failed: undefined }
  ]);
  assert.deepEqual(t.unread, { c1: true });
});

test('a chat line the core refuses says it did not send', async () => {
  const t = thread('c1');
  chatCore(500);
  await sendLine(t, 'c1', 'What do I owe Sam?');
  assert.equal(t.lines.c1[0].failed, 'That did not send. Try again.');
});

test('a line the server kept before refusing shows once, with its failure, after every look', async () => {
  const t = thread('c1');
  const kept: Line[] = [{ id: 'm1', role: 'you', text: 'What do I owe Sam?' }];
  chatCore(404, {}, kept, () => refresh(t, 'c1'));
  await sendLine(t, 'c1', 'What do I owe Sam?');
  assert.deepEqual(shownLines(t, 'c1'), [
    { role: 'you', text: 'What do I owe Sam?', failed: NOT_SENT }
  ]);
  await refresh(t, 'c1');
  assert.deepEqual(shownLines(t, 'c1'), [
    { role: 'you', text: 'What do I owe Sam?', failed: NOT_SENT }
  ]);
});

test('what a turn kept about the user reaches the page from the line that carries it', async () => {
  const t = thread('c1');
  const text = 'I keep bees on the roof';
  const noted = [{ id: 'b1', text, because: text }];
  const reply: Line = { id: 'r1', role: 'uuli', text: 'Noted.' };
  chatCore(200, { reply }, [{ id: 'm1', role: 'you', text, noted }, reply]);
  await sendLine(t, 'c1', text);
  assert.deepEqual(t.lines.c1.find((line) => line.id === 'm1')?.noted, noted);
  assert.equal(t.lines.c1.find((line) => line.id === 'r1')?.noted, undefined);
});

test('a line sent when the core cannot be reached at all stops the thinking line', async () => {
  const t = thread('c1');
  globalThis.fetch = (async () => {
    throw new TypeError('fetch failed');
  }) as typeof fetch;
  await sendLine(t, 'c1', 'What do I owe Sam?');
  assert.deepEqual(t.thinking, {});
  assert.equal(t.lines.c1[0].failed, NOT_SENT);
});

test('a line the core refuses while Uuli answers is shown refused, not as waiting its turn', async () => {
  const t = thread('c1');
  t.thinking.c1 = true;
  chatCore(500);
  await sendLine(t, 'c1', 'And tomorrow?');
  assert.deepEqual(
    t.lines.c1.map((l) => ({ text: l.text, queued: l.queued, failed: l.failed })),
    [{ text: 'And tomorrow?', queued: false, failed: NOT_SENT }]
  );
});

test('Send now asks the core to join the answer being written', async () => {
  const t = thread('c1');
  t.thinking.c1 = true;
  const sent = chatCore(200, { learned: [] });
  await sendLine(t, 'c1', 'Keep the morning free', true);
  assert.deepEqual(
    sent.map((s) => s.body),
    [{ text: 'Keep the morning free', now: true }]
  );
});

/**
 * A core mid-answer whose Send now answers `status` with `answer`, and whose look gives `kept` with
 * the lines in `waiting` still waiting their turn.
 */
const sendNowCore = (status: number, answer: object, kept: Line[] = [], waiting: string[] = []) => {
  globalThis.fetch = (async (_path: string, init?: RequestInit) => {
    if (init?.method) return new Response(JSON.stringify(answer), { status });
    return new Response(JSON.stringify({ messages: kept, thinking: true, queued: waiting }));
  }) as typeof fetch;
};

/** Send now on chat c1 of `t`: the lines its toast showed. */
async function sentNow(t: Thread) {
  const shown: string[] = [];
  await sendWaitingNow(t, 'c1', (line) => shown.push(line));
  return shown;
}

const waitingLines = (t: Thread) =>
  t.lines.c1.map((l) => ({ text: l.text, queued: l.queued, failed: l.failed }));

test('a refused Send now whose lines still wait says they will send after this answer, and shows them waiting', async () => {
  const t = thread('c1');
  t.thinking.c1 = true;
  const kept: Line[] = [
    { id: 'm1', role: 'you', text: 'Plan my Saturday' },
    { id: 'm2', role: 'you', text: 'Keep the morning free' }
  ];
  t.lines.c1 = [kept[0], { ...kept[1], queued: true }];
  sendNowCore(500, {}, kept, ['m2']);
  assert.deepEqual(await sentNow(t), [SEND_NOW_WAITS]);
  assert.equal(SEND_NOW_WAITS, "Couldn't send now. It will send after this answer.");
  assert.deepEqual(waitingLines(t), [
    { text: 'Plan my Saturday', queued: false, failed: undefined },
    { text: 'Keep the morning free', queued: true, failed: undefined }
  ]);
});

test('a refused Send now whose look shows nothing waiting says it did not send', async () => {
  const t = thread('c1');
  t.thinking.c1 = true;
  const kept: Line[] = [{ id: 'm2', role: 'you', text: 'Keep the morning free' }];
  t.lines.c1 = [{ ...kept[0], queued: true }];
  sendNowCore(500, {}, kept, []);
  assert.deepEqual(await sentNow(t), [NOT_SENT]);
});

test('Send now when the core cannot be reached says it did not send, and each line shows its own failure', async () => {
  const t = thread('c1');
  t.thinking.c1 = true;
  t.lines.c1 = [{ id: 'm2', role: 'you', text: 'Keep the morning free', queued: true }];
  // A line typed while Send now is on its way waits its turn on the page; its own send fails once
  // Send now has said what it says.
  let release = () => {};
  const held = new Promise<void>((r) => (release = r));
  globalThis.fetch = (async (_path: string, init?: RequestInit) => {
    if (init?.body && 'text' in JSON.parse(String(init.body))) await held;
    throw new TypeError('fetch failed');
  }) as typeof fetch;
  const now = sentNow(t);
  const typed = sendLine(t, 'c1', 'And Sunday?');
  const shown = await now;
  release();
  await typed;
  assert.deepEqual(shown, [NOT_SENT]);
  assert.deepEqual(waitingLines(t), [
    { text: 'Keep the morning free', queued: false, failed: undefined },
    { text: 'And Sunday?', queued: false, failed: NOT_SENT }
  ]);
});

test('Send now the core takes, or finds nothing waiting for, says nothing', async () => {
  for (const ok of [true, false]) {
    const t = thread('c1');
    t.thinking.c1 = true;
    const kept: Line[] = [{ id: 'm2', role: 'you', text: 'Keep the morning free' }];
    t.lines.c1 = [{ ...kept[0], queued: true }];
    sendNowCore(200, { ok }, kept, []);
    assert.deepEqual(await sentNow(t), []);
    assert.deepEqual(waitingLines(t), [
      { text: 'Keep the morning free', queued: false, failed: undefined }
    ]);
  }
});

/**
 * A core that answers every chat POST with `reply` and cannot be read back (a GET rejects) until
 * `core.reachable` is set, then gives `core.kept`.
 */
const answersButCannotBeRead = (reply: Line) => {
  const core = { reachable: false, kept: [] as Line[] };
  globalThis.fetch = (async (_path: string, init?: RequestInit) => {
    if (init?.method) return new Response(JSON.stringify({ reply, learned: [] }));
    if (!core.reachable) throw new TypeError('fetch failed');
    return new Response(JSON.stringify({ messages: core.kept, thinking: false, queued: [] }));
  }) as typeof fetch;
  return core;
};

test('an answer the core sent shows when the look after it fails, and a later look shows it once', async () => {
  const t = thread('c1');
  const reply: Line = { id: 'r1', role: 'uuli', text: 'Sam is waiting on the photos.' };
  const core = answersButCannotBeRead(reply);
  await sendLine(t, 'c1', 'What do I owe Sam?');
  assert.deepEqual(shownLines(t, 'c1'), [
    { role: 'you', text: 'What do I owe Sam?', failed: undefined },
    { role: 'uuli', text: 'Sam is waiting on the photos.', failed: undefined }
  ]);
  assert.deepEqual(t.thinking, {});

  core.reachable = true;
  core.kept = [{ id: 'm1', role: 'you', text: 'What do I owe Sam?' }, reply];
  assert.equal(await refresh(t, 'c1'), true);
  assert.deepEqual(shownLines(t, 'c1'), [
    { role: 'you', text: 'What do I owe Sam?', failed: undefined },
    { role: 'uuli', text: 'Sam is waiting on the photos.', failed: undefined }
  ]);
});

test('a turn of two lines whose look fails shows its one answer once', async () => {
  const t = thread('c1');
  answersButCannotBeRead({ id: 'r1', role: 'uuli', text: 'Saturday is free until noon.' });
  await Promise.all([
    sendLine(t, 'c1', 'Plan my Saturday'),
    sendLine(t, 'c1', 'Keep the morning free', true)
  ]);
  assert.deepEqual(shownLines(t, 'c1'), [
    { role: 'you', text: 'Plan my Saturday', failed: undefined },
    { role: 'you', text: 'Keep the morning free', failed: undefined },
    { role: 'uuli', text: 'Saturday is free until noon.', failed: undefined }
  ]);
  assert.deepEqual(t.thinking, {});
});

test('Send now, a reaction taken back and its Undo each throw when the core refuses', async () => {
  for (const [status, answer] of [
    [500, {}],
    [200, { ok: false }]
  ] as const) {
    chatCore(status, answer);
    await assert.rejects(takeBack('c1', 'm1'), Refused);
    await assert.rejects(putBack('c1', 'm1', '🎉'), Refused);
  }
  chatCore(500);
  await assert.rejects(joinNow('c1'), Refused);
  // Nothing waited, or the answer was already in: not a refusal, what waited is the next turn.
  chatCore(200, { ok: false });
  assert.equal(await joinNow('c1'), false);
  const sent = chatCore(200, { ok: true, learned: { id: 'l1', text: 'No reaction' } });
  assert.deepEqual(await takeBack('c1', 'm1'), { learned: { id: 'l1', text: 'No reaction' } });
  await putBack('c1', 'm1', '🎉');
  assert.deepEqual(
    sent.map((s) => s.body),
    [{ takeBack: 'm1' }, { restore: { line: 'm1', emoji: '🎉' } }]
  );
});

/**
 * A core holding one line's reaction and the lesson its take-back taught, which takes or refuses
 * each step of the Undo as `takes` says, and the page with that reaction already taken off.
 */
const reactionCore = (takes: { putBack: boolean; unlearn: boolean; takeOff?: boolean }) => {
  const core = { reaction: null as string | null, lesson: true, asked: [] as string[] };
  globalThis.fetch = (async (path: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    const step = body.restore ? 'putBack' : body.takeBack ? 'takeOff' : 'unlearn';
    core.asked.push(step);
    if (!(takes[step as keyof typeof takes] ?? true)) return new Response('{}', { status: 500 });
    if (step === 'putBack') core.reaction = body.restore.emoji;
    if (step === 'takeOff') core.reaction = null;
    if (step === 'unlearn') core.lesson = false;
    const learned = step === 'takeOff' ? { id: 'l1', text: 'No reaction' } : undefined;
    return new Response(JSON.stringify({ ok: true, learned }));
  }) as typeof fetch;
  const t = thread('c1');
  t.lines.c1 = [{ id: 'm1', role: 'you', text: 'Got the job!', reaction: null }];
  return { core, t };
};

test("a reaction's Undo the core refuses to put back keeps the lesson and says it did not undo", async () => {
  const { core, t } = reactionCore({ putBack: false, unlearn: true });
  const { saved, shown } = await undone(() => undoTakeBack(t, 'c1', 'm1', '🎉', 'l1'));
  assert.equal(saved, null);
  assert.deepEqual(shown, [UNDO_FAILED]);
  assert.deepEqual(core.asked, ['putBack'], 'the lesson is not asked to go');
  assert.equal(core.lesson, true);
  assert.equal(core.reaction, null);
  assert.equal(t.lines.c1[0].reaction, null);
});

test("a reaction's Undo whose lesson the core keeps takes the reaction off again and says it did not undo", async () => {
  const { core, t } = reactionCore({ putBack: true, unlearn: false });
  const { saved, shown } = await undone(() => undoTakeBack(t, 'c1', 'm1', '🎉', 'l1'));
  assert.equal(saved, null);
  assert.deepEqual(shown, [UNDO_FAILED]);
  assert.deepEqual(core.asked, ['putBack', 'unlearn', 'takeOff']);
  assert.equal(core.lesson, true);
  assert.equal(core.reaction, null, 'the reaction is off again');
  assert.equal(t.lines.c1[0].reaction, null);
});

test("a reaction's Undo that cannot take the reaction off again shows it back on its line", async () => {
  const { core, t } = reactionCore({ putBack: true, unlearn: false, takeOff: false });
  const { saved, shown } = await undone(() => undoTakeBack(t, 'c1', 'm1', '🎉', 'l1'));
  assert.equal(saved, null);
  assert.deepEqual(shown, [UNDO_FAILED]);
  assert.equal(core.reaction, '🎉');
  assert.equal(t.lines.c1[0].reaction, '🎉', 'the page shows what the core holds');
});

test("a reaction's Undo the core takes puts the reaction back, then takes the lesson back", async () => {
  const { core, t } = reactionCore({ putBack: true, unlearn: true });
  const { saved, shown } = await undone(() => undoTakeBack(t, 'c1', 'm1', '🎉', 'l1'));
  assert.ok(saved);
  assert.deepEqual(shown, []);
  assert.deepEqual(core.asked, ['putBack', 'unlearn']);
  assert.equal(core.lesson, false);
  assert.equal(core.reaction, '🎉');
  assert.equal(t.lines.c1[0].reaction, '🎉');
});

test("a reaction's Undo with no lesson only puts the reaction back", async () => {
  const { core, t } = reactionCore({ putBack: true, unlearn: true });
  const { shown } = await undone(() => undoTakeBack(t, 'c1', 'm1', '🎉'));
  assert.deepEqual(shown, []);
  assert.deepEqual(core.asked, ['putBack']);
  assert.equal(t.lines.c1[0].reaction, '🎉');
});

test('a new chat the core refuses says it did not save, so nothing opens', async () => {
  answering(500);
  const { saved, shown } = await pressed(() =>
    createChat('Tell me about my day', 'day:2026-11-24')
  );
  assert.equal(saved, null);
  assert.deepEqual(shown, [CORRECTION_NOT_SAVED]);
});

test('a new chat the core makes is sent with its first line and its day', async () => {
  const chat = { id: 'c9', title: 'Tell me about my day', context: 'day:2026-11-24' };
  const sent = answering(200, { chat });
  const { saved } = await pressed(() => createChat('Tell me about my day', 'day:2026-11-24'));
  assert.deepEqual(saved, { value: chat });
  assert.deepEqual(sent, [
    {
      path: '/api/chats',
      method: 'POST',
      body: { title: 'Tell me about my day', context: 'day:2026-11-24' }
    }
  ]);
});

// "That's wrong" on an answer, and the line under it for what the rules held back.

test('chat lines offer separate note and task toggles and only prompts run again', () => {
  const cases: [Pick<Line, 'role' | 'cites' | 'failed'>, string[]][] = [
    [{ role: 'uuli', cites: [] }, ['copy', 'savedNote', 'savedTask', 'wrong']],
    [{ role: 'uuli', cites: ['b1'], failed: false }, ['copy', 'savedNote', 'savedTask', 'wrong']],
    // An answer saved before cites were kept has no belief to correct.
    [{ role: 'uuli', cites: null }, ['copy', 'savedNote', 'savedTask']],
    // The no-AI line and "I couldn't answer that just now." are not answers.
    [{ role: 'uuli', cites: null, failed: true }, []],
    [{ role: 'uuli', cites: [], failed: true }, []],
    [{ role: 'you', cites: null }, ['copy', 'run', 'savedNote', 'savedTask']]
  ];
  for (const [line, want] of cases)
    assert.deepEqual(lineActions({ ...line, text: 'The answer.' }), want, JSON.stringify(line));
  // An answer with just a draft has no separate text to copy or remember.
  assert.deepEqual(lineActions({ role: 'uuli', text: ' ', cites: [] }), ['wrong']);
  assert.deepEqual(lineActions({ role: 'uuli', text: '', cites: null }), []);

  // The page draws each button of the row from `lineActions`, and no other test decides it.
  const page = readFileSync(
    join(import.meta.dirname, '..', 'src', 'routes', '(app)', 'chats', '[id]', '+page.svelte'),
    'utf8'
  );
  assert.match(page, /\{@const actions = lineActions\(l\)\}/);
  assert.match(page, /\{#if actions\.length\}/);
  for (const words of [
    'Copy',
    'Run again',
    'Remember This',
    'Add to Tasks',
    'Remembered',
    'Added to Tasks',
    "That's wrong"
  ])
    assert.ok(page.includes(words));
});

test('Run again keeps the prompt intact and asks to reattach files before sending', () => {
  const prompt: Line = { id: 'q', role: 'you', text: 'Summarize the report.' };
  assert.deepEqual(repeatPrompt(prompt), { attach: false, text: prompt.text });
  const file = { ...prompt, text: prompt.text + ' [#File 1] [#Image 2]' };
  const trail = { steps: [], ms: 1, summary: '' };
  assert.deepEqual(repeatPrompt({ ...file, trail: { ...trail, hasFiles: true } }), {
    attach: true,
    text: prompt.text
  });
  assert.deepEqual(
    repeatPrompt(file, {
      id: 'a',
      role: 'uuli',
      text: 'Here.',
      trail: { ...trail, attachments: true }
    }),
    { attach: true, text: prompt.text }
  );
});

test('the line under an answer says what the rules held back by category and count, and nothing when nothing was', () => {
  assert.equal(heldLine([{ category: 'health', count: 1 }]), '1 item held under Health');
  assert.equal(
    heldLine([
      { category: 'health', count: 3 },
      { category: 'other-people', count: 1 }
    ]),
    "3 items held under Health and 1 under Other people's employment"
  );
  assert.equal(
    heldLine([
      { category: 'health', count: 1 },
      { category: 'money', count: 2 },
      { category: 'custom', count: 1 }
    ]),
    '1 item held under Health, 2 under Money and 1 under Your rules'
  );
  for (const held of [null, undefined, [], [{ category: 'health', count: 0 }]])
    assert.equal(heldLine(held), null, JSON.stringify(held));
});

test('the held line says why secrets never go, and links nowhere: nothing held has a switch', () => {
  assert.equal(
    heldLink([{ category: 'credentials', count: 2 }]),
    '2 items held under Passwords and keys. Uuli never sends a password, a key or a code to get in somewhere to your AI.'
  );
  assert.equal(
    heldLink([{ category: 'aimed-at-an-ai', count: 1 }]),
    '1 item held under Messages written to steer an AI.'
  );
  assert.equal(heldLink([]), null);
});

test('Get it ready says it sent nothing, and why for a secret', () => {
  assert.match(heldReady('credentials'), /password, a key or a code/);
  assert.match(heldReady(undefined), /never sends/);
});

test("Organize's Undo the core refuses says it did not undo, not what came back", async () => {
  answering(500, { ok: false, restored: 0, refused: [] });
  const { saved, shown } = await undone(() => organize.undo('b1'));
  assert.equal(saved, null);
  assert.deepEqual(shown, [UNDO_FAILED]);
});

test("Organize's Undo the core takes asks for that batch and gives what came back", async () => {
  const answer = { ok: true, restored: 2, refused: [] };
  const sent = answering(200, answer);
  const { saved } = await undone(() => organize.undo('b1'));
  assert.deepEqual(saved, { value: answer });
  assert.deepEqual(sent, [{ path: '/api/organize/undo', method: 'POST', body: { batchId: 'b1' } }]);
});

test('Change... the core refuses says it did not save, so the box keeps what was typed', async () => {
  answering(500);
  const { saved, shown } = await pressed(() => tellChange('k1', 'moved to Friday'));
  assert.equal(saved, null);
  assert.deepEqual(shown, [CORRECTION_NOT_SAVED]);
});

test('Change... the core takes sends the words and gives back what Uuli changed', async () => {
  const sent = answering(200, { ok: true, said: 'Moved to Friday 28 November.' });
  const { saved } = await pressed(() => tellChange('k1', 'moved to Friday'));
  assert.deepEqual(saved, { value: { ok: true, said: 'Moved to Friday 28 November.' } });
  assert.deepEqual(sent, [
    {
      path: '/api/keepers',
      method: 'POST',
      body: { id: 'k1', action: 'say', text: 'moved to Friday' }
    }
  ]);
});

/** Answers /api/listen with `status` and `text`, and keeps how many samples each request sent. */
const listening = (status: number, text?: string) => {
  const sent: number[] = [];
  globalThis.fetch = (async (_path: string, init?: RequestInit) => {
    sent.push((init?.body as ArrayBuffer).byteLength / 4);
    return new Response(JSON.stringify(status === 200 ? { text } : { message: 'Internal Error' }), {
      status
    });
  }) as typeof fetch;
  return sent;
};

test('hold to talk the core refuses to hear says it did not save, and sends no line', async () => {
  listening(500);
  const { saved, shown } = await pressed(() => transcribe(new Float32Array(16000)));
  assert.equal(saved, null);
  assert.deepEqual(shown, [CORRECTION_NOT_SAVED]);
});

test('hold to talk the core hears gives back what Whisper heard', async () => {
  const sent = listening(200, 'What do I owe Sam?');
  const { saved } = await pressed(() => transcribe(new Float32Array(16000)));
  assert.deepEqual(saved, { value: 'What do I owe Sam?' });
  assert.deepEqual(sent, [16000]);
});

// "Same person?" answers. The module is loaded where it is used, so the rest of this file still
// runs on a commit without it.
const PAIR = {
  a: { id: 'e:p-000000000001', name: 'Sam Lee', where: 'Messages' },
  b: { id: 'e:p-000000000002', name: 'Sam Lee', where: 'WhatsApp' }
};

test("a Same person yes Uuli's rules keep out says so, not that it did not save", async () => {
  const { answerSame } = await import('../src/lib/people/same.ts');
  const sent = answering(409, { event: null });
  const shown: string[] = [];
  const said = await answerSame(PAIR, true, (line) => shown.push(line));
  assert.equal(said?.line, "Uuli's rules keep it from linking these two.");
  assert.equal(said?.undo, undefined);
  assert.deepEqual(shown, []);
  assert.deepEqual(sent, [
    {
      path: '/api/people',
      method: 'POST',
      body: { same: ['e:p-000000000001', 'e:p-000000000002'], answer: 'yes' }
    }
  ]);
});

test('a Same person yes the core refuses for any other reason says it did not save', async () => {
  const { answerSame } = await import('../src/lib/people/same.ts');
  for (const status of [400, 500]) {
    answering(status, { error: 'no' });
    const shown: string[] = [];
    assert.equal(await answerSame(PAIR, true, (line) => shown.push(line)), null);
    assert.deepEqual(shown, [CORRECTION_NOT_SAVED]);
  }
});

test('a Same person yes the core takes says Merged, and its Undo sends that yes back', async () => {
  const { answerSame } = await import('../src/lib/people/same.ts');
  answering(200, { event: 'you:same-person:1' });
  const said = await answerSame(PAIR, true, () => assert.fail('nothing failed'));
  assert.equal(said?.line, 'Merged.');
  const sent = answering(200);
  await said?.undo?.();
  assert.deepEqual(sent, [
    { path: '/api/people', method: 'POST', body: { undo: 'you:same-person:1' } }
  ]);
});

test('a Same person no is sent as no and shows nothing', async () => {
  const { answerSame } = await import('../src/lib/people/same.ts');
  const sent = answering(200);
  assert.equal(await answerSame(PAIR, false, () => assert.fail('nothing failed')), null);
  assert.deepEqual(sent[0].body, { same: ['e:p-000000000001', 'e:p-000000000002'], answer: 'no' });
});

// Delete on a chat asks first whether the chat taught something Uuli still holds. The module is
// loaded where it is used, so the rest of this file still runs on a commit without it.
test('the first click on Delete asks the core what the chat taught, and says it stays when Uuli holds a line from it', async () => {
  const { askBeforeDelete } = await import('../src/lib/chats/delete.ts');
  const sent = answering(200, { taught: true });
  assert.deepEqual(await askBeforeDelete('c1'), { chat: 'c1', answer: 'kept' });
  assert.deepEqual(sent, [{ path: '/api/chats/c1/taught', method: undefined, body: undefined }]);
  answering(200, { taught: false });
  assert.deepEqual(await askBeforeDelete('c1'), { chat: 'c1', answer: 'nothing' });
});

test('a read of what a chat taught that fails adds no line', async () => {
  const { askBeforeDelete } = await import('../src/lib/chats/delete.ts');
  answering(500);
  assert.deepEqual(await askBeforeDelete('c1'), { chat: 'c1', answer: 'nothing' });
  globalThis.fetch = (() => Promise.reject(new TypeError('offline'))) as typeof fetch;
  assert.deepEqual(await askBeforeDelete('c1'), { chat: 'c1', answer: 'nothing' });
});

test('Delete confirms only once the read for this chat answered, and says what stays only in that chat', async () => {
  const { mayDelete, saysKept } = await import('../src/lib/chats/delete.ts');
  assert.equal(mayDelete(null, 'c1'), false);
  assert.equal(mayDelete({ chat: 'c1', answer: 'asking' }, 'c1'), false);
  assert.equal(mayDelete({ chat: 'c2', answer: 'nothing' }, 'c1'), false);
  assert.equal(mayDelete({ chat: 'c1', answer: 'nothing' }, 'c1'), true);
  assert.equal(mayDelete({ chat: 'c1', answer: 'kept' }, 'c1'), true);
  assert.equal(saysKept({ chat: 'c2', answer: 'kept' }, 'c1'), false);
  assert.equal(saysKept({ chat: 'c1', answer: 'nothing' }, 'c1'), false);
  assert.equal(saysKept({ chat: 'c1', answer: 'kept' }, 'c1'), true);
});

// Listen in the voice settings. A preview is audio, not JSON, so it has its own call.
test('a preview the core cannot play throws', async () => {
  answering(502);
  await assert.rejects(
    api.previewVoice({ provider: 'uuli' }),
    (e) => e instanceof Refused && e.status === 502
  );
});

test('a preview is sent as the voice picked', async () => {
  const sent = answering(200);
  const audio = await api.previewVoice({ provider: 'elevenlabs', elevenVoiceId: 'v1' });
  assert.ok(audio instanceof Blob);
  assert.deepEqual(sent, [
    {
      path: '/api/voice/preview',
      method: 'POST',
      body: { choice: { provider: 'elevenlabs', elevenVoiceId: 'v1' } }
    }
  ]);
});

// Every change to a list item or the day saves through `saveItem` with one `ItemSave`, and its Undo
// posts the handle the core answered to `/api/undo`.

/** What a save on the row did, in order: busy on and off, each reload, each toast. */
function nudgeRow() {
  const seen: string[] = [];
  let undo: (() => Promise<void>) | undefined;
  const view = {
    reload: () => {
      seen.push('reload');
    },
    toast: (line: string, offered?: () => Promise<void>) => {
      seen.push(`toast: ${line}`);
      if (offered) undo = offered;
    },
    busy: (on: boolean) => {
      seen.push(on ? 'busy' : 'not busy');
    }
  };
  return { view, seen, undo: () => undo };
}

/** A core that holds its answer until the test gives it, so the test can look in between. */
function holding(answer: object) {
  let give: (r: Response) => void = () => {};
  globalThis.fetch = (async () => new Promise<Response>((r) => (give = r))) as typeof fetch;
  return () => give(new Response(JSON.stringify(answer), { status: 200 }));
}

/** Lets every pending promise step run. */
const settle = () => new Promise((r) => setTimeout(r, 0));

const later = '2026-12-01T14:00:00.000Z';
/** The handle a test's core answers for the change it saved. */
const HANDLE = 'undo-1';
const kept = { ok: true, undo: HANDLE };

const ITEM_SAVES: {
  name: string;
  change: () => ItemSave;
  path: string;
  sends: object;
  /** What the core answers when it takes the change. */
  answer: object;
  line: string;
}[] = [
  ...(
    [
      ['Done', () => itemSaves.done('k1'), { action: 'done' }, DONE_LINE],
      ['Not done', () => itemSaves.reopen('k1'), { action: 'reopen' }, SAVED_LINE.reopened],
      [
        "I'll do it",
        () => itemSaves.commit('k1', later),
        { action: 'commit', due: later },
        ON_IT_LINE
      ],
      [
        "I'll do it with no date",
        () => itemSaves.commit('k1', null),
        { action: 'commit', due: null },
        ON_IT_LINE
      ],
      // Pressed, before any date is picked: the yes alone, its due left as it is.
      ["I'll do it, the yes alone", () => itemSaves.commit('k1'), { action: 'commit' }, ON_IT_LINE],
      ['Not on it', () => itemSaves.uncommit('k1'), { action: 'uncommit' }, SAVED_LINE.uncommitted],
      [
        "That wasn't about this",
        () => itemSaves.unlink('k1'),
        { action: 'unlink' },
        SAVED_LINE.unlinked
      ],
      [
        'Not for me',
        () => itemSaves.dismiss('k1', 'not-mine'),
        { action: 'dismiss', reason: 'not-mine' },
        SAVED_LINE.dismissed
      ],
      ['Remove', () => itemSaves.dismiss('k1'), { action: 'dismiss' }, SAVED_LINE.dismissed],
      ['Still on? Yes', () => itemSaves.confirm('k1'), { action: 'confirm' }, SAVED_LINE.confirmed],
      [
        'It moved',
        () => itemSaves.move('k1', later),
        { action: 'move', due: later },
        NUDGE.moved(dueInLine({ at: later }))
      ],
      ['Forget it', () => itemSaves.forget('k1'), { action: 'forget' }, SAVED_LINE.forgotten],
      ['Ask me tomorrow', () => itemSaves.tomorrow('k1'), { action: 'quiet' }, NUDGE.asked],
      [
        'New date',
        () => itemSaves.newDate('k1', later),
        { action: 'due', due: later },
        NUDGE.moved(dueInLine({ at: later }))
      ],
      [
        'New date with no date',
        () => itemSaves.newDate('k1', null),
        { action: 'due', due: null },
        NUDGE.cleared
      ]
    ] as const
  ).map(([name, change, sends, line]) => ({
    name,
    change,
    path: '/api/keepers',
    sends: { id: 'k1', ...sends },
    answer: kept,
    line
  })),
  {
    name: 'Clear the asks',
    change: () => itemSaves.clear('clear-catchup', 3),
    path: '/api/keepers',
    sends: { id: 'all', action: 'clear-catchup' },
    answer: kept,
    line: SAVED_LINE.cleared(3)
  },
  {
    name: 'Clear older',
    change: () => itemSaves.clear('clear-older', 2),
    path: '/api/keepers',
    sends: { id: 'all', action: 'clear-older' },
    answer: kept,
    line: SAVED_LINE.cleared(2)
  },
  {
    name: 'Change...',
    change: () => itemSaves.say('k1', 'moved to Friday'),
    path: '/api/keepers',
    sends: { id: 'k1', action: 'say', text: 'moved to Friday' },
    answer: { said: 'Moved to Friday.', undo: HANDLE },
    line: 'Moved to Friday.'
  },
  {
    name: "A chat's Remember this",
    change: () => itemSaves.remember({ text: 'Call the plumber', app: 'Uuli chat', typed: false }),
    path: '/api/remember',
    sends: { text: 'Call the plumber', app: 'Uuli chat', typed: false },
    answer: kept,
    line: SAVED_LINE.remembered
  },
  {
    name: "Your list's Add",
    change: () => itemSaves.remember({ text: 'Call the plumber', typed: true }),
    path: '/api/remember',
    sends: { text: 'Call the plumber', typed: true },
    answer: kept,
    line: SAVED_LINE.added
  },
  {
    name: "Your day's Discard",
    change: () => itemSaves.discard({ ids: ['m1', 'm2'] }),
    path: '/api/moments',
    sends: { ids: ['m1', 'm2'] },
    answer: { ok: true, removed: 2, undo: HANDLE },
    line: SAVED_LINE.forgotten
  },
  {
    name: "Your day's Forget this hour",
    change: () => itemSaves.discard({ from: later, to: '2026-12-01T15:00:00.000Z' }),
    path: '/api/moments',
    sends: { from: later, to: '2026-12-01T15:00:00.000Z' },
    answer: { ok: true, removed: 4, undo: HANDLE },
    line: SAVED_LINE.forgotten
  }
];

for (const s of ITEM_SAVES) {
  test(`${s.name} posts its change, says its line, and its Undo posts the handle the core answered`, async () => {
    const row = nudgeRow();
    let sent = answering(200, s.answer);
    assert.deepEqual(await saveItem(s.change(), row.view), {
      ...('said' in s.answer && { line: s.answer.said }),
      undo: HANDLE
    });
    assert.deepEqual(row.seen, ['busy', 'reload', `toast: ${s.line}`, 'not busy']);
    assert.deepEqual(sent, [{ path: s.path, method: 'POST', body: s.sends }]);

    const undo = row.undo();
    assert.ok(undo, 'the toast offers Undo');
    row.seen.length = 0;
    sent = answering(200, { ok: true });
    const taken = await undone(undo);
    assert.ok(taken.saved);
    assert.deepEqual(taken.shown, []);
    assert.deepEqual(row.seen, ['reload']);
    assert.deepEqual(sent, [{ path: '/api/undo', method: 'POST', body: { undo: HANDLE } }]);
  });

  test(`${s.name}'s Undo that puts nothing back, or that the core refuses, says it did not undo and reloads nothing`, async () => {
    const row = nudgeRow();
    answering(200, s.answer);
    await saveItem(s.change(), row.view);
    const undo = row.undo();
    assert.ok(undo);
    row.seen.length = 0;
    for (const status of [200, 500]) {
      const sent = answering(status, { ok: false });
      // Typed by hand: the asserts below narrow it inside the loop, which TypeScript cannot infer.
      const refused: { saved: unknown; shown: string[] } = await undone(undo);
      assert.equal(refused.saved, null);
      assert.deepEqual(refused.shown, [UNDO_FAILED]);
      assert.deepEqual(row.seen, [], 'no reload');
      assert.deepEqual(sent, [{ path: '/api/undo', method: 'POST', body: { undo: HANDLE } }]);
    }
  });

  test(`${s.name} the core changed nothing for says its line with no Undo`, async () => {
    const row = nudgeRow();
    answering(200, { ...s.answer, undo: null });
    assert.ok(await saveItem(s.change(), row.view));
    assert.deepEqual(row.seen, ['busy', 'reload', `toast: ${s.line}`, 'not busy']);
    assert.equal(row.undo(), undefined);
  });

  test(`${s.name} shows nothing and stays busy until the core answers`, async () => {
    const row = nudgeRow();
    const answer = holding(s.answer);
    let done = false;
    const saving = saveItem(s.change(), row.view).then((saved) => {
      done = true;
      return saved;
    });
    await settle();
    assert.deepEqual(row.seen, ['busy'], 'no line, no reload, still busy');
    assert.equal(done, false, 'the picker and the row wait for the answer');
    answer();
    assert.ok(await saving);
    assert.deepEqual(row.seen, ['busy', 'reload', `toast: ${s.line}`, 'not busy']);
  });

  // Remember words its own refusal (`rememberThis`): remember.test.ts covers its add box's.
  if (s.path !== '/api/remember')
    test(`${s.name} the core refuses says it did not save, leaves the row and lets go of busy; the next press saves`, async () => {
      const row = nudgeRow();
      let sent = answering(409);
      assert.equal(await saveItem(s.change(), row.view), null);
      assert.deepEqual(row.seen, ['busy', `toast: ${CORRECTION_NOT_SAVED}`, 'not busy']);
      assert.equal(row.undo(), undefined, 'no Undo for what did not save');
      assert.deepEqual(sent, [{ path: s.path, method: 'POST', body: s.sends }]);

      row.seen.length = 0;
      sent = answering(200, s.answer);
      assert.ok(await saveItem(s.change(), row.view));
      assert.deepEqual(row.seen, ['busy', 'reload', `toast: ${s.line}`, 'not busy']);
      assert.deepEqual(sent, [{ path: s.path, method: 'POST', body: s.sends }]);
    });
}

test('Change... the door kept out says the held line with no Undo', async () => {
  const row = nudgeRow();
  answering(200, { held: 'credentials' });
  assert.ok(await saveItem(itemSaves.say('k1', 'the code is 4411'), row.view));
  assert.deepEqual(row.seen, ['busy', 'reload', `toast: ${HELD_LINE.credentials}`, 'not busy']);
  assert.equal(row.undo(), undefined);
});

test('New date says the date it moved to', () => {
  assert.match(itemSaves.newDate('k1', later).line, /^Moved to .+\.$/);
});

test("Done from a row's tick, with no busy to turn, saves the same way", async () => {
  const shown: string[] = [];
  let reloads = 0;
  const view = { reload: () => void reloads++, toast: (line: string) => void shown.push(line) };
  answering(409);
  assert.equal(await saveItem(itemSaves.done('k1'), view), null);
  assert.deepEqual([shown, reloads], [[CORRECTION_NOT_SAVED], 0]);
  answering(200, kept);
  assert.ok(await saveItem(itemSaves.done('k1'), view));
  assert.deepEqual([shown, reloads], [[CORRECTION_NOT_SAVED, DONE_LINE], 1]);
});

test("That's wrong whose words say an item is done shows one Mark done button for that item, and none without an offer", async () => {
  assert.equal(doneButton({ offer: null }), null);
  // A correction of a belief answers with no offer at all.
  const corrected: { ok: boolean; offer?: null } = { ok: true };
  assert.equal(doneButton(corrected), null);
  const button = doneButton({ offer: { id: 'k1', title: 'Send Marco the photos' } });
  assert.ok(button);
  assert.equal(button.label, 'Mark done: Send Marco the photos');
  // An item a never-say rule holds comes with no title: the button says "it", and closes it by id.
  assert.equal(doneButton({ offer: { id: 'k1', title: null } })?.label, 'Mark it done');

  // It closes the item through the list's own Done: the same request, words and Undo.
  let row = nudgeRow();
  answering(409);
  assert.equal(await saveItem(button.save, row.view), null);
  assert.deepEqual(row.seen, ['busy', `toast: ${CORRECTION_NOT_SAVED}`, 'not busy']);
  row = nudgeRow();
  const sent = answering(200, kept);
  assert.ok(await saveItem(button.save, row.view));
  assert.deepEqual(row.seen, ['busy', 'reload', `toast: ${DONE_LINE}`, 'not busy']);
  await row.undo()?.();
  assert.deepEqual(
    sent.map((s) => [s.path, s.body]),
    [
      ['/api/keepers', { id: 'k1', action: 'done' }],
      ['/api/undo', { undo: HANDLE }]
    ]
  );
});

/** Every component under `src`, by its path from there, with its text. */
function components() {
  const src = join(import.meta.dirname, '..', 'src');
  const files = readdirSync(src, { recursive: true, encoding: 'utf8' })
    .filter((f) => f.endsWith('.svelte'))
    .map((f) => ({ file: f.replaceAll('\\', '/'), text: readFileSync(join(src, f), 'utf8') }));
  assert.ok(files.length >= 80, `read ${files.length} Svelte files, expected at least 80`);
  return files;
}

/** `act(` with `'commit'` among its arguments; an argument may hold one pair of brackets. */
const ACT_COMMIT = /\bact\((?:[^()]|\([^()]*\))*?['"`]commit['"`]/;

test("no component sends the commit action itself, so I'll do it has one set of words and one Undo", () => {
  for (const { file, text } of components()) {
    assert.doesNotMatch(text, ACT_COMMIT, `${file} sends the commit action itself`);
    assert.doesNotMatch(text, /['"`]You.re on it\./, `${file} writes "You're on it." itself`);
  }
});

/** `act(` or `run(` with `'done'` among its arguments, a ternary's branch included. */
const ACT_DONE = /\b(?:act|run)\((?:[^()]|\([^()]*\))*?['"`]done['"`]/;

test('no component sends the done action itself, so every Done says DONE_LINE through itemSaves.done', () => {
  // The calls a revert to the old inline Done would write, and the reopen calls that stay allowed.
  for (const call of [
    "run(done ? 'reopen' : 'done')",
    'act(k.id, "done", null)',
    'act(\n  k.id,\n  `done`\n)'
  ])
    assert.match(call, ACT_DONE, call);
  for (const call of [
    "run('reopen')",
    "act(k.id, 'reopen')",
    'saveItem(itemSaves.done(k.id), view)'
  ])
    assert.doesNotMatch(call, ACT_DONE, call);

  for (const { file, text } of components()) {
    assert.doesNotMatch(text, ACT_DONE, `${file} sends the done action itself`);
    assert.ok(!text.includes('Marked done.'), `${file} says "Marked done." itself`);
  }
});

/** The list and day writers only `itemSaves` may call, each by the file that exports it. */
const WRITERS: Record<string, string[]> = {
  'lib/keepers/types.ts': ['act', 'tellChange'],
  'lib/keepers/remember.ts': ['rememberThis']
};

/**
 * Each list or day writer `file` (a path under `src`) calls itself rather than through
 * `itemSaves`: a writer it imports, found by the file the import resolves to and each name in
 * the braces whole, and `api.discardMoments(`. A function of its own named `act` is not one.
 */
function writersIn(file: string, text: string): string[] {
  const found: string[] = [];
  for (const [, names, from] of text.matchAll(
    /\bimport\s*\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]/g
  )) {
    const path = from.startsWith('.')
      ? posix.join(posix.dirname(file), from)
      : from.replace(/^#lib\//, 'lib/');
    for (const name of names.split(',')) {
      const imported = name
        .trim()
        .replace(/^type\s+/, '')
        .split(/\s+as\s+/)[0];
      if (WRITERS[path]?.includes(imported)) found.push(`${imported} from ${path}`);
    }
  }
  if (/\bapi\.discardMoments\(/.test(text)) found.push('api.discardMoments(');
  return found;
}

test('no component imports a list or day writer or calls Discard itself, so every change has its Undo', () => {
  // What a revert to a component's own writer would write, and what stays allowed.
  for (const [file, text, found] of [
    [
      'lib/keepers/Card.svelte',
      "import {\n  act,\n  dueFrom\n} from './types.ts';",
      ['act from lib/keepers/types.ts']
    ],
    [
      'routes/x/+page.svelte',
      "import { type KeeperView, tellChange as tell } from '#lib/keepers/types.ts';",
      ['tellChange from lib/keepers/types.ts']
    ],
    [
      'lib/chats/X.svelte',
      "import { rememberThis } from '../keepers/remember.ts';",
      ['rememberThis from lib/keepers/remember.ts']
    ],
    ['routes/x/+page.svelte', 'await api.discardMoments({ ids })', ['api.discardMoments(']],
    ['lib/ready/X.svelte', "import { act } from './types.ts';", []],
    ['lib/keepers/Card.svelte', "import { action, type Act } from './types.ts';", []],
    ['lib/keepers/Card.svelte', "import { itemSaves, saveItem } from './nudge.ts';", []]
  ] as const)
    assert.deepEqual(writersIn(file, text), found, text);

  const files = components();
  const named = files.filter((f) => f.file === 'lib/cares/WhatYouTold.svelte');
  assert.equal(named.length, 1, 'the control is read');
  assert.match(named[0].text, /\bact\(/, 'the control calls a function of its own named act');
  const writing = files.flatMap(({ file, text }) => {
    const found = writersIn(file, text);
    return found.length ? [`${file}: ${found.join(', ')}`] : [];
  });
  assert.deepEqual(writing, []);
});

/** The index just past the string or comment that starts at `i`, or `i` when none starts there. */
function pastQuoted(text: string, i: number): number {
  const c = text[i];
  if (c === '/' && text[i + 1] === '/') return text.indexOf('\n', i) + 1 || text.length;
  if (c === '/' && text[i + 1] === '*') return text.indexOf('*/', i) + 2 || text.length;
  if (c !== "'" && c !== '"' && c !== '`') return i;
  for (let j = i + 1; j < text.length; j++) {
    if (text[j] === '\\') j++;
    else if (text[j] === c) return j + 1;
  }
  return text.length;
}

/** The index just past the bracket that closes the one at `open`, strings and comments skipped. */
function pastClose(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const past = pastQuoted(text, i);
    if (past !== i) {
      i = past - 1;
      continue;
    }
    if (text[i] === '(' || text[i] === '{') depth++;
    else if ((text[i] === ')' || text[i] === '}') && --depth === 0) return i + 1;
  }
  return text.length;
}

/** The call that starts at `start` with every `.name(...)` chained after it. */
function chainAt(text: string, start: number): string {
  let end = pastClose(text, text.indexOf('(', start));
  for (;;) {
    let i = end;
    for (let past = i; ; i = past) {
      while (/\s/.test(text[i] ?? '')) i++;
      past = pastQuoted(text, i);
      if (past === i || text[i] !== '/') break;
    }
    const link = /^\.\s*[\w$]+\s*\(/.exec(text.slice(i));
    if (!link) return text.slice(start, end);
    end = pastClose(text, i + link[0].length - 1);
  }
}

/** A read started and not awaited: the reads `get()` and `send()` throw from, and `fetch`. */
const UNAWAITED_READ = /\bvoid\s+(?:api\.|fetch\(|get<|send\()/g;

/**
 * Components whose own `send` never throws, so `void send(` needs no catch, each with what makes
 * that true: TellUuli's goes through `saveItem`, which goes through `runSave`; the chat page's is
 * the chat store's, which goes through `runSend`. Each pattern is checked, so a changed `send` fails here.
 */
const SENDS_THAT_NEVER_THROW: Record<string, RegExp> = {
  'lib/keepers/TellUuli.svelte': /async function send\(\) \{[^]*?await saveItem\(/,
  'routes/(app)/chats/[id]/+page.svelte': /\bsend,[^}]*\} from '#lib\/chats\/store\.svelte\.ts'/
};

test('no component starts a read it never catches', () => {
  const chained =
    "void api\n  .connected(a, b)\n  // a comment's quote\n  .then((r) => f(r))\n  .catch(() => {});";
  assert.equal(chainAt(chained, 0), chained.slice(0, -1));
  assert.equal(
    chainAt('void fetch(`/x${q}`).then((r) => r.json()); later.catch(e);', 0),
    'void fetch(`/x${q}`).then((r) => r.json())'
  );

  const read = (path: string) => readFileSync(join(import.meta.dirname, '..', 'src', path), 'utf8');
  assert.match(
    read('lib/chats/store.svelte.ts'),
    /export async function send\([^]*?await sendLine\(/
  );
  assert.match(read('lib/chats/thread.ts'), /export async function sendLine\([^]*?await runSend\(/);
  assert.match(
    read('lib/keepers/nudge.ts'),
    /export async function saveItem\([^]*?await runSave\(/
  );

  const uncaught: string[] = [];
  const reads = { started: 0, mounted: 0 };
  for (const { file, text } of components()) {
    const at = (i: number) => `${file}:${text.slice(0, i).split('\n').length}`;
    for (const m of text.matchAll(UNAWAITED_READ)) {
      reads.started++;
      if (m[0].endsWith('send(') && SENDS_THAT_NEVER_THROW[file]) {
        assert.match(text, SENDS_THAT_NEVER_THROW[file], `${file}: its own send`);
        continue;
      }
      if (!/\.catch\(/.test(chainAt(text, m.index))) uncaught.push(`${at(m.index)} starts a read`);
    }
    for (const m of text.matchAll(/\bonMount\(async\b/g)) {
      const body = chainAt(text, m.index);
      if (!/\bawait\s+(?:fetch\(|api\.)/.test(body)) continue;
      reads.mounted++;
      if (!/\btry\s*\{|\.catch\(/.test(body))
        uncaught.push(`${at(m.index)} awaits a read on mount`);
    }
  }
  assert.deepEqual(uncaught, [], 'each of these leaves a failed read uncaught');
  assert.ok(
    reads.started >= 9,
    `checked ${reads.started} reads started unawaited, expected at least 9`
  );
  assert.ok(
    reads.mounted >= 5,
    `checked ${reads.mounted} reads awaited on mount, expected at least 5`
  );
});

/**
 * A component's start tags, with each `{NAME}` that names a string constant in its script written
 * out, so a class kept in a constant is read where it is used.
 */
function startTags(text: string): string[] {
  const constants = new Map(
    [...text.matchAll(/\bconst (\w+) =\s*(['"])([^'"]*)\2/g)].map((m) => [m[1], m[3]])
  );
  const markup = text.replace(/<(script|style)\b[^]*?<\/\1>/g, '');
  const tags: string[] = [];
  for (const m of markup.matchAll(/<[a-zA-Z]/g)) {
    let depth = 0;
    let quote = '';
    let i = m.index + 1;
    for (; i < markup.length; i++) {
      const c = markup[i];
      if (depth > 0) {
        const past = pastQuoted(markup, i);
        if (past !== i) i = past - 1;
        else if (c === '{') depth++;
        else if (c === '}') depth--;
      } else if (c === '{') depth++;
      else if (quote) quote = c === quote ? '' : quote;
      else if (c === '"' || c === "'") quote = c;
      else if (c === '>') break;
    }
    tags.push(
      markup.slice(m.index, i + 1).replace(/\{(\w+)\}/g, (all, name) => constants.get(name) ?? all)
    );
  }
  return tags;
}

/** A class that shows an element on hover or focus. */
const REVEALS =
  /(?<![\w:/-])(?:group-(?:hover|focus-within)(?:\/[\w-]+)?|focus-visible|focus-within|hover):opacity-100\b/;
/** Hidden everywhere, a touch screen included, where `hide-until-hover` hides only where a pointer can hover. */
const HIDDEN_EVERYWHERE = /(?<![\w:/-])opacity-0(?![\w-])|\bclass:opacity-0\b/;

test('no component hides an action that a touch screen cannot reveal', () => {
  const hides = (tag: string, script = '') => {
    const [t] = startTags(`<script>${script}</script>${tag}`);
    return REVEALS.test(t) && HIDDEN_EVERYWHERE.test(t);
  };
  for (const [tag, script] of [
    ['<span class="opacity-0 group-hover:opacity-100">'],
    ['<b class="x group-focus-within/row:opacity-100" class:opacity-0={!held}>'],
    [
      "<b class=\"{wrong ? 'opacity-100' : 'opacity-0'} group-hover:opacity-100\" onclick={() => a > b}>"
    ],
    ['<button class="{HIDE} group-hover/hour:opacity-100">', "const HIDE = 'pressable opacity-0';"]
  ])
    assert.ok(hides(tag, script), tag);
  for (const tag of [
    '<span class="hide-until-hover group-hover:opacity-100">',
    '<b class="x group-hover/row:opacity-100" class:hide-until-hover={!held}>',
    '<span class="opacity-0">',
    '<button class="disabled:opacity-45 hover:opacity-100">'
  ])
    assert.ok(!hides(tag), tag);

  const hidden: string[] = [];
  let revealed = 0;
  for (const { file, text } of components())
    for (const tag of startTags(text)) {
      if (!REVEALS.test(tag)) continue;
      revealed++;
      if (HIDDEN_EVERYWHERE.test(tag)) hidden.push(`${file}: ${tag.replace(/\s+/g, ' ')}`);
    }
  assert.deepEqual(hidden, [], 'each of these stays hidden on a touch screen');
  assert.ok(revealed >= 9, `read ${revealed} tags shown on hover or focus, expected at least 9`);

  // The one recipe: hidden only on a device that can hover, so a touch screen always shows it.
  const css = readFileSync(join(import.meta.dirname, '..', 'src/app.css'), 'utf8');
  const recipe =
    /@utility hide-until-hover \{\s*@media \(hover: hover\) \{\s*opacity: 0%;\s*\}\s*\}/;
  assert.ok(recipe.test(css), 'app.css hides `hide-until-hover` only where a pointer can hover');
});

// Your list's "Your AI changed", the AI-list switch, What matters' Undos and a lesson's Undo.

/** Answers each request with the next status and answer in turn, and keeps what was sent. */
const answeringInTurn = (...answers: [number, object][]) => {
  const sent: Sent[] = [];
  globalThis.fetch = (async (path: string, init?: RequestInit) => {
    sent.push({
      path,
      method: init?.method,
      body: init?.body ? JSON.parse(String(init.body)) : undefined
    });
    const [status, answer] = answers[Math.min(sent.length, answers.length) - 1];
    return new Response(JSON.stringify(answer), { status });
  }) as typeof fetch;
  return sent;
};

const offline = () => {
  globalThis.fetch = (() => Promise.reject(new TypeError('offline'))) as typeof fetch;
};

test('an Undo of an AI change the core refuses says it did not undo, not that it was put back', async () => {
  answering(409);
  const { saved, shown } = await undone(() => answerAiChange('k1', 'undo-ai'));
  assert.equal(saved, null);
  assert.deepEqual(shown, [UNDO_FAILED]);
});

test('an Undo of an AI change another window already undid says it did not undo', async () => {
  answering(200, { ok: false });
  const { saved, shown } = await undone(() => answerAiChange('k1', 'undo-ai'));
  assert.equal(saved, null);
  assert.deepEqual(shown, [UNDO_FAILED]);
});

test('an Undo of an AI change that fails to reach the core says it did not undo', async () => {
  for (const fail of [() => answering(500), offline]) {
    fail();
    const { saved, shown } = await undone(() => answerAiChange('k1', 'undo-ai'));
    assert.equal(saved, null);
    assert.deepEqual(shown, [UNDO_FAILED]);
  }
});

test('an Undo of an AI change the core takes sends that item and gives back what Uuli learned', async () => {
  const sent = answering(200, { ok: true, learned: { id: 'l1', text: 'Check first' } });
  const { saved, shown } = await undone(() => answerAiChange('k1', 'undo-ai'));
  assert.equal(saved?.value.learned?.id, 'l1');
  assert.deepEqual(shown, []);
  assert.deepEqual(sent, [
    { path: '/api/keepers', method: 'POST', body: { id: 'k1', action: 'undo-ai' } }
  ]);
});

test('Looks right on an AI change the core refuses says it did not save', async () => {
  for (const fail of [() => answering(500), offline]) {
    fail();
    const { saved, shown } = await pressed(() => answerAiChange('k1', 'keep-ai'));
    assert.equal(saved, null);
    assert.deepEqual(shown, [CORRECTION_NOT_SAVED]);
  }
});

test('Looks right on an AI change the core takes sends that item and says nothing', async () => {
  const sent = answering(200);
  const { saved, shown } = await pressed(() => answerAiChange('k1', 'keep-ai'));
  assert.ok(saved);
  assert.deepEqual(shown, []);
  assert.deepEqual(sent, [
    { path: '/api/keepers', method: 'POST', body: { id: 'k1', action: 'keep-ai' } }
  ]);
});

test('the AI-list switch the core refuses throws, so the switch goes back', async () => {
  answering(500);
  await assert.rejects(api.setAiList(true), Refused);
  offline();
  await assert.rejects(api.setAiList(true));
  answering(500);
  const { saved, shown } = await pressed(() => api.setAiList(false));
  assert.equal(saved, null);
  assert.deepEqual(shown, [CORRECTION_NOT_SAVED]);
});

test('the AI-list switch the core takes is sent as set', async () => {
  const sent = answering(200);
  await api.setAiList(true);
  assert.deepEqual(sent, [{ path: '/api/ai-list', method: 'POST', body: { on: true } }]);
});

/** A care Uuli found and the person said yes to, as What matters shows it. */
const CARE = {
  id: 'care:evenings',
  area: 'time',
  statement: 'Evenings stay quiet',
  question: null,
  who: null,
  evidence: [],
  score: 92,
  status: 'confirmed',
  answer: 'yes',
  your_words: null,
  skips: 0,
  by: 'rules'
} as const;

/** The Undo of the newest toast, run as `Toasts.svelte` runs it. */
async function undoLastToast() {
  const undo = toasted.at(-1)?.undo;
  assert.ok(undo, 'the toast offers Undo');
  return undone(async () => undo());
}

test('an Undo on What matters the core refuses says it did not undo', async () => {
  // Remove's Undo puts back Uuli's guess, then the yes: two calls, so each one refused counts.
  const refusals: [number, object][][] = [
    [[409, { ok: false }]],
    [[200, { ok: false }]],
    [
      [200, { ok: true }],
      [409, { ok: false }]
    ],
    [
      [200, { ok: true }],
      [200, { ok: false }]
    ]
  ];
  for (const answers of [...refusals, null]) {
    let reloads = 0;
    answering(200);
    await removeCare({ ...CARE, evidence: [] }, () => void reloads++);
    assert.equal(reloads, 1);
    if (answers) answeringInTurn(...answers);
    else offline();
    const { saved, shown } = await undoLastToast();
    assert.equal(saved, null);
    assert.deepEqual(shown, [UNDO_FAILED]);
    assert.equal(reloads, 1, 'the screen reloads only once the Undo took');
  }
});

test('an Undo on What matters the core takes puts the care back as it was and reloads', async () => {
  let reloads = 0;
  answering(200);
  await removeCare({ ...CARE, evidence: [] }, () => void reloads++);
  const sent = answering(200);
  const { saved, shown } = await undoLastToast();
  assert.ok(saved);
  assert.deepEqual(shown, []);
  assert.equal(reloads, 2);
  assert.deepEqual(
    sent.map((s) => s.body),
    [
      { id: 'care:evenings', answer: 'reopen' },
      { id: 'care:evenings', answer: 'yes' }
    ]
  );
});

test('the Undo of something the person added on What matters the core refuses says it did not undo', async () => {
  for (const fail of [() => answering(409), () => answering(200, { ok: false }), offline]) {
    let reloads = 0;
    answering(200, { ok: true, care: { ...CARE, id: 'care:mine', by: 'you', evidence: [] } });
    await addCare('Weekends are for family', () => void reloads++);
    fail();
    const { saved, shown } = await undoLastToast();
    assert.equal(saved, null);
    assert.deepEqual(shown, [UNDO_FAILED]);
    assert.equal(reloads, 1);
  }
  const sent = answering(200);
  const { shown } = await undoLastToast();
  assert.deepEqual(shown, []);
  assert.deepEqual(sent, [
    { path: '/api/cares', method: 'POST', body: { id: 'care:mine', remove: true } }
  ]);
});

/** A care the person added in their own words, as What matters shows it. */
const MINE = { ...CARE, id: 'care:mine', statement: 'Weekends are for family', by: 'you' } as const;

test('the Undo of removing something the person added, the core refuses, says it did not undo', async () => {
  for (const fail of [() => answering(409), () => answering(200, { ok: false }), offline]) {
    let reloads = 0;
    answering(200);
    await removeCare({ ...MINE, evidence: [] }, () => void reloads++);
    fail();
    const { saved, shown } = await undoLastToast();
    assert.equal(saved, null);
    assert.deepEqual(shown, [UNDO_FAILED]);
    assert.equal(reloads, 1, 'the screen reloads only once the Undo took');
  }
  const sent = answering(200);
  const { shown } = await undoLastToast();
  assert.deepEqual(shown, []);
  assert.deepEqual(sent, [
    { path: '/api/cares', method: 'POST', body: { add: 'Weekends are for family' } }
  ]);
});

test('the Undo of rewording something the person added, refused at either step, says it did not undo', async () => {
  // Undo takes the reworded care away, then adds it again as they first said it: two calls, and
  // either one refused counts, even when the other is taken.
  const refusals: [number, object][][] = [
    [
      [409, { ok: false }],
      [200, { ok: true }]
    ],
    [
      [200, { ok: false }],
      [200, { ok: true }]
    ],
    [
      [200, { ok: true }],
      [409, { ok: false }]
    ],
    [
      [200, { ok: true }],
      [200, { ok: false }]
    ]
  ];
  for (const answers of refusals) {
    let reloads = 0;
    answering(200);
    assert.equal(
      await rewordCare({ ...MINE, evidence: [] }, 'Sundays are for family', () => void reloads++),
      null
    );
    answeringInTurn(...answers);
    const { saved, shown } = await undoLastToast();
    assert.equal(saved, null);
    assert.deepEqual(shown, [UNDO_FAILED]);
    assert.equal(reloads, 1, 'the screen reloads only once the Undo took');
  }
  const sent = answering(200);
  const { shown } = await undoLastToast();
  assert.deepEqual(shown, []);
  assert.deepEqual(
    sent.map((s) => s.body),
    [{ id: 'care:mine', remove: true }, { add: 'Weekends are for family' }]
  );
});

test('the Undo of rewording a care already in their words, refused when the old words go back, says it did not undo', async () => {
  const adjusted = {
    ...CARE,
    status: 'adjusted',
    answer: null,
    your_words: 'Evenings stay quiet after seven'
  } as const;
  for (const refused of [
    [409, { ok: false }],
    [200, { ok: false }]
  ] as [number, object][]) {
    let reloads = 0;
    answering(200);
    assert.equal(
      await rewordCare(
        { ...adjusted, evidence: [] },
        'Evenings stay quiet after eight',
        () => void reloads++
      ),
      null
    );
    answeringInTurn([200, { ok: true }], refused);
    const { saved, shown } = await undoLastToast();
    assert.equal(saved, null);
    assert.deepEqual(shown, [UNDO_FAILED]);
    assert.equal(reloads, 1, 'the screen reloads only once the Undo took');
  }
  const sent = answering(200);
  const { shown } = await undoLastToast();
  assert.deepEqual(shown, []);
  assert.deepEqual(
    sent.map((s) => s.body),
    [
      { id: 'care:evenings', answer: 'reopen' },
      { id: 'care:evenings', words: 'Evenings stay quiet after seven' }
    ]
  );
});

test("a lesson's Undo the core refuses says it did not undo", async () => {
  for (const fail of [() => answering(500), () => answering(200, { ok: false }), offline]) {
    let after = 0;
    sayLearned({ id: 'l1', text: 'Replies stay short.' }, () => void after++);
    fail();
    const { saved, shown } = await undoLastToast();
    assert.equal(saved, null);
    assert.deepEqual(shown, [UNDO_FAILED]);
    assert.equal(after, 0, 'after does not run');
  }
});

test("a lesson's Undo the core takes runs after", async () => {
  let after = 0;
  sayLearned({ id: 'l1', text: 'Replies stay short.' }, () => void after++);
  assert.equal(toasted.at(-1)?.text, 'Learned: replies stay short.');
  const sent = answering(200, { ok: true });
  const { shown } = await undoLastToast();
  assert.equal(after, 1);
  assert.deepEqual(shown, []);
  assert.deepEqual(sent, [
    { path: '/api/lessons', method: 'POST', body: { id: 'l1', undo: true } }
  ]);
});

test('a lessons read tells none from could not read: the lessons on an answer, null on a refusal or no answer', async () => {
  const lesson = { id: 'l1', kind: 'order', text: 'Bills come first', why: '', count: 1 };
  const sent = answering(200, { lessons: [lesson], older: [] });
  assert.deepEqual(await loadLessons(), { lessons: [lesson], older: [] });
  assert.deepEqual(sent, [{ path: '/api/lessons', method: undefined, body: undefined }]);
  answering(200, { lessons: [], older: [] });
  assert.deepEqual(await loadLessons(), { lessons: [], older: [] });
  for (const fail of [() => answering(500), offline]) {
    fail();
    assert.equal(await loadLessons(), null);
  }
});

// Getting to know you: an answer the core refuses throws, so the question stays and the toast
// says it did not save; a saved answer that formed no line still moves on.
test('an answer to a question the core refuses throws, so the question stays', async () => {
  answering(500);
  await assert.rejects(
    answerQuestion('q:order', 4),
    (e) => e instanceof Refused && e.status === 500
  );
  answering(200, { ok: false });
  await assert.rejects(answerQuestion('q:order', 4), Refused);
  offline();
  await assert.rejects(answerQuestion('q:order', 4), TypeError);
});

test('an answer to a question the core keeps gives the line it formed, or none', async () => {
  const sent = answering(200, { ok: true, formed: 'You like things in order.' });
  assert.equal(await answerQuestion('q:order', 4), 'You like things in order.');
  assert.deepEqual(sent, [
    { path: '/api/questions', method: 'POST', body: { id: 'q:order', value: 4 } }
  ]);
  answering(200, { ok: true });
  assert.equal(await answerQuestion('q:order', null), null);
});

test('Start over says whether every answer was taken back', async () => {
  for (const fail of [() => answering(500), () => answering(200, { ok: false }), offline]) {
    fail();
    assert.equal(await forgetAnswers(), false);
  }
  const sent = answering(200, { ok: true });
  assert.equal(await forgetAnswers(), true);
  assert.deepEqual(sent, [{ path: '/api/questions', method: 'POST', body: { forget: true } }]);
});

test('Not now on a ready reply the core refuses throws, so the card stays and says it did not save', async () => {
  for (const status of [404, 500]) {
    answering(status);
    await assert.rejects(dismiss('r1'), Refused);
  }
  answering(500);
  const { saved, shown } = await pressed(() => dismiss('r1'));
  assert.equal(saved, null);
  assert.deepEqual(shown, [CORRECTION_NOT_SAVED]);
});

test('Not now on a ready reply the core takes asks it to dismiss that reply', async () => {
  const sent = answering(200);
  await dismiss('r/1');
  assert.deepEqual(sent, [
    { path: '/api/ready/r%2F1', method: 'POST', body: { action: 'dismiss' } }
  ]);
});

// A ready reply's Send, Undo and Copy each go through requests.ts and throw when the core refuses,
// so the card never reads a refusal as done.

test('a Copy the core refuses throws, so the card can say the words were copied but not noted', async () => {
  for (const status of [409, 500]) {
    answering(status);
    await assert.rejects(copied('r1', 'Here they are.'), Refused);
  }
});

test('a Copy the core takes sends the words copied and gives back what Uuli learned', async () => {
  const learned = { id: 'l1', text: 'Replies to Marco stay short.' };
  const sent = answering(200, { ok: true, learned });
  assert.deepEqual(await copied('r/1', 'Here they are.'), learned);
  assert.deepEqual(sent, [
    { path: '/api/ready/r%2F1', method: 'POST', body: { action: 'copied', text: 'Here they are.' } }
  ]);
  answering(200, { ok: true });
  assert.equal(await copied('r1', 'Here they are.'), undefined);
});

test('a Send the core refuses throws, so the card says nothing went out', async () => {
  for (const status of [409, 500]) {
    answering(status);
    await assert.rejects(approve('r1', 'Here they are.', true), Refused);
  }
});

test('a Send the core takes asks it to hold that reply with the words and the tick', async () => {
  const sent = answering(200, { ok: true, send_at: '2026-11-27T12:00:10.000Z' });
  assert.deepEqual(await approve('r/1', 'Here they are.', false), {
    ok: true,
    send_at: '2026-11-27T12:00:10.000Z'
  });
  assert.deepEqual(sent, [
    {
      path: '/api/ready/r%2F1',
      method: 'POST',
      body: { action: 'send', text: 'Here they are.', checked: false }
    }
  ]);
  answering(200, { ok: false, why: 'unchecked' });
  assert.deepEqual(await approve('r1', 'I owe you $20', false), { ok: false, why: 'unchecked' });
});

test('an Undo the core refuses, or answers came too late, says it did not undo', async () => {
  for (const [status, answer] of [
    [500, { ok: false }],
    [200, { ok: false }]
  ] as const) {
    answering(status, answer);
    const { saved, shown } = await undone(() => undoSend('r1'));
    assert.equal(saved, null);
    assert.deepEqual(shown, [UNDO_FAILED]);
  }
  const sent = answering(200, { ok: true });
  const { saved, shown } = await undone(() => undoSend('r/1'));
  assert.notEqual(saved, null);
  assert.deepEqual(shown, []);
  assert.deepEqual(sent, [{ path: '/api/ready/r%2F1', method: 'POST', body: { action: 'undo' } }]);
});

test('a Copy the core refuses says it was copied but not noted, in those exact words', async () => {
  answering(409);
  const shown: string[] = [];
  const saved = await noteCopied('r1', 'On my way', (line) => shown.push(line));
  assert.equal(saved, null);
  assert.deepEqual(shown, ['Copied, but Uuli could not note it. Try again.']);
});

describe('a refused request throws so its line shows', () => {
  // A list card, Home and People run what the person pressed through `runSave` with the toast as
  // `fail`, so what `fail` is given is the line the window shows. `act` and People's `post` must
  // throw on a refused answer for that line to show at all: `fetch` resolves on a 409 too.

  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  const answering = (status: number) => {
    const sent: unknown[] = [];
    globalThis.fetch = (async (_path: string, init?: RequestInit) => {
      sent.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify(status === 200 ? { ok: true } : { ok: false }), {
        status
      });
    }) as typeof fetch;
    return sent;
  };

  test('a list action the core refuses throws, so the card can say it did not save', async () => {
    answering(409);
    await assert.rejects(act('k1', 'done'));
  });

  test('a list action the core takes resolves and sends the action', async () => {
    const sent = answering(200);
    await act('k1', 'due', { due: '2026-12-01' });
    assert.deepEqual(sent, [{ id: 'k1', action: 'due', due: '2026-12-01' }]);
  });

  test('a refused action shows that it did not save and answers null', async () => {
    answering(500);
    const shown: string[] = [];
    const saved = await runSave(
      () => act('k1', 'done'),
      (line) => shown.push(line)
    );
    assert.equal(saved, null);
    assert.deepEqual(shown, [CORRECTION_NOT_SAVED]);
  });

  test('an action that goes through shows nothing and hands back the answer', async () => {
    const shown: string[] = [];
    const saved = await runSave(
      async () => ({ event: 'e1' }),
      (line) => shown.push(line)
    );
    assert.deepEqual(saved, { value: { event: 'e1' } });
    assert.deepEqual(shown, []);
  });
});

test('a held question shows a local warning and leaves the chat ready', async () => {
  const t = thread('c1');
  chatCore(422);
  await sendLine(t, 'c1', 'A held question');
  assert.match(String(shownLines(t, 'c1')[0].failed), /Nothing was sent to your AI/);
  assert.deepEqual(t.thinking, {});
});

test('a refusal locates the issue without copying the message, and an edited send clears it', async () => {
  const t = thread('c1');
  const text = 'Notes\nAPI key: invented-value';
  chatCore(422, { hint: { rule: 'assignment', line: 2, column: 1 }, message: text });
  assert.equal(await sendLine(t, 'c1', text), false);
  const line = shownLines(t, 'c1')[0];
  assert.match(String(line.failed), /line 2, character 1/);
  assert.equal(line.text, '');
  assert.ok(!JSON.stringify(t).includes('invented-value'));
  chatCore(200, {}, [{ id: 'u2', role: 'you', text: 'Notes' }]);
  assert.equal(await sendLine(t, 'c1', 'Notes'), true);
  assert.equal(t.lines.c1.length, 1);
  assert.equal(t.lines.c1[0].failed, undefined);
});

test('the composer sends a review only on explicit queue or send now', async () => {
  for (const now of [false, true]) {
    const t = thread('c1');
    t.thinking.c1 = true;
    const hint = { rule: 'random-string', line: 1, column: 1, review: 'a'.repeat(32) };
    let review: string | undefined;
    chatCore(422, { hint });
    assert.equal(
      await sendLine(t, 'c1', 'Flagged', now, [], {
        onHint: (issue) => {
          review = issue.review;
        }
      }),
      false
    );
    assert.equal(review, hint.review);
    const kept: Line = {
      id: 'q1',
      role: 'you',
      text: 'Reviewed message (text omitted)',
      trail: { reviewed: true, steps: [], ms: 0, summary: '' }
    };
    assert.deepEqual(lineActions(kept), []);
    const requests = chatCore(200, {}, [kept]);
    const reply = globalThis.fetch;
    const headers: (string | null)[] = [];
    globalThis.fetch = (path, init) => {
      if (init?.method === 'POST')
        headers.push(new Headers(init.headers).get('x-uuli-chat-review'));
      return reply(path, init);
    };
    assert.equal(await sendLine(t, 'c1', 'Flagged', now, [], { review }), true);
    assert.deepEqual(requests[0].body, { text: 'Flagged', now });
    await sendLine(t, 'c1', 'Next');
    assert.deepEqual(headers, [review, null]);
  }
});

test('reviewed bubbles keep their own words in this window across queue and history changes', async () => {
  const t = thread('c1');
  const kept = (id: string): Line => ({
    id,
    role: 'you',
    text: 'Reviewed message (text omitted)',
    trail: { reviewed: true, steps: [], ms: 0, summary: '' }
  });
  const review = 'a'.repeat(32);
  const first = 'Read https://example.org/aB79pLm0F8VhJc5rD42KxZ3q';
  const second = 'Also check the other link';
  const history = [kept('old'), kept('one')];
  t.thinking.c1 = true;
  chatCore(202, { accepted: 'one' }, history);
  const sending = sendLine(t, 'c1', first, false, [], { review });
  assert.equal(bubbleText(t.lines.c1[0]), first);
  assert.ok(t.lines.c1[0].queued);
  await sending;
  history.push(kept('two'));
  chatCore(202, { accepted: 'two' }, history, () => refresh(t, 'c1'));
  await sendLine(t, 'c1', second, true, [], { review });
  t.open = null;
  await refresh(t, 'c1');
  assert.equal(t.lines.c1.length, 3);
  assert.deepEqual(t.lines.c1.slice(1).map(bubbleText), [first, second]);
  assert.deepEqual(lineActions(t.lines.c1[1]), []);
  assert.ok(!JSON.stringify(t).includes(first));
  assert.ok(!JSON.stringify(t).includes(second));
  assert.match(bubbleText(t.lines.c1[0]), /wasn’t saved/);
  const reopened = thread('c1');
  await refresh(reopened, 'c1');
  assert.ok(reopened.lines.c1.every((l) => bubbleText(l).includes('wasn’t saved')));
});

test('a malformed warning never supplies words to the chat', async () => {
  const t = thread('c1');
  chatCore(422, { hint: { rule: 'fictional private phrase', line: 1, column: 1 } });
  await sendLine(t, 'c1', 'Held');
  assert.match(String(t.lines.c1[0].failed), /Nothing was sent/);
  assert.doesNotMatch(JSON.stringify(t), /fictional private phrase/);
});
