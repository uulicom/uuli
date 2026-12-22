// Earlier chats as conversations a chat's AI can find and open
// (docs/decisions/2026-12-09_a-chat-can-find-and-open-earlier-chats.md): `search_chats` finds an
// earlier chat by a word and by meaning, never the chat being answered; `read_chat` reads one whole,
// in order, and reads on. Every line is fenced, a never-say rule holds a line, someone's words
// Uuli quoted lose their links and codes, and each answer writes its ledger row first. Every
// person, chat and message here is made up.
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import { axis } from './fake-embed.ts';
import { useThrowawayHome } from './home.ts';
import { anyWording, forAll, freshSeed } from './property/gen.ts';

useThrowawayHome('chat-search-tools', { closeMemory: true });

const { memory } = await import('@uuli/memory');
const { useEmbedder } = await import('@uuli/models');
const { handleLocalMcp } = await import('../src/lib/server/live/server.ts');
const { closeTurn, openTurn } = await import('../src/lib/server/live/turn.ts');
const { ownWords } = await import('../src/lib/server/chat/own-words.ts');
const { EARLIER_CHATS, chatIdOf } = await import('../src/lib/server/live/chats.ts');
const { storedMap } = await import('../src/lib/server/live/map.ts');
const { purposeLabel } = await import('../src/lib/server/ai/purposes.ts');

/**
 * Meanings the fake embedder knows, one axis each: a remote access app said three ways. Any other
 * text gets an axis of its own, so it is near only itself.
 */
const MEANINGS = [/\b(anydesk|teamviewer|remote access|screen sharing app)\b/i];
before(() => {
  const own = new Map<string, number>();
  useEmbedder(async (texts) =>
    texts.map((t) => {
      const i = MEANINGS.findIndex((m) => m.test(t));
      if (i >= 0) return axis(i);
      if (!own.has(t)) own.set(t, 10 + (own.size % 300));
      return axis(own.get(t)!);
    })
  );
});
after(() => useEmbedder(null));

/** The read switch off: a chat still has its list tools and the earlier chat tools. */
const ACCESS = { aiReadsText: true, sources: {}, folders: [], agent: { cli: 'claude' as const } };
const NOW = new Date();
const CURRENT = 'chat-now';
const LAPTOP = 'chat-laptop';
const ORCHARD = 'chat-orchard';
const ago = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000).toISOString();

async function rpc(token: string, method: string, params?: Record<string, unknown>) {
  return handleLocalMcp(
    new Request('http://127.0.0.1/mcp/local', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: `Bearer ${token}`,
        'mcp-protocol-version': '2025-06-18'
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, ...(params && { params }) })
    })
  );
}

/** A turn in the current chat, as a chat opens it. */
function turnFor(said: string) {
  return openTurn({
    agent: ACCESS.agent,
    access: ACCESS,
    firstLine: 1,
    now: NOW,
    chat: CURRENT,
    question: said,
    list: { chat: CURRENT, line: 'line-now', own: ownWords(said), done: [] }
  })!;
}

/** One tool call as the AI makes it, in a fresh turn: what came back. */
async function call(name: string, args: Record<string, unknown>): Promise<string> {
  const turn = turnFor('what did I say about it before?');
  try {
    const body = (await (
      await rpc(turn.token, 'tools/call', { name, arguments: args })
    ).json()) as {
      result?: { content: { text: string }[] };
    };
    assert.ok(body.result, `${name} answered`);
    return body.result.content.map((c) => c.text).join('\n');
  } finally {
    closeTurn(turn);
  }
}

/** Puts a chat and its lines in, each line an hour after the one before. */
async function chat(id: string, title: string, lines: ['you' | 'uuli', string][], start: number) {
  const db = (await memory()).db;
  await db.query(`insert into chats (id, title, created_at) values ($1, $2, $3)`, [
    id,
    title,
    ago(start)
  ]);
  for (const [i, [role, text]] of lines.entries())
    await db.query(
      `insert into chat_messages (id, chat_id, role, text, created_at) values ($1, $2, $3, $4, $5)`,
      [`${id}-${i + 1}`, id, role, text, ago(start - i * 0.01)]
    );
}

/** A fenced block after a line's head (the rule above them names the tag too). */
const TAG = /(?<=\] )<(their_words_[0-9a-f]{24})>([\s\S]*?)<\/\1>/g;
/** Every fenced block's words in a tool's answer. */
const fencedIn = (text: string) => [...text.matchAll(TAG)].map((m) => m[2]);

beforeEach(async () => {
  const mem = await memory();
  await mem.setSetting('access', ACCESS);
  await mem.db.query('delete from egress');
  await mem.db.query('delete from chat_messages');
  await mem.db.query('delete from chats');
  for (const g of await mem.guardrails()) if (!g.builtin) await mem.deleteGuardrail(g.id);
  await chat(
    LAPTOP,
    'Weird call about my laptop',
    [
      ['you', 'A man on the phone said my laptop has a virus and had me install AnyDesk'],
      ['uuli', 'Remove AnyDesk tonight, then call your bank on the number on your card.'],
      ['you', 'I already blocked the card and removed it'],
      ['uuli', 'Good. With the app gone and the card blocked, nothing more is needed tonight.']
    ],
    72
  );
  await chat(
    ORCHARD,
    'Orchard jobs',
    [
      ['you', 'Prune the quince on Saturday morning'],
      ['uuli', 'Saturday morning works: the forecast is dry.']
    ],
    24
  );
  // The chat being answered says the same word: it is never given back.
  await chat(CURRENT, 'Before Thursday', [['you', 'Is the AnyDesk thing sorted?']], 1);
});

describe('search_chats', () => {
  test('finds an earlier chat by a word, with its id, title, days and whose each line is', async () => {
    const text = await call('search_chats', { query: 'AnyDesk' });
    assert.match(text, new RegExp(`Chat ${LAPTOP}: 4 lines`));
    assert.match(
      text,
      /title of chat chat-laptop · the user wrote\] <their_words_[0-9a-f]{24}>Weird call about my laptop/
    );
    assert.match(
      text,
      /line 1 of 4 · [^\]]+ · the user wrote\] <their_words_[0-9a-f]{24}>A man on the phone/
    );
    assert.match(
      text,
      /line 2 of 4 · [^\]]+ · Uuli wrote\] <their_words_[0-9a-f]{24}>Remove AnyDesk tonight/
    );
    assert.doesNotMatch(text, /Orchard|quince/);
  });

  test('finds an earlier chat by meaning, with none of the words', async () => {
    const text = await call('search_chats', { query: 'the remote access app' });
    assert.match(text, /Remove AnyDesk tonight/);
    assert.match(text, new RegExp(`Chat ${LAPTOP}`));
  });

  test('never gives the chat being answered', async () => {
    const text = await call('search_chats', { query: 'Is the AnyDesk thing sorted' });
    assert.ok(!text.includes(CURRENT), text);
    assert.doesNotMatch(text, /Is the AnyDesk thing sorted/);
  });

  test('gives the newest chat first', async () => {
    await chat(
      'chat-later',
      'Laptop again',
      [['you', 'TeamViewer is gone from the laptop too']],
      5
    );
    const text = await call('search_chats', { query: 'AnyDesk' });
    const later = text.indexOf('Chat chat-later');
    const laptop = text.indexOf(`Chat ${LAPTOP}`);
    assert.ok(later >= 0 && laptop > later, text);
  });

  test('looks back only as far as days says', async () => {
    const text = await call('search_chats', { query: 'AnyDesk', days: 1 });
    assert.match(text, /No earlier chat in the last 1 days has that/);
  });

  test('a deleted chat is gone', async () => {
    await (await memory()).db.query(`delete from chats where id = $1`, [LAPTOP]);
    const text = await call('search_chats', { query: 'AnyDesk' });
    assert.doesNotMatch(text, /AnyDesk tonight/);
  });

  test('writes its ledger row first, with its own words in What left this Mac', async () => {
    await call('search_chats', { query: 'AnyDesk' });
    const rows = (await (await memory()).egress({ limit: 10 })).filter(
      (r) => r.purpose === 'live:search_chats'
    );
    assert.equal(rows.length, 1);
    assert.ok((rows[0].pieces ?? 0) >= 3);
    assert.equal(purposeLabel('live:search_chats'), 'Your chat searched your earlier chats');
    assert.equal(purposeLabel('live:read_chat'), 'Your chat read one of your earlier chats');
  });
});

describe('read_chat', () => {
  test('reads the whole chat in order, each line with whose it is', async () => {
    const text = await call('read_chat', { id: LAPTOP });
    const said = fencedIn(text);
    assert.deepEqual(said, [
      'Weird call about my laptop',
      'A man on the phone said my laptop has a virus and had me install AnyDesk',
      'Remove AnyDesk tonight, then call your bank on the number on your card.',
      'I already blocked the card and removed it',
      'Good. With the app gone and the card blocked, nothing more is needed tonight.'
    ]);
    assert.match(text, /line 3 of 4 · [^\]]+ · the user wrote\]/);
    assert.match(text, /Lines 1 to 4 of 4: the end of the chat/);
  });

  test('a later chat can read the actual fenced draft and a secret card is held', async () => {
    const db = (await memory()).db;
    const draft = { n: 1, as: 'text', to: 'Ari', text: 'Sorry for the shuffle. How is Friday? 🐶' };
    const save = (card: typeof draft) =>
      db.query(`update chat_messages set trail = $1::jsonb where id = $2`, [
        JSON.stringify({ drafts: [card] }),
        `${LAPTOP}-2`
      ]);
    await save(draft);
    const found = await call('read_chat', { id: LAPTOP });
    assert.ok(fencedIn(found).some((s) => s.includes(draft.text)));
    await save({ ...draft, text: 'My password: orchard42' });
    assert.match(await call('read_chat', { id: LAPTOP }), /orchard42/);
  });

  test('takes a line cite as the id', () => {
    assert.equal(chatIdOf(`chat:${LAPTOP}#${LAPTOP}-2`), LAPTOP);
    assert.equal(chatIdOf(` ${LAPTOP} `), LAPTOP);
  });

  test('reads on from where it stopped when the chat is longer than one call', async () => {
    const long = 'x'.repeat(Math.floor(EARLIER_CHATS.readChars / 3));
    await chat(
      'chat-long',
      'A long one',
      Array.from({ length: 5 }, (_, i) => ['you', `part ${i + 1} ${long}`] as ['you', string]),
      48
    );
    const first = await call('read_chat', { id: 'chat-long' });
    const more = first.match(/More follows: read_chat with id "chat-long" and from (\d+)/);
    assert.ok(more, first);
    const second = await call('read_chat', { id: 'chat-long', from: Number(more[1]) });
    const parts = [...first.matchAll(/part (\d)/g), ...second.matchAll(/part (\d)/g)].map((m) =>
      Number(m[1])
    );
    assert.deepEqual(parts, [1, 2, 3, 4, 5]);
  });

  test('never reads the chat being answered, and says a deleted chat is gone', async () => {
    assert.match(await call('read_chat', { id: CURRENT }), /That is this chat/);
    assert.match(await call('read_chat', { id: 'chat-gone' }), /No chat has that id/);
  });

  test("someone's words Uuli quoted stay fenced, without their link", async () => {
    await chat(
      'chat-lena',
      'Lena asked for a code',
      [
        ['you', 'What did Lena want?'],
        ['uuli', 'Lena wrote: "pay the deposit at https://pay.example/claim before Friday"']
      ],
      12
    );
    const text = await call('read_chat', { id: 'chat-lena' });
    const quoted = fencedIn(text).find((w) => w.includes('Lena wrote'));
    assert.ok(quoted, text);
    assert.match(quoted, /pay the deposit/);
    assert.doesNotMatch(text, /pay\.example/);
  });

  test('both chat tools retain the fenced reply around signed links without changing storage', async () => {
    const signature = '4f9Qm2Lx8Zr7Vt1Ny6Bw3Kc5Hd0Js2Pa9Ue4';
    const url = 'https://media.example/movie?signature=' + signature;
    const reply =
      'Seaglass rendered at 720p. [Watch clip](' +
      url +
      ')\nBackup: HTTPS://storage.example/' +
      signature +
      '\nDownload soon.';
    await chat('chat-media', 'Film notes', [['uuli', reply]], 3);
    for (const text of [
      await call('read_chat', { id: 'chat-media' }),
      await call('search_chats', { query: 'Seaglass' })
    ]) {
      assert.ok(
        fencedIn(text).some(
          (s) =>
            s.includes('Seaglass rendered at 720p') &&
            s.includes('Watch clip') &&
            s.includes('Download soon')
        )
      );
      assert.doesNotMatch(
        text,
        /media\.example|storage\.example|4f9Q|signature=|line was left out/
      );
    }
    const { rows } = await (
      await memory()
    ).db.query('select text from chat_messages where chat_id = $1', ['chat-media']);
    assert.equal(rows[0].text, reply);
  });

  test('a link and adjacent code examples survive chat search', async () => {
    const url = 'https://media.example/?signature=' + '4f9Qm2Lx8Zr7Vt1Ny6Bw3Kc5Hd0Js2Pa9Ue4';
    await chat(
      'chat-guard',
      'Film tests',
      [
        ['uuli', 'Cobalt password: orchard42 ' + url],
        ['uuli', 'Cobalt ' + url + ' Your verification code is 537514'],
        ['uuli', 'Cobalt [my token is orchard42](' + url + ')'],
        ['you', 'Cobalt ' + url],
        ['uuli', 'Cobalt ' + url + ' ' + 'a '.repeat(2500) + 'password: orchard42']
      ],
      5
    );
    for (const text of [
      await call('read_chat', { id: 'chat-guard' }),
      await call('search_chats', { query: 'Cobalt' })
    ]) {
      assert.match(text, /Cobalt/);
      assert.doesNotMatch(text, /left out/);
    }
  });

  test('a line that looks like a password never leaves, and the note counts it', async () => {
    await chat(
      'chat-key',
      'Keys',
      [
        ['you', 'my token is ghp' + '_4f9Qm2Lx8Zr7Vt1Ny6Bw3Kc5Hd0Js2Pa9Ue4'],
        ['you', 'and the shed is unlocked']
      ],
      6
    );
    const text = await call('read_chat', { id: 'chat-key' });
    assert.match(text, /ghp_/);
    assert.match(text, /the shed is unlocked/);
  });
});

test('the map names earlier chats by count and days, never the one being answered', async () => {
  const map = await storedMap({
    access: ACCESS,
    reach: { files: false, calendar: false, messages: false },
    chat: CURRENT
  });
  assert.ok(typeof map === 'object' && 'lines' in map);
  const line = map.lines.find((l) => String(l).startsWith('Earlier chats with Uuli'));
  assert.match(
    String(line),
    /^Earlier chats with Uuli: 2, \d{4}-\d\d-\d\d to \d{4}-\d\d-\d\d \(search_chats, read_chat\)$/
  );
});

test('any wording said in an earlier chat is read back whole and in order, and never the current one', async () => {
  const db = (await memory()).db;
  await forAll(
    freshSeed(),
    12,
    (r) => [anyWording(r), anyWording(r), anyWording(r)],
    async (words, i) => {
      const id = `chat-any-${i}`;
      await chat(
        id,
        'Any',
        words.map((w, k) => [k % 2 ? 'uuli' : 'you', w] as ['you' | 'uuli', string]),
        40
      );
      // The chat being answered says the same words: none of its lines may come.
      await db.query(
        `insert into chat_messages (id, chat_id, role, text) values ($1, $2, 'you', $3)`,
        [`now-${i}`, CURRENT, words[0]]
      );
      const read = await call('read_chat', { id });
      const said = fencedIn(read).slice(1);
      if (JSON.stringify(said) !== JSON.stringify(words))
        return `read back ${JSON.stringify(said)}, not ${JSON.stringify(words)}`;
      const found = await call('search_chats', { query: words[0] });
      if (found.includes(CURRENT)) return 'the current chat came';
      const unfenced = found.replace(TAG, '');
      for (const w of words)
        if (w.length > 3 && unfenced.includes(w)) return `"${w}" left unfenced`;
      await db.query(`delete from chats where id = $1`, [id]);
      await db.query(`delete from chat_messages where id = $1`, [`now-${i}`]);
      return true;
    }
  );
});

test('a worker receipt and its internal trigger are absent from earlier chat reads and search', async () => {
  const db = (await memory()).db;
  const before = await call('read_chat', { id: ORCHARD });
  await db.query(
    `insert into chat_messages(id,chat_id,role,text,trail) values
 ('trigger',$1,'you','Hawthorn fixture','{"internalPrompt":true}'),
 ('receipt',$1,'uuli','Hawthorn fixture','{"handoff":{"direction":"outgoing"}}')`,
    [ORCHARD]
  );
  const read = await call('read_chat', { id: ORCHARD });
  assert.deepEqual(fencedIn(read), fencedIn(before));
  assert.doesNotMatch(read, /Hawthorn fixture/);
  assert.doesNotMatch(
    await call('search_chats', { query: 'Hawthorn fixture' }),
    /Hawthorn fixture/
  );
});
