// A foreground chat can be quiet between tool calls. Limit silence after the
// provider accepts the turn. Logs, pings and retry notices never renew it.
export const CHAT_IDLE_MS = 15 * 60_000;
type Activity = 'accepted' | 'tool' | 'output';
export class TurnTime {
  private last?: { at: number; kind: Activity };
  private startedAt = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private finished = false;
  private timedOut = false;
  private idle = 0;
  private readonly now: () => number;

  constructor(now = () => performance.now()) {
    this.now = now;
  }
  start(startupMs: number, expire: () => void) {
    this.startedAt = this.now();
    const check = () => {
      if (this.finished) return;
      const remaining =
        (this.last ? this.last.at + CHAT_IDLE_MS : this.startedAt + startupMs) - this.now();
      if (remaining > 0) {
        this.timer = setTimeout(check, Math.ceil(remaining));
        return;
      }
      this.timedOut = true;
      this.stop();
      expire();
    };
    this.timer = setTimeout(check, startupMs);
  }
  stop() {
    if (this.finished) return;
    this.finished = true;
    clearTimeout(this.timer);
    this.idle = Math.max(0, Math.round(this.now() - (this.last?.at ?? this.startedAt)));
  }
  activity(kind: Activity) {
    if (!this.finished && (kind !== 'accepted' || !this.last)) this.last = { at: this.now(), kind };
  }
  event(e: Record<string, unknown>) {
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
      const type = (e.item as { type?: string })?.type;
      if (type === 'agent_message' || type === 'reasoning') this.activity('output');
      if (
        type === 'mcp_tool_call' ||
        type === 'web_search' ||
        type === 'command_execution' ||
        type === 'file_change'
      )
        this.activity('tool');
    }
  }
  metrics() {
    return {
      idleMs: this.idle,
      lastActivity: this.last?.kind ?? ('none' as const),
      ...(this.timedOut ? { deadline: this.last ? ('idle' as const) : ('startup' as const) } : {})
    };
  }
}
