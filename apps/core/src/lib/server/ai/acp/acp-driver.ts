import { readFile } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { openMatcher } from '../../gate/match.ts';
import { LIVE_TOOLS } from '../purposes.ts';
import { LIVE_SERVER } from '../../agent-tools.ts';
import type { AgyTurn } from '../antigravity.ts';
import type { ChatDriver } from '../chat-driver.ts';
import type { WindowsBridge } from './windows.ts';
import { capabilities } from './registry.ts';
import { Front, idle, initialize, obj, str, type Row } from './acp-protocol.ts';

const active = (t: AgyTurn) => !t.signal?.aborted && (!t.native || t.native.current());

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
  const prefix = 'mcp__' + LIVE_SERVER + '__';
  if (t.agent.cli === 'acp' && str(tool.name).startsWith(prefix))
    return !!t.live && Object.hasOwn(LIVE_TOOLS, str(tool.name).slice(prefix.length));
  if (tool.name === 'call_mcp_tool')
    return (
      !!t.live &&
      args.ServerName === LIVE_SERVER &&
      !!str(args.ToolName) &&
      (t.agent.cli === 'agy' || Object.hasOwn(LIVE_TOOLS, str(args.ToolName))) &&
      Object.keys(args).every((k) => ['ServerName', 'ToolName', 'Arguments'].includes(k))
    );
  // Registry agents must go through the guarded live tools for all local actions.
  if (t.agent.cli !== 'agy') return false;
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

// Translate both transports into one stream adapter. Never copy thoughts,
// untrusted error messages, or the contents of tool results into the transcript.
export function acpDriver(
  t: AgyTurn & { acpChatReply?: boolean },
  model?: string,
  effort?: string,
  currentSession = () => true,
  bridge?: WindowsBridge,
  stage?: (reason: 'initialize' | 'session' | 'model' | 'prompt' | 'auth' | 'reply') => void
): ChatDriver {
  return async (host) => {
    const { signal, emit } = host;
    if (t.agent.cli !== 'agy' && (t.agent.cli !== 'acp' || t.native || effort)) return false;
    if (signal.aborted || !active(t) || !currentSession()) return false;
    if (t.agent.cli === 'acp' && process.platform === 'win32' && !bridge) return false;
    const key = JSON.stringify([
      host.executable,
      t.agent.profileDir,
      host.env.HOME,
      host.env.PATH,
      t.native?.folder,
      t.native?.reviewMode
    ]);
    const preset = t.agent.cli === 'agy';
    const front = (preset && idle.get(key)) || new Front(host);
    if (preset) idle.delete(key);
    front.unpark();
    const permissions = new Map<string, AbortController>();
    const reviewed = new Set<string>();
    const tools = new Map<string, { index: number; tool: Row }>();
    let costUsd: number | undefined;
    let sid = '',
      answer = '',
      messageId = '',
      index = 0,
      prompting = false,
      success = false,
      failedStream = false,
      multipleMessages = false,
      sawTool = false;
    const cancel = () => {
      bridge?.session.prompt(false);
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
      if (frame.error) {
        if (obj(frame.error).code === -32000) stage?.('auth');
        return streamError(frame.error);
      }
      const current =
        prompting &&
        !!sid &&
        params.sessionId === sid &&
        active(t) &&
        currentSession() &&
        !signal.aborted;
      if ('id' in frame) {
        if (frame.method !== 'session/request_permission')
          return front.send({
            id: frame.id,
            error: { code: -32601, message: 'Unsupported request' }
          });
        sawTool = true;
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
              currentSession() &&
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
      if (!preset && kind === 'usage_update') {
        const cost = obj(update.cost);
        if (
          cost.currency === 'USD' &&
          typeof cost.amount === 'number' &&
          Number.isFinite(cost.amount) &&
          cost.amount >= 0
        )
          costUsd = cost.amount;
      }
      if (kind === 'agent_message_chunk' && content.type === 'text') {
        // Commentary before a tool belongs to progress, not the final JSON reply.
        const next = str(update.messageId);
        if (next && messageId && next !== messageId) {
          multipleMessages = true;
          answer = '';
        }
        messageId = next || messageId;
        const text = str(content.text);
        if (answer.length + text.length > 2_000_000) return cancel();
        answer += text;
        if (text) step({ step_type: 'AGENT_RESPONSE', text_delta: text });
      } else if (kind === 'agent_thought_chunk') {
        step({ step_type: 'AGENT_RESPONSE', thinking_delta: '…' });
      } else if (kind === 'tool_call' || kind === 'tool_call_update') {
        sawTool = true;
        const id = str(update.toolCallId);
        if (!id) return;
        if (id.length > 512 || tools.size > 512 || reviewed.size > 8192) return cancel();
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
      stage?.('initialize');
      await initialize(front);
      if (!front.capabilities) return false;
      if (
        !active(t) ||
        !currentSession() ||
        (t.live && !bridge && obj(front.capabilities.mcpCapabilities).http !== true) ||
        (t.native?.thread?.resume && front.capabilities.loadSession !== true) ||
        (t.pictures.length && obj(front.capabilities.promptCapabilities).image !== true)
      )
        return false;
      const resume = t.native?.thread?.resume;
      stage?.('session');
      const session = await front.request(
        resume ? 'session/load' : 'session/new',
        {
          cwd: bridge?.cwd ?? t.native?.folder ?? t.cwd,
          ...(resume ? { sessionId: resume } : {}),
          mcpServers: t.live
            ? bridge
              ? [bridge.server]
              : [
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
      if (bridge && t.live && !bridge.session.ready) return false;
      sid = resume || str(session.sessionId);
      if (!sid || (resume && session.sessionId && session.sessionId !== sid)) return false;
      stage?.('model');
      const wanted = model && effort ? model + '-' + effort : model;
      const catalog = !preset ? capabilities(undefined, front.capabilities, session) : undefined;
      if (catalog && wanted && !catalog.models.includes(wanted)) return false;
      if (wanted && catalog?.modelConfig) {
        if (catalog.current !== wanted)
          await front.request('session/set_config_option', {
            sessionId: sid,
            configId: catalog.modelConfig,
            value: wanted
          });
      } else if (wanted && obj(session.models).currentModelId !== wanted)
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
      if (preset && obj(session.modes).currentModeId !== modeId)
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
              ? t.live || preset
                ? 'Use only the uuli-local tools offered for this request. Never use native tools.'
                : 'Answer using only this conversation. No tools, file or command access is available.'
              : '',
            resume ? t.native?.thread?.prompt : t.prompt,
            !preset && t.acpChatReply && t.schema
              ? 'Return one JSON object with answer and sources, even for a greeting. Use [] for no sources. No code fences or commentary.'
              : ''
          ]
            .filter(Boolean)
            .join('\n\n')
        }
      ];
      for (const picture of t.pictures) {
        const data = await readFile(picture.path);
        prompt.push({ type: 'image', mimeType: 'image/png', data: data.toString('base64') });
      }
      if (signal.aborted || !active(t) || !currentSession()) return false;
      prompting = true;
      bridge?.session.prompt(true);
      emit({ event: 'init', conversation_id: sid });
      const started = performance.now();
      stage?.('prompt');
      const result = await front.request('session/prompt', { sessionId: sid, prompt }, 0);
      prompting = false;
      bridge?.session.prompt(false);
      if (signal.aborted || !active(t) || !currentSession()) return false;
      if (result.stopReason === 'end_turn') stage?.('reply');
      const usage = obj(result.usage);
      const finished =
        result.stopReason === 'end_turn' && !permissions.size && !bridge?.session.pending;
      const fenced = answer.trimStart().startsWith('```');
      if (t.schema) answer = answer.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, '$1');
      // ACP can return a complete Markdown message without a JSON envelope.
      // Never infer an answer from tool progress, fragments or a broken envelope.
      if (
        !preset &&
        t.acpChatReply &&
        t.schema &&
        finished &&
        !sawTool &&
        !multipleMessages &&
        !failedStream &&
        !fenced &&
        answer &&
        !/[{}]|```|^\[|^"/.test(answer)
      ) {
        answer = JSON.stringify({ answer, sources: [] });
      }
      emit({
        event: 'result',
        result: {
          conversation_id: sid,
          response: answer,
          status: finished ? 'DONE' : result.stopReason === 'cancelled' ? 'CANCELED' : 'FAILED',
          duration_seconds: (performance.now() - started) / 1000,
          usage: {
            cost_usd: costUsd,
            input_tokens: usage.inputTokens,
            output_tokens: usage.outputTokens,
            cache_read_tokens: usage.cachedReadTokens,
            cache_write_tokens: usage.cachedWriteTokens,
            total_tokens: usage.totalTokens
          }
        }
      });
      // A stalled close must never erase the answer or allow reuse of a dirty front.
      if (finished && preset) {
        await front.request('session/close', { sessionId: sid }, 2000).catch(() => front.stop());
        success = true;
      }
      return finished;
    } catch {
      if (!signal.aborted && !failedStream) streamError('failed');
      return false;
    } finally {
      prompting = false;
      bridge?.session.prompt(false);
      for (const approval of permissions.values()) approval.abort();
      permissions.clear();
      signal.removeEventListener('abort', cancel);
      if (preset && success && !signal.aborted && active(t)) front.park(key, host);
      else front.stop();
    }
  };
}
