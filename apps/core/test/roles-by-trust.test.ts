// Who someone is to the user, by one matcher: a Messages "Sam Patel" never takes the People page's
// "Sam Jones (sibling)" by first name, and when the People page and what they told Uuli disagree
// the cue says so; no message's words are read for one. Every reader agreeing on the relation slot is `people-roles.property.test.ts`.
// The reveal's people view keeps a person with no name under their handle and counts one person
// across their chat apps. Every name, number and line is invented.
import '../../../packages/platform/test/mac-fixtures.ts';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import type { PassageInput } from '@uuli/memory';
import { useThrowawayHome } from './home.ts';
import { ownAxes } from './fake-embed.ts';

const dir = useThrowawayHome('roles-by-trust', { scan: true, closeMemory: true });

// An invented Photos library: Sam Jones (sibling), Kit Ames and Kit Ono, Ari Lee (partner).
const library = join(dir, 'home', 'Pictures', 'Photos Library.photoslibrary', 'database');
mkdirSync(library, { recursive: true });
execFileSync('/usr/bin/sqlite3', [join(library, 'Photos.sqlite')], {
  input: `create table ZPERSON (Z_PK integer, ZPERSONUUID text, ZFULLNAME text);
create table ZASSET (Z_PK integer, ZDATECREATED real, ZTRASHEDSTATE integer);
create table ZDETECTEDFACE (ZPERSONFORFACE integer, ZASSETFORFACE integer);
insert into ZPERSON values (1, 'p-sam', 'Sam Jones'), (2, 'p-kit-a', 'Kit Ames'),
  (3, 'p-kit-o', 'Kit Ono'), (4, 'p-ari', 'Ari Lee');
insert into ZASSET values (1, 700000000, 0);
insert into ZDETECTEDFACE values (1, 1), (2, 1), (3, 1), (4, 1);`
});

const { memory } = await import('@uuli/memory');
const { useEmbedder } = await import('@uuli/models');
const { nameMatcher } = await import('#lib/server/life/match-names.ts');
const { nameSpeaker, savePeopleSettings } = await import('#lib/server/people.ts');
const { unsettledRoles, cueWords } = await import('#lib/server/life/relations.ts');
const { setRelation } = await import('#lib/server/truth/slots.ts');
const { closePeople } = await import('#lib/server/reveal/close-people.ts');
const { openGate } = await import('#lib/server/gate/index.ts');

before(() => useEmbedder(ownAxes()));
after(() => useEmbedder(null));

const DAY = 86_400_000;
// A sequence of messages a minute apart must stay on one UTC day for the ranking test.
const NOW = new Date().setUTCHours(12, 0, 0, 0);
let n = 0;

/** A kept message passage in a one-to-one chat. */
function line(
  app: 'Messages' | 'WhatsApp',
  conversation: string,
  who: string | null,
  text: string,
  fromMe = false,
  daysAgo = 2
): PassageInput {
  const id = `${app === 'Messages' ? 'imessage' : 'whatsapp'}:${9000 + ++n}`;
  return {
    id: `msg:${id}`,
    source: 'messages',
    kind: 'message',
    item: `messages:${id}`,
    title: `${app}, with ${who ?? 'a one-to-one chat'}`,
    text,
    at: new Date(NOW - daysAgo * DAY - n * 60_000).toISOString(),
    from_me: fromMe,
    who: fromMe ? null : who,
    conversation,
    app
  };
}

beforeEach(async () => {
  const mem = await memory();
  await mem.mergeSetting('access', { photos: true });
  await mem.db.query('delete from passages');
  await mem.db.query('delete from claims');
  await savePeopleSettings({
    about: { 'p-sam': { relationship: 'sibling' }, 'p-ari': { relationship: 'partner' } },
    shareNames: false
  });
});

test('one matcher: a whole name, or a one-word name whose first name only one person has', () => {
  const match = nameMatcher(
    ['Sam Jones', 'Kit Ames', 'Kit Ono', 'Robin', 'Ari Lee'].map((name) => ({ name, value: name }))
  );
  assert.equal(match('Sam Jones'), 'Sam Jones');
  assert.equal(match('sam  jones'), 'Sam Jones');
  assert.equal(match('Sam'), 'Sam Jones', 'one Sam: a first name alone is enough');
  assert.equal(match('Sam Patel'), undefined, 'a surname that differs never matches');
  assert.equal(match('Kit'), undefined, 'two Kits: a first name alone is no one');
  assert.equal(match('Robin Hale'), undefined, 'a one-word known name is not a first name');
  assert.equal(match('Robin'), 'Robin');
});

test('a Messages Sam Patel never takes the People page role of Sam Jones', async () => {
  const speak = await nameSpeaker();
  assert.equal(speak('Sam Patel'), undefined);
  assert.equal(speak('Sam Jones'), 'your sibling');
  assert.equal(speak('Sam'), 'your sibling', 'a contact saved as Sam, the one Sam on People');
  assert.equal(speak('Kit'), undefined);
  // A number is never a name, even with names shared: the gate numbers it.
  await savePeopleSettings({ about: {}, shareNames: true });
  assert.equal((await nameSpeaker())('+15550101234'), undefined);
  assert.equal((await nameSpeaker())('Sam Patel'), 'Sam Patel');
});

// Who someone is to the user is read by the reveal's AI from their words, never by a word list
// here (docs/decisions/2026-12-08_who-someone-is-read-from-their-words.md).
test('message words name no one in code: only a disagreement shows', async () => {
  const mem = await memory();
  await mem.upsertPassages([
    line('WhatsApp', '15550100003@s.whatsapp.net', 'Sam Patel', 'Deadline moved to Friday'),
    line('Messages', '+15550100004', 'Mira Holt', 'Save the date!'),
    line('Messages', '+15550100005', 'Ari Lee', 'Home in 10'),
    line('Messages', '+15550100006', 'Nell Ward', 'Lunch?'),
    line('Messages', '+15550100006', null, 'Off to see my cousin Sam and my cousin Mira', true),
    line('Messages', '+15550100006', null, 'Dinner with my cousin Ari tonight', true)
  ]);
  const cues = await unsettledRoles();
  assert.equal(cues.get('sam patel'), undefined);
  assert.equal(cues.get('mira holt'), undefined);
  assert.equal(cues.get('ari lee'), undefined, 'no sign of a home is read from their words');

  // The People page and what they told Uuli disagree: the cue says so, and names no role.
  await mem.upsertPassages([line('Messages', '+15550100007', 'Sam', 'Boathouse at 6')]);
  await setRelation({ who: 'Sam', relation: 'cousin', from: 'told' });
  const unsure = (await unsettledRoles()).get('sam');
  assert.equal(unsure?.unsure, true);
  assert.match(cueWords(unsure), /disagree, so never name a role/);
});

test('the people view counts one person across Messages and WhatsApp, and keeps a person with no name under their handle', async () => {
  const mem = await memory();
  await mem.upsertPassages([
    // Dana texts on WhatsApp by name and on Messages with no card: one number, one person.
    ...Array.from({ length: 3 }, () =>
      line('WhatsApp', '15550102020@s.whatsapp.net', 'Dana Reyes', 'Ferry at 9?')
    ),
    ...Array.from({ length: 4 }, () => line('Messages', '+1 555 010 2020', null, 'On my way')),
    // Someone with no card at all, who writes most.
    ...Array.from({ length: 9 }, () => line('Messages', '+15550109999', null, 'Pier at noon')),
    line('Messages', '+15550109999', null, 'See you there', true),
    // A group chat is never a person.
    { ...line('WhatsApp', 'group-1@g.us', 'Lou', 'Hi all'), title: 'WhatsApp, in Pier crew' }
  ]);
  const people = await closePeople(mem.db, 'UTC', 8);
  assert.deepEqual(
    people.map((p) => [p.who, p.named, p.apps.sort(), p.n]),
    [
      ['+15550109999', false, ['Messages'], 10],
      ['Dana Reyes', true, ['Messages', 'WhatsApp'], 7]
    ]
  );
  // The reveal's gate numbers the one with no name rather than leaving them out.
  const gate = await openGate('reveal');
  assert.match(gate.name(people[0].who), /^contact \d+$/);
});

test('a regular conversation gets a place ahead of a one-day burst', async () => {
  const mem = await memory();
  await mem.upsertPassages([
    ...[3, 13, 23].map((days) =>
      line('Messages', '+15550100003', 'Kit', 'Ferry at 9?', false, days)
    ),
    ...Array.from({ length: 20 }, () => line('Messages', '+15550100004', 'Ari', 'Pier at noon'))
  ]);
  const [first] = await closePeople(mem.db, 'UTC', 1);
  assert.equal(first.who, 'Kit');
  assert.equal(first.weeks, 3);
});

test('people with the same nickname keep separate roles and the reveal gets a neutral label', async () => {
  const mem = await memory();
  const ids = ['e:p-test-nick-one', 'e:p-test-nick-two'] as const;
  await mem.upsertNodes(
    ids.map((id) => ({ id, type: 'entity', label: 'Sunny', facts: { kind: 'person' } }))
  );
  try {
    await setRelation({ who: ids[0], from: 'told', relation: 'spouse', kind: 'partner' });
    const { openRoles } = await import('#lib/server/truth/relation.ts');
    const roles = await openRoles();
    assert.equal(roles.of(ids[0]).is, 'spouse');
    assert.equal(roles.of(ids[1]).is, null);
    assert.equal(roles.byName('Sunny'), undefined);
    assert.equal((await openGate('reveal')).name('Sunny'), 'a contact');
    await mem.mergeSetting('person-labels', { sunny: 845 });
    const { revealContactNames } = await import('#lib/server/reveal/relations.ts');
    assert.equal((await revealContactNames())['contact 845'], undefined);
  } finally {
    await mem.deleteNodes([...ids]);
  }
});

test('the reveal uses a linked Contacts name ahead of a busy chat nickname and restores it locally', async () => {
  const mem = await memory();
  const id = 'e:p-test-name-preference';
  const phone = '+15550103210';
  const chat = '15550103210@s.whatsapp.net';
  await mem.upsertNodes([
    {
      id,
      type: 'entity',
      label: 'Ari Lee',
      facts: { kind: 'person', handles: [phone], named: { by: 'contacts' } }
    }
  ]);
  try {
    await mem.upsertPassages([
      line('WhatsApp', chat, 'Sunshine', 'On the train'),
      line('WhatsApp', chat, 'Ari Lee', 'At the station'),
      line('Messages', phone, null, 'Home soon', true)
    ]);
    const [p] = await closePeople(mem.db, 'UTC', 8);
    assert.equal(p.who, 'Ari Lee');
    assert.equal(p.n, 3, 'a renamed direct chat still counts both names');
    const gate = await openGate('reveal');
    const label = gate.name(p.who);
    assert.match(label, /^contact \d+ \(your partner\)$/);
    const { revealContactNames } = await import('#lib/server/reveal/relations.ts');
    const names = await revealContactNames();
    assert.equal(names[label.split(' (')[0]], 'Ari Lee');
    assert.equal((await nameSpeaker())('Ari Lee'), 'your partner');
  } finally {
    await mem.deleteNodes([id]);
  }
});
