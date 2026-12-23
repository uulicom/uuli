// What is settled in one chat counts in every later chat (eval 11, gap 3.2). One throwaway memory
// and a stand-in AI. Every person, place and message here is made up.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';
import { DAY_MS, type AccessChoice } from '@uuli/contract';
import { useEmbedder, useReactor } from '@uuli/models';
import type { CliRun } from '../src/lib/server/ai/run.ts';
import { type FakeAnswer, fakeCli } from './fake-cli.ts';
import { axis } from './fake-embed.ts';
import { useThrowawayHome } from './home.ts';

const root = useThrowawayHome('other-chats', { closeMemory: true });

// Every text points the same way, so the newest lines come first.
const same = async (texts: string[]) => texts.map(() => axis(0));
before(() => useEmbedder(same));
after(() => useEmbedder(null));

const { memory } = await import('@uuli/memory');
const { useCliRunner } = await import('../src/lib/server/ai/run.ts');
const { SYSTEM } = await import('../src/lib/server/ask.ts');
const { readChat, searchChats } = await import('../src/lib/server/live/chats.ts');
const { createChat, getChat, say } = await import('../src/lib/server/chats.ts');
const { OTHER_CHATS, OTHER_CHATS_HEADING, OTHER_CHATS_RULE, answerPieces, laidOut } =
  await import('../src/lib/server/chat/other-chats.ts');
const { whenSaid } = await import('../src/lib/server/chat/when-said.ts');
const { toldWhen } = await import('../src/lib/server/recall/truth-lines.ts');
const { passagePart } = await import('../src/lib/server/passages/part.ts');
const { LATEST_WORD_RULE } = await import('../src/lib/server/answer-rules.ts');

const db = (await memory()).db;

/** How the stand-in AI answers the next question. */
let reply: (run: CliRun) => FakeAnswer = () => ({ text: 'Fine.' });
/** The prompt of every question a chat asked its AI, in order. */
let asked: string[] = [];
const fake = fakeCli((run) => {
  if (!run.args.includes('-p')) return { stdout: '' };
  if (run.input.includes('Question:') || run.input.includes('What they want written:'))
    asked.push(run.input);
  return reply(run);
});

/** The part of a prompt under the other chats' heading, up to the conversation. */
const otherPart = (prompt: string): string => {
  const at = prompt.indexOf(`${OTHER_CHATS_HEADING}:`);
  if (at < 0) return '';
  const end = prompt.indexOf('The conversation so far', at);
  const q = prompt.indexOf('Question:', at);
  return prompt.slice(at, end > at ? end : q > at ? q : undefined);
};

describe('what is said in one chat reaches the next', () => {
  before(async () => {
    useCliRunner(fake.runner);
    useReactor(async () => null);
    const agent = { cli: 'claude' as const, profileDir: join(root, 'profile') };
    mkdirSync(agent.profileDir, { recursive: true });
    await (
      await memory()
    ).setSetting('access', {
      aiReadsText: true,
      sources: {},
      folders: [],
      agent
    } satisfies AccessChoice);
  });
  after(() => useCliRunner(null));

  beforeEach(async () => {
    for (const t of ['chat_messages', 'chats']) await db.query(`delete from ${t}`);
    reply = () => ({ text: 'Fine.' });
    asked = [];
  });

  test('earlier chats attribute the actual AI per answer, even across switches', async () => {
    const chat = await createChat({});
    for (const [i, [provider, model]] of [
      ['claude', 'opus'],
      ['codex', 'gpt-5.4'],
      ['ollama', 'canary-private'],
      ['agy', 'gemini-4-neon-high']
    ].entries()) {
      await db.query(
        `insert into chat_messages (id, chat_id, role, text, trail, failed)
         values ($1,$2,'uuli','Stoneware cycle',$3::jsonb,$4)`,
        [
          'step-' + i,
          chat.id,
          JSON.stringify({ steps: [{ kind: 'ask', provider, model }] }),
          i === 3
        ]
      );
    }
    for (const r of [
      await searchChats({ query: 'stoneware' }, null, new Date()),
      await readChat({ id: chat.id }, null, new Date())
    ]) {
      assert.match(r.lines[0].text, /Answered by Claude \(opus\), Codex \(gpt-5\.4\), Ollama/);
      assert.match(
        r.lines.find((l) => l.cite.endsWith('#step-1'))?.passage?.head ?? '',
        /Answered by Codex \(gpt-5\.4\)/
      );
      assert.doesNotMatch(JSON.stringify(r), /canary|gemini|Antigravity/);
    }
  });

  test('a move told in one chat is in a later chat, stamped with when it was said', async () => {
    const a = await createChat({});
    await say(a.id, 'Kit moved the Brindle review to Monday 10am, so Friday evening is free.');
    const b = await createChat({});
    await say(b.id, 'Put pottery on my calendar for Friday evening.');

    assert.equal(otherPart(asked.at(-1)!), '');
    const { lines } = await readChat({ id: a.id }, b.id, new Date());
    const move = lines.find(
      (l) => l.cite.includes('#') && l.passage?.passage.includes('Kit moved the Brindle review')
    );
    assert.ok(move?.passage?.mine, 'the user said this');
    assert.match(move.passage.head ?? '', /today/);
  });

  test("Uuli's own steps from another chat come, marked as not a source", async () => {
    const a = await createChat({});
    reply = () => ({
      text: 'Right now:\n1. Freeze the card in the Fernbank app.\n2. Ring Fernbank on the number on the back of your card.\n\nUsed: none'
    });
    await say(a.id, 'I typed my card into a fake parcel site. What do I do?');
    reply = () => ({ text: 'Fine.' });
    const b = await createChat({});
    await say(b.id, 'What were the other steps you gave me for the card?');

    assert.equal(otherPart(asked.at(-1)!), '');
    const { lines } = await readChat({ id: a.id }, b.id, new Date());
    const replyLine = lines.find((l) => l.passage?.passage.includes('Ring Fernbank'));
    assert.ok(replyLine?.passage?.message && !replyLine.passage.mine, 'Uuli said this');
    assert.ok(lines.some((l) => l.passage?.mine && l.passage.passage.includes('fake parcel site')));
  });

  test('a choice made while drafting reaches a later draft', async () => {
    const a = await createChat({});
    await say(a.id, 'Draft a text to Rhea: we are going with peonies for the arch, not lilies.');
    const b = await createChat({});
    await say(b.id, 'Draft a WhatsApp to Rhea catching her up on the flowers.');

    const last = asked.at(-1)!;
    assert.match(last, /Question: Draft a WhatsApp to Rhea/);
    assert.equal(otherPart(last), '');
    const { lines } = await readChat({ id: a.id }, b.id, new Date());
    assert.ok(
      lines.some(
        (l) =>
          l.passage?.mine &&
          l.passage.passage.includes('we are going with peonies for the arch, not lilies')
      )
    );
  });

  test('a chat older than the window does not come, and a later line is never read', async () => {
    const old = await createChat({});
    const at = new Date(Date.now() - (OTHER_CHATS.days + 2) * DAY_MS).toISOString();
    await db.query(
      `insert into chat_messages (id, chat_id, role, text, created_at) values ('old-1', $1, 'you', $2, $3)`,
      [old.id, 'The Okafor quote was 900 pounds.', at]
    );
    const later = new Date(Date.now() + DAY_MS).toISOString();
    await db.query(
      `insert into chat_messages (id, chat_id, role, text, created_at) values ('later-1', $1, 'you', $2, $3)`,
      [old.id, 'Book the Tamsin call for Thursday.', later]
    );
    const b = await createChat({});
    await say(b.id, 'How much was the quote?');

    const prompt = asked.at(-1)!;
    assert.ok(!prompt.includes('Okafor'), 'a line from before the window');
    assert.ok(!prompt.includes('Tamsin'), 'a line after now');
  });

  test('the chat is told to use them and never to say it cannot see another chat', () => {
    assert.ok(SYSTEM.includes(OTHER_CHATS_RULE));
    assert.ok(!/You see only this conversation/.test(SYSTEM));
    assert.match(OTHER_CHATS_RULE, /Never say you cannot see another chat/);
    assert.match(LATEST_WORD_RULE, /after a message is newer than that message/);
  });

  test('a message the AI noted nothing from adds no note', async () => {
    const a = await createChat({});
    await say(a.id, 'I work weekend shifts at Hollin Books. What is on Saturday?');
    const chat = await getChat(a.id);
    const mine = chat!.messages.find((m) => m.role === 'you')!;
    assert.equal((mine.noted ?? []).length, 0);
  });
});

describe('lines say when they were said', () => {
  const now = new Date(2026, 11, 3, 19, 30);

  test('today and yesterday with the time, the week with the day, then how long ago', () => {
    assert.equal(whenSaid(new Date(2026, 11, 3, 19, 15), now), 'today, 7:15 PM');
    assert.equal(whenSaid(new Date(2026, 11, 2, 9, 0), now), 'yesterday, 9 AM');
    assert.equal(whenSaid(new Date(2026, 10, 30, 9, 0), now), 'Mon 30 Nov, 9 AM');
    assert.equal(toldWhen(new Date(2026, 10, 30, 9, 0), now), 'Mon 30 Nov, 9 AM');
    assert.equal(toldWhen(new Date(2026, 10, 10, 9, 0), now), '3 weeks ago');
  });

  test("a message's heading has its time, so a later told line reads as newer", () => {
    const at = new Date(2026, 11, 3, 16, 27);
    const message = passagePart(
      {
        kind: 'message',
        title: 'Messages, with Kit',
        text: 'Moved to Friday',
        at,
        from_me: false,
        who: 'Kit'
      },
      400
    );
    assert.match(message.head ?? '', /Dec 3, 2026, 4:27 PM/);
    const page = passagePart(
      { kind: 'page', title: 'A page', text: 'Words', at, from_me: false, who: null },
      400
    );
    assert.match(page.head ?? '', /Dec 3, 2026(?!,)/);
  });

  test('the newest lines stay when there is too much, and each chat keeps its order', () => {
    const t = (h: number) => new Date(2026, 11, 3, h, 0);
    const long = 'x'.repeat(OTHER_CHATS.chars - 10);
    const turns = laidOut(
      [
        { chat: 'a', role: 'you', text: long, at: t(9), seq: 0 },
        { chat: 'b', role: 'you', text: 'Second, newer.', at: t(11), seq: 0 },
        { chat: 'b', role: 'uuli', text: 'An answer piece here.', at: t(12), seq: 1 }
      ],
      now
    );
    assert.deepEqual(
      turns.map((x) => x.text),
      ['Second, newer.', 'An answer piece here.']
    );
    assert.match(
      turns[1].lead ?? '',
      /^In another chat \(today, 12 PM\), you \(Uuli\) said, not a source: $/
    );
  });

  test("an answer's pieces leave headings and the Used line out", () => {
    assert.deepEqual(
      answerPieces(
        '**Tonight:**\n1. Freeze the card in the app.\n- Ring the bank on the number.\nUsed: 3'
      ),
      ['Freeze the card in the app.', 'Ring the bank on the number.']
    );
  });
});
