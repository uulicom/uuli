import { watchDecisions } from '../decision-time.ts';

// Interactive chat ends on completion, disconnect, revocation or Stop.
// Only background workers opt into a limit on silence, never total duration.
export const WORKER_SILENCE_MS = 240_000;
type Activity = 'accepted' | 'tool' | 'output';
export class TurnTime {
  private last?: { at: number; kind: Activity };
  private startedAt = 0;
  private finished = false;
  private idle = 0;
  private readonly now: () => number;
  private pauses = 0;
  private commands = new Set<string>();
  private timer?: ReturnType<typeof setTimeout>;
  private expire?: () => void;
  private idleErrors = 0;

  private unregister?: () => void;
  private readonly scope?: string;
  readonly idleLimitMs?: number;
  constructor(now = () => performance.now(), idleLimitMs?: number, scope?: string) {
    this.scope = scope;
    this.idleLimitMs = idleLimitMs;
    this.now = now;
  }
  start(expire?: () => void) {
    this.startedAt = this.now();
    if (this.idleLimitMs && expire && !this.finished) {
      if (this.scope) this.unregister = watchDecisions(this.scope, () => this.pauseIdle());
      this.expire = expire;
      this.check();
    }
  }
  // One timer per worker, not one per token. Tool completion starts a fresh window.
  private check = () => {
    if (!this.expire || !this.idleLimitMs) return;
    clearTimeout(this.timer);
    const elapsed = this.now() - (this.last?.at ?? this.startedAt);
    const remaining = this.busy ? this.idleLimitMs : this.idleLimitMs - elapsed;
    if (remaining <= 0 || (this.idleErrors > 1 && !this.busy)) {
      const expire = this.expire;
      this.stop();
      expire();
      return;
    }
    this.timer = setTimeout(this.check, Math.ceil(remaining));
    this.timer.unref();
  };
  get busy() {
    return !this.finished && (this.pauses > 0 || this.commands.size > 0);
  }
  // Parallel tool calls can each be waiting on a card or a bounded local action.
  pauseIdle() {
    this.pauses++;
    let resumed = false;
    return () => {
      if (resumed) return;
      resumed = true;
      this.pauses--;
      this.activity('tool');
      if (this.idleErrors > 1) this.check();
    };
  }
  stop() {
    if (this.finished) return;
    this.finished = true;
    this.unregister?.();
    clearTimeout(this.timer);
    this.expire = undefined;
    this.idle =
      this.pauses || this.commands.size
        ? 0
        : Math.max(0, Math.round(this.now() - (this.last?.at ?? this.startedAt)));
  }
  activity(kind: Activity) {
    if (!this.finished && (kind !== 'accepted' || !this.last)) this.last = { at: this.now(), kind };
  }
  event(e: Record<string, unknown>) {
    if (this.finished) return;
    if (e.type === 'agy.stream' && e.reason === 'idle') {
      if (++this.idleErrors > 1) this.check();
      return;
    }
    const item = e.item as { type?: string; id?: string } | undefined;
    const tool =
      item?.type &&
      [
        'command_execution',
        'mcp_tool_call',
        'web_search',
        'file_change',
        'image_generation',
        'image_view',
        'sleep',
        'sub_agent',
        'dynamic_tool_call'
      ].includes(item.type);
    if (tool && item.id) {
      if (e.type === 'item.started') this.commands.add(item.id);
      if (e.type === 'item.completed') this.commands.delete(item.id);
    }
    const blocks = (e.message as { content?: unknown })?.content;
    if (Array.isArray(blocks))
      for (const block of blocks) {
        if (e.type === 'assistant' && block?.type === 'tool_use' && block.id)
          this.commands.add(block.id);
        if (
          e.type === 'user' &&
          block?.type === 'tool_result' &&
          this.commands.delete(block.tool_use_id)
        )
          this.activity('tool');
      }
    if (e.type === 'turn.completed' || e.type === 'result') this.commands.clear();
    const part = e.event as
      | { type?: string; delta?: { text?: unknown; thinking?: unknown; partial_json?: unknown } }
      | undefined;
    if (e.type === 'turn.started' || (e.type === 'stream_event' && part?.type === 'message_start'))
      this.activity('accepted');
    if (
      e.type === 'stream_event' &&
      part?.type === 'content_block_delta' &&
      [part.delta?.text, part.delta?.thinking, part.delta?.partial_json].some(
        (v) => typeof v === 'string' && v.length > 0
      )
    )
      this.activity('output');
    if (e.type === 'assistant' && Array.isArray((e.message as { content?: unknown })?.content))
      this.activity('output');
    if (e.type === 'item.started' || e.type === 'item.completed' || e.type === 'item.updated') {
      const type = item?.type;
      if (type === 'agent_message' || type === 'reasoning' || type === 'plan')
        this.activity('output');
      if (tool && (type !== 'dynamic_tool_call' || e.type === 'item.completed'))
        this.activity('tool');
    }
    if (this.idleErrors > 1 && !this.busy) this.check();
  }
  metrics() {
    return {
      idleMs: this.idle,
      lastActivity: this.last?.kind ?? ('none' as const)
    };
  }
}
