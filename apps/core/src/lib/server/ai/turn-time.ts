// Interactive chat ends on completion, disconnect, revocation or Stop.
// Measure silence without imposing a deadline on the provider.
type Activity = 'accepted' | 'tool' | 'output';
export class TurnTime {
  private last?: { at: number; kind: Activity };
  private startedAt = 0;
  private finished = false;
  private idle = 0;
  private readonly now: () => number;
  private pauses = 0;
  private commands = new Set<string>();
  constructor(now = () => performance.now()) {
    this.now = now;
  }
  start() {
    this.startedAt = this.now();
  }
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
    };
  }
  stop() {
    if (this.finished) return;
    this.finished = true;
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
    const item = e.item as { type?: string; id?: string } | undefined;
    if (
      item?.type &&
      [
        'command_execution',
        'mcp_tool_call',
        'web_search',
        'file_change',
        'dynamic_tool_call'
      ].includes(item.type) &&
      item.id
    ) {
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
      lastActivity: this.last?.kind ?? ('none' as const)
    };
  }
}
