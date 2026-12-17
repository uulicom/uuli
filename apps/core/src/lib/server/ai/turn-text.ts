// A streamed text answer: every text the AI wrote in the whole turn the AI app printed, never its
// last message alone. A tool call ends a message, so the last message is not the answer. A chat
// asks for a declared shape instead, and shows its answer field as it streams (`answerSoFar`,
// docs/decisions/2026-12-09_a-chat-answer-is-a-declared-shape.md).

/** One step of a turn, in order: text the AI wrote, or a tool's result coming back to it. */
export type TurnStep = { text: string } | { tool: string };

/** Whether a text says anything: a letter or a digit. */
export function hasBody(text: string): boolean {
  return /[\p{L}\p{N}]/u.test(text);
}

/**
 * The answer of a turn: every text the AI wrote in it, in order, while it streams and once it
 * ends. Nothing it wrote is dropped: in eval 17 the AI wrote its answer, read once more, and wrote
 * a closing line, and cutting at the last read showed only "I've put Tuesday together above".
 * The AI is told to do every lookup before it writes (`lookupRule` in `ask.ts`).
 */
export function turnText(steps: readonly TurnStep[]): string {
  return steps.flatMap((s) => ('text' in s && s.text.trim() ? [s.text.trim()] : [])).join('\n\n');
}

/**
 * The steps of a turn from the app's printed events, Claude's `stream-json` or Codex's `--json`,
 * read the same way while it streams and once it ends. Claude's text comes from its deltas when it
 * printed them (`--include-partial-messages`), else from its whole messages; never both.
 */
export function turnSteps(events: readonly Record<string, unknown>[]): TurnStep[] {
  const deltas = events.some((e) => e.type === 'stream_event' && !!textDelta(obj(e.event)));
  const names = new Map<string, string>();
  const steps: (TurnStep & { key?: string })[] = [];
  let message = 0;
  for (const e of events) {
    if (e.type === 'stream_event') {
      const ev = obj(e.event);
      if (ev.type === 'message_start') message++;
      const block = obj(ev.content_block);
      if (ev.type === 'content_block_start' && block.type === 'tool_use') nameTool(names, block);
      const piece = deltas ? textDelta(ev) : null;
      if (piece === null) continue;
      const key = `${message}:${String(ev.index)}`;
      const last = steps.at(-1);
      if (last && 'text' in last && last.key === key) last.text += piece;
      else steps.push({ text: piece, key });
      continue;
    }
    if (e.type === 'item.completed') {
      const item = obj(e.item);
      if (
        item.type === 'agent_message' &&
        item.phase !== 'commentary' &&
        typeof item.text === 'string'
      )
        steps.push({ text: item.text });
      else if (item.type === 'mcp_tool_call')
        steps.push({ tool: `mcp__${String(item.server)}__${String(item.tool)}` });
      else if (item.type === 'command_execution' || item.type === 'web_search')
        steps.push({ tool: String(item.type) });
      continue;
    }
    const content = obj(e.message).content;
    if (!Array.isArray(content)) continue;
    for (const c of content.map(obj)) {
      if (e.type === 'assistant' && c.type === 'tool_use') nameTool(names, c);
      if (e.type === 'assistant' && !deltas && c.type === 'text' && typeof c.text === 'string')
        steps.push({ text: c.text });
      if (e.type === 'user' && c.type === 'tool_result')
        steps.push({ tool: names.get(String(c.tool_use_id)) ?? '' });
    }
  }
  return steps.map((s) => ('text' in s ? { text: s.text } : s));
}

/** Whether the events hold a turn to read: Claude's result line, or Codex's thread. */
export function readableTurn(events: readonly Record<string, unknown>[]): boolean {
  return events.some(
    (e) => e.type === 'result' || e.type === 'thread.started' || e.type === 'turn.completed'
  );
}

function textDelta(ev: Record<string, unknown>): string | null {
  if (ev.type !== 'content_block_delta') return null;
  const delta = obj(ev.delta);
  return delta.type === 'text_delta' && typeof delta.text === 'string' ? delta.text : null;
}

function nameTool(names: Map<string, string>, block: Record<string, unknown>): void {
  if (typeof block.id === 'string' && typeof block.name === 'string')
    names.set(block.id, block.name);
}

function obj(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

/** The tool Claude Code fills with a structured answer (`--json-schema`). */
export const SHAPED_TOOL = 'StructuredOutput';

/**
 * The `answer` field of a shaped answer's JSON, read so far: the JSON may be cut anywhere while it
 * streams. Reads the JSON's structure only, never the words. '' while the field has not begun.
 */
export function answerSoFar(json: string): string {
  const key = /"answer"\s*:\s*"/.exec(json);
  if (!key) return '';
  let out = '';
  for (let i = key.index + key[0].length; i < json.length; i++) {
    const c = json[i];
    if (c === '"') return out;
    if (c !== '\\') {
      out += c;
      continue;
    }
    const e = json[i + 1];
    if (e === undefined) return out;
    if (e === 'u') {
      const hex = json.slice(i + 2, i + 6);
      if (!/^[0-9a-fA-F]{4}$/.test(hex)) return out;
      out += String.fromCharCode(parseInt(hex, 16));
      i += 5;
      continue;
    }
    out += ({ n: '\n', t: '\t', r: '\r', b: '\b', f: '\f' } as Record<string, string>)[e] ?? e;
    i += 1;
  }
  return out;
}
