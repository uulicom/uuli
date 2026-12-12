// Development only: a stand-in for the user's AI app that streams like the real one,
// so a chat's live steps can be seen and screenshotted on a scratch server with invented data and
// no AI is called. `hooks.server.ts` installs it under `vite dev` with UULI_STAND_IN_AI=1; a built
// app never does. It starts no process. Its words are invented.
import { dayOf } from '@uuli/contract';
import { writeFileSync } from 'node:fs';
import { useCliRunner, type CliOut, type CliRun } from './run.ts';

const ANSWER = [
  '**Saturday**',
  '- 10:00 Climbing at the Boulder Barn with Dev',
  '- 19:30 Dinner at Rosa’s',
  '',
  '**Sunday**',
  '- All day: nothing booked, so the garden plan can happen'
].join('\n');

const wait = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => (clearTimeout(t), resolve()), { once: true });
  });

const day = (offset: number) => {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return dayOf(d);
};

/** Claude's stream for the invented answer: it thinks, checks a calendar, then writes. */
function claudeLines(): [number, Record<string, unknown>][] {
  const ev = (event: Record<string, unknown>) => ({ type: 'stream_event', event });
  const input = {
    calendarId: 'primary',
    timeMin: `${day(0)}T00:00:00Z`,
    timeMax: `${day(3)}T00:00:00Z`
  };
  const lines: [number, Record<string, unknown>][] = [
    [300, { type: 'system', subtype: 'init' }],
    [900, ev({ type: 'message_start', message: {} })],
    [50, ev({ type: 'content_block_start', index: 0, content_block: { type: 'thinking' } })],
    [2200, ev({ type: 'content_block_stop', index: 0 })],
    [
      50,
      ev({
        type: 'content_block_start',
        index: 1,
        content_block: {
          type: 'tool_use',
          id: 't1',
          name: 'mcp__claude_ai_Google_Calendar__list_events',
          input: {}
        }
      })
    ],
    [
      300,
      ev({
        type: 'content_block_delta',
        index: 1,
        delta: { type: 'input_json_delta', partial_json: JSON.stringify(input) }
      })
    ],
    [50, ev({ type: 'content_block_stop', index: 1 })],
    [
      1800,
      {
        type: 'user',
        message: {
          content: [
            {
              type: 'tool_result',
              tool_use_id: 't1',
              content: [{ type: 'text', text: JSON.stringify({ events: [{}, {}, {}] }) }]
            }
          ]
        }
      }
    ],
    [600, ev({ type: 'message_start', message: {} })]
  ];
  for (let i = 0; i < ANSWER.length; i += 6)
    lines.push([
      70,
      ev({
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'text_delta', text: ANSWER.slice(i, i + 6) }
      })
    ]);
  return lines;
}

async function answer(run: CliRun): Promise<CliOut> {
  if (run.args[0] === '--help' || run.args[0] === 'features')
    return {
      code: 0,
      stdout: '  --safe-mode  Safe\nhooks stable true\nplugins stable true\n',
      stderr: '',
      timedOut: false
    };
  const asks = run.cli === 'claude' ? run.args.includes('-p') : run.args[0] === 'exec';
  if (!asks) return { code: 0, stdout: '', stderr: '', timedOut: false };
  const delay = Number(process.env.UULI_STAND_IN_PAUSE ?? '1');
  if (run.cli === 'codex') {
    const o = run.args.indexOf('-o');
    await wait(4000 * delay, run.signal);
    if (o >= 0) writeFileSync(run.args[o + 1], ANSWER);
    return { code: run.signal?.aborted ? 143 : 0, stdout: '', stderr: '', timedOut: false };
  }
  let stdout = '';
  for (const [ms, event] of claudeLines()) {
    await wait(ms * delay, run.signal);
    if (run.signal?.aborted) return { code: 143, stdout, stderr: '', timedOut: false };
    const line = JSON.stringify(event);
    stdout += `${line}\n`;
    run.onLine?.(line);
  }
  const result = JSON.stringify({ type: 'result', result: ANSWER, usage: {} });
  run.onLine?.(result);
  return { code: 0, stdout: stdout + result, stderr: '', timedOut: false };
}

/** Every call to the AI app goes to the stand-in. */
export function useStandInAi(): void {
  useCliRunner(answer);
  console.log('uuli: the AI is a stand-in (UULI_STAND_IN_AI=1): nothing is sent');
}
