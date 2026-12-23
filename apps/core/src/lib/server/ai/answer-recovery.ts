import { memory } from '@uuli/memory';
import type { AccessChoice } from '@uuli/contract';
import { chatTarget } from '../chat-models.ts';
import { say } from '../chats.ts';
import { fullTextAllowed } from '../mcp-grants.ts';
import { record } from '../diagnostics.ts';
import { validReplies } from './questions.ts';
import { consumeQuestion } from './recovery.ts';

// A saved question is context for a new message, never a live tool callback.
// Use the current chat profile and a read-only turn, even in an Auto chat.
export async function answerRecovery(
  id: string,
  code: string,
  chat: string,
  send: boolean,
  selection: unknown
) {
  if (!send && selection !== undefined) return false;
  const ok = await consumeQuestion(
    id,
    code,
    chat,
    send
      ? async (card) => {
          if (!card.questions || card.chat !== chat || !validReplies(card.questions, selection))
            return false;
          const target = await chatTarget(chat);
          const access = await (await memory()).getSetting<AccessChoice>('access');
          if (!target || !(await fullTextAllowed(access, target.agent))) return false;
          const lines = selection.map(
            (values, i) => (selection.length > 1 ? i + 1 + '. ' : '') + values.join(', ')
          );
          const accepted = Promise.withResolvers<boolean>();
          const turn = say(
            chat,
            'Reply to your earlier question' +
              (selection.length === 1 ? '' : 's') +
              '\n' +
              lines.join('\n'),
            {
              target: { ...target, mode: 'plan', autoProject: undefined },
              previousQuestions: card.questions.map((q) =>
                [q.question, q.detail].filter(Boolean).join('\n')
              ),
              onAccepted: () => accepted.resolve(true)
            }
          );
          // Consume only after the chat has written the line and accepted the turn.
          return Promise.race([accepted.promise, turn.then(() => false)]);
        }
      : undefined
  );
  if (ok) record('chat.recovery', { outcome: send ? 'answered' : 'dismissed' });
  return ok;
}
