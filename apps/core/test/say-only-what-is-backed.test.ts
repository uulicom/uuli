// Eval 11 gaps 3.4 and 3.8 (docs/decisions/2026-12-08_say-only-what-is-backed.md): every date the
// AI is given carries its weekday, worked out on the Mac; the clock wins over a day the user names;
// and what Uuli holds that bears on a request is raised first. Every name and line here is made up.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { useEmbedder } from '@uuli/models';
import { useThrowawayHome } from './home.ts';
import { axis } from './fake-embed.ts';

useThrowawayHome('say-only-what-is-backed', { closeMemory: true });
await (
  await (await import('@uuli/memory')).memory()
).setSetting('access', { sources: {}, folders: [], aiReadsText: true });

useEmbedder(async (texts) => texts.map(() => axis(0)));

const { withWeekdays } = await import('../src/lib/server/recall/weekdays.ts');
const { passagePart } = await import('../src/lib/server/passages/part.ts');
const { TODAY_RULE } = await import('../src/lib/server/today.ts');
const { KNOWN_RULE, SOURCE_RULE, WRITE_LIMITS_RULE } =
  await import('../src/lib/server/answer-rules.ts');
const { FACTS_RULE } = await import('../src/lib/server/writing/rules.ts');
const { chatPrompt } = await import('../src/lib/server/ask.ts');

test('a day written 2026-12-10 in a line for the AI carries its weekday after it, once', () => {
  assert.equal(
    withWeekdays('Van service, Rook Motors: on 2026-12-10, at 8 AM (noted 2026-12-04).'),
    'Van service, Rook Motors: on 2026-12-10 Thu, at 8 AM (noted 2026-12-04 Fri).'
  );
  // One already named, a date with its time, and a longer number stay as they are.
  assert.equal(withWeekdays('Thu 2026-12-10'), 'Thu 2026-12-10');
  assert.equal(withWeekdays('Thursday, 2026-12-10'), 'Thursday, 2026-12-10');
  assert.equal(withWeekdays('2026-12-10 (Thu)'), '2026-12-10 (Thu)');
  assert.equal(withWeekdays('at 2026-12-10T08:00:00Z'), 'at 2026-12-10T08:00:00Z');
  assert.equal(withWeekdays('ref 12026-12-10'), 'ref 12026-12-10');
  // Not a real day: left alone.
  assert.equal(withWeekdays('2026-13-40'), '2026-13-40');
});

test("a passage's head gives its day with the weekday", () => {
  const at = new Date(2026, 11, 4, 18, 5);
  const message = passagePart(
    {
      kind: 'message',
      title: 'Messages, with Arlo Penn',
      text: 'Pads are nearly gone.',
      at,
      from_me: false,
      who: 'Arlo Penn'
    },
    400
  );
  assert.match(message.head ?? '', /· Fri Dec 4, 2026, 6:05 PM/);
  const doc = passagePart(
    { kind: 'doc', title: 'Quote.txt', text: 'Pads 2 mm.', at, from_me: false, who: null },
    400
  );
  assert.match(doc.head ?? '', /· Fri Dec 4, 2026$/);
});

test('the clock wins over a day the user names, and is said first', () => {
  assert.match(TODAY_RULE, /names a day or a time of day this line does not fit/);
  assert.match(TODAY_RULE, /keep what is still ahead today/);
});

test('what Uuli holds that bears on a request is raised first, in a chat and in a draft', async () => {
  assert.match(KNOWN_RULE, /safety warning first of all/);
  assert.match(KNOWN_RULE, /an amount or count that differs/);
  assert.match(WRITE_LIMITS_RULE, /check_lines/);
  assert.doesNotMatch(WRITE_LIMITS_RULE, /Before you send:/, 'said from state, never by the AI');
  assert.match(WRITE_LIMITS_RULE, /exact one a line gives/);
  const built = await chatPrompt({ question: 'Should I leave the van pads till January?' });
  assert.ok(built.system.includes(KNOWN_RULE), 'a chat answer carries the rule');
});

test('a habit, a usual time and a file are facts only a line can give', () => {
  assert.match(SOURCE_RULE, /a habit or a usual time/);
  assert.match(FACTS_RULE, /A file in their folders says only that the file is there/);
  assert.match(FACTS_RULE, /only lines dated in that time that show them doing it/);
});
