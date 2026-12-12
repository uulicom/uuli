import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  PAST_TIME,
  calendarDue,
  choiceStands,
  customDue,
  customMin,
  customNote,
  fieldTime,
  fieldValue
} from '../src/lib/keepers/custom-due.ts';
import { dueChoices } from '../src/lib/keepers/types.ts';

// The due picker's own date and time field, as the field writes a time. Every time is local:
// "now" is 13:05 and 30 seconds on Tuesday 24 November 2026.
const NOW = new Date(2026, 10, 24, 13, 5, 30);
const field = (h: number, m: number, day = 24) =>
  `2026-11-${day}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;

test("the field's earliest time is the next whole minute", () => {
  assert.equal(customMin(NOW), '2026-11-24T13:06');
  assert.equal(customMin(new Date(2026, 10, 24, 13, 5, 0)), '2026-11-24T13:06');
  // The next minute can be tomorrow.
  assert.equal(customMin(new Date(2026, 10, 24, 23, 59, 30)), '2026-11-25T00:00');
});

test('a typed time already past sets nothing', () => {
  assert.equal(customDue(field(9, 0), NOW), null);
  assert.equal(customDue(field(13, 4), NOW), null);
  assert.equal(customDue(field(14, 0, 23), NOW), null);
});

test('a time in the current minute counts as past, from its first second', () => {
  assert.equal(customDue(field(13, 5), NOW), null);
  assert.equal(customDue(field(13, 5), new Date(2026, 10, 24, 13, 5, 0)), null);
});

test('the next whole minute is accepted, as the time typed', () => {
  assert.equal(customDue(field(13, 6), NOW), new Date(2026, 10, 24, 13, 6).toISOString());
  assert.equal(customDue(customMin(NOW), NOW), new Date(2026, 10, 24, 13, 6).toISOString());
});

test('a time ahead when typed that has passed by the time Set is pressed sets nothing', () => {
  const typed = field(13, 6);
  assert.ok(customDue(typed, NOW));
  assert.equal(customDue(typed, new Date(2026, 10, 24, 13, 6, 10)), null);
});

test('an empty field or one that does not read as a time sets nothing', () => {
  assert.equal(customDue('', NOW), null);
  assert.equal(customDue('2026-13-40T99:99', NOW), null);
});

test('a day typed with no time sets nothing, never midnight in Greenwich', () => {
  assert.equal(customDue('2026-11-25', NOW), null);
  assert.equal(fieldTime('2026-11-25'), null);
});

test("a date and time field starts at the item's own local minute and reads back as it", () => {
  const nine = new Date(2026, 10, 24, 9, 5, 40);
  assert.equal(fieldValue(nine), '2026-11-24T09:05');
  // Half past midnight is the new date on the field, though the user day is still the last one.
  assert.equal(fieldValue(new Date(2026, 10, 25, 0, 30)), '2026-11-25T00:30');
  assert.equal(fieldTime(fieldValue(nine))?.getTime(), new Date(2026, 10, 24, 9, 5).getTime());
  assert.equal(fieldTime(''), null);
});

// A quick choice is worked out when the picker opens and asked again when it is pressed.
const at = (h: number, m: number, sec = 0) => new Date(2026, 10, 24, h, m, sec);
const fivePm = () => {
  const today = dueChoices(at(16, 59, 50))[0];
  assert.equal(today.iso, at(17, 0).toISOString());
  return today.iso;
};

test('a quick choice built when the picker opened and passed by the time it is pressed sets nothing', () => {
  assert.equal(choiceStands(fivePm(), at(17, 0, 10)), false);
});

test('a quick choice still ahead when pressed is set', () => {
  assert.equal(choiceStands(fivePm(), at(16, 59, 50)), true);
  // From its first second, the minute it names counts as past.
  assert.equal(choiceStands(fivePm(), at(17, 0, 0)), false);
});

test('No date can always be picked', () => {
  assert.equal(choiceStands(null, at(17, 0, 10)), true);
  assert.equal(choiceStands(null, new Date(2099, 0, 1)), true);
});

test('a quick choice inside the current minute does not stand, even seconds ahead', () => {
  assert.equal(choiceStands(at(17, 30, 20).toISOString(), at(17, 30, 10)), false);
  assert.equal(choiceStands(at(17, 30, 20).toISOString(), at(17, 29, 59)), true);
});

test('the field says to pick a time after now only while its time is too early', () => {
  assert.equal(customNote(field(9, 0), NOW), PAST_TIME);
  assert.equal(customNote(field(13, 5), NOW), PAST_TIME);
  assert.equal(customNote(field(13, 5), at(13, 5, 0)), PAST_TIME);
  assert.equal(customNote(field(13, 6), NOW), null);
  assert.equal(customNote('', NOW), null);
  assert.equal(customNote('2026-13-40T99:99', NOW), null);
});

test('a refused quick choice says to pick a time after now', () => {
  assert.equal(customNote('', NOW, true), PAST_TIME);
  assert.equal(customNote(field(9, 0), NOW, true), PAST_TIME);
  assert.equal(customNote('', NOW), null);
});

test('All day keeps the chosen local day, even late tonight', () => {
  const late = new Date(2026, 10, 24, 23, 59, 30);
  assert.equal(calendarDue('2026-11-24', null, late), '2026-11-24');
  assert.equal(calendarDue('2026-11-23', null, late), null);
  assert.equal(calendarDue('2026-11-24', '23:59', late), null);
  assert.equal(calendarDue('2026-11-25', '00:00', late), new Date(2026, 10, 25).toISOString());
  assert.equal(calendarDue('2026-11-25', '', late), null);
  assert.equal(calendarDue('2026-02-29', null, late), null);
});

test('A time skipped in spring cannot silently become a later deadline', () => {
  const zone = process.env.TZ;
  try {
    process.env.TZ = 'America/Los_Angeles';
    const before = new Date(2026, 2, 7);
    assert.equal(calendarDue('2026-03-08', '02:30', before), null);
    assert.equal(calendarDue('2026-03-08', '03:30', before), '2026-03-08T10:30:00.000Z');
  } finally {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  }
});
