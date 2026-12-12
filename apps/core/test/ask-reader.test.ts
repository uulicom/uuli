// The ask reader decides, on this Mac, whether someone's line asks the user for something, whether
// the user's own line promises something, and whether a line moves a plan or calls it off
// (docs/decisions/2026-12-09_uuli-reads-asks-on-the-mac-in-any-language.md). With no AI its read is
// the only reading: with no reader, nothing is found (no word rule stands in,
// docs/decisions/2026-12-09_the-list-reads-no-words-without-your-ai.md). The reader here is a
// stand-in that says what each line holds: the head's own numbers are measured on the hand tests by
// tools/asks/evaluate.ts. Invented people only.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, afterEach, before, test } from 'node:test';
import type { Msg } from '@uuli/funnel';
import { useAskReader, useEmbedder, type AskKind, type AskRead } from '@uuli/models';

const dir = mkdtempSync(join(tmpdir(), 'uuli-ask-reader-'));
process.env.UULI_HOME = join(dir, 'uuli');
process.env.UULI_NO_WATCH = '1';
mkdirSync(process.env.UULI_HOME, { recursive: true });
after(() => rmSync(dir, { recursive: true, force: true }));
afterEach(() => useAskReader(null));

const { candidates, readCandidates } = await import('#lib/server/watch/extract.ts');
const { changeOf } = await import('#lib/server/truth/moved.ts');

let seq = 0;
const line = (text: string, fromMe = false, at = new Date(2026, 11, 7, 9)): Msg => ({
  id: `wa:ask${++seq}`,
  at: at.toISOString(),
  fromMe,
  text,
  app: 'WhatsApp',
  conversation: 'wa:odile',
  conversationName: 'Odile Varga',
  group: false
});
const read = (...kinds: AskKind[]): AskRead => ({
  scores: { ask: 0, promise: 0, moved: 0, called_off: 0 },
  kinds
});
const kindsOf = (text: string, fromMe: boolean, r: AskRead | null) =>
  candidates(line(text, fromMe), r).map((c) => c.kind);

test('with a read, an ask in any language is an ask; with no read, nothing is', () => {
  assert.deepEqual(kindsOf('土曜日に椅子を持ってきてね', false, null), []);
  assert.deepEqual(kindsOf('土曜日に椅子を持ってきてね', false, read('ask')), ['ask']);
  assert.deepEqual(kindsOf('Fammi sapere entro venerdì se vieni', false, read('ask')), ['ask']);
  // A rhetorical "can you" is none when the reader says so, and none with no reader.
  assert.deepEqual(kindsOf('Can you believe it is snowing again?', false, null), []);
  assert.deepEqual(kindsOf('Can you believe it is snowing again?', false, read()), []);
});

test("with a read, the user's own promise in another language is a promise", () => {
  assert.deepEqual(kindsOf("Je m'en occupe", true, null), []);
  assert.deepEqual(kindsOf("Je m'en occupe", true, read('promise')), ['promise']);
  assert.deepEqual(kindsOf("I'll be at work all day", true, read()), []);
  // Someone else's promise and the user's own ask are nothing for the list, read or not.
  assert.deepEqual(kindsOf("I'll send it over tomorrow morning", false, read('promise')), []);
  assert.deepEqual(kindsOf('Can you send me the photos?', true, read('ask')), []);
});

test('a yes, a done and a maybe are never read from the words with no AI', () => {
  for (const text of ['oui', 'Done', 'ok will do', "I'll try to make it but no promises"])
    assert.deepEqual(kindsOf(text, true, read()), [], text);
});

test('only the read makes an ask of a line from someone else: no word gets one through', () => {
  const pool = [
    'can you send it?',
    'could you please bring the chairs?',
    'please call me',
    "don't forget to sign the form",
    'Tu peux envoyer la facture ?',
    '¿Puedes traer el pan?',
    'Kannst du am Freitag kommen?',
    'need you to fill in the form by eod please'
  ];
  for (const text of pool) {
    assert.deepEqual(kindsOf(text, false, null), [], text);
    assert.ok(!kindsOf(text, false, read()).includes('ask'), `"${text}" with no ask read`);
    assert.ok(!kindsOf(text, false, read('promise', 'moved')).includes('ask'), text);
  }
});

test('readCandidates reads with the reader set, and finds nothing with none', async () => {
  const m = line('ご注文の商品は店頭でお受け取りいただけます。');
  assert.deepEqual(
    (await readCandidates(m)).map((c) => c.kind),
    []
  );
  const seen: string[] = [];
  useAskReader(async (text) => {
    seen.push(text);
    return read('ask');
  });
  assert.deepEqual(
    (await readCandidates(m)).map((c) => c.kind),
    ['ask']
  );
  assert.deepEqual(seen, [m.text]);
});

test('a move or a call-off is the read alone: with no reader, nothing', () => {
  assert.equal(changeOf(null), null);
  assert.equal(changeOf(read()), null);
  assert.equal(changeOf(read('called_off')), 'off');
  assert.equal(changeOf(read('moved')), 'moved');
  // A line that both moves and calls off is a move: it names where the plan went.
  assert.equal(changeOf(read('moved', 'called_off')), 'moved');
});

// The calendar side: a message the reader reads as a move or a call-off is kept as a claim on the
// event its list item is linked to, in a language the patterns do not read.
/** A word-count vector: texts that share words land near each other. */
function wordVector(text: string): number[] {
  const v = new Array<number>(384).fill(0);
  for (const w of text.toLowerCase().match(/\p{L}+|\d+/gu) ?? []) {
    let h = 0;
    for (const ch of w) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    v[h % 384] += 1;
  }
  const n = Math.hypot(...v) || 1;
  return v.map((x) => x / n);
}

test('a move and a call-off the patterns miss are kept on the calendar with the reader', async () => {
  useEmbedder(async (texts) => texts.map(wordVector));
  try {
    const { memory } = await import('@uuli/memory');
    const { messageEvent } = await import('#lib/server/sources/messages.ts');
    const { noticeMovedEvents } = await import('#lib/server/truth/moved.ts');
    const { nodesAsCalendar } = await import('./claims-seed.ts');
    const dec = (d: number, h = 0) => new Date(2026, 11, d, h);
    const now = dec(7, 21);
    await nodesAsCalendar(
      [
        {
          id: 'dentiste',
          label: 'Rendez-vous dentiste',
          at: dec(11, 9).toISOString(),
          facts: { invited: false, minutes: 30 }
        },
        {
          id: 'cena',
          label: 'Cena di venerdì con Giulia',
          at: dec(11, 20).toISOString(),
          facts: { invited: false, minutes: 120 }
        }
      ],
      now
    );
    const said = async (text: string) => {
      const m = { ...line(text, false, dec(7, 8)), sender: 'Odile Varga' };
      await (await memory()).appendEvents([messageEvent(m, m.at)]);
      return { id: m.id, at: m.at, fromMe: false, text };
    };
    const moved = await said('Le rendez-vous dentiste passe à jeudi 15h');
    const off = await said('Scusa, la cena di venerdì con Giulia salta');
    const db = (await memory()).db;
    // The watcher linked each message's list item to its event, by id; the move's item is due
    // Thursday at 3pm.
    for (const [id, m, ev, due] of [
      ['k:dentiste', moved, 'dentiste', dec(10, 15).toISOString()],
      ['k:cena', off, 'cena', null]
    ] as const)
      await db.query(
        `insert into keepers (id, kind, title, who, committed, confidence, title_by, evidence,
                              event_ref, due)
         values ($1, 'plan', 'A plan', 'Odile Varga', true, 'heard', 'them', $2::jsonb, $3, $4)`,
        [id, JSON.stringify([m.id]), `ev:${ev}`, due]
      );
    // With no reader, nothing is read.
    assert.equal(await noticeMovedEvents(db, [moved, off], now), 0);
    useAskReader(async (text) =>
      text.startsWith('Le rendez-vous') ? read('moved') : read('called_off')
    );
    assert.equal(await noticeMovedEvents(db, [moved, off], now), 2);
    const claims = await (await memory()).claims({ slots: ['event.start', 'event.on'] });
    const on = (id: string) => claims.find((c) => c.subject === `event:ev:${id}`);
    assert.equal(on('dentiste')?.slot, 'event.start');
    assert.equal(on('cena')?.slot, 'event.on');
    assert.deepEqual(on('cena')?.value, { on: false });
  } finally {
    useEmbedder(null);
  }
});
