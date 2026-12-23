// Antigravity ACP over stdio. Only the initialized front process is reusable.
// --process-per-session isolates the actual worker, its MCP token and its cwd.
import { createInterface } from 'node:readline';
import { readFile } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { openMatcher } from '../gate/match.ts';
import { sharingSignal } from '../mcp-grants.ts';
import { LIVE_SERVER } from '../agent-tools.ts';
import type { AgyTurn } from './antigravity.ts';
import type { ChatDriver, DriverHost } from './chat-driver.ts';
import { parseObject } from './tools-used.ts';

type Row = Record<string, unknown>;
const obj = (x: unknown): Row =>
  x && typeof x === 'object' && !Array.isArray(x) ? (x as Row) : {};
const str = (x: unknown) => (typeof x === 'string' ? x : '');
const active = (t: AgyTurn) => !t.signal?.aborted && (!t.native || t.native.current());

export function acpSupported(help: string) {
  return [
    '--stdio',
    '--process-per-session',
    '--sandbox',
    '--disable-telemetry',
    '--include-default-customizations'
  ].every((flag) => help.includes(flag));
}

export function acpArgs(t: AgyTurn) {
  return [
    'acp',
    '--stdio',
    '--process-per-session',
    '--disable-telemetry',
    '--include-default-customizations=false',
    ...(!t.native || t.native.reviewMode ? ['--sandbox'] : [])
  ];
}

// The previous tool_call, the RPC and its exact payload must agree. Only Uuli's
// own server can authorize a scoped grant. A native shell is never equivalent.
async function permission(t: AgyTurn, tool: Row, previous: Row | undefined, signal: AbortSignal) {
  if (
    !active(t) ||
    signal.aborted ||
    !previous ||
    !tool.name ||
    tool.name !== previous.name ||
    !tool.rawInput ||
    !isDeepStrictEqual(previous.rawInput, tool.rawInput) ||
    (tool.args !== undefined && !isDeepStrictEqual(tool.args, tool.rawInput))
  )
    return false;
  const args = obj(tool.rawInput);
  if (tool.name === 'call_mcp_tool')
    return (
      !!t.live &&
      args.ServerName === LIVE_SERVER &&
      !!str(args.ToolName) &&
      Object.keys(args).every((k) => ['ServerName', 'ToolName', 'Arguments'].includes(k))
    );
  const n = t.native;
  if (!n?.trusted || n.reviewMode === 'plan') return false;
  const command = tool.name === 'run_command';
  const read = ['view_file', 'read_file', 'list_dir', 'grep_search', 'find_by_name'].includes(
    str(tool.name)
  );
  if (
    !command &&
    !read &&
    !['write_to_file', 'write_file', 'replace_file_content', 'multi_replace_file_content'].includes(
      str(tool.name)
    )
  )
    return false;
  if (
    !command &&
    ['TargetFile', 'AbsolutePath', 'DirectoryPath', 'SearchPath'].filter((key) => key in args)
      .length !== 1
  )
    return false;
  const path = command
    ? args.Cwd
    : (args.TargetFile ?? args.AbsolutePath ?? args.DirectoryPath ?? args.SearchPath);
  // Never infer a checkout from display text, a model-supplied title or shell syntax.
  if (typeof path !== 'string' || !isAbsolute(path)) return false;
  try {
    const root = realpathSync(n.folder);
    const target = !command && !read ? realpathSync(dirname(path)) : realpathSync(path);
    const diff = relative(root, target);
    if (
      diff.startsWith('..') ||
      isAbsolute(diff) ||
      resolve(path) !== path ||
      (command && target !== root)
    )
      return false;
    if (!command && !read) {
      try {
        if (realpathSync(path) !== path) return false;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT') return false;
      }
    }
  } catch {
    return false;
  }
  if (command && !str(args.CommandLine)) return false;
  if (
    !command &&
    /(?:^|[\\/])(?:\.git|\.env(?:\..*)?|\.ssh|\.aws|\.npmrc|\.netrc|\.gnupg)(?:[\\/]|$)/i.test(path)
  )
    return false;
  // Expose the entire request, including backgrounding, cwd and edit contents.
  const request = JSON.stringify(args, null, 2);
  if (request.length > 100_000 || (await (await openMatcher()).judge([{ text: request }]))[0])
    return false;
  // Uuli's native.command validates length, display, grant and Stop.
  const release = t.turnTime?.pauseIdle();
  try {
    return await n.command(
      request,
      n.folder,
      'Antigravity requested ' + str(tool.name),
      signal,
      command ? 'native command' : read ? 'file read' : 'file edit'
    );
  } finally {
    release?.();
  }
}

const idle = new Map<string, Front>();
const failure = () => new Error('Antigravity ACP session ended.');

class Front {
  child: ReturnType<DriverHost['start']>;
  capabilities?: Row;
  stopped = false;
  closeProcess?: () => void;
  timer?: NodeJS.Timeout;
  sharing?: AbortSignal;
  unpark() {
    clearTimeout(this.timer);
    this.sharing?.removeEventListener('abort', this.stop);
    this.sharing = undefined;
  }
  next = 0;
  waiting?: { id: number; resolve: (r: Row) => void; reject: (e: Error) => void };
  message?: (frame: Row) => void;
  constructor(host: DriverHost) {
    this.child = host.start();
    const lines = createInterface({ input: this.child.stdout, crlfDelay: Infinity });
    lines.on('line', (line) => {
      try {
        const frame = parseObject(line);
        if (!frame || frame.jsonrpc !== '2.0' || !this.message) return this.stop();
        if (frame.method) return this.message(frame);
        const waiting = this.waiting;
        if (!waiting || waiting.id !== frame.id) return this.stop();
        this.waiting = undefined;
        if (frame.error) {
          this.message(frame);
          waiting.reject(failure());
        } else waiting.resolve(obj(frame.result));
      } catch {
        this.stop();
      }
    });
    lines.once('close', this.stop);
    this.child.once('exit', this.stop);
    this.child.on('error', this.stop);
    this.child.stdin.on('error', this.stop);
  }
  stop = () => {
    if (this.stopped) return;
    this.stopped = true;
    this.unpark();
    for (const [key, front] of idle) if (front === this) idle.delete(key);
    this.waiting?.reject(failure());
    this.waiting = undefined;
    this.message = undefined;
    this.closeProcess?.();
  };
  send(frame: Row) {
    if (!this.stopped) this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...frame }) + '\n');
  }
  async request(method: string, params: Row, timeout = 20_000) {
    if (this.stopped || this.waiting) throw failure();
    const id = ++this.next;
    const timer = timeout ? setTimeout(this.stop, timeout) : undefined;
    try {
      return await new Promise<Row>((resolve, reject) => {
        this.waiting = { id, resolve, reject };
        this.send({ id, method, params });
      });
    } finally {
      clearTimeout(timer);
    }
  }
  park(key: string, host: DriverHost) {
    this.message = undefined;
    if (this.stopped || !host.detach || idle.size >= 4 || idle.has(key)) return this.stop();
    this.closeProcess ??= host.detach();
    this.sharing = sharingSignal();
    if (this.sharing.aborted) return this.stop();
    this.sharing.addEventListener('abort', this.stop, { once: true });
    idle.set(key, this);
    this.timer = setTimeout(this.stop, 60_000);
    this.timer.unref();
  }
}

export function closeAgyPool() {
  for (const front of idle.values()) front.stop();
}

// Translate both transports into one stream adapter. Never copy thoughts,
// untrusted error messages, or the contents of tool results into the transcript.
export function acpDriver(t: AgyTurn, model?: string, effort?: string): ChatDriver {
  return async (host) => {
    const { signal, emit } = host;
    if (signal.aborted || !active(t)) return false;
    const key = JSON.stringify([
      host.executable,
      t.agent.profileDir,
      host.env.HOME,
      host.env.PATH,
      t.native?.folder,
      t.native?.reviewMode
    ]);
    const front = idle.get(key) ?? new Front(host);
    idle.delete(key);
    front.unpark();
    const permissions = new Map<string, AbortController>();
    const reviewed = new Set<string>();
    const tools = new Map<string, { index: number; tool: Row }>();
    let sid = '',
      answer = '',
      messageId = '',
      index = 0,
      prompting = false,
      success = false,
      failedStream = false;
    const cancel = () => {
      if (sid) front.send({ method: 'session/cancel', params: { sessionId: sid } });
      front.stop();
    };
    signal.addEventListener('abort', cancel, { once: true });
    const step = (fields: Row) =>
      emit({ event: 'step_update', step_update: { step_index: index, ...fields } });
    const streamError = (data: unknown) => {
      failedStream = true;
      const line = JSON.stringify(data);
      emit({
        event: /retrying|will retry/i.test(line) ? 'retry' : 'error',
        error: /stream idle timeout/i.test(line)
          ? 'stream idle timeout'
          : /502|bad gateway/i.test(line)
            ? '502 Bad Gateway'
            : /rate limit|resource_exhausted|quota/i.test(line)
              ? 'rate limit exceeded'
              : 'provider stream failed'
      });
    };
    front.message = (frame) => {
      const params = obj(frame.params);
      if (frame.error) return streamError(frame.error);
      const current =
        prompting && !!sid && params.sessionId === sid && active(t) && !signal.aborted;
      if ('id' in frame) {
        if (frame.method !== 'session/request_permission')
          return front.send({
            id: frame.id,
            error: { code: -32601, message: 'Unsupported request' }
          });
        const tool = obj(params.toolCall);
        const options = Array.isArray(params.options) ? params.options.map(obj) : [];
        const once = options.find((o) => o.kind === 'allow_once');
        const id = str(tool.toolCallId);
        const previous = tools.get(id)?.tool;
        if (!current || !previous || reviewed.has(id)) {
          front.send({ id: frame.id, result: { outcome: { outcome: 'cancelled' } } });
          return;
        }
        reviewed.add(id);
        const approval = new AbortController();
        permissions.set(id, approval);
        const allowed =
          str(once?.optionId) && options.filter((o) => o.optionId === once?.optionId).length === 1
            ? permission(t, tool, previous, AbortSignal.any([signal, approval.signal]))
            : Promise.resolve(false);
        void allowed
          .catch(() => false)
          .then((ok) => {
            if (approval.signal.aborted || !permissions.delete(id) || !prompting) return;
            const outcome =
              ok &&
              tools.get(id)?.tool.name === previous.name &&
              isDeepStrictEqual(tools.get(id)?.tool.rawInput, previous.rawInput) &&
              active(t) &&
              !signal.aborted
                ? { outcome: 'selected', optionId: once?.optionId }
                : { outcome: 'cancelled' };
            front.send({ id: frame.id, result: { outcome } });
          });
        return;
      }
      if (!current || frame.method !== 'session/update') return;
      const update = obj(params.update);
      const kind = update.sessionUpdate;
      const content = obj(update.content);
      if (kind === 'agent_message_chunk' && content.type === 'text') {
        // Commentary before a tool belongs to progress, not the final JSON reply.
        const next = str(update.messageId);
        if (next && messageId && next !== messageId) answer = '';
        messageId = next || messageId;
        const text = str(content.text);
        if (answer.length + text.length > 2_000_000) return cancel();
        answer += text;
        if (text) step({ step_type: 'AGENT_RESPONSE', text_delta: text });
      } else if (kind === 'agent_thought_chunk') {
        step({ step_type: 'AGENT_RESPONSE', thinking_delta: '…' });
      } else if (kind === 'tool_call' || kind === 'tool_call_update') {
        const id = str(update.toolCallId);
        if (!id) return;
        const prev = tools.get(id);
        const tool = { ...prev?.tool, ...update };
        const position = prev?.index ?? ++index;
        tools.set(id, { index: position, tool });
        const done = tool.status === 'completed',
          failed = ['failed', 'cancelled', 'canceled'].includes(str(tool.status));
        if (failed && /stream idle timeout|502 bad gateway/i.test(str(tool.rawOutput)))
          streamError(tool.rawOutput);
        step({
          step_index: position,
          step_type: 'TOOL_CALL',
          tool_name: str(tool.name) || 'tool',
          tool_info: { name: tool.name, parameters: obj(tool.rawInput) },
          state: done ? 'DONE' : failed ? 'FAILED' : 'RUNNING'
        });
        if (done || failed) {
          permissions.get(id)?.abort();
          permissions.delete(id);
          tools.delete(id);
          index++;
        }
      } else if (kind === 'error' || kind === 'error_message' || kind === 'retry')
        streamError(update);
      else if (
        kind === 'usage_update' &&
        Number.isSafeInteger(update.used) &&
        Number(update.used) > 0 &&
        Number.isSafeInteger(update.size)
      )
        emit({ type: 'context.window', used: update.used, limit: update.size });
    };
    try {
      if (!front.capabilities) {
        const init = await front.request('initialize', {
          protocolVersion: 1,
          clientCapabilities: {},
          clientInfo: { name: 'Uuli', version: '1' }
        });
        if (init.protocolVersion !== 1) return false;
        front.capabilities = obj(init.agentCapabilities);
      }
      if (
        !active(t) ||
        (t.live && obj(front.capabilities.mcpCapabilities).http !== true) ||
        (t.native?.thread?.resume && front.capabilities.loadSession !== true) ||
        (t.pictures.length && obj(front.capabilities.promptCapabilities).image !== true)
      )
        return false;
      const resume = t.native?.thread?.resume;
      const session = await front.request(
        resume ? 'session/load' : 'session/new',
        {
          cwd: t.native?.folder ?? t.cwd,
          ...(resume ? { sessionId: resume } : {}),
          mcpServers: t.live
            ? [
                {
                  type: 'http',
                  name: LIVE_SERVER,
                  url: t.live.url,
                  headers: [{ name: 'Authorization', value: 'Bearer ' + t.live.token }]
                }
              ]
            : []
        },
        90_000
      );
      sid = resume || str(session.sessionId);
      if (!sid || (resume && session.sessionId && session.sessionId !== sid)) return false;
      const wanted = model && effort ? model + '-' + effort : model;
      if (wanted && obj(session.models).currentModelId !== wanted)
        await front.request('session/set_model', { sessionId: sid, modelId: wanted });
      else if (!wanted && effort)
        await front.request('session/set_config_option', {
          sessionId: sid,
          configId: 'thought_level',
          value: effort
        });
      const modeId =
        t.native && !t.native.reviewMode
          ? 'auto'
          : t.native?.reviewMode === 'plan'
            ? 'plan'
            : 'default';
      if (obj(session.modes).currentModeId !== modeId)
        await front.request('session/set_mode', { sessionId: sid, modeId });
      const prompt: Row[] = [
        {
          type: 'text',
          text: [
            t.system,
            t.schema
              ? 'Return only JSON matching this schema. ' + t.schema
              : 'Respond in Markdown.',
            !t.native
              ? 'Use only the uuli-local tools offered for this request. Never use native tools.'
              : '',
            resume ? t.native?.thread?.prompt : t.prompt
          ]
            .filter(Boolean)
            .join('\n\n')
        }
      ];
      for (const picture of t.pictures) {
        const data = await readFile(picture.path);
        prompt.push({ type: 'image', mimeType: 'image/png', data: data.toString('base64') });
      }
      if (signal.aborted || !active(t)) return false;
      prompting = true;
      emit({ event: 'init', conversation_id: sid });
      const started = performance.now();
      const result = await front.request('session/prompt', { sessionId: sid, prompt }, 0);
      prompting = false;
      if (signal.aborted || !active(t)) return false;
      const usage = obj(result.usage);
      const finished = result.stopReason === 'end_turn' && !permissions.size;
      if (t.schema) answer = answer.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, '$1');
      emit({
        event: 'result',
        result: {
          conversation_id: sid,
          response: answer,
          status: finished ? 'DONE' : result.stopReason === 'cancelled' ? 'CANCELED' : 'FAILED',
          duration_seconds: (performance.now() - started) / 1000,
          usage: {
            input_tokens: usage.inputTokens,
            output_tokens: usage.outputTokens,
            cache_read_tokens: usage.cachedReadTokens,
            cache_write_tokens: usage.cachedWriteTokens,
            total_tokens: usage.totalTokens
          }
        }
      });
      // A stalled close must never erase the answer or allow reuse of a dirty front.
      if (finished) {
        await front.request('session/close', { sessionId: sid }, 2000).catch(() => front.stop());
        success = true;
      }
      return finished;
    } catch {
      if (!signal.aborted && !failedStream) streamError('failed');
      return false;
    } finally {
      prompting = false;
      for (const approval of permissions.values()) approval.abort();
      permissions.clear();
      signal.removeEventListener('abort', cancel);
      if (success && !signal.aborted && active(t)) front.park(key, host);
      else front.stop();
    }
  };
}
