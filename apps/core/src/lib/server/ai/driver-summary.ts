// The stream goes straight to live subscribers. Only replay fields consumed by
// answer extraction, tool accounting, error classification and usage survive.
type Event = Record<string, unknown>;
function obj(value: unknown): Event {
  return value && typeof value === 'object' ? (value as Event) : {};
}
export const retryReasons = [
  'authentication_failed',
  'oauth_org_not_allowed',
  'account_on_hold',
  'verification_required',
  'billing_error',
  'rate_limit',
  'overloaded',
  'invalid_request',
  'model_not_found',
  'server_error',
  'unknown',
  'max_output_tokens',
  'cloud_credential_error'
] as const;

export function retryDetails(e: Event) {
  const status = e.error_status;
  const reason = retryReasons.find((value) => value === e.error);
  return {
    ...(reason ? { error: reason } : {}),
    ...(status === null ||
    (typeof status === 'number' && Number.isInteger(status) && status >= 400 && status <= 599)
      ? { error_status: status }
      : {})
  };
}

function reduced(e: Event): Event | undefined {
  const { type } = e;
  if (e.event === 'init') return { event: 'init', conversation_id: e.conversation_id };
  if (e.event === 'step_update') {
    const s = obj(e.step_update);
    if (s.step_type !== 'TOOL_CALL') return;
    const params = obj(obj(s.tool_info).parameters);
    return {
      event: 'step_update',
      step_update: {
        step_type: s.step_type,
        step_index: s.step_index,
        state: s.state,
        tool_name: s.tool_name,
        ...(s.tool_name === 'call_mcp_tool'
          ? {
              mcp_server_name: params.ServerName,
              mcp_tool_name: params.ToolName
            }
          : {})
      }
    };
  }
  if (e.event === 'result') {
    const { status, conversation_id, response, usage, duration_seconds } = obj(e.result);
    return {
      event: 'result',
      result: { status, conversation_id, response, usage, duration_seconds }
    };
  }
  if (type === 'item.completed') {
    const i = obj(e.item),
      r = obj(i.result);
    if (i.type === 'plan') return { type, item: { type: i.type, text: i.text } };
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
      if (type === 'assistant' && b.type === 'text') content.push({ type: b.type, text: b.text });
      if (b.type === 'tool_use') content.push({ type: b.type, name: b.name, id: b.id });
      if (b.type === 'tool_result')
        content.push({ type: b.type, tool_use_id: b.tool_use_id, is_error: b.is_error });
    }
    if (content.length) return { type, message: { content } };
  }
  if (type === 'system' && e.subtype === 'api_retry')
    return { type, subtype: e.subtype, ...retryDetails(e) };
  if (type === 'thread.started') return { type };
  if (type === 'result' || type === 'turn.completed') {
    const {
      is_error,
      error,
      result,
      structured_output,
      duration_ms,
      duration_api_ms,
      num_turns,
      total_cost_usd
    } = e;
    // Never keep permission payloads, provider messages or tool data attached to a result.
    const usage = Object.fromEntries(
      Object.entries(obj(e.usage)).filter(
        ([key, n]) => key.endsWith('_tokens') && typeof n === 'number'
      )
    );
    return {
      type,
      is_error,
      error,
      result,
      structured_output,
      duration_ms,
      duration_api_ms,
      num_turns,
      total_cost_usd,
      usage,
      ...(type === 'turn.completed' && e.cancelledPreview === true
        ? { cancelledPreview: true }
        : {}),
      ...(type === 'turn.completed' && e.cancelledPullRequest === true
        ? { cancelledPullRequest: true }
        : {})
    };
  }
  if (type === 'error' || type === 'turn.failed' || e.is_error || e.error) {
    const { is_error, error, message, result } = e;
    return { type, is_error, error, message, result };
  }
}

const limit = 8 * 1024 * 1024;
export class DriverSummary {
  private lines: string[] = [];
  private bytes = 0;
  private overflow = false;
  private delta = '';
  private index: unknown;
  private blocks = 0;

  private retain(event: Event) {
    const line = JSON.stringify(event);
    this.bytes += Buffer.byteLength(line);
    if (this.bytes > limit || this.lines.length >= 32768) {
      this.overflow = true;
      return;
    }
    this.lines.push(line);
  }

  // Coalesce only adjacent pieces of one Claude text block. Retain synthetic indices
  // across messages so turnSteps can choose deltas over duplicate assistant text.
  private flush() {
    if (!this.delta) return;
    this.retain({
      type: 'stream_event',
      event: {
        type: 'content_block_delta',
        index: this.blocks++,
        delta: { type: 'text_delta', text: this.delta }
      }
    });
    this.delta = '';
  }

  add(event: Event) {
    if (this.overflow) return;
    if (event.type === 'stream_event') {
      const ev = obj(event.event);
      if (ev.type === 'message_start') this.flush();
      const delta = obj(ev.delta);
      if (
        ev.type === 'content_block_delta' &&
        delta.type === 'text_delta' &&
        typeof delta.text === 'string'
      ) {
        if (this.index !== ev.index) this.flush();
        this.index = ev.index;
        if (this.delta.length + delta.text.length > 2000000) this.overflow = true;
        else this.delta += delta.text;
      }
      return;
    }
    const compact = reduced(event);
    if (!compact) return;
    if (compact.type === 'assistant' && (this.blocks || this.delta)) {
      const message = obj(compact.message);
      message.content = (message.content as Event[]).filter((b) => b.type !== 'text');
      if (!(message.content as Event[]).length) return;
    }
    if (compact.type === 'user' || compact.type === 'result') this.flush();
    this.retain(compact);
  }

  stdout() {
    this.flush();
    // Don't silently turn partial tool accounting or a cut-off answer into success.
    if (this.overflow) throw Error('Provider turn exceeded the retained answer budget.');
    return this.lines.join('\n');
  }
}
