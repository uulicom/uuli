import { json } from '@sveltejs/kit';
import type { AccessChoice } from '@uuli/contract';
import { memory } from '@uuli/memory';
import { learningMode } from '#lib/server/learned.ts';
import { noticesChoice } from '#lib/server/notify.ts';
import { writingChoice } from '#lib/server/writing/state.ts';

// No account discovery, writing samples or chat history are needed to draw the overview.
export async function GET() {
  const mem = await memory();
  const [access, learning, writing, due] = await Promise.all([
    mem.getSetting<AccessChoice>('access'),
    learningMode(),
    writingChoice(),
    noticesChoice()
  ]);
  return json({
    agent: access?.agent?.cli ?? null,
    learning,
    study: writing.study,
    personalized: writing.corrections.length > 0 || Object.keys(writing.edits).length > 0,
    due: due.on ? due.cap : 0
  });
}
