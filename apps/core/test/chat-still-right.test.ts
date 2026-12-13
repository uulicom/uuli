// What a fix made in a chat bears on (docs/decisions/2026-12-09_a-telling-reaches-everything-it-is-about.md):
// the note tool gives the chat's AI every line Uuli holds on the same ids, numbered, so it settles
// each with its own tool. Nothing is asked by itself under the user's line: the AI was given the
// lines, so no code decides which "Still right?" to show. A line the user's rules hold from the AI
// is asked on their screen, since no AI could settle it. A card's "Not right?", where no AI was
// given them, asks instead (`truth-bind.test.ts`). Every person, place and word here is invented.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';
import type { AccessChoice, ClaimId } from '@uuli/contract';
import { sameUnitVector } from './fake-embed.ts';
import { emptyMemory, useThrowawayHome } from './home.ts';

const root = useThrowawayHome('chat-still-right', { tmp: true });

const { memory } = await import('@uuli/memory');
const { useEmbedder, useMomentReader, useReactor } = await import('@uuli/models');
const { noteThrough, toolThrough } = await import('./tool-notes.ts');
const { keepNotes } = await import('#lib/server/noted.ts');
const { apply } = await import('#lib/server/truth/apply.ts');
const bind = await import('#lib/server/truth/bind.ts');
const { createChat, getChat, say } = await import('#lib/server/chats.ts');
const { useCliRunner } = await import('#lib/server/ai/run.ts');
const { fakeCli } = await import('./fake-cli.ts');

const mem = await memory();

before(() => {
  useEmbedder(sameUnitVector);
  useReactor(async () => null);
  useMomentReader(null);
});
after(() => {
  useEmbedder(null);
  useReactor(null);
  useCliRunner(null);
});
beforeEach(async () => {
  await emptyMemory();
  useCliRunner(null);
});

const BELLS = 'activity:handbells';
const CHAPEL = 'e:p-5eed1e55c0de';

/** One of Uuli's own claims about the user, about `ids`. */
async function uuli(text: string, ids: string[]): Promise<ClaimId> {
  return (
    await apply('test', [
      {
        op: 'add',
        claim: {
          subject: 'self',
          about: ids,
          text,
          source: 'uuli.reveal',
          force: 'states',
          bound: 'sure'
        }
      }
    ])
  ).added[0];
}

/** A chat with one line of the user's, so a note can be kept against it. */
async function userLine(line: string, text: string): Promise<string> {
  const chat = `chat-${line}`;
  await mem.db.query(`insert into chats (id, title) values ($1, 'Handbells')`, [chat]);
  await mem.db.query(
    `insert into chat_messages (id, chat_id, role, text) values ($1, $2, 'you', $3)`,
    [line, chat, text]
  );
  return chat;
}

/** The notes on the user's line as the screen reads them. */
async function notesOn(chat: string) {
  const found = await getChat(chat);
  return found!.messages.find((m) => m.role === 'you')!.noted ?? [];
}

/** A note that fixes one of Uuli's claims, as the chat's answer names it. */
const fixing = (text: string, claim: ClaimId) => ({
  text,
  because: text,
  fixes: [`claim:${claim}`]
});

describe('what a fix made in a chat bears on', () => {
  test('a fix made in a chat asks nothing by itself, and its siblings stand', async () => {
    const wrong = await uuli('You ring handbells at the chapel on Tuesdays.', [BELLS, CHAPEL]);
    const sibling = await uuli('Your handbell set has twelve bells.', [BELLS]);
    const chat = await userLine('l-bells', 'The handbell practice moved to Wednesdays.');

    const [kept] = await keepNotes('l-bells', [
      fixing('Handbell practice is on Wednesdays now.', wrong)
    ]);
    assert.deepEqual(kept.still ?? [], []);
    const [note] = await notesOn(chat);
    assert.equal(note.stillRight, undefined);
    assert.equal((await bind.claimById(sibling))?.status, 'standing');
  });

  test('in a turn, the note tool gives the AI every line the fix bears on, by number', async () => {
    const agent = { cli: 'claude' as const, profileDir: join(root, 'ai-login') };
    mkdirSync(agent.profileDir, { recursive: true });
    await mem.setSetting('learn-chats', true);
    await mem.setSetting('access', {
      aiReadsText: true,
      sources: {},
      folders: [],
      agent
    } satisfies AccessChoice);
    // Both about the chapel's ringers by its thing id: the fix bears on the sibling by that id.
    await uuli('You ring handbells with the harbour choir.', [BELLS, CHAPEL]);
    await uuli('Your handbell case is green felt.', [CHAPEL]);
    const SIBLING = 'Your handbell case is green felt.';

    let told = '';
    const fake = fakeCli(async (run) => {
      if (!run.args.includes('-p')) return { stdout: '' };
      if (run.input.includes('Sentences to check:')) return { text: '' };
      const lines = await toolThrough(run, 'search_memory', { query: 'harbour choir' });
      const n = /\[(\d+)\][^\n]*harbour choir/.exec(lines)?.[1];
      assert.ok(n, 'the fixed claim is a numbered line');
      told = await noteThrough(run, 'I ring handbells with the abbey group now.', {
        because: 'It is the abbey group I ring with, not the harbour choir.',
        fixes: Number(n)
      });
      return { text: 'Got it, the abbey then.' };
    });
    useCliRunner(fake.runner);

    const chat = await createChat({});
    const first = await say(chat.id, 'It is the abbey group I ring with, not the harbour choir.');
    assert.ok(first);
    // The sibling went back to the AI as a numbered line, for it to settle or leave.
    assert.ok(
      told.split('\n').some((l) => /^\[\d+\]/.test(l) && l.includes(SIBLING)),
      'the line the fix bears on is given to the AI by number'
    );
    // Nothing asked under the user's line, and nothing in the answer.
    const [note] = await notesOn(chat.id);
    assert.equal(note.stillRight, undefined);
    assert.ok(!first.reply.text.includes('Still right'));
  });
});
