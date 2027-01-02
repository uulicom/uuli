import { readFile } from 'node:fs/promises';
import { lstatSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { openMatcher } from '../../gate/match.ts';
import { LIVE_TOOLS } from '../purposes.ts';
import { LIVE_SERVER } from '../../agent-tools.ts';
import type { AgyTurn } from '../antigravity.ts';
import type { ChatDriver } from '../chat-driver.ts';
import { isWindowsBridge, type AnyAcpBridge } from './stdio-bridge.ts';
import { capabilities, type AcpConnection } from './registry.ts';
import { Front, idle, initialize, isAuthError, obj, str, type Row } from './acp-protocol.ts';

import { record } from '../../diagnostics.ts';
import type { Fields } from '../../diagnostic-events.ts';
import { autoWorktree, workerPublishCommand } from '../../live/worker-grants.ts';

const active = (t: AgyTurn) =>
  !t.signal?.aborted &&
  (!t.native || t.native.current()) &&
  (!t.workerSession || !!autoWorktree(t.workerSession));
type Reason = Fields<'acp.permissionDenied'>['reason'];
const mcpPrefixes = () => [
  'mcp__' + LIVE_SERVER + '__',
  'mcp__' + LIVE_SERVER.replace(/-/g, '_') + '__',
  LIVE_SERVER + '/',
  LIVE_SERVER + ':',
  LIVE_SERVER + '__'
];

export function uuliMcpToolName(tool: Row, cli: 'acp' | 'agy'): string | null {
  const name = str(tool.name);
  const args = obj(tool.rawInput);
  if (name === 'call_mcp_tool') {
    const target = str(args.ToolName);
    if (
      args.ServerName === LIVE_SERVER &&
      !!target &&
      (cli === 'agy' || Object.hasOwn(LIVE_TOOLS, target)) &&
      Object.keys(args).every((k) => ['ServerName', 'ToolName', 'Arguments'].includes(k))
    )
      return target;
    return null;
  }
  if (cli === 'acp') {
    for (const prefix of mcpPrefixes()) {
      if (name.startsWith(prefix)) {
        const target = name.slice(prefix.length);
        return Object.hasOwn(LIVE_TOOLS, target) ? target : null;
      }
    }
  }
  return null;
}

function denied(tool: Row, reason: Reason) {
  const name = str(tool.name);
  const category: Fields<'acp.permissionDenied'>['tool'] =
    name === 'read_file' || name === 'write_file' || name === 'edit_file' || name === 'run_command'
      ? name
      : name === 'call_mcp_tool' ||
          name.startsWith('mcp__') ||
          mcpPrefixes().some((p) => name.startsWith(p))
        ? 'mcp'
        : 'other';
  record('acp.permissionDenied', { tool: category, reason });
  return false;
}
function localPath(folder: string, path: unknown, creating: boolean) {
  if (typeof path !== 'string' || !isAbsolute(path) || resolve(path) !== path) return false;
  try {
    const root = realpathSync(folder);
    if (!creating && path === folder) return true;
    const diff = relative(root, path);
    if (
      diff === '..' ||
      diff.startsWith('../') ||
      diff.startsWith('..\\') ||
      isAbsolute(diff) ||
      /(?:^|[\\/])(?:\.git|\.env(?:\..*)?|\.ssh|\.aws|\.npmrc|\.netrc|\.gnupg|\.pypirc|id_rsa|id_ed25519)(?:[\\/]|$)/i.test(
        diff
      )
    )
      return false;
    let target = path;
    // lstat distinguishes a missing directory from a dangling symlink.
    while (creating && target !== root && !lstatSync(target, { throwIfNoEntry: false }))
      target = dirname(target);
    if (realpathSync(target) !== target || (target !== path && !lstatSync(target).isDirectory()))
      return false;
    return !creating || !!diff;
  } catch {
    return false;
  }
}

// Match the observed call exactly, even for a sandboxed Auto assignment.
async function permission(t: AgyTurn, tool: Row, previous: Row | undefined, signal: AbortSignal) {
  const deny = (reason: Reason) => denied(tool, reason);
  if (!active(t) || signal.aborted) return deny('inactive');
  const cli = t.agent.cli === 'acp' || t.agent.cli === 'agy' ? t.agent.cli : null;
  if (!cli) return deny('unsupported');
  const uuliTool = uuliMcpToolName(tool, cli);
  if (cli === 'acp' && uuliTool) {
    if (
      previous &&
      (tool.name !== previous.name ||
        (previous.rawInput !== undefined && !isDeepStrictEqual(previous.rawInput, tool.rawInput)))
    )
      return deny('mismatch');
    if (
      tool.args !== undefined &&
      tool.rawInput !== undefined &&
      !isDeepStrictEqual(tool.args, tool.rawInput)
    )
      return deny('mismatch');
    return !!t.live || deny('unsupported');
  }
  if (
    !previous ||
    !tool.name ||
    tool.name !== previous.name ||
    !tool.rawInput ||
    !isDeepStrictEqual(previous.rawInput, tool.rawInput) ||
    (tool.args !== undefined && !isDeepStrictEqual(tool.args, tool.rawInput))
  )
    return deny('mismatch');
  if (uuliTool) return !!t.live || deny('unsupported');
  if (t.agent.cli !== 'agy') return deny('unsupported');
  const args = obj(tool.rawInput);
  const n = t.native;
  const worker = t.workerSession;
  // A session-only Auto grant has no saved Developer Mode identity.
  // Let its command reach the same one-time review, never auto-approve it.
  const sessionCommand =
    tool.name === 'run_command' &&
    n?.provider === 'agy' &&
    !n.reviewMode &&
    t.mode === 'auto' &&
    t.live &&
    !t.guest;
  if (
    worker
      ? !t.live || t.guest || n || !autoWorktree(worker)
      : !n || n.reviewMode === 'plan' || (!n.trusted && !sessionCommand)
  )
    return deny('unavailable');
  const folder = worker?.folder ?? n!.folder;
  const command = tool.name === 'run_command';
  const read = ['view_file', 'read_file', 'list_dir', 'grep_search', 'find_by_name'].includes(
    str(tool.name)
  );
  if (
    !command &&
    !read &&
    ![
      'write_to_file',
      'write_file',
      'edit_file',
      'replace_file_content',
      'multi_replace_file_content'
    ].includes(str(tool.name))
  )
    return deny('unsupported');
  const keys = ['Path', 'TargetFile', 'AbsolutePath', 'DirectoryPath', 'SearchPath'].filter(
    (key) => key in args
  );
  if (keys.length !== (command ? 0 : 1)) return deny('path');
  const path = command ? ('Cwd' in args ? args.Cwd : folder) : args[keys[0]];
  if (!localPath(folder, path, !command && !read)) return deny('path');
  if (command) {
    const line = str(args.CommandLine);
    // Registry installs and servers require the separately gated Uuli tools.
    if (
      !line.trim() ||
      (worker &&
        (workerPublishCommand(line) ||
          /(?:^|[\s;|&/])(?:curl|wget|ssh|scp|(?:npm|pnpm|bun|yarn)\s+(?:i|install|add|ci)|pip3?\s+install|uv\s+sync)(?:\s|$)/.test(
            line
          ) ||
          args.WaitForCompletion === false ||
          args.IsBackground === true))
    )
      return deny('command');
  }
  const request = JSON.stringify(args, null, 2);
  if (request.length > 100000 || (await (await openMatcher()).judge([{ text: request }]))[0])
    return deny('sensitive');
  if (worker) return (active(t) && !signal.aborted) || deny('inactive');
  const release = t.turnTime?.pauseIdle();
  try {
    return (
      (await n!.command(
        request,
        command ? String(path) : folder,
        'Antigravity requested ' + str(tool.name),
        signal,
        command ? 'native command' : read ? 'file read' : 'file edit'
      )) || deny('declined')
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
  bridge?: AnyAcpBridge,
  stage?: (reason: 'initialize' | 'session' | 'model' | 'prompt' | 'auth' | 'reply') => void,
  remember?: (live: AcpConnection) => Promise<void>
): ChatDriver {
  return async (host) => {
    const { signal, emit } = host;
    if (t.agent.cli !== 'agy' && (t.agent.cli !== 'acp' || t.native)) return false;
    if (signal.aborted || !active(t) || !currentSession()) return false;
    if (t.agent.cli === 'acp' && process.platform === 'win32' && !bridge) return false;
    const key = JSON.stringify([
      host.executable,
      t.agent.profileDir,
      host.env.HOME,
      host.env.PATH,
      t.native?.folder,
      t.workerSession?.id,
      t.native?.reviewMode
    ]);
    const preset = t.agent.cli === 'agy';
    const front = (preset && idle.get(key)) || new Front(host);
    if (preset) idle.delete(key);
    front.unpark();
    let catalog: AcpConnection | undefined;
    let initial: AcpConnection | undefined;
    let early: { sid: string; options: unknown[] } | undefined;
    function updateOptions(options: unknown) {
      if (!Array.isArray(options) || !catalog) return;
      const next = capabilities(undefined, {}, { configOptions: options });
      // Legacy models can coexist with a reasoning-only config array.
      if (!catalog.modelConfig && !next.modelConfig) {
        next.models = catalog.models;
        next.current = catalog.current;
        next.labels = catalog.labels;
      }
      catalog = next;
    }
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
      refused = false,
      afterTool = false;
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
        if (isAuthError(frame.error)) stage?.('auth');
        return streamError(frame.error);
      }
      if (
        !('id' in frame) &&
        frame.method === 'session/update' &&
        active(t) &&
        currentSession() &&
        !signal.aborted
      ) {
        const update = obj(params.update);
        if (
          update.sessionUpdate === 'config_option_update' &&
          Array.isArray(update.configOptions)
        ) {
          if (!sid) early = { sid: str(params.sessionId), options: update.configOptions };
          else if (params.sessionId === sid) updateOptions(update.configOptions);
          return;
        }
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
        if (answer) afterTool = true;
        const tool = obj(params.toolCall);
        const options = Array.isArray(params.options) ? params.options.map(obj) : [];
        const acpUuliTool = t.agent.cli === 'acp' && !!uuliMcpToolName(tool, 'acp');
        const once = options.find((o) => o.kind === 'allow_once');
        const rejectOnce = options.find((o) => o.kind === 'reject_once');
        const refusal = () =>
          !signal.aborted &&
          !t.signal?.aborted &&
          str(rejectOnce?.optionId) &&
          options.filter((o) => o.optionId === rejectOnce?.optionId).length === 1
            ? { outcome: 'selected', optionId: rejectOnce?.optionId }
            : { outcome: 'cancelled' };
        const id = str(tool.toolCallId);
        const observed = tools.get(id)?.tool;
        if (!current || (!observed && !acpUuliTool) || !id || reviewed.has(id)) {
          if (current) refused = true;
          denied(tool, current ? 'mismatch' : 'inactive');
          front.send({ id: frame.id, result: { outcome: refusal() } });
          return;
        }
        const baseline = observed ?? tool;
        if (!observed) tools.set(id, { index: ++index, tool });
        reviewed.add(id);
        const approval = new AbortController();
        permissions.set(id, approval);
        const allowed =
          str(once?.optionId) && options.filter((o) => o.optionId === once?.optionId).length === 1
            ? permission(t, tool, observed, AbortSignal.any([signal, approval.signal]))
            : Promise.resolve(denied(tool, 'options'));
        void allowed
          .catch(() => denied(tool, 'unavailable'))
          .then((ok) => {
            if (approval.signal.aborted || !permissions.delete(id) || !prompting) return;
            const currentTool = tools.get(id)?.tool;
            const outcome =
              ok &&
              currentTool?.name === baseline.name &&
              (baseline.rawInput === undefined ||
                isDeepStrictEqual(currentTool?.rawInput, baseline.rawInput)) &&
              active(t) &&
              currentSession() &&
              !signal.aborted
                ? { outcome: 'selected', optionId: once?.optionId }
                : refusal();
            if (outcome.optionId !== once?.optionId || !ok) {
              refused = true;
              if (ok) denied(tool, 'inactive');
            }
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
        const text = str(content.text);
        if ((next && messageId && next !== messageId) || (afterTool && text)) {
          answer = '';
          afterTool = false;
        }
        messageId = next || messageId;
        if (answer.length + text.length > 2_000_000) return cancel();
        answer += text;
        if (text.trim()) refused = false;
        if (text) step({ step_type: 'AGENT_RESPONSE', text_delta: text });
      } else if (kind === 'agent_thought_chunk') {
        step({ step_type: 'AGENT_RESPONSE', thinking_delta: '…' });
      } else if (kind === 'tool_call' || kind === 'tool_call_update') {
        if (answer) afterTool = true;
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
          cwd:
            (isWindowsBridge(bridge) ? bridge.cwd : undefined) ??
            t.workerSession?.folder ??
            t.native?.folder ??
            t.cwd,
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
      const wanted = model;
      catalog = capabilities(undefined, front.capabilities, session);
      if (early?.sid === sid) updateOptions(early.options);
      initial = catalog;
      if (
        wanted &&
        (!preset || catalog.modelConfig || session.models) &&
        !catalog.models.includes(wanted)
      )
        return false;
      async function setOption(configId: string, value: string) {
        const before = catalog;
        const result = await front.request('session/set_config_option', {
          sessionId: sid,
          configId,
          value
        });
        if (before === catalog) updateOptions(result.configOptions);
        return before !== catalog;
      }
      let confirmed = false;
      if (wanted && catalog.current !== wanted) {
        if (catalog.modelConfig) {
          confirmed = await setOption(catalog.modelConfig, wanted);
          if (confirmed && catalog.current !== wanted) return false;
        } else await front.request('session/set_model', { sessionId: sid, modelId: wanted });
      } else confirmed = !!wanted;
      let confirmedEffort = false;
      if (effort) {
        const reasoning = catalog.reasoning;
        if (!reasoning?.values.includes(effort)) return false;
        confirmedEffort = reasoning.current === effort || (await setOption(reasoning.id, effort));
        if (confirmedEffort && catalog.reasoning?.current !== effort) return false;
      }
      if (!active(t) || !currentSession() || signal.aborted) return false;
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
            'Uuli closes this ACP session when the turn ends. Native subagents cannot wake you later. Do not launch native background subagents such as invoke_subagent. Work inline.' +
              (t.live && !t.workerSession
                ? ' If the user requests delegation and spawn_worker is available, use Uuli Teams (spawn_worker) so Uuli can track the work.'
                : ''),
            t.schema
              ? 'Return only JSON matching this schema. ' + t.schema
              : 'Respond in Markdown.',
            preset && t.native?.reviewMode === 'plan'
              ? 'Use only read-only uuli-local tools. Never request native commands or edits. If blocked, explain what requires Ask me mode.'
              : t.workerSession
                ? 'Use local tools only inside this sandboxed assignment. Use uuli-local run_command for installs and dev_server for previews. If denied, check the available uuli-local tools.'
                : !t.native
                  ? t.live || preset
                    ? 'Use only the uuli-local tools offered for this request. Never use native tools.'
                    : 'Answer using only this conversation. No tools, file or command access is available.'
                  : '',
            t.live && !t.workerSession && (t.native || t.acpChatReply)
              ? 'Use uuli-local request_permission for missing permissions when offered. In Plan mode request switchToAsk for edits. Respect refusals.'
              : '',
            resume ? t.native?.thread?.prompt : t.prompt,
            t.acpChatReply && t.schema
              ? 'Return one JSON object with answer and sources' +
                (JSON.parse(t.schema).properties?.permissions
                  ? ', and permissions (an empty array unless needed)'
                  : '') +
                ', even for a greeting. Use [] for no sources. No code fences or commentary.'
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
      // Option updates may arrive while switching mode or preparing attachments.
      if (confirmed && wanted && catalog.current !== wanted) return false;
      if (confirmedEffort && catalog.reasoning?.current !== effort) return false;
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
      // Some agy versions end immediately after a refusal, without a tool update.
      const blocked = preset && refused && (afterTool || !answer.trim());
      if (blocked || (afterTool && t.schema)) answer = '';
      const rawAnswer = answer.trim();
      const wholeFence = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(rawAnswer);
      if (t.schema) answer = wholeFence ? wholeFence[1] : rawAnswer;
      // ACP and Antigravity have no native JSON-schema enforcement and may reply
      // in Markdown after reading files. Recover complete chat replies without
      // accepting fragments, truncated JSON envelopes or pre-tool narration.
      if (t.acpChatReply && t.schema && finished && !failedStream && answer) {
        let parsed: unknown = null;
        try {
          parsed = JSON.parse(answer);
        } catch {
          parsed = null;
        }
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
          let extracted: string | null = null;
          for (const match of rawAnswer.matchAll(/```(?:json)?\s*([\s\S]*?)\s*```/gi)) {
            try {
              const candidate = JSON.parse(match[1]) as Record<string, unknown> | null;
              if (
                candidate &&
                typeof candidate === 'object' &&
                !Array.isArray(candidate) &&
                typeof candidate.answer === 'string' &&
                Array.isArray(candidate.sources)
              )
                extracted = JSON.stringify(candidate);
            } catch {
              // Ignore ordinary code blocks inside a Markdown reply.
            }
          }
          if (extracted) answer = extracted;
          else if (!wholeFence && !/^[[{"]/.test(rawAnswer) && !/\{\s*"answer"\s*:/.test(rawAnswer))
            answer = JSON.stringify({ answer: rawAnswer, sources: [] });
        }
      }
      emit({
        event: 'result',
        result: {
          conversation_id: sid,
          response: answer,
          status: blocked
            ? 'PERMISSION_DENIED'
            : finished
              ? 'DONE'
              : result.stopReason === 'cancelled'
                ? 'CANCELED'
                : 'FAILED',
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
      if (preset && !t.workerSession && success && !signal.aborted && active(t))
        front.park(key, host);
      else front.stop();
      if (remember && initial && catalog && !signal.aborted && active(t) && currentSession()) {
        // Selecting a model in one chat must not change the profile default.
        const current = catalog.models.includes(initial.current) ? initial.current : '';
        const reasoning = catalog.reasoning;
        const preferred = initial.reasoning?.current ?? '';
        await remember({
          ...catalog,
          current,
          reasoning: reasoning
            ? { ...reasoning, current: reasoning.values.includes(preferred) ? preferred : '' }
            : undefined
        }).catch(() => {});
      }
    }
  };
}
