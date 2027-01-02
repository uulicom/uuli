import { localTools, type LocalTools } from './local-tools.ts';
import type { ClaudeStop } from '../../chats/claude-recovery.ts';
import { claudeEventIssue, claudeIssue } from './provider-issue.ts';
import { metricsEnabled, observeTokens } from './token-metrics.ts';
import { needsLogin, type LoginNotice } from './connector-login.ts';
import { claudeCounts } from './context-usage.ts';
import type { ContextReport } from '../../chats/context.ts';
import { cliResult, nativeInput, outputTail } from './native-progress.ts';
import { readFileSync } from 'node:fs';
import { inputStream } from './steering.ts';
import type { ChatDriver, ToolApproval } from './chat-driver.ts';
import { record } from '../diagnostics.ts';
import type { LinearUploads } from './linear-upload.ts';
import type {
  Options,
  Query,
  SDKControlRequest,
  SDKUserMessage
} from '@anthropic-ai/claude-agent-sdk';

import { QUESTION_WITHDRAWN, questionsOf, type QuestionHandler } from './questions.ts';
import { blockedMessage, type NativeBlock } from './native-approval.ts';
import { claimClaude, claudeGuard } from './claude-warm.ts';
type ToolCheck = NonNullable<Options['canUseTool']>;
interface Conversation {
  child?: ReturnType<import('./chat-driver.ts').DriverHost['start']>;
  stream: Query;
  input: ReturnType<typeof inputStream>;
  control: { check?: ToolCheck };
  email: string;
}
interface Turn {
  onModels?: (models: unknown) => void;
  programs?: LocalTools;
  providerTools?: boolean;
  plan?: import('./plan-usage.ts').PlanObserver;
  lease?: import('./continuity.ts').ThreadLease;
  warm?: {
    chat: string;
    profile?: string;
    servers?: Record<string, import('@anthropic-ai/claude-agent-sdk').McpServerConfig>;
  };
  native?: import('./native-work.ts').NativeWork;
  ask?: QuestionHandler;
  requestAskMode?: () => void;
  bindInput?: import('./steering.ts').BindInput;
  cwd: string;
  model?: string;
  effort?: Options['effort'];
  system: string;
  input: string;
  resumeInput?: string;
  schema: string | null;
  config?: string;
  settings?: string;
  local: boolean;
  review?: ToolApproval;
  onLoginRequired?: LoginNotice;
  uploads?: LinearUploads;
  writes?: import('./connector-writes.ts').ConnectorWrites;
}

// The pinned SDK types the subprocess protocol but does not expose a public
// callMcpTool method. Keep the runtime check and the single permitted call here.
type PrepareRequest = Extract<SDKControlRequest['request'], { subtype: 'mcp_call' }>;
async function prepare(
  stream: Query,
  server: string,
  args: Record<string, unknown>,
  signal: AbortSignal
) {
  if (!('request' in stream) || typeof stream.request !== 'function') return;
  const request: PrepareRequest = {
    subtype: 'mcp_call',
    tool: 'mcp__' + server.replaceAll(':', '_') + '__prepare_file_upload',
    arguments: args,
    result_not_for_model: true
  };
  const reply = await stream.request(request, { signal });
  if (reply?.subtype === 'success') return reply.response;
}

const transferServer = 'uuli-transfer';

const instructions =
  'For an explicit request to attach a file to a Linear comment, call mcp__uuli-transfer__upload_to_linear with the current attachment marker and issue ID. Wait for success, then call save_comment on that issue with the returned markdown unchanged in the body. Never call prepare_file_upload directly. An upload alone does not post a comment. If the upload fails or is declined, stop without posting.';

async function uploadServer(uploads: LinearUploads, current: () => Query, signal: AbortSignal) {
  const { createSdkMcpServer, tool } = await import('@anthropic-ai/claude-agent-sdk');
  const transfer = async (args: Record<string, unknown>, extra: unknown) => {
    const stop = (extra as { signal?: AbortSignal })?.signal;
    const active = stop ? AbortSignal.any([stop, signal]) : signal;
    const outcome = await uploads
      .upload(args, active, (params, deadline) =>
        prepare(current(), uploads.server, params, deadline)
      )
      .catch(() => undefined);
    record('chat.linearUpload', { outcome: outcome ? 'confirmed' : 'unconfirmed' });
    // The signed PUT address and its headers must never enter Claude's transcript.
    const text = outcome ? JSON.stringify(outcome) : uploads.failure(args.attachment);
    return { isError: !outcome, content: [{ type: 'text' as const, text }] };
  };
  const { z } = await import('zod');
  return {
    [transferServer]: createSdkMcpServer({
      name: transferServer,
      tools: [
        tool(
          uploads.spec.name,
          instructions,
          {
            attachment: z.enum(uploads.spec.inputSchema.properties.attachment.enum),
            issueId: z.string().describe(uploads.spec.inputSchema.properties.issueId.description)
          },
          transfer
        )
      ]
    })
  };
}

// A slow disconnect must not hold a completed answer. Close the process on timeout.
async function detachLocalServer(stream: Query) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      stream.setMcpServers({}),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(Error('Disconnect timed out')), 1000);
      })
    ]);
  } finally {
    clearTimeout(timer);
  }
}

// Keep credentials and MCP configuration out of the SDK's generated arguments.
export function claudeProfileOptions(
  trusted: boolean,
  providerTools: boolean,
  reviewMode?: 'plan' | 'ask'
): Partial<Options> {
  return {
    permissionMode: reviewMode === 'ask' ? 'default' : (reviewMode ?? 'auto'),
    ...(!reviewMode ? { askWhenAutoModeCannotCheck: true } : {}),
    persistSession: trusted,
    settingSources: trusted ? ['user', 'project', 'local'] : ['user'],
    strictMcpConfig: !trusted || !providerTools,
    ...(trusted ? {} : { allowedTools: [], hooks: claudeGuard })
  };
}

export function claudeSdk(turn: Turn): ChatDriver {
  return async (host) => {
    const { start, emit, signal, env, executable, verifyClaude } = host;
    const observe = metricsEnabled() ? observeTokens('claude-sdk') : undefined;
    const fail = (error: ClaudeStop) => {
      if (!signal.aborted) emit({ type: 'error', error });
      return false;
    };
    // The user's installed binary handles its own sign-in. Do not inject OAuth tokens.
    if (!executable) return fail('claude-startup');
    if (env.CLAUDE_CODE_OAUTH_TOKEN) return fail('claude-token');
    const { query, getSessionInfo } = await import('@anthropic-ai/claude-agent-sdk');
    const link = turn.native?.trusted ? turn.native.thread : undefined;
    const resume =
      link?.resume &&
      turn.resumeInput &&
      (env.CLAUDE_CONFIG_DIR ||
        (await getSessionInfo(link.resume, { dir: turn.cwd }).catch(() => undefined)))
        ? link.resume
        : undefined;
    const uploads = turn.review ? turn.uploads : undefined;
    const abortController = new AbortController();
    const cancel = () => abortController.abort();
    if (signal.aborted) return false;
    // Older CLIs report invalid flags only on stderr, sometimes split across writes.
    let stderr = '';
    let child: ReturnType<typeof start> | undefined;
    const capture = (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-4096);
    };
    let proxy: ReturnType<typeof localTools> | undefined;
    let started = false;
    signal.addEventListener('abort', cancel, { once: true });
    try {
      const lease =
        process.platform === 'darwin' &&
        turn.warm &&
        verifyClaude &&
        !turn.settings &&
        (!turn.bindInput || !!turn.native?.threadScope) &&
        !turn.review &&
        (!turn.native || !!turn.native.threadScope) &&
        !uploads &&
        host.detach
          ? turn.lease
          : undefined;
      const old = lease?.claim<Conversation>(executable, !!turn.warm?.servers);
      const reusable = lease?.possible;
      const control: Conversation['control'] = old?.control ?? {};
      let parked = false;
      let email = '';
      const additions = old?.input ?? inputStream();
      const bindSteering = () =>
        turn.bindInput?.((text, files) => {
          lease?.block('request');
          return additions.send(text, files);
        });
      const ready = verifyClaude ? Promise.withResolvers<boolean>() : undefined;
      async function* prompt(): AsyncGenerator<SDKUserMessage> {
        if (ready && !(await ready.promise)) return;
        if (signal.aborted) return;
        yield {
          ...JSON.parse(resume ? turn.resumeInput! : turn.input),
          parent_tool_use_id: null,
          session_id: ''
        };
        // Even a single prompt needs the control channel for the final local context summary.
        bindSteering();
        for await (const { text, files } of additions.messages()) {
          const images = files?.flatMap(({ picture }) =>
            picture
              ? [
                  {
                    type: 'image' as const,
                    source: {
                      type: 'base64' as const,
                      media_type: 'image/png' as const,
                      data: readFileSync(picture.path).toString('base64')
                    }
                  }
                ]
              : []
          );
          yield {
            type: 'user',
            message: {
              role: 'user',
              content: images?.length ? [...images, { type: 'text', text }] : text
            },
            client_composed: true,
            parent_tool_use_id: null,
            session_id: ''
          };
        }
      }
      let stream: Query;
      const commands = new Set<string>();
      const connected = new Set<string>();
      const attempted = new Map<string, string>();
      const failed = new Set<string>();
      const expired = new Set<string>();
      let pending = false;
      const transfer = uploads
        ? await uploadServer(uploads, () => stream, abortController.signal)
        : undefined;
      if (turn.programs && turn.review && turn.writes && !turn.native)
        proxy = localTools(turn.programs, turn.review, turn.writes, abortController.signal);
      const mcpServers = proxy ? { ...transfer, ...proxy.servers } : transfer;
      const options: Options = {
        abortController,
        resume,
        cwd: turn.cwd,
        model: turn.model,
        effort: turn.effort,
        pathToClaudeCodeExecutable: executable,
        env,
        ...(turn.native
          ? claudeProfileOptions(
              !!turn.native.trusted,
              !!turn.providerTools,
              turn.native.reviewMode
            )
          : {
              persistSession: false,
              settingSources: [],
              strictMcpConfig: true,
              permissionMode: 'default' as const,
              allowedTools: [],
              hooks: claudeGuard
            }),
        settings: turn.settings,
        mcpServers,
        extraArgs: !reusable && turn.config ? { 'mcp-config': turn.config } : undefined,
        tools: turn.native
          ? { type: 'preset', preset: 'claude_code' }
          : [
              ...(env.ENABLE_TOOL_SEARCH === 'true' ? ['ToolSearch'] : []),
              ...(turn.ask ? ['AskUserQuestion'] : [])
            ],
        includePartialMessages: true,
        systemPrompt: uploads ? turn.system + '\n' + instructions : turn.system,
        outputFormat: turn.schema
          ? { type: 'json_schema', schema: JSON.parse(turn.schema) }
          : undefined,
        spawnClaudeCodeProcess: ({ args }) => {
          child = start(args);
          child.stderr?.on('data', capture);
          return child;
        },
        canUseTool: async (name, input, options) => {
          if (turn.native) lease?.block('request');
          if (
            turn.local &&
            name === 'ToolSearch' &&
            env.ENABLE_TOOL_SEARCH === 'true' &&
            !options.mcpServer
          )
            return { behavior: 'allow', updatedInput: input };
          if (
            name === 'ExitPlanMode' &&
            !options.mcpServer &&
            turn.native?.reviewMode === 'plan' &&
            turn.requestAskMode &&
            !options.signal.aborted &&
            turn.native.current()
          ) {
            turn.requestAskMode();
            return {
              behavior: 'deny',
              message:
                'Present your finished plan and wait for the user to click “Switch to Ask mode & continue” below. Do not start edits.'
            };
          }
          if (name === 'AskUserQuestion' && turn.ask && !options.mcpServer) {
            const questions = questionsOf('Claude', input.questions, turn.native?.trusted);
            // Claude cancels on both control_cancel_request and teardown.
            // Only withdrawal over a still live connection discards the question.
            const request = new AbortController();
            const cancelRequest = () => {
              const connected =
                !abortController.signal.aborted &&
                child?.exitCode === null &&
                !child.killed &&
                child.stdout.readable &&
                child.stdin.writable;
              request.abort(connected ? QUESTION_WITHDRAWN : undefined);
            };
            if (options.signal.aborted) cancelRequest();
            else options.signal.addEventListener('abort', cancelRequest, { once: true });
            let replies: string[][] | null;
            try {
              replies = questions && (await turn.ask(questions, request.signal));
            } finally {
              options.signal.removeEventListener('abort', cancelRequest);
            }
            if (!questions || !replies || options.signal.aborted)
              return { behavior: 'deny', message: 'No answer was provided.' };
            const answers = Object.fromEntries(
              questions.map((q, i) => [q.id, replies[i].join(', ')])
            );
            return { behavior: 'allow', updatedInput: { ...input, answers } };
          }
          let blocked: NativeBlock | undefined;
          const explain = (why: NativeBlock) => {
            blocked = why;
          };
          const denied = () => ({
            behavior: 'deny' as const,
            message: blocked
              ? blockedMessage(blocked)
              : 'This request was not approved. Do not repeat it or ask the user to retry.'
          });
          if (
            turn.native &&
            !options.mcpServer &&
            !name.startsWith('mcp__') &&
            /^[a-zA-Z0-9_-]+$/.test(name)
          ) {
            const shell =
              name === 'Bash' &&
              typeof input.command === 'string' &&
              (input.run_in_background == null || typeof input.run_in_background === 'boolean') &&
              Object.keys(input).every((k) =>
                ['command', 'description', 'timeout', 'run_in_background'].includes(k)
              );
            const ok = await turn.native.command(
              shell ? String(input.command) : JSON.stringify(input, null, 2),
              turn.cwd,
              'Claude requests your review.',
              options.signal,
              shell ? (input.run_in_background ? 'background command' : 'command') : name,
              explain
            );
            return ok ? { behavior: 'allow', updatedInput: input } : denied();
          }
          const match = /^mcp__(.+?)__(.+)$/.exec(name);
          // The proxy reviews the actual arguments immediately before dispatch.
          if (match && proxy && Object.hasOwn(proxy.servers, match[1])) {
            return options.mcpServer?.source === 'sdk' && options.mcpServer.name === match[1]
              ? { behavior: 'allow', updatedInput: input }
              : denied();
          }
          if (match && match[1] === transferServer) {
            if (
              uploads &&
              match[2] === uploads.spec.name &&
              options.mcpServer?.source === 'sdk' &&
              options.mcpServer.name === transferServer &&
              Object.keys(input).length === 2 &&
              typeof input.attachment === 'string' &&
              typeof input.issueId === 'string'
            )
              return { behavior: 'allow', updatedInput: input };
            return { behavior: 'deny', message: 'This upload is unavailable.' };
          }
          if (match && match[1] === 'uuli-local' && turn.local)
            return { behavior: 'allow', updatedInput: input };
          if (match && turn.native?.trusted && turn.providerTools) {
            const allow = await turn.native.command(
              JSON.stringify(input, null, 2),
              turn.cwd,
              'Claude requested access to this configured tool.',
              options.signal,
              name,
              explain
            );
            return allow ? { behavior: 'allow', updatedInput: input } : denied();
          }
          // The tool prefix flattens colons. Bind approval to the SDK's original server key.
          let denial = 'Uuli did not receive permission for this call.';
          const server = options.mcpServer;
          const service =
            server?.source === 'dynamic' && server.name.replaceAll(':', '_') === match?.[1]
              ? server.name
              : match?.[1];
          if (
            match &&
            service &&
            turn.review &&
            (await turn.review(
              service,
              match[2],
              input,
              options.signal,
              undefined,
              options.toolUseID,
              undefined,
              (message) => {
                denial = message;
              },
              server?.source === 'dynamic' && server.name === service ? 'dynamic' : undefined
            ))
          ) {
            if (options.toolUseID) attempted.set(options.toolUseID, service);
            return { behavior: 'allow', updatedInput: input };
          }
          return { behavior: 'deny', message: denial };
        }
      };
      if (reusable) {
        control.check = options.canUseTool;
        options.canUseTool = (...args) =>
          control.check?.(...args) ??
          Promise.resolve({ behavior: 'deny' as const, message: 'No active request.' });
      }
      const warmed =
        !old &&
        turn.warm &&
        turn.ask &&
        !turn.settings &&
        !turn.native &&
        !uploads &&
        !turn.review &&
        options.canUseTool
          ? await claimClaude(
              {
                chat: turn.warm.chat,
                profile: turn.warm.profile,
                model: turn.model,
                effort: turn.effort,
                schema: turn.schema
              },
              host,
              turn.system,
              options.canUseTool,
              turn.warm.servers
            )
          : undefined;
      if (signal.aborted) {
        warmed?.close();
        return false;
      }
      child = old?.child ?? warmed?.child;
      stream = old?.stream ?? warmed?.stream ?? query({ prompt: prompt(), options });
      try {
        if (warmed) {
          if (reusable) email = (await stream.accountInfo()).email ?? '';
          ready?.resolve(true);
          warmed.send(prompt());
        } else if (ready && verifyClaude) {
          const started = performance.now();
          const account = await stream.accountInfo();
          const ok =
            (await verifyClaude(account.email, signal)) &&
            (!old || (!!account.email && account.email === old.email));
          record('claude.startup', {
            identity: !ok ? 'rejected' : account.email ? 'matched' : 'rechecked',
            ms: Math.round(performance.now() - started)
          });
          if (!ok || signal.aborted) return fail('sign-in');
          email = account.email ?? '';
          if (reusable && turn.warm?.servers) {
            const attached = await stream.setMcpServers(turn.warm.servers);
            if (Object.keys(attached.errors).length || !attached.added.includes('uuli-local'))
              return fail('claude-startup');
          }
          if (signal.aborted) return false;
          ready.resolve(true);
          if (old && (!lease?.possible || (await additions.send(lease.question)) !== 'sent'))
            return fail('claude-session');
          if (old) bindSteering();
        }
        if (turn.onModels && typeof stream.supportedModels === 'function') {
          const receive = turn.onModels;
          void stream
            .supportedModels()
            .then((rows) => {
              if (!signal.aborted) receive(rows);
            })
            .catch(() => {});
        }
        // Use the selected login's existing SDK session. Skip transcript
        // analysis and let the answer stream even if plan reporting fails.
        if (
          turn.plan &&
          typeof stream.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET === 'function'
        ) {
          const at = turn.plan.begin();
          if (at !== undefined) {
            const readPlan = async () => {
              const usage = await stream.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({
                skipBehaviors: true
              });
              if (!signal.aborted) turn.plan?.claude(usage, at);
            };
            void readPlan().catch(() => {});
          }
        }
        // The SDK can close the control channel before getContextUsage
        // returns. Keep just the last main-model request, never session totals.
        let latest: { model: string; used: number } | undefined;
        while (!signal.aborted) {
          const frame = await stream.next();
          if (frame.done) break;
          const event = frame.value;
          observe?.(event);
          const issue = claudeEventIssue(event);
          if (event.type !== 'result' && issue) {
            emit({ type: 'error', error: issue });
            continue;
          }
          if (event.type === 'auth_status' || (event.type === 'assistant' && event.error)) continue;
          const failedResult =
            event.type === 'result' &&
            (event.is_error || event.subtype?.startsWith('error_') || !!issue);
          if (event.type === 'assistant' || (event.type === 'system' && event.subtype === 'init'))
            started = true;
          if (
            event.type === 'system' &&
            event.subtype === 'compact_boundary' &&
            !('parent_tool_use_id' in event && event.parent_tool_use_id)
          )
            latest = undefined;
          if (event.type === 'assistant' && !event.parent_tool_use_id) {
            const { model, usage } = event.message;
            if (
              model &&
              usage &&
              Number.isSafeInteger(usage.input_tokens) &&
              usage.input_tokens >= 0
            ) {
              const used =
                usage.input_tokens +
                (usage.cache_read_input_tokens ?? 0) +
                (usage.cache_creation_input_tokens ?? 0) +
                (usage.output_tokens ?? 0);
              if (Number.isSafeInteger(used) && used > 0) latest = { model, used };
            }
          }
          if (
            event.type === 'assistant' &&
            event.message.content.some(
              (b) => b.type === 'tool_use' && b.name !== 'StructuredOutput'
            )
          )
            lease?.block('tool');
          if (turn.native && event.type === 'system' && event.subtype === 'init') {
            if (event.cwd !== turn.cwd || !turn.native.current()) return fail('claude-session');
            if (
              event.permissionMode !==
              (turn.native.reviewMode === 'ask' ? 'default' : (turn.native.reviewMode ?? 'auto'))
            ) {
              turn.native.unavailable?.(
                'Claude did not start in the selected mode. Check your profile.'
              );
              return fail('claude-settings');
            }
          }
          if (
            (turn.providerTools || (turn.review && turn.onLoginRequired)) &&
            event.type === 'system' &&
            event.subtype === 'init'
          ) {
            if (turn.providerTools)
              turn.native?.status?.configure((event.mcp_servers ?? []).map((s) => s.name));
            for (const server of event.mcp_servers ?? []) {
              turn.native?.status?.update(server.name, server.status);
              if (server.status === 'needs-auth') expired.add(server.name);
              if (server.status === 'pending' || server.status === 'failed') pending = true;
            }
          }
          if (event.type === 'user' && Array.isArray(event.message.content)) {
            for (const block of event.message.content) {
              if (block.type !== 'tool_result') continue;
              turn.native?.status?.result(!block.is_error);
              const server = attempted.get(block.tool_use_id);
              if (server && block.is_error) failed.add(server);
              await turn.writes?.complete(
                block.tool_use_id,
                !block.is_error,
                block.is_error ? { isError: true, content: block.content } : block.content
              );
            }
          }
          if (turn.native && event.type === 'system' && event.subtype === 'permission_denied') {
            if (!event.tool_name.startsWith('mcp__') && event.decision_reason_type !== 'canUseTool')
              await turn.native.review('declined');
            continue;
          }
          if (event.type === 'result') {
            let window: ContextReport['window'];
            // Summary uses local estimates. Full detail makes separate API calls.
            let timer: ReturnType<typeof setTimeout> | undefined;
            try {
              const report =
                typeof stream.getContextUsage === 'function' &&
                (await Promise.race([
                  stream.getContextUsage({ detail: 'summary' }),
                  new Promise<undefined>((resolve) => {
                    timer = setTimeout(() => resolve(undefined), 150);
                  })
                ]));
              if (report && report.totalTokens > 0 && (report.rawMaxTokens ?? report.maxTokens) > 0)
                window = {
                  used: report.totalTokens,
                  limit: report.rawMaxTokens ?? report.maxTokens,
                  ...claudeCounts(report.categories)
                };
            } catch {
              // Older providers can close their input at result.
            } finally {
              clearTimeout(timer);
            }
            if (!window && latest && event.modelUsage) {
              const { model, used } = latest;
              const limit =
                event.modelUsage[model]?.contextWindow ??
                Object.values(event.modelUsage).find((m) => m.canonicalModel === model)
                  ?.contextWindow;
              if (limit && Number.isSafeInteger(limit) && limit > 0) window = { used, limit };
            }
            if (window) emit({ type: 'context.window', ...window });
          }
          // Preserve usage and connector checks without exposing the provider's error text.
          if (failedResult) {
            emit({
              type: 'result',
              is_error: true,
              error: issue ?? claudeIssue(stderr),
              usage: event.usage,
              duration_ms: event.duration_ms,
              duration_api_ms: event.duration_api_ms,
              num_turns: event.num_turns
            });
          } else if (turn.native && event.type === 'result') {
            if (resume && event.session_id !== resume) return fail('claude-session');
            link?.accept(event.session_id);
            emit({ ...event, permission_denials: [] });
          } else if (turn.native && event.type === 'user') {
            // Never retain a native tool result in the event log.
            const blocks = event.message.content;
            if (Array.isArray(blocks))
              emit({
                type: 'user',
                message: {
                  content: blocks.flatMap((b) =>
                    b.type === 'tool_result'
                      ? [{ type: b.type, tool_use_id: b.tool_use_id, is_error: b.is_error }]
                      : []
                  )
                }
              });
            if (turn.native.progress && Array.isArray(blocks)) {
              for (const b of blocks) {
                if (b.type !== 'tool_result') continue;
                const cli = connected.delete(b.tool_use_id);
                if (!cli && !commands.delete(b.tool_use_id)) continue;
                const text =
                  typeof b.content === 'string'
                    ? b.content
                    : b.content?.flatMap((v) => (v.type === 'text' ? [v.text] : [])).join('\n');
                if (cli) {
                  const detail = cliResult(text);
                  if (detail) turn.native.progress(b.tool_use_id, detail);
                  continue;
                }
                const exit = b.is_error ? /^Exit code (\d+)\b/m.exec(text ?? '')?.[1] : '0';
                turn.native.progress(b.tool_use_id, {
                  output: outputTail(text),
                  exit: exit ? Number(exit) : undefined
                });
              }
            }
          } else if (turn.native && event.type === 'assistant') {
            emit({
              type: 'assistant',
              message: {
                ...event.message,
                content: event.message.content.map((b) =>
                  b.type === 'tool_use' ? { type: b.type, id: b.id, name: b.name, input: {} } : b
                )
              }
            });
            if (turn.native.progress) {
              for (const b of event.message.content) {
                if (b.type !== 'tool_use') continue;
                if (b.name === 'Bash') commands.add(b.id);
                const detail = nativeInput(b.name, b.input);
                if (detail?.cli === 'run_cli') connected.add(b.id);
                if (detail) turn.native.progress(b.id, detail);
              }
            }
          } else if (
            !turn.native ||
            event.type !== 'stream_event' ||
            event.event.type !== 'content_block_delta' ||
            event.event.delta.type !== 'input_json_delta'
          )
            emit(event);
          if (event.type === 'result') {
            if (turn.review && turn.onLoginRequired) {
              // Connections can still be starting at init. Ask the same SDK process
              // for status, never infer sign-in from text in tool results.
              if (pending || failed.size) {
                let timer: ReturnType<typeof setTimeout> | undefined;
                try {
                  const rows = await Promise.race([
                    stream.mcpServerStatus(),
                    new Promise<[]>((resolve) => {
                      timer = setTimeout(() => resolve([]), 1000);
                    })
                  ]);
                  for (const row of rows) {
                    turn.native?.status?.update(row.name, row.status);
                    if (
                      row.status === 'needs-auth' ||
                      (row.status === 'failed' && needsLogin(row.error ?? ''))
                    )
                      expired.add(row.name);
                    else if (row.status === 'connected') expired.delete(row.name);
                  }
                } catch {
                  /* Older CLIs can close the stream at result. */
                } finally {
                  clearTimeout(timer);
                }
              }
              for (const server of expired) turn.onLoginRequired(server, failed.has(server));
            }
            if (
              !failedResult &&
              event.subtype === 'success' &&
              email &&
              lease?.possible &&
              host.detach &&
              !signal.aborted
            ) {
              try {
                control.check = undefined;
                const removed = turn.warm?.servers ? await detachLocalServer(stream) : undefined;
                if (
                  !signal.aborted &&
                  (!removed ||
                    (removed.removed.includes('uuli-local') && !Object.keys(removed.errors).length))
                ) {
                  const stop = old || warmed ? undefined : host.detach();
                  warmed?.detach();
                  lease.offer(
                    { stream, input: additions, control, email, child },
                    () => {
                      additions.close();
                      abortController.abort();
                      warmed?.close();
                      try {
                        stream.close();
                      } finally {
                        stop?.();
                      }
                    },
                    () => !abortController.signal.aborted
                  );
                  parked = true;
                }
              } catch {
                /* A completed answer stands even if detaching tools failed. */
              }
            }
            return true;
          }
        }
        return fail(claudeIssue(stderr) ?? (started ? 'claude-stopped' : 'claude-startup'));
      } finally {
        ready?.resolve(false);
        turn.bindInput?.();
        if (!parked) {
          additions.close();
          abortController.abort();
          warmed?.close();
          stream.close();
        }
      }
    } catch (error) {
      return fail(
        claudeIssue(error instanceof Error ? error.message : '') ??
          claudeIssue(stderr) ??
          (started ? 'claude-stopped' : 'claude-startup')
      );
    } finally {
      if (proxy) {
        abortController.abort();
        await proxy.close();
      }
      child?.stderr?.off('data', capture);
      stderr = '';
      signal.removeEventListener('abort', cancel);
    }
  };
}
