// How chats and Contacts meet on one person: a WhatsApp chat by its phone number, and a Contacts
// card by the phone numbers and addresses it holds. Every AddressBook here is a fixture in a temp
// home; every name, number and address is made up.
import '../../platform/test/mac-fixtures.ts';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
const { handleKey, identityKey, loadContacts } = await import('../src/messages/read.ts');
import { sqlite, tempHome } from './helpers.ts';

const homes: (() => void)[] = [];
after(() => homes.forEach((cleanup) => cleanup()));

/** A home whose one Contacts source holds these cards and rows, written in the order given. */
function contactsHome(sql: string[]): string {
  const { home, cleanup } = tempHome();
  homes.push(cleanup);
  const db = join(
    home,
    'Library/Application Support/AddressBook/Sources/TEST/AddressBook-v22.abcddb'
  );
  mkdirSync(dirname(db), { recursive: true });
  sqlite(
    db,
    [
      'create table ZABCDRECORD (Z_PK integer primary key, ZFIRSTNAME text, ZLASTNAME text, ZORGANIZATION text);',
      'create table ZABCDPHONENUMBER (Z_PK integer primary key, ZOWNER integer, ZFULLNUMBER text);',
      'create table ZABCDEMAILADDRESS (Z_PK integer primary key, ZOWNER integer, ZADDRESS text);',
      ...sql
    ].join('\n')
  );
  return home;
}

test('a WhatsApp chat with one person meets their phone number on the same key', () => {
  assert.equal(handleKey('15035551234@s.whatsapp.net'), '5035551234');
  assert.equal(handleKey('+1 (503) 555-1234'), '5035551234');
  assert.equal(identityKey('15035551234@s.whatsapp.net'), 'phone:5035551234');
  assert.equal(identityKey('Ana@Example.com'), 'email:ana@example.com');
});

test('a handle that is neither a phone number nor an address links to no one', () => {
  assert.equal(identityKey('Ana Ruiz'), null);
  assert.equal(identityKey('8812345@lid'), null);
});

test('only a phone-shaped handle gives a phone key, so digits in a name never link two people', () => {
  const table: [string, string | null][] = [
    ['+1 (555) 010-2233', 'phone:5550102233'],
    ['555.010.2233', 'phone:5550102233'],
    ['15035551234@s.whatsapp.net', 'phone:5035551234'],
    ['15035551234@c.us', 'phone:5035551234'],
    ['5550102', 'phone:5550102'],
    // An iMessage sender with letters, a business chat, an alert's app and chat name.
    ['Bank2', null],
    ['Shop2', null],
    ['urn:biz:a1b2c3d4-2233445566', null],
    ['Slack:Sam 2', null],
    ['Teams:Q3 2025 planning', null],
    // A short code, and a vanity number, whose letters are not digits.
    ['12345', null],
    ['555010', null],
    ['1-800-FLOWERS', null],
    ['1-800-CONTACTS', null],
    // A Messages group chat's own handle.
    ['chat123456789012345', null],
    ['Ana@Example.com', 'email:ana@example.com']
  ];
  assert.deepEqual(
    table.map(([handle]) => [handle, identityKey(handle)]),
    table
  );
});

test('a Contacts card gives its phone and its email the same card and the card name', async () => {
  const home = contactsHome([
    "insert into ZABCDRECORD values (1, 'Ana', 'Ruiz', null);",
    "insert into ZABCDRECORD values (2, 'Theo', 'Park', null);",
    "insert into ZABCDPHONENUMBER values (1, 1, '+1 503 555 1234');",
    "insert into ZABCDEMAILADDRESS values (1, 1, 'Ana@Example.com');",
    "insert into ZABCDPHONENUMBER values (2, 2, '+1 503 555 9876');"
  ]);
  const contacts = await loadContacts(home);
  const phone = contacts.get('5035551234');
  const email = contacts.get('ana@example.com');
  assert.ok(phone && email);
  assert.equal(phone.name, 'Ana Ruiz');
  assert.equal(email.name, 'Ana Ruiz');
  assert.equal(phone.card, email.card);
  assert.match(phone.card, /^[0-9a-f]{12}$/);
  assert.notEqual(contacts.get('5035559876')?.card, phone.card);
  // Read again, the same card has the same hash.
  assert.deepEqual(await loadContacts(home), contacts);
});

test('a number on two cards goes with the same card whatever order the rows were written in', async () => {
  const cards = [
    "insert into ZABCDRECORD values (1, 'Ana', 'Ruiz', null);",
    "insert into ZABCDRECORD values (2, 'Luis', 'Ruiz', null);"
  ];
  const rows = [
    "insert into ZABCDPHONENUMBER values (1, 1, '+1 503 555 4000');",
    "insert into ZABCDPHONENUMBER values (2, 2, '+1 503 555 4000');"
  ];
  const first = await loadContacts(contactsHome([...cards, ...rows]));
  const second = await loadContacts(contactsHome([...cards.reverse(), ...rows.reverse()]));
  assert.equal(first.get('5035554000')?.name, 'Ana Ruiz');
  assert.equal(second.get('5035554000')?.name, 'Ana Ruiz');
});

test('a full personal name on the same number wins over a one-word card label', async () => {
  const home = contactsHome([
    "insert into ZABCDRECORD values (1, 'Papa', null, null), (2, 'Rui', 'Vale', null);",
    "insert into ZABCDPHONENUMBER values (1, 1, '+1 503 555 5555'), (2, 2, '(503) 555-5555');",
    "insert into ZABCDEMAILADDRESS values (1, 2, 'rui@example.com');"
  ]);
  const cards = await loadContacts(home);
  assert.equal(cards.get('5035555555')?.name, 'Rui Vale');
  assert.deepEqual(cards.get('5035555555'), cards.get('rui@example.com'));
});
