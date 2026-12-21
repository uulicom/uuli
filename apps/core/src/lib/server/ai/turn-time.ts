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

  private pauses = 0;
  private commands = new Set<string>();
  private readonly native: boolean;
  constructor(now = () => performance.now(), native = false) {
    this.native = native;
    this.now = now;
  }
  start(startupMs: number, expire: () => void) {
    this.startedAt = this.now();
    const check = () => {
      if (this.finished) return;
      // A live provider can be silent throughout a long foreground build.
      // Resume the ordinary silence limit after the last command ends.
      if (this.commands.size || this.pauses) this.activity('tool');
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
  // Parallel tool calls can each be waiting on a card or a bounded local action.
  pauseIdle() {
    this.pauses++;
    let resumed = false;
    return () => {
      if (resumed) return;
      resumed = true;
      this.pauses--;
      this.activity('tool');
    };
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
    if (this.native) {
      const item = e.item as { type?: string; id?: string } | undefined;
      if (item?.type === 'command_execution' && item.id) {
        if (e.type === 'item.started') this.commands.add(item.id);
        if (e.type === 'item.completed') this.commands.delete(item.id);
      }
      const blocks = (e.message as { content?: unknown })?.content;
      if (Array.isArray(blocks))
        for (const block of blocks) {
          if (
            e.type === 'assistant' &&
            block?.type === 'tool_use' &&
            block.name === 'Bash' &&
            block.id
          )
            this.commands.add(block.id);
          if (
            e.type === 'user' &&
            block?.type === 'tool_result' &&
            this.commands.delete(block.tool_use_id)
          )
            this.activity('tool');
        }
      if (e.type === 'turn.completed' || e.type === 'result') this.commands.clear();
    }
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
