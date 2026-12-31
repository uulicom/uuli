import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import type { PermitAsk, ProviderQuestion } from '../src/lib/permits/types.ts';
import { useThrowawayHome } from './home.ts';

useThrowawayHome('question-recovery', { scan: true });
const { memory } = await import('@uuli/memory');
const { db } = await memory();
const { markPrivate } = await import('../src/lib/server/chat-privacy.ts');
const {
  answerPermit,
  askQuestions,
  closeChatPermits,
  closePermitCall,
  openPermitCall,
  permitAsks,
  watchPermits
} = await import('../src/lib/server/ai/permits.ts');
const { consumeQuestion, restoreQuestions, saveQuestion } =
  await import('../src/lib/server/ai/recovery.ts');
const { QUESTION_WITHDRAWN } = await import('../src/lib/server/ai/questions.ts');
const questions = [
  {
    id: 'provider-private-id',
    question: 'Which colour?',
    multiple: true,
    choices: [{ label: 'Teal', description: 'Blue green', extra: 'discard-option' }],
    command: 'discard-command'
  }
];

beforeEach(async () => {
  await db.exec(`insert into chats (id,title) values ('one','One'),('two','Two');
    insert into chat_messages (id,chat_id,role,text) values
      ('source','one','you','Pick a colour'), ('assistant','one','uuli','My reply'),
      ('second','two','you','Pick another');`);
});
afterEach(async () => {
  await db.exec('delete from chats');
  closeChatPermits('one');
  closeChatPermits('two');
});
const stored = async () => (await db.query('select * from chat_questions')).rows;
async function live(batch: ProviderQuestion[] = questions) {
  const stop = new AbortController();
  const link = new AbortController();
  let cancelled = false;
  const call = openPermitCall(
    {
      chat: 'one',
      line: 'source',
      scope: 'chat:one',
      where: 'A chat',
      stop: stop.signal,
      cancelQuestion: () => {
        cancelled = true;
        stop.abort();
      }
    },
    [],
    true
  );
  const { promise, resolve } = Promise.withResolvers<PermitAsk>();
  const off = watchPermits((cards) => {
    const found = cards.find((c) => c.questions && !c.recovered);
    if (found) resolve(found);
  });
  let restored = false;
  const reply = askQuestions(call, 'Codex', batch, link.signal, () => {
    restored = true;
  });
  const card = await Promise.race([promise, reply.then(() => assert.fail('live card missing'))]);
  off();
  return { call, card, reply, stop, link, wasRestored: () => restored, cancelled: () => cancelled };
}

test('disconnect restores only projected display words, never the old reply or permission', async () => {
  const { card, call, reply, link, wasRestored } = await live();
  const rows = await stored();
  assert.equal(rows.length, 1);
  const json = JSON.stringify(rows);
  for (const value of [
    card.code,
    card.id,
    call.token,
    'provider-private-id',
    'discard-option',
    'discard-command'
  ])
    assert.equal(json.includes(value), false);
  link.abort();
  assert.equal(await reply, null);
  closePermitCall(call);
  const [restored] = permitAsks();
  assert.ok(wasRestored());
  assert.ok(restored.recovered);
  assert.deepEqual(restored.questions, [
    {
      id: '1',
      question: 'Which colour?',
      multiple: true,
      choices: [{ label: 'Teal', description: 'Blue green' }]
    }
  ]);
  assert.notEqual(restored.code, card.code);
  assert.equal(answerPermit(card.id, card.code, true, undefined, undefined, [['Teal']]), false);
  assert.equal(
    answerPermit(restored.id, restored.code, true, undefined, undefined, [['Teal']]),
    false
  );
  const { id, code } = restored;
  assert.equal(await consumeQuestion(id, card.code, 'one'), false);
  assert.equal(await consumeQuestion(id, code, 'two'), false);
  assert.equal(await consumeQuestion(id, code, 'one', async () => false), false);
  await assert.rejects(
    consumeQuestion(id, code, 'one', async () => {
      throw Error('offline');
    })
  );
  assert.equal(permitAsks()[0], restored);
  let calls = 0;
  const submit = () =>
    consumeQuestion(id, code, 'one', async (shown) => {
      assert.equal(shown, restored);
      calls++;
      return true;
    });
  assert.deepEqual(await Promise.all([submit(), submit()]), [true, false]);
  assert.equal(calls, 1);
  assert.deepEqual(await stored(), []);
  assert.deepEqual(permitAsks(), []);
});

test('restart restores unanswered questions once with a fresh code and allows dismissal', async () => {
  const detail = 'The mobile layout uses this palette.';
  await saveQuestion('source', 'one', 'Workflow', [{ ...questions[0], detail }]);
  await restoreQuestions();
  const [first] = permitAsks();
  assert.equal(first.server, 'Workflow');
  assert.equal(first.questions?.[0].detail, detail);
  assert.equal(first.questions?.[0].question, questions[0].question);
  await restoreQuestions();
  assert.deepEqual(permitAsks(), [first]);
  // Lose the process-local state, leaving the stored row untouched.
  closeChatPermits('one');
  await restoreQuestions();
  const [next] = permitAsks();
  assert.equal(next.id, first.id);
  assert.notEqual(next.code, first.code);
  assert.equal(await consumeQuestion(first.id, first.code, 'one'), false);
  assert.ok(await consumeQuestion(next.id, next.code, 'one'));
  await restoreQuestions();
  assert.deepEqual(permitAsks(), []);
  assert.deepEqual(await stored(), []);
});

test('answer, dismissal, explicit Stop and provider withdrawal remove the stored question', async () => {
  for (const end of ['answer', 'dismiss', 'stop', 'withdraw']) {
    const { card, call, reply, link, stop, cancelled } = await live();
    if (end === 'stop') stop.abort();
    else if (end === 'withdraw') link.abort(QUESTION_WITHDRAWN);
    else
      assert.ok(
        answerPermit(
          card.id,
          card.code,
          end === 'answer',
          undefined,
          undefined,
          end === 'answer' ? [['Teal']] : undefined
        )
      );
    assert.deepEqual(await reply, end === 'answer' ? [['Teal']] : null);
    assert.equal(cancelled(), end === 'dismiss');
    closePermitCall(call);
    await restoreQuestions();
    assert.deepEqual(await stored(), []);
    assert.deepEqual(permitAsks(), []);
  }
});

test('Stop while the disconnected question is being restored wins', async () => {
  const stop = new AbortController();
  const finish = await saveQuestion('source', 'one', 'Claude', questions, stop.signal);
  const restoring = finish!(false);
  stop.abort();
  await restoring;
  assert.deepEqual(permitAsks(), []);
  assert.deepEqual(await stored(), []);
});

test('invalid origin, secrets, private chats and unknown providers are never stored', async () => {
  await saveQuestion('second', 'one', 'Claude', questions);
  await saveQuestion('assistant', 'one', 'Claude', questions);
  await saveQuestion('source', 'one', 'arbitrary tool', questions);
  const secret = { ...questions[0], isSecret: true };
  await saveQuestion('source', 'one', 'Claude', [secret]);
  await markPrivate('one', true);
  await saveQuestion('source', 'one', 'Claude', questions);
  await db.exec(`update chat_messages set rules='[{"act":"made"}]' where id='second'`);
  await saveQuestion('second', 'two', 'Codex', questions);
  assert.deepEqual(await stored(), []);
});

test('a private title change or chat deletion removes the restored card and stored data', async () => {
  const { call, reply } = await live();
  closePermitCall(call);
  assert.equal(await reply, null);
  assert.equal(permitAsks().length, 1);
  await markPrivate('one', true);
  assert.deepEqual(permitAsks(), []);
  assert.deepEqual(await stored(), []);
  await saveQuestion('second', 'two', 'Antigravity', questions);
  await restoreQuestions();
  const [card] = permitAsks();
  await db.exec("delete from chats where id='two'");
  assert.equal(
    await consumeQuestion(card.id, card.code, 'two', async () => assert.fail('deleted chat')),
    false
  );
  assert.deepEqual(permitAsks(), []);
  assert.deepEqual(await stored(), []);
});

test('ACP questions survive a disconnect', async () => {
  await saveQuestion('source', 'one', 'ACP', questions);
  assert.equal((await stored()).length, 1);
  await restoreQuestions();
  assert.equal(permitAsks()[0]?.server, 'ACP');
});
for (const action of ['archive', 'say', 'live'])
  test(action + ' clears stale questions and archive clears handoffs', async () => {
    await saveQuestion('source', 'one', 'Claude', questions);
    await restoreQuestions();
    assert.ok(permitAsks().some((a) => a.recovered));
    if (action === 'archive') {
      const { showHandoff } = await import('#lib/server/ai/permits.ts');
      showHandoff('review', 'one', { tasks: [], provider: 'Claude' });
      const { archiveChats } = await import('#lib/server/chat-folders.ts');
      assert.equal(await archiveChats(['one']), 1);
      assert.ok(!permitAsks().some((c) => c.chat === 'one'));
    } else if (action === 'say') {
      const { useReactor } = await import('@uuli/models');
      useReactor(async () => null);
      const { say } = await import('#lib/server/chats.ts');
      await say('one', 'Try another colour.');
    } else {
      const { call, reply, stop } = await live();
      stop.abort();
      await reply;
      closePermitCall(call);
    }
    assert.equal((await stored()).length, 0);
    assert.ok(!permitAsks().some((a) => a.recovered));
  });
