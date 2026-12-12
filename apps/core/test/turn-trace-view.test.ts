// What "What this turn saw" shows: budget bars, parts and requests, why a line came and held lines,
// with any field missing showing nothing. Every line here is invented.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  argsText,
  budgetBar,
  countWords,
  cutWords,
  heldWords,
  partsView,
  poolWords,
  requestText,
  sentChars,
  tokensOf,
  whyWords
} from '../src/lib/chats/turn-trace-view.ts';

test('a budget bar says used of budget and fills by the share used', () => {
  assert.deepEqual(budgetBar(1200, 4000), { fill: 30, over: false, words: '1,200 of 4,000' });
});

test('a budget bar over its budget is full and marked over', () => {
  assert.deepEqual(budgetBar(5000, 4000), { fill: 100, over: true, words: '5,000 of 4,000' });
});

test('a budget of nothing never divides by zero', () => {
  assert.deepEqual(budgetBar(0, 0), { fill: 0, over: false, words: '0 of 0' });
  assert.equal(budgetBar(10, 0)?.fill, 100);
});

test('a budget bar without both numbers is not drawn', () => {
  assert.equal(budgetBar(undefined, 4000), null);
  assert.equal(budgetBar(1200, undefined), null);
});

test('the parts list each part present, as counted before sealing, and none shows nothing', () => {
  assert.deepEqual(partsView({ background: 2000, history: 0, question: 40 }), [
    { label: 'Background', chars: 2000 },
    { label: 'History', chars: 0 },
    { label: 'Question', chars: 40 }
  ]);
  assert.deepEqual(partsView(undefined), []);
});

test('what was sent, and its token estimate, are the characters of its system text and prompt', () => {
  const sent = { system: 'sys', prompt: 'p'.repeat(397) };
  assert.equal(sentChars(sent), 400);
  // The estimate is the characters sent divided by 4, so the two numbers shown always agree.
  assert.equal(tokensOf(sent), 100);
  assert.equal(requestText(sent), `sys\n\n${'p'.repeat(397)}`);
  assert.equal(sentChars({}), 0);
});

test('counts say sent of found and how many were never read, and nothing when they are missing', () => {
  assert.equal(
    countWords({ sent: 35, found: 41, unread: 49 }),
    '35 sent of 41 found, 49 more never read (past its read cap)'
  );
  assert.equal(countWords({ sent: 3, found: 5 }), '3 sent of 5 found');
  assert.equal(countWords({ sent: 3 }), '');
});

test('why a line came names its kind, its meaning score and its note', () => {
  assert.equal(whyWords({ kind: 'meaning', score: 0.8134 }), 'Meaning match (score 0.81)');
  assert.equal(whyWords({ kind: 'always', note: 'the open list' }), 'Always sent: the open list');
  assert.equal(whyWords(undefined), '');
});

test('a pool or cut reason this build does not know shows as written', () => {
  assert.equal(poolWords('rest'), 'Everything else');
  assert.equal(poolWords('later'), 'later');
  assert.equal(cutWords('budget'), 'Over its budget');
  assert.equal(cutWords(undefined), '');
});

test('a held line says its category and whether a stand-in went or it was left out', () => {
  assert.equal(
    heldWords({ category: 'health', went: 'stand-in', standIn: 'an appointment' }),
    'health: stand-in "an appointment"'
  );
  assert.equal(heldWords({ category: 'money', went: 'left out' }), 'money: left out');
  assert.equal(heldWords({}), '');
});

test('a tool call shows its arguments as one line, and arguments it cannot write still show', () => {
  assert.equal(argsText({ from: '2026-12-01' }), '{"from":"2026-12-01"}');
  assert.equal(argsText(undefined), '');
  const loop: Record<string, unknown> = {};
  loop.self = loop;
  assert.equal(argsText(loop), '[object Object]');
});
