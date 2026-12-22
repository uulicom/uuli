// The stream goes straight to live subscribers. Only replay fields consumed by
// answer extraction, tool accounting, error classification and usage survive.
type Event = Record<string, unknown>;
function obj(value: unknown): Event {
  return value && typeof value === 'object' ? (value as Event) : {};
}
function reduced(e: Event): Event | undefined {
  const { type } = e;
  if (type === 'item.completed') {
    const i = obj(e.item),
      r = obj(i.result);
    if (i.type === 'agent_message')
      return i.phase === 'commentary' ? undefined : { type, item: { type: i.type, text: i.text } };
    if (!['mcp_tool_call', 'command_execution', 'web_search'].includes(String(i.type))) return;
    return {
      type,
      item: {
        id: i.id,
        type: i.type,
        status: i.status,
        server: i.server,
        tool: i.tool,
        error: !!i.error,
        result: { isError: r.isError, is_error: r.is_error }
      }
    };
  }
  if (type === 'assistant' || type === 'user') {
    const blocks = obj(e.message).content;
    if (!Array.isArray(blocks)) return;
    const content: Event[] = [];
    for (const b of blocks.map(obj)) {
      if (b.type === 'text') content.push({ type: b.type, text: b.text });
      if (b.type === 'tool_use') content.push({ type: b.type, name: b.name, id: b.id });
      if (b.type === 'tool_result')
        content.push({ type: b.type, tool_use_id: b.tool_use_id, is_error: b.is_error });
    }
    if (content.length) return { type, message: { content } };
  }
  if (type === 'system' && e.subtype === 'api_retry') return { type, subtype: e.subtype };
  if (type === 'thread.started') return { type };
  if (type === 'error' || type === 'turn.failed' || e.is_error || e.error) return e;
}

export class DriverSummary {
  private lines: string[] = [];
  private bytes = 0;
  private final = '';
  private overflow = false;
  private delta = '';
  private hasCompleteText = false;
  add(event: Event) {
    if (event.type === 'result' || event.type === 'turn.completed') {
      this.final = JSON.stringify(event);
      return;
    }
    if (this.overflow) return;
    if (event.type === 'stream_event') {
      const delta = obj(obj(event.event).delta);
      if (!this.hasCompleteText && delta.type === 'text_delta' && typeof delta.text === 'string') {
        if (this.delta.length + delta.text.length > 2000000) this.overflow = true;
        else this.delta += delta.text;
      }
      return;
    }
    const compact = reduced(event);
    if (!compact) return;
    if (
      compact.type === 'assistant' &&
      (obj(compact.message).content as Event[]).some((b) => b.type === 'text' && b.text)
    ) {
      this.hasCompleteText = true;
      this.delta = '';
    }
    const line = JSON.stringify(compact);
    this.bytes += Buffer.byteLength(line);
    if (this.bytes > 8 * 1024 * 1024 || this.lines.length >= 32768) {
      this.overflow = true;
      return;
    }
    this.lines.push(line);
  }
  stdout() {
    // Don't silently turn partial tool accounting or a cut-off answer into success.
    if (this.overflow) throw Error('Provider turn exceeded the retained answer budget.');
    return [
      ...this.lines,
      ...(this.delta
        ? [
            JSON.stringify({
              type: 'assistant',
              message: { content: [{ type: 'text', text: this.delta }] }
            })
          ]
        : []),
      this.final
    ].join('\n');
  }
}
