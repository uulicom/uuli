import { json } from '@sveltejs/kit';
import { answerQuestion, type AskInput } from '#lib/server/ask.ts';

/**
 * Talk to Uuli: the question is matched against memory on this Mac, and the
 * closest facts plus who the user is go to the user's own AI for a short
 * spoken answer. Without an AI picked, Uuli says so and asks nothing.
 */
export async function POST({ request }) {
  // Only the fields a caller may set. A `signal` in the body is no AbortSignal, and handed on it
  // would make the AI's run fail; nothing here stops an answer.
  const { question, history, context } = (await request.json()) as Omit<AskInput, 'signal'>;
  // Only saved chat history can attest to providers or connector outcomes.
  const turns = history?.map(({ role, text }) => ({ role, text }));
  return json(await answerQuestion({ question, history: turns, context }));
}
