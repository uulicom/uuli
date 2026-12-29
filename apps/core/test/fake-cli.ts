// The one stand-in for the user's AI app in tests. Install its runner with `useCliRunner`; it
// records every run (the exact argv, stdin and agent) and answers the way the real app would:
// Claude prints its JSON result, Codex writes its last message to the file named after `-o`.
import { readFileSync, writeFileSync } from 'node:fs';
import type { AiPurpose } from '../src/lib/server/ai/purposes.ts';
import type { CliOut, CliRun, CliRunner } from '../src/lib/server/ai/run.ts';
import type { SealedRequest } from '../src/lib/server/gate/index.ts';
// A file that installs this runner can see a Codex argv, so it never reads this Mac's /etc/codex.
import './no-codex-system-files.ts';

export interface FakeAnswer {
  /** A structured answer: Claude's `structured_output`, or Codex's `-o` file as JSON. */
  value?: unknown;
  /**
   * A text answer: Claude's `result`, or Codex's `-o` file as is. A chat asks for a shaped answer
   * (`ANSWER_SCHEMA`): there `text` becomes its answer field, with `sources` as its lines.
   */
  text?: string;
  /** A chat's shaped answer: the line numbers it declares it rests on. */
  sources?: number[];
  code?: number;
  timedOut?: boolean;
  /** Printed instead of Claude's JSON result, as `--help` or `features list` print. */
  stdout?: string;
  /** Claude's `usage` block. */
  usage?: Record<string, number>;
  /**
   * Lines the app streams as it works, before its answer (2026-12-05): Claude's stream JSON
   * events before its result line, or Codex's `exec --json` events. Build them with
   * `claudeStream` and `codexStream`.
   */
  stream?: Record<string, unknown>[];
  /** Milliseconds between streamed lines, so a test sees the answer as it is made. */
  pace?: number;
}

/** One tool call in a stand-in stream: its MCP name, what it was given and what it gave back. */
export interface FakeTool {
  name: string;
  input: Record<string, unknown>;
  result: string;
  error?: boolean;
}

/**
 * Claude's stream JSON for an answer that thinks, calls `tools` in its first turn, then writes
 * `text` in its second, in pieces of `piece` characters, as `--include-partial-messages` prints it.
 */
export function claudeStream(opts: {
  tools?: FakeTool[];
  text: string;
  piece?: number;
  think?: boolean;
  /** A chat's shaped answer: the text comes as the answer field of Claude's StructuredOutput call. */
  sources?: number[];
}): Record<string, unknown>[] {
  const ev = (event: Record<string, unknown>) => ({ type: 'stream_event', event });
  const out: Record<string, unknown>[] = [{ type: 'system', subtype: 'init' }];
  const tools = opts.tools ?? [];
  if (tools.length || opts.think) {
    out.push(ev({ type: 'message_start', message: {} }));
    let index = 0;
    if (opts.think) {
      out.push(ev({ type: 'content_block_start', index, content_block: { type: 'thinking' } }));
      out.push(ev({ type: 'content_block_stop', index: index++ }));
    }
    tools.forEach((t, i) => {
      const id = `toolu_${i}`;
      const json = JSON.stringify(t.input);
      out.push(
        ev({
          type: 'content_block_start',
          index,
          content_block: { type: 'tool_use', id, name: t.name, input: {} }
        }),
        ev({
          type: 'content_block_delta',
          index,
          delta: { type: 'input_json_delta', partial_json: json.slice(0, 7) }
        }),
        ev({
          type: 'content_block_delta',
          index,
          delta: { type: 'input_json_delta', partial_json: json.slice(7) }
        }),
        ev({ type: 'content_block_stop', index: index++ }),
        {
          type: 'assistant',
          message: { content: [{ type: 'tool_use', id, name: t.name, input: t.input }] }
        }
      );
    });
    tools.forEach((t, i) =>
      out.push({
        type: 'user',
        message: {
          content: [
            {
              type: 'tool_result',
              tool_use_id: `toolu_${i}`,
              content: [{ type: 'text', text: t.result }],
              ...(t.error ? { is_error: true } : {})
            }
          ]
        }
      })
    );
  }
  out.push(ev({ type: 'message_start', message: {} }));
  const piece = opts.piece ?? 4;
  if (opts.sources) {
    const input = { answer: opts.text, sources: opts.sources };
    const json = JSON.stringify(input);
    out.push(
      ev({
        type: 'content_block_start',
        index: 0,
        content_block: { type: 'tool_use', id: 'toolu_shape', name: 'StructuredOutput', input: {} }
      })
    );
    for (let i = 0; i < json.length; i += piece)
      out.push(
        ev({
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'input_json_delta', partial_json: json.slice(i, i + piece) }
        })
      );
    out.push(ev({ type: 'content_block_stop', index: 0 }), {
      type: 'assistant',
      message: {
        content: [{ type: 'tool_use', id: 'toolu_shape', name: 'StructuredOutput', input }]
      }
    });
    out.push(ev({ type: 'message_stop' }));
    return out;
  }
  out.push(
    ev({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })
  );
  for (let i = 0; i < opts.text.length; i += piece)
    out.push(
      ev({
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'text_delta', text: opts.text.slice(i, i + piece) }
      })
    );
  out.push(ev({ type: 'content_block_stop', index: 0 }), ev({ type: 'message_stop' }));
  return out;
}

/** Codex's `exec --json` events for an answer that reasons, calls `tools`, then answers `text`. */
export function codexStream(opts: { tools?: FakeTool[]; text: string }): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [
    { type: 'thread.started', thread_id: 'thread_0' },
    { type: 'turn.started' },
    { type: 'item.completed', item: { id: 'item_r', type: 'reasoning', text: 'Working it out.' } }
  ];
  (opts.tools ?? []).forEach((t, i) => {
    const [, server, tool] = /^mcp__(.+?)__(.+)$/.exec(t.name) ?? ['', 'tools', t.name];
    const item = { id: `item_${i}`, type: 'mcp_tool_call', server, tool, arguments: t.input };
    out.push(
      { type: 'item.started', item: { ...item, status: 'in_progress', result: null, error: null } },
      {
        type: 'item.completed',
        item: {
          ...item,
          status: t.error ? 'failed' : 'completed',
          result: t.error ? null : { content: [{ type: 'text', text: t.result }] },
          error: t.error ? { message: 'failed' } : null
        }
      }
    );
  });
  out.push(
    { type: 'item.completed', item: { id: 'item_m', type: 'agent_message', text: opts.text } },
    { type: 'turn.completed', usage: { input_tokens: 1, output_tokens: 1 } }
  );
  return out;
}

/** A background chat title call is independent of the conversational turn. */
export function isTitleRequest(run: CliRun) {
  const system = run.chatInput?.system ?? run.args[run.args.indexOf('--system-prompt') + 1];
  return !!system?.includes('concise sidebar title');
}

/** Whether `run` reads what the app can do rather than calling it. */
export const isProbe = (run: CliRun) => run.args[0] === '--help' || run.args[0] === 'features';

/** How a stand-in app answers a read of what it can leave out: with the isolation features of a supported app. */
export const PROBE_ANSWER: CliOut = {
  code: 0,
  stdout: '  --safe-mode  Safe\nhooks stable true\nplugins stable true\n',
  stderr: '',
  timedOut: false
};

/**
 * A read of what the app can leave out (`--help`, `features list`) is not a call. `runs` holds calls
 * only, and `answer` sees only calls unless `answersProbes` says the test answers reads too, so a
 * test's count of calls holds whether the app's own setup is on or off. `all` has both.
 */
export function fakeCli(
  answer: (run: CliRun) => FakeAnswer | Promise<FakeAnswer>,
  { answersProbes = false }: { answersProbes?: boolean } = {}
): {
  runner: CliRunner;
  runs: CliRun[];
  all: CliRun[];
} {
  const runs: CliRun[] = [];
  const all: CliRun[] = [];
  const runner: CliRunner = async (run) => {
    all.push(run);
    if (isProbe(run) && !answersProbes) return PROBE_ANSWER;
    if (!isProbe(run)) runs.push(run);
    const given = await answer(run);
    // A chat asks for its answer as a shape: the fake's text is that shape's answer field.
    const flag = run.cli === 'codex' ? '--output-schema' : '--json-schema';
    const at = run.args.indexOf(flag);
    const schema =
      run.chatInput?.schema ??
      (at < 0
        ? ''
        : run.cli === 'codex'
          ? readFileSync(run.args[at + 1], 'utf8')
          : run.args[at + 1]);
    const shaped = schema.includes('"answer"') && schema.includes('"sources"');
    const a =
      shaped && given.value === undefined && typeof given.text === 'string'
        ? { ...given, value: { answer: given.text, sources: given.sources ?? [] } }
        : given;
    let stdout = a.stdout;
    const streamed = (a.stream ?? []).map((e) => `${JSON.stringify(e)}\n`).join('');
    if (run.cli === 'codex') {
      const o = run.args.indexOf('-o');
      const body = a.value !== undefined ? JSON.stringify(a.value) : a.text;
      if (o >= 0 && body !== undefined) writeFileSync(run.args[o + 1], body);
      // Codex prints its events only when asked to with --json.
      if (run.driver) {
        const stream = a.stream ?? [];
        const final =
          body &&
          !stream.some(
            (e: any) => e.item?.type === 'agent_message' && e.item?.phase !== 'commentary'
          )
            ? JSON.stringify({
                type: 'item.completed',
                item: { type: 'agent_message', id: 'answer', text: body }
              }) + '\n'
            : '';
        stdout ??= streamed + final;
      } else if (run.args.includes('--json')) stdout ??= streamed;
    } else {
      // Claude's stream always prints the AI's own messages before its result line, and the
      // answer is read from them (`turnText`): a text with no stream of its own is one message.
      const message =
        !a.stream && typeof a.text === 'string' && (run.driver || run.args.includes('stream-json'))
          ? `${JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: a.text }] } })}\n`
          : '';
      stdout ??=
        message +
        streamed +
        JSON.stringify({
          type: 'result',
          result: a.text,
          structured_output: a.value,
          usage: a.usage
        });
    }
    stdout ??= '';
    if (run.onLine)
      for (const line of stdout.split('\n')) {
        if (!line.trim()) continue;
        if (a.pace) await new Promise((r) => setTimeout(r, a.pace));
        run.onLine(line);
      }
    // A process stopped for running too long has no exit code, as with the real app.
    const timedOut = a.timedOut ?? false;
    const out: CliOut = { code: a.code ?? (timedOut ? null : 0), stdout, stderr: '', timedOut };
    return out;
  };
  return { runner, runs, all };
}

/**
 * A system text and a prompt sealed by a gate of their own for `exit`, as every caller of `callAi`
 * sends them. Plain strings are Uuli's own words, so the sealed texts are these exactly. The gate
 * is imported here, not at the top, so a file that only installs the runner never loads memory.
 */
export async function sealedAsk<E extends AiPurpose>(
  exit: E,
  system: string,
  prompt: string
): Promise<SealedRequest<E>> {
  const { openGate } = await import('../src/lib/server/gate/index.ts');
  return (await openGate(exit)).seal({ system: [system], prompt: [prompt] });
}
