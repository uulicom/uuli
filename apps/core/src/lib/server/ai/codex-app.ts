import { approvalRequest, awaitingApproval } from './approval-wait.ts';
import { decodeGeneratedImage, MAX_IMAGES } from '../chat-media.ts';
import { developerKeys } from '../developer-env.ts';
import { blockedMessage, type NativeBlock } from './native-approval.ts';
import { codexReview } from './provider-review.ts';
import { metricsEnabled, observeTokens } from './token-metrics.ts';
import { needsLogin, type LoginNotice } from './connector-login.ts';
import { codexCounts, type CodexSnapshot } from './context-usage.ts';
import { LIVE_SERVER } from '../agent-tools.ts';
import { isDeepStrictEqual } from 'node:util';
import { createInterface } from 'node:readline';
import { parseObject } from './tools-used.ts';
import { record } from '../diagnostics.ts';
import type { Fields } from '../diagnostic-events.ts';
import type { LinearUploads } from './linear-upload.ts';
import type { ChatDriver, ToolApproval } from './chat-driver.ts';

type Frame = Record<string, unknown>;
const obj = (value: unknown): Frame =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Frame) : {};
const name = (value: unknown) => (typeof value === 'string' && value.trim() ? value : '');

function codexActivity(item: Frame) {
  switch (item.type) {
    case 'plan':
    case 'sleep':
      return item.type;
    case 'Extension':
      if (item.kind === 'clock.sleep') return 'sleep';
      break;
    case 'imageView':
      return 'image_view';
    case 'collabAgentToolCall':
    case 'subAgentActivity':
      return 'sub_agent';
  }
}

// Check the effective settings after system and managed layers have been merged.
// Never pass this response to the transcript or diagnostics. It can contain credentials.
function promptsForApps(config: Frame) {
  const apps = obj(config.apps);
  if (
    obj(config.features).tool_call_mcp_elicitation !== true ||
    obj(apps._default).default_tools_approval_mode !== 'prompt'
  )
    return false;
  const safe = (mode: unknown, reviewer: unknown) =>
    (mode == null || mode === 'prompt') && (reviewer == null || reviewer === 'user');
  // Only Uuli's own servers may already be running. The reviewed HTTP
  // servers are supplied separately at thread/start.
  for (const [key, server] of Object.entries(obj(config.mcp_servers))) {
    if (key === 'uuli-local' || key === 'uuli-lookups') continue;
    if (obj(server).enabled !== false) return false;
  }
  return Object.values(apps).every((value) => {
    const app = obj(value);
    return (
      safe(app.default_tools_approval_mode, app.approvals_reviewer) &&
      Object.values(obj(app.tools)).every((entry) =>
        safe(obj(entry).approval_mode, obj(entry).approvals_reviewer)
      )
    );
  });
}

type Comment = Fields<'chat.linearComment'>;

// Keep only the shape of each request. An upload and a comment are separate writes.
function commentShape(
  args: Frame,
  assets: ReadonlyMap<string, string>,
  attempt: number
): Omit<Comment, 'outcome'> {
  const parents = [
    'projectId',
    'documentId',
    'initiativeId',
    'projectMilestoneId',
    'statusUpdateId'
  ];
  const issue = name(args.issueId);
  const body = name(args.body);
  return {
    attempt,
    target: name(args.id)
      ? 'edit'
      : issue
        ? Array.from(assets.values()).includes(issue)
          ? 'approved-issue'
          : 'different-issue'
        : parents.some((key) => name(args[key]))
          ? 'other-parent'
          : 'missing',
    body:
      typeof args.body !== 'string'
        ? 'missing'
        : !body
          ? 'empty'
          : Array.from(assets.keys()).some((url) => body.includes(url))
            ? 'uploaded-file'
            : 'text',
    otherFields: Object.keys(args).some(
      (key) => !['issueId', 'body', 'id', 'parentId', 'statusUpdateType', ...parents].includes(key)
    )
  };
}

function commentOutcome(item: Frame): Comment['outcome'] {
  const result = obj(item.result);
  const toolError = result.isError === true || result.is_error === true;
  if (item.status === 'completed' && !item.error && item.result && !toolError) return 'completed';
  const error = obj(item.error);
  const content = Array.isArray(result.content) ? obj(result.content[0]) : {};
  const message = name(error.message) || name(item.error) || (toolError ? name(content.text) : '');
  if (
    error.code === -32602 ||
    /invalid (?:input|params|arguments)|validation|missing required|exactly one|must provide|is required/i.test(
      message
    )
  )
    return 'invalid-input';
  if (/timed? ?out|deadline exceeded/i.test(message)) return 'timeout';
  if (/unauthorized|forbidden|permission denied|authentication/i.test(message)) return 'access';
  if (/transport|connection (?:closed|reset)|network error/i.test(message)) return 'transport';
  return toolError || item.error ? 'tool-error' : 'unconfirmed';
}

import { displayValue, nativePaths, outputTail, outputWindow } from './native-progress.ts';
import {
  asyncQuestions,
  questionsOf,
  QUESTION_WITHDRAWN,
  type QuestionHandler
} from './questions.ts';
export function trustedCodexArgs(githubDirectory?: string) {
  return [
    '--enable',
    'tool_call_mcp_elicitation',
    ...(githubDirectory
      ? ['-c', 'shell_environment_policy.set.GH_CONFIG_DIR=' + JSON.stringify(githubDirectory)]
      : [])
  ];
}

export function nativeCodexArgs(githubDirectory?: string) {
  return [
    '--enable',
    'shell_tool',
    '--enable',
    'unified_exec',
    '-c',
    'apps._default.approvals_reviewer="user"',
    '-c',
    'shell_environment_policy.inherit="all"',
    '-c',
    'shell_environment_policy.include_only=' +
      JSON.stringify([
        'PATH',
        'HOME',
        'USER',
        'LOGNAME',
        'SHELL',
        'LANG',
        'LC_ALL',
        'TERM',
        'TMPDIR',
        'TZ',
        ...developerKeys,
        ...(githubDirectory ? ['GH_CONFIG_DIR'] : [])
      ]),
    ...(githubDirectory
      ? ['-c', 'shell_environment_policy.set.GH_CONFIG_DIR=' + JSON.stringify(githubDirectory)]
      : []),
    '-c',
    'sandbox_workspace_write.exclude_slash_tmp=true',
    '-c',
    'sandbox_workspace_write.exclude_tmpdir_env_var=true',
    '-c',
    'sandbox_workspace_write.network_access=false'
  ];
}

export function nativePolicy(data: Frame, trusted: boolean, reviewMode?: 'plan' | 'ask') {
  const policy = obj(data.sandbox);
  if (reviewMode)
    return (
      data.approvalsReviewer === 'user' &&
      policy.type === 'readOnly' &&
      policy.networkAccess === false
    );
  if (data.approvalsReviewer !== 'auto_review' || policy.type !== 'workspaceWrite') return false;
  // A trusted profile can configure its own workspace-write options.
  if (trusted) return true;
  return (
    policy.networkAccess === false &&
    policy.excludeTmpdirEnvVar === true &&
    policy.excludeSlashTmp === true &&
    Array.isArray(policy.writableRoots) &&
    policy.writableRoots.every((root) => root === data.cwd)
  );
}

// Codex reports thread totals. Only a fresh thread starts at zero.
// Use the same deltas for the live display and the final ledger row.
export function codexTurnUsage(counts: Frame, prior: Frame | undefined, resumed: boolean) {
  const delta = (field: string) => {
    const value = counts[field];
    const base = prior ? prior[field] : resumed ? undefined : 0;
    if (
      typeof value === 'number' &&
      Number.isSafeInteger(value) &&
      typeof base === 'number' &&
      Number.isSafeInteger(base) &&
      base >= 0 &&
      value >= base
    )
      return value - base;
  };
  return {
    input_tokens: delta('inputTokens'),
    cached_input_tokens: delta('cachedInputTokens'),
    output_tokens: delta('outputTokens'),
    total_tokens: delta('totalTokens')
  };
}

interface Turn {
  onModels?: (models: unknown) => void;
  onGeneratedImage?: (bytes: Buffer) => void;
  linearList?: { server: string; receive: (value: unknown) => void };
  providerTools?: boolean;
  plan?: import('./plan-usage.ts').PlanObserver;
  lease?: import('./continuity.ts').ThreadLease;
  catalog?: import('./local-catalog.ts').LocalCatalog;
  observeUsage?: (usage: Frame) => void;
  native?: import('./native-work.ts').NativeWork;
  ask?: QuestionHandler;
  bindInput?: import('./steering.ts').BindInput;
  stopForHandoff?: () => boolean;
  cwd: string;
  system: string;
  prompt: string;
  backgroundBytes?: number;
  model?: string;
  images: string[];
  schema: string | null;
  review?: ToolApproval;
  writes?: import('./connector-writes.ts').ConnectorWrites;
  uploads?: LinearUploads;
  onLoginRequired?: LoginNotice;
  servers?: Record<string, unknown>;
}

// Only a completed plain exchange may keep its ephemeral thread. Never replay a failed turn.
export function codexApp(turn: Turn): ChatDriver {
  return async ({ start, emit, signal, executable, detach, onStop, checkCodexSignIn }) => {
    let since = performance.now();
    const observe = metricsEnabled() ? observeTokens('codex-app') : undefined;
    const link = turn.native?.trusted ? turn.native.thread : undefined;
    const toolsMatch = link?.bindCodexTools?.(turn.catalog?.spec.tools.map((t) => t.name) ?? []);
    let resuming = toolsMatch === false ? undefined : link?.resume;
    let fresh: Frame | undefined;
    const lease = turn.lease;
    const old = lease?.claim<{
      child: ReturnType<typeof start>;
      lines: ReturnType<typeof createInterface>;
      reader: AsyncIterator<string>;
      thread: string;
      counts: Frame;
      context?: CodexSnapshot;
      nextId: number;
    }>(executable, [turn.catalog?.spec, turn.servers]);
    let context =
      old && !old.context ? undefined : codexCounts(turn, old?.context, lease?.question);
    function compacted() {
      context = undefined;
      emit({ type: 'context.compacted' });
    }
    const child = old?.child ?? start();
    const lines = old?.lines ?? createInterface({ input: child.stdout, crlfDelay: Infinity });
    const reader = old?.reader ?? lines[Symbol.asyncIterator]();
    let counts: Frame = {};
    let parked = false;
    const write = (frame: Frame) => {
      if (!signal.aborted && child.stdin.writable) child.stdin.write(JSON.stringify(frame) + '\n');
    };
    const readConfig = () => {
      if (turn.onModels)
        write({
          id: 'uuli-models',
          method: 'model/list',
          params: { limit: 100, includeHidden: false }
        });
      write({ id: 1, method: 'config/read', params: { cwd: turn.cwd, includeLayers: false } });
    };
    let checkingSignIn = false;
    let thread = old?.thread ?? '',
      active = '',
      phase = 0;
    let answerId = '';
    let usage: Frame | undefined;
    const pending = new Map<string | number, AbortController>();
    const helpers = new Map<string, string>();
    const generated = new Map<string, 'started' | 'completed'>();
    const patches = new Map<string, unknown>();
    const running = new Map<string, Frame>();
    const seen = new Set<string | number>();
    const uploads = turn.review ? turn.uploads : undefined;
    const comments = new Map<string, Omit<Comment, 'outcome'>>();
    let attempt = 0;
    let uploading = 0;
    // Codex can queue two tools in one response. Observe the usage event between them.
    // It is a timing clue only, never an approval or a reason to retry.
    let uploadOrder: Comment['uploadOrder'] = 'no-confirmation';
    // Replies to client requests are separate from the server's permission request IDs.
    let nextId = old?.nextId ?? 4;
    let owned = '';
    let archiving: Promise<void> | undefined;
    // On Stop the normal writer is disabled. Only this recorded ID can be archived.
    function visibility(method: 'thread/archive' | 'thread/unarchive'): Promise<void> {
      if (!owned || !child.stdin.writable) return Promise.resolve();
      return new Promise<void>((resolve) => {
        const id = nextId++;
        const done = () => {
          clearTimeout(timer);
          lines.off('line', receive);
          lines.off('close', done);
          resolve();
        };
        const receive = (line: string) => {
          const reply = parseObject(line);
          if (reply?.id === id && !reply.method) done();
        };
        const timer = setTimeout(done, 1500);
        lines.on('line', receive);
        lines.once('close', done);
        try {
          child.stdin.write(JSON.stringify({ id, method, params: { threadId: owned } }) + '\n');
        } catch {
          done();
        }
      });
    }
    const archive = () => (archiving ??= visibility('thread/archive'));
    const stopArchive = () => {
      void archive().finally(() => lines.close());
    };
    const output = new Map<string, string | null>();
    // Image replies share this connection with steering and approval requests.
    // Publish in generation order even if a later image arrives inline first.
    const imageReads = new Map<number, string>();
    const imageQueue = new Map<string, Buffer | null | undefined>();
    function finishImage(id: string, bytes?: Buffer) {
      imageQueue.set(id, bytes);
      for (const [key, image] of imageQueue) {
        if (image === null) break;
        if (image) turn.onGeneratedImage?.(image);
        imageQueue.delete(key);
      }
      emit({
        type: 'item.completed',
        item: { type: 'image_generation', id, status: bytes ? 'completed' : 'failed' }
      });
    }
    function imageReply(frame: Frame) {
      if (typeof frame.id !== 'number' || frame.method) return false;
      const id = imageReads.get(frame.id);
      if (!id) return false;
      imageReads.delete(frame.id);
      const { result, url } = obj(frame.result);
      const payload =
        result ?? (typeof url === 'string' && /^data:image\//i.test(url) ? url : null);
      finishImage(id, frame.error ? undefined : decodeGeneratedImage(payload));
      return true;
    }
    // The last image read can race turn/completed. A missing reply must not stall a finished chat.
    async function finishReads() {
      const stop = () => lines.close();
      const timer = setTimeout(stop, 5000);
      signal.addEventListener('abort', stop, { once: true });
      try {
        while (imageReads.size && !signal.aborted) {
          const line = await reader.next();
          if (line.done || signal.aborted) break;
          const frame = parseObject(line.value);
          if (frame && !frame.method && typeof frame.id === 'number' && !imageReply(frame))
            preparing.get(frame.id)?.(frame.error ? null : frame.result);
        }
        if (!signal.aborted) for (const id of imageReads.values()) finishImage(id);
        imageReads.clear();
      } finally {
        clearTimeout(timer);
        signal.removeEventListener('abort', stop);
      }
    }
    const preparing = new Map<number, (result: unknown) => void>();
    const steer: import('./steering.ts').Steer = async (text, files) => {
      if (signal.aborted || !child.stdin.writable || !active) return 'queue';
      lease?.block('request');
      const expectedTurnId = active;
      return new Promise<import('./steering.ts').Delivery>((resolve) => {
        const id = nextId++;
        const timer = setTimeout(() => finish(null), 10000);
        const finish = (reply: unknown) => {
          clearTimeout(timer);
          preparing.delete(id);
          resolve(obj(reply).turnId === expectedTurnId ? 'sent' : 'unknown');
        };
        preparing.set(id, finish);
        write({
          id,
          method: 'turn/steer',
          params: {
            threadId: thread,
            expectedTurnId,
            input: [
              ...(files ?? []).flatMap(({ picture }) =>
                picture ? [{ type: 'localImage', path: picture.path }] : []
              ),
              { type: 'text', text, text_elements: [] }
            ]
          }
        });
      });
    };
    const questionIds = new Set<string>();
    const explained = new Set<string>();
    let restoredQuestion = false;
    let cancelledPreview = false;
    let cancelledPullRequest = false;
    const answers: Promise<string | null>[] = [];
    // After turn/completed the reader can be awaiting a card instead of reading
    // the next frame. EOF or a dead child must still invalidate that answer.
    const disconnected = new AbortController();
    const disconnect = () => disconnected.abort();
    const questionSignal = AbortSignal.any([signal, disconnected.signal]);
    lines.once('close', disconnect);
    child.stdout.once('close', disconnect);
    child.stdin.once('close', disconnect);
    child.once?.('exit', disconnect);
    let startId = 3;
    function startTurn(input: unknown[]) {
      explained.clear();
      write({
        id: startId,
        method: 'turn/start',
        params: {
          threadId: thread,
          input,
          outputSchema: turn.schema ? JSON.parse(turn.schema) : null
        }
      });
    }
    // The account response is independent of the thread. Never wait for it or
    // pass account metadata to emit(), the transcript or the model.
    function readPlan() {
      const at = turn.plan?.begin();
      if (at === undefined) return;
      const id = nextId++;
      preparing.set(id, (reply) => {
        preparing.delete(id);
        if (reply) turn.plan?.codex(reply, at);
      });
      write({ id, method: 'account/rateLimits/read', params: {} });
    }
    // Async questions are notifications. Codex can finish while the card is still open.
    // Steer a live turn once. Only unsent answers can start a follow-up on this same thread.
    async function answerAsync(
      questions: NonNullable<ReturnType<typeof asyncQuestions>>,
      batch: number
    ) {
      if (questionSignal.aborted) return null;
      let restored = false;
      const replies = await turn.ask?.(questions, questionSignal, () => {
        restored = true;
      });
      if (restored && !replies) {
        restoredQuestion = true;
        return '';
      }
      if (!replies || questionSignal.aborted) return null;
      const text =
        'Answers to question batch ' +
        batch +
        ' in order (preferences only): ' +
        JSON.stringify(replies);
      if (!active) return text;
      return (await steer(text)) === 'sent' ? '' : null;
    }
    const remote = (
      server: string,
      tool: string,
      args: Frame,
      stop: AbortSignal
    ): Promise<unknown> =>
      new Promise((resolve) => {
        if (stop.aborted || signal.aborted) return resolve(null);
        const id = nextId++;
        const abort = () => done(null);
        const done = (result: unknown) => {
          preparing.delete(id);
          stop.removeEventListener('abort', abort);
          resolve(result);
        };
        preparing.set(id, done);
        stop.addEventListener('abort', abort, { once: true });
        write({
          id,
          method: 'mcpServer/tool/call',
          params: {
            threadId: thread,
            server,
            tool,
            arguments: args
          }
        });
      });
    const cancel = () => {
      for (const request of pending.values()) request.abort();
      pending.clear();
    };
    signal.addEventListener('abort', cancel, { once: true });
    const request = async (id: string | number, method: string, p: Frame) => {
      if (seen.has(id)) throw new Error('Repeated request');
      seen.add(id);
      const controller = new AbortController();
      pending.set(id, controller);
      let blocker: string | undefined;
      let approvedWrite: string | undefined;
      const blocked = (reason: NativeBlock) => {
        blocker = blockedMessage(reason);
      };
      let result: Frame;
      if (
        method === 'item/tool/call' &&
        turn.catalog &&
        p.namespace === turn.catalog.spec.name &&
        thread &&
        active &&
        p.threadId === thread &&
        p.turnId === active &&
        name(p.callId)
      ) {
        const tool = name(p.tool);
        const step = { type: 'mcp_tool_call', server: LIVE_SERVER, tool, id: p.callId };
        emit({ type: 'item.started', item: step });
        const catalog = turn.catalog;
        const invoke = () => catalog.call(tool, p.arguments, controller.signal);
        const reply = await (tool === 'dev_server' || tool === 'pull_request'
          ? approvalRequest.run({ tool, signal: controller.signal }, invoke)
          : invoke());
        if (signal.aborted || controller.signal.aborted) return;
        emit({
          type: 'item.completed',
          item: {
            ...step,
            status: reply.isError ? 'failed' : 'completed',
            result: { content: reply.content, is_error: !!reply.isError }
          }
        });
        const contentItems = reply.content?.map((b) =>
          b.type === 'image' && b.mimeType && b.data
            ? { type: 'inputImage', imageUrl: 'data:' + b.mimeType + ';base64,' + b.data }
            : { type: 'inputText', text: b.text ?? '' }
        );
        context?.received(
          tool,
          reply.content?.flatMap((b) => (b.type === 'text' && b.text ? [b.text] : [])) ?? []
        );
        result = { success: !reply.isError, contentItems };
      } else if (
        method === 'item/tool/call' &&
        uploads &&
        p.tool === uploads.spec.name &&
        !p.namespace &&
        thread &&
        active &&
        p.threadId === thread &&
        p.turnId === active &&
        name(p.callId)
      ) {
        const step = {
          type: 'mcp_tool_call',
          server: uploads.server,
          tool: 'upload',
          id: p.callId
        };
        emit({ type: 'item.started', item: step });
        uploading++;
        const outcome = await uploads
          .upload(obj(p.arguments), controller.signal, (args, stop) =>
            remote(uploads.server, 'prepare_file_upload', args, stop)
          )
          .catch(() => undefined);
        uploading--;
        if (outcome) uploadOrder = 'before-usage-update';
        record('chat.linearUpload', { outcome: outcome ? 'confirmed' : 'unconfirmed' });
        emit({
          type: 'item.completed',
          item: { ...step, status: outcome ? 'completed' : 'failed' }
        });
        // In Code Mode, inputText stays a string even when it contains valid JSON.
        const errorMessage = uploads.failure(obj(p.arguments).attachment);
        if (p.supportedResultFormat === 'structuredContent') {
          result = outcome
            ? { success: true, structuredContent: outcome }
            : { success: false, errorMessage };
        } else {
          result = {
            success: !!outcome,
            contentItems: [
              { type: 'inputText', text: outcome ? JSON.stringify(outcome) : errorMessage }
            ]
          };
        }
      } else if (method === 'mcpServer/elicitation/request') {
        const meta = obj(p._meta);
        const args = obj(meta.tool_params);
        const tool = name(meta.tool_name);
        const server = name(p.serverName);
        const service = server === 'codex_apps' ? name(meta.connector_name) || server : server;
        const account = name(meta.connected_account_email);
        let allow = false;
        const match = [...running.entries()].find(
          ([, item]) =>
            item.server === server && item.tool === tool && isDeepStrictEqual(item.arguments, args)
        );
        if (
          match &&
          (turn.review || turn.providerTools) &&
          active &&
          thread === p.threadId &&
          active === p.turnId &&
          p.mode === 'form' &&
          meta.codex_approval_kind === 'mcp_tool_call' &&
          server &&
          tool &&
          args === meta.tool_params &&
          !service.includes('__') &&
          server !== 'uuli-local' &&
          server !== 'uuli-lookups'
        ) {
          running.delete(match[0]);
          const origin = { server, connectorId: name(meta.connector_id), account };
          const lookup = async (read: string, params: Frame) => {
            if (!['list_issues', 'list_comments'].includes(read)) return;
            if (
              !(await turn.review?.(
                service,
                read,
                { ...(account ? { account } : {}), arguments: params },
                controller.signal,
                origin,
                'check:' + match[0]
              ))
            )
              return;
            const step = { type: 'mcp_tool_call', server, tool: read, id: 'check:' + match[0] };
            emit({ type: 'item.started', item: step });
            const response = await remote(
              server,
              read,
              params,
              AbortSignal.any([controller.signal, AbortSignal.timeout(15000)])
            );
            emit({
              type: 'item.completed',
              item: { ...step, status: response && !obj(response).isError ? 'completed' : 'failed' }
            });
            return response;
          };
          const comment =
            uploads && server === uploads.server && tool === 'save_comment'
              ? {
                  ...commentShape(args, uploads.assets, ++attempt),
                  uploadOrder: uploading ? ('pending' as const) : uploadOrder
                }
              : undefined;
          allow =
            turn.native?.trusted && turn.providerTools
              ? await turn.native.command(
                  JSON.stringify({ server, tool, account, args }, null, 2),
                  turn.cwd,
                  'Codex requested access to this configured tool.',
                  controller.signal,
                  'MCP',
                  blocked
                )
              : await turn.review!(
                  service,
                  tool,
                  { ...(account ? { account } : {}), arguments: args },
                  controller.signal,
                  origin,
                  match[0],
                  lookup,
                  (message) => {
                    blocker = message;
                  }
                ).catch(() => false);
          if (allow) approvedWrite = match[0];
          if (comment) {
            const accepted = allow && !controller.signal.aborted;
            record('chat.linearComment', {
              ...comment,
              outcome: accepted ? 'allowed' : 'declined'
            });
            if (accepted) comments.set(match[0], comment);
          }
        } else if (turn.native?.trusted && turn.providerTools) blocked('mismatch');
        result = { action: allow ? 'accept' : 'decline', content: allow ? {} : null };
      } else if (
        [
          'item/commandExecution/requestApproval',
          'item/fileChange/requestApproval',
          'item/permissions/requestApproval'
        ].includes(method)
      ) {
        const item = name(p.itemId);
        result =
          method === 'item/permissions/requestApproval'
            ? { permissions: {}, scope: 'turn' }
            : { decision: 'decline' };
        if (
          turn.native &&
          thread &&
          active &&
          p.threadId === thread &&
          p.turnId === active &&
          item
        ) {
          result = await codexReview(
            method,
            p,
            turn.native,
            controller.signal,
            patches.get(item),
            blocked,
            turn.catalog?.spec.tools.some((tool) => tool.name === 'run_command')
              ? () => {
                  blocker =
                    'The user switched to Auto. Uuli declined the native shell request before execution. Use uuli_local.run_command for ordinary checkout commands, including the pending command if still needed. It checks current permissions. Never repeat a command that may have run or bypass a refusal.';
                }
              : undefined
          );
        } else if (turn.native) {
          blocked('mismatch');
          turn.native.unavailable?.('Uuli could not match the Codex approval to this local turn.');
        }
      } else if (method === 'item/tool/requestUserInput') {
        // Connector elicitations must still go through the separate tool review.
        const questions =
          turn.ask &&
          thread &&
          active &&
          p.threadId === thread &&
          p.turnId === active &&
          name(p.itemId) &&
          !running.has(name(p.itemId)) &&
          questionsOf('Codex', p.questions, turn.native?.trusted);
        const replies = questions && (await turn.ask?.(questions, controller.signal));
        result = {
          answers:
            questions && replies
              ? Object.fromEntries(questions.map((q, i) => [q.id, { answers: replies[i] }]))
              : {}
        };
      } else {
        pending.delete(id);
        write({ id, error: { code: -32601, message: 'Unsupported request' } });
        return;
      }
      if (!pending.delete(id) || controller.signal.aborted) {
        if (approvedWrite) await turn.writes?.cancel(approvedWrite);
        return;
      }
      write({ id, result });
      // Approval responses only carry a decision. Explain a Uuli block once
      // on the same active turn. Never start another turn or replay a notice.
      if (
        blocker &&
        active &&
        p.threadId === thread &&
        p.turnId === active &&
        !explained.has(blocker)
      ) {
        explained.add(blocker);
        void steer(blocker);
      }
    };
    try {
      if (old && lease) {
        phase = 3;
        startId = nextId++;
        emit({ type: 'thread.started', thread_id: thread });
        startTurn([{ type: 'text', text: lease.question, text_elements: [] }]);
        readPlan();
      } else
        write({
          id: 0,
          method: 'initialize',
          params: {
            clientInfo: {
              name: import.meta.env?.PROD ? 'uuli' : 'uuli_dev',
              title: import.meta.env?.PROD ? 'Uuli' : 'Uuli Dev',
              version: '1.0.0'
            },
            capabilities: { experimentalApi: true }
          }
        });
      function fail(
        reason: Fields<'codex.failed'>['reason'] = 'protocol-mismatch',
        info?: Fields<'codex.failed'>['info']
      ): false {
        record(
          'codex.failed',
          { reason: signal.aborted ? 'aborted' : reason, ...(info ? { info } : {}) },
          'error'
        );
        return false;
      }
      while (!signal.aborted) {
        const { value: line, done } = await reader.next();
        if (done) break;
        if (signal.aborted) return fail();
        if (!line.trim()) continue;
        const frame = obj(JSON.parse(line));
        const method = name(frame.method),
          id = frame.id;
        const p = obj(frame.params);
        if (method && (typeof id === 'number' || typeof id === 'string')) {
          lease?.block(method === 'item/tool/call' ? 'tool' : 'request');
          if (seen.has(id)) return fail();
          void request(id, method, p).catch(() => child.stdin.end());
          continue;
        }
        if (!method) {
          if (id === 'uuli-models') {
            if (!frame.error) turn.onModels?.(obj(frame.result).data);
            continue;
          }
          if (checkingSignIn) {
            if (id !== 'uuli-sign-in') return fail();
            checkingSignIn = false;
            const data = obj(frame.result);
            // Only an explicit missing login is conclusive. Non-OpenAI providers can run
            // with no OpenAI account. Keep identity, plan and errors out of every event.
            if (!frame.error && data.requiresOpenaiAuth === true && data.account === null) {
              emit({ type: 'error', message: 'login required' });
              return fail('sign-in');
            }
            readConfig();
            continue;
          }
          if (imageReply(frame)) continue;
          if (typeof id === 'number' && id >= 4 && id < nextId && id !== startId) {
            preparing.get(id)?.(frame.error ? null : frame.result);
            continue;
          }
          // A missing rollout can fall back only before sending any user input.
          if (
            phase === 2 &&
            id === 2 &&
            frame.error &&
            resuming &&
            fresh &&
            turn.native?.current()
          ) {
            await archive();
            owned = '';
            archiving = undefined;
            resuming = undefined;
            write(fresh);
            continue;
          }
          if (id !== (phase === 3 ? startId : phase) || frame.error || !frame.result) return fail();
          if (phase < 3) {
            const now = performance.now();
            record('codex.startup', {
              phase: phase === 0 ? 'initialize' : phase === 1 ? 'config' : 'thread',
              ms: Math.round(now - since)
            });
            since = now;
          }
          const data = obj(frame.result);
          if (phase === 0) {
            write({ method: 'initialized' });
            if (checkCodexSignIn) {
              checkingSignIn = true;
              write({
                id: 'uuli-sign-in',
                method: 'account/read',
                params: { refreshToken: false }
              });
            } else readConfig();
          } else if (phase === 1) {
            const config = obj(data.config);
            const shell = obj(config.shell_environment_policy);
            if (
              turn.native?.githubDirectory &&
              (obj(shell.set).GH_CONFIG_DIR !== turn.native.githubDirectory ||
                (!turn.native.trusted && !Array.isArray(shell.include_only)) ||
                (Array.isArray(shell.include_only) &&
                  shell.include_only.length > 0 &&
                  !shell.include_only.includes('GH_CONFIG_DIR')))
            )
              return fail();
            if (turn.native?.trusted) {
              if (!turn.native.current()) return fail();
              const names = Object.entries(obj(config.mcp_servers))
                .filter(([, s]) => obj(s).enabled !== false)
                .map(([id]) => id);
              if (!turn.providerTools && names.length) {
                turn.native.unavailable?.(
                  'Your profile has active MCP servers. Check Connected tools for this chat.'
                );
                return fail();
              }
              turn.native.status?.configure(names);
            } else if (!promptsForApps(config)) return fail();
            if (
              turn.native &&
              !turn.native.trusted &&
              (!turn.native.current() ||
                obj(config.features).shell_tool !== true ||
                obj(config.features).unified_exec !== true ||
                shell.inherit !== 'all' ||
                obj(obj(config.apps)._default).approvals_reviewer !== 'user')
            )
              return fail();
            // A resumed thread may have been started under different profile defaults.
            const mode = {
              approvalPolicy: 'on-request',
              approvalsReviewer: turn.native && !turn.native.reviewMode ? 'auto_review' : 'user',
              sandbox: turn.native && !turn.native.reviewMode ? 'workspace-write' : 'read-only'
            };
            fresh = {
              id: 2,
              method: 'thread/start',
              params: {
                cwd: turn.cwd,
                ephemeral: !link?.recordCodex,
                ...(link?.recordCodex && { threadSource: 'uuli' }),
                config:
                  !turn.native?.trusted && (turn.review || turn.linearList) && turn.servers
                    ? Object.fromEntries(
                        Object.entries(turn.servers).map(([key, value]) => [
                          'mcp_servers.' + key,
                          turn.native ? { ...obj(value), approvals_reviewer: 'user' } : value
                        ])
                      )
                    : undefined,
                model: turn.model,
                ...mode,
                dynamicTools: uploads
                  ? [uploads.spec]
                  : turn.catalog
                    ? [turn.catalog.spec]
                    : undefined,
                developerInstructions: uploads
                  ? turn.system +
                    '\nFor an explicit request to put an attached file in a Linear comment, use upload_to_linear with the exact current marker and issue identifier. Do not call prepare_file_upload yourself. On success, include the returned Markdown unchanged in save_comment on that issue. An upload alone does not post a comment.'
                  : turn.system
              }
            };
            if (!resuming) write(fresh);
            else {
              const resume = {
                id: 2,
                method: 'thread/resume',
                params: {
                  threadId: resuming,
                  ...mode,
                  cwd: turn.cwd,
                  model: turn.model,
                  developerInstructions: turn.system,
                  excludeTurns: true
                }
              };
              if (link?.unarchive && link.recordCodex) {
                owned = resuming;
                onStop?.(archive);
                signal.addEventListener('abort', stopArchive, { once: true });
                // An active thread can reject unarchive. Resume still verifies the exact ID.
                await visibility('thread/unarchive');
              }
              write(resume);
            }
          } else if (phase === 2) {
            thread = name(obj(data.thread).id);
            if (
              !thread ||
              (resuming && resuming !== thread) ||
              (!turn.native?.trusted && obj(data.thread).ephemeral !== true)
            )
              return fail();
            if (
              link?.recordCodex &&
              obj(data.thread).ephemeral !== true &&
              (await link.recordCodex(thread).catch(() => false))
            ) {
              owned = thread;
              onStop?.(archive);
              signal.addEventListener('abort', stopArchive, { once: true });
              if (signal.aborted) return fail();
            }
            if (turn.native) {
              if (!turn.native.current() || data.cwd !== turn.cwd) return fail();
              if (
                data.approvalPolicy !== 'on-request' ||
                !nativePolicy(data, !!turn.native.trusted, turn.native.reviewMode)
              ) {
                turn.native.unavailable?.(
                  'Codex did not start in the selected mode. Check your profile.'
                );
                return fail();
              }
            } else if (
              data.approvalPolicy !== 'on-request' ||
              data.approvalsReviewer !== 'user' ||
              obj(data.sandbox).type !== 'readOnly' ||
              obj(data.sandbox).networkAccess !== false
            )
              return fail();
            // A batch picker has no user prompt. End after one fixed connector read.
            if (turn.linearList) {
              const server = turn.linearList.server;
              if (obj(turn.servers?.[server]).url !== 'https://mcp.linear.app/mcp') return fail();
              write({
                id: 3,
                method: 'mcpServer/tool/call',
                params: { threadId: thread, server, tool: 'list_issues', arguments: { limit: 50 } }
              });
              phase++;
              continue;
            }
            link?.accept(thread);
            emit({ type: 'thread.started', thread_id: thread });
            const input = [
              ...turn.images.map((path) => ({ type: 'localImage', path })),
              { type: 'text', text: resuming ? link!.prompt : turn.prompt, text_elements: [] }
            ];
            startTurn(input);
            readPlan();
          } else if (phase === 3) {
            if (turn.linearList) {
              if (data.isError) return fail();
              turn.linearList.receive(data);
              return true;
            }
            const next = name(obj(data.turn).id);
            if (!next || (active && active !== next)) return fail();
            active = next;
          } else return fail();
          phase++;
          continue;
        }
        if (method === 'mcpServer/startupStatus/updated')
          turn.native?.status?.update(name(p.name), p.status);
        if (
          method === 'mcpServer/startupStatus/updated' &&
          turn.review &&
          turn.servers &&
          p.status === 'failed' &&
          Object.hasOwn(turn.servers, name(p.name)) &&
          (p.failureReason === 'reauthenticationRequired' ||
            needsLogin(name(p.error)) ||
            needsLogin(name(obj(p.error).message)))
        ) {
          turn.native?.status?.update(name(p.name), 'needs-auth');
          turn.onLoginRequired?.(name(p.name));
        }
        if (method === 'account/rateLimits/updated') {
          turn.plan?.codex(p);
          continue;
        }
        if (!thread || p.threadId !== thread) continue;
        if (method === 'serverRequest/resolved') {
          const key = p.requestId as string | number;
          pending.get(key)?.abort(QUESTION_WITHDRAWN);
          pending.delete(key);
          continue;
        }
        if (method === 'turn/started') {
          const next = name(obj(p.turn).id);
          if (!next || (active && active !== next)) return fail();
          active = next;
          turn.bindInput?.(steer);
          emit({ type: 'turn.started' });
          continue;
        }
        if (!active) continue;
        if (method === 'turn/completed' && obj(p.turn).id === active) {
          if (obj(p.turn).status === 'failed') {
            // Trust only the terminal status for this turn, never a transient retry or a
            // connector's own auth failure. Do not forward any provider-supplied strings.
            const info = obj(obj(p.turn).error).codexErrorInfo;
            if (info === 'unauthorized') emit({ type: 'turn.failed', message: 'login required' });
            if (info === 'usageLimitExceeded')
              emit({ type: 'turn.failed', message: 'usage limit' });
            return fail(
              'turn-failed',
              info === 'unauthorized' ||
                info === 'usageLimitExceeded' ||
                info === 'contextWindowExceeded'
                ? info
                : 'other'
            );
          }
          if (obj(p.turn).status !== 'completed') return fail('turn-interrupted');
          if (pending.size) {
            const waiting = new Set(
              [...pending.values()].map((c) => awaitingApproval.get(c.signal))
            );
            if (waiting.has(undefined)) return fail('pending-at-complete');
            // Abort the still-unanswered cards before returning control to the chat.
            cancelledPreview ||= waiting.has('dev_server');
            cancelledPullRequest ||= waiting.has('pull_request');
            cancel();
          }
          answerId = '';
          if (answers.length) {
            active = '';
            turn.bindInput?.();
            // A missing acknowledgement is ambiguous. Never send the same answer twice.
            for (const finish of preparing.values()) finish(null);
            const replies = await Promise.all(answers.splice(0));
            if (questionSignal.aborted || !child.stdin.writable || replies.includes(null))
              return fail('question-interrupted');
            const input = replies
              .filter(Boolean)
              .map((text) => ({ type: 'text', text, text_elements: [] }));
            if (input.length) {
              phase = 3;
              startId = nextId++;
              startTurn(input);
              readPlan();
              continue;
            }
          }
          if (imageReads.size) {
            active = '';
            turn.bindInput?.();
            await finishReads();
            if (signal.aborted) return fail();
          }
          emit({
            type: 'turn.completed',
            usage,
            ...(restoredQuestion ? { restoredQuestion } : {}),
            ...(cancelledPreview ? { cancelledPreview } : {}),
            ...(cancelledPullRequest ? { cancelledPullRequest } : {})
          });
          if (lease?.possible && usage && detach && !signal.aborted) {
            const stop = old ? undefined : detach();
            lease.offer(
              { child, lines, reader, thread, counts, nextId, context: context?.snapshot() },
              () => {
                lines.close();
                stop?.();
              },
              () =>
                child.exitCode === null &&
                child.signalCode === null &&
                child.stdin.writable &&
                !child.stdout.destroyed
            );
            parked = true;
          }
          return true;
        }
        if (p.turnId !== active) continue;
        if (method === 'item/autoApprovalReview/completed' && turn.native) {
          const status = obj(p.review).status;
          if (
            status === 'approved' ||
            status === 'denied' ||
            status === 'timedOut' ||
            status === 'aborted'
          )
            await turn.native.review(
              status === 'approved'
                ? 'allowed'
                : status === 'denied'
                  ? 'declined'
                  : status === 'timedOut'
                    ? 'expired'
                    : 'cancelled'
            );
          continue;
        }
        if (method === 'thread/compacted') compacted();
        if (method === 'thread/tokenUsage/updated') {
          const report = obj(p.tokenUsage);
          // Only the latest model call describes the window. Totals include repeated inputs.
          emit({
            type: 'context.window',
            used: obj(report.last).totalTokens,
            limit: report.modelContextWindow,
            categories: context?.estimate(
              obj(report.last).totalTokens,
              obj(report.last).outputTokens
            )
          });
          if (uploads?.assets.size) uploadOrder = 'after-usage-update';
          observe?.(obj(p.tokenUsage));
          counts = obj(obj(p.tokenUsage).total);
          usage = codexTurnUsage(counts, old?.counts, !!resuming);
          turn.observeUsage?.(usage);
        }
        if (turn.native?.progress && method === 'item/commandExecution/outputDelta') {
          const id = name(p.itemId);
          const previous = output.get(id);
          if (previous != null && typeof p.delta === 'string') {
            const chunk = previous + p.delta;
            const all = chunk.includes('PRIVATE KEY-----') ? null : outputWindow(chunk);
            output.set(id, all);
            // Never expose half a line while the rest of a credential may still be arriving.
            turn.native.progress(id, {
              output: all ? outputTail(all.slice(0, all.lastIndexOf('\n') + 1)) : undefined
            });
          }
          continue;
        }
        if (method === 'item/agentMessage/delta' || method === 'item/reasoning/summaryTextDelta') {
          emit({
            type: 'item.updated',
            item: {
              id: p.itemId,
              type: method.includes('reasoning') ? 'reasoning' : 'agent_message'
            },
            ...(method === 'item/agentMessage/delta' &&
            answerId &&
            p.itemId === answerId &&
            typeof p.delta === 'string'
              ? { delta: p.delta }
              : {})
          });
        }
        if (method === 'item/started' || method === 'item/completed') {
          const item = obj(p.item);
          // Only stream the active structured reply. Public updates and questions wait for completion.
          if (item.type === 'agentMessage' && method === 'item/started') {
            answerId =
              turn.schema &&
              (item.phase == null || item.phase === 'final_answer') &&
              item.delivery !== 'async' &&
              item.questions == null
                ? name(item.id)
                : '';
          } else if (method === 'item/completed' && item.id === answerId) answerId = '';
          if (item.type === 'contextCompaction') {
            if (method === 'item/completed') compacted();
            continue;
          }
          if (
            !['userMessage', 'agentMessage', 'reasoning'].includes(name(item.type)) ||
            item.delivery === 'async' ||
            item.questions != null
          )
            lease?.block('item');
          if (
            (item.type === 'Extension' && item.kind === 'image_gen.generation') ||
            item.type === 'imageGeneration' ||
            item.type === 'image_generation_call'
          ) {
            // Only the normalized event reaches traces, history and live progress.
            const id = name(item.id);
            if (!id || id.length > 256) continue;
            const started = method === 'item/started';
            const previous = generated.get(id);
            if (previous ? started || previous === 'completed' : generated.size >= MAX_IMAGES)
              continue;
            generated.set(id, started ? 'started' : 'completed');
            if (started) {
              emit({ type: 'item.started', item: { type: 'image_generation', id } });
            } else if (item.status !== 'completed' || item.failure || item.error) {
              finishImage(id);
            } else if (item.result == null && name(item.fileId)) {
              const requestId = nextId++;
              imageQueue.set(id, null);
              imageReads.set(requestId, id);
              write({
                id: requestId,
                method: 'thread/image/read',
                params: { threadId: thread, turnId: active, itemId: id, index: 0 }
              });
            } else finishImage(id, decodeGeneratedImage(item.result));
            continue;
          }
          // Keep private paths, helper prompts and agent state out of the event stream.
          const activity = codexActivity(item);
          if (activity) {
            let id = name(item.id);
            if (!id || id.length > 256) continue;
            // The review card is published on closeTurn. Sleeping for that card
            // deadlocks the parent. Leave real tool calls and other waits alone.
            if (
              activity === 'sleep' &&
              method === 'item/started' &&
              !pending.size &&
              !running.size &&
              !patches.size &&
              !output.size &&
              !answers.length &&
              turn.stopForHandoff?.()
            ) {
              write({
                id: nextId++,
                method: 'turn/interrupt',
                params: { threadId: thread, turnId: active }
              });
              return fail('handoff-interrupt');
            }
            let type = method.replace('/', '.');
            // Each helper update can be a separate, completed item. Track the helper until it stops.
            const helper = item.type === 'subAgentActivity' && name(item.agentThreadId);
            if (helper) {
              id = helpers.get(helper) ?? id;
              if (item.kind === 'started' || item.kind === 'interacted') {
                if (helpers.has(helper)) continue;
                helpers.set(helper, id);
                type = 'item.started';
              } else if (method === 'item/completed') helpers.delete(helper);
            }
            emit({
              type,
              item: {
                type: activity,
                id,
                ...(activity === 'plan' &&
                  method === 'item/completed' && { text: name(item.text) }),
                ...(activity === 'sub_agent' && {
                  status:
                    item.kind === 'interrupted' || item.status === 'interrupted'
                      ? 'interrupted'
                      : item.status === 'failed'
                        ? 'failed'
                        : undefined
                })
              }
            });
            continue;
          }
          if (
            item.type === 'agentMessage' &&
            item.delivery === 'async' &&
            item.questions != null &&
            turn.ask
          ) {
            const key = name(item.id);
            if (method === 'item/started' || !key || questionIds.has(key)) continue;
            const questions = asyncQuestions(item.questions, turn.native?.trusted);
            if (running.has(key)) return fail('async-question-invalid');
            if (!questions) {
              // Async deliveries are notifications without an RPC id. Send validation feedback on the active turn only.
              questionIds.add(key);
              void steer(
                'Invalid question batch. Retry with 1 to 4 non-secret questions with titles and distinct options using strings or labels with optional descriptions.'
              ).catch(() => {});
              continue;
            }
            questionIds.add(key);
            answers.push(answerAsync(questions, questionIds.size).catch(() => null));
            continue;
          }
          const type = (
            {
              agentMessage: 'agent_message',
              mcpToolCall: 'mcp_tool_call',
              reasoning: 'reasoning',
              commandExecution: 'command_execution',
              fileChange: 'file_change',
              webSearch: 'web_search'
            } as Record<string, string>
          )[name(item.type)];
          if (!type) continue;
          if (type === 'mcp_tool_call' && name(item.id)) {
            if (method === 'item/started') running.set(name(item.id), item);
            else {
              const id = name(item.id);
              const server = name(running.get(id)?.server) || name(item.server);
              const error = obj(item.error);
              if (
                turn.review &&
                turn.servers &&
                Object.hasOwn(turn.servers, server) &&
                (error.code === 401 ||
                  error.status === 401 ||
                  needsLogin(name(error.message) || name(item.error)))
              ) {
                turn.onLoginRequired?.(server, true);
              }
              running.delete(id);
              const comment = comments.get(id);
              if (comment) {
                record('chat.linearComment', { ...comment, outcome: commentOutcome(item) });
                comments.delete(id);
              }
            }
          }
          if (turn.native && type === 'file_change' && name(item.id)) {
            if (method === 'item/started') patches.set(name(item.id), item.changes);
            else patches.delete(name(item.id));
          }
          if (turn.native && (type === 'command_execution' || type === 'file_change')) {
            if (
              method === 'item/completed' &&
              (item.status === 'completed' || item.status === 'failed')
            )
              turn.native.status?.result(
                item.status === 'completed' && (item.exitCode == null || item.exitCode === 0)
              );
            emit({
              type: method.replace('/', '.'),
              item: { type, id: item.id, status: item.status, exit_code: item.exitCode }
            });
            const id = name(item.id);
            if (turn.native.progress && id) {
              if (type === 'file_change')
                turn.native.progress(id, { paths: nativePaths(item.changes) });
              else {
                if (method === 'item/started') output.set(id, '');
                turn.native.progress(id, {
                  command: displayValue(item.command),
                  output:
                    output.get(id) === null
                      ? undefined
                      : outputTail(item.aggregatedOutput || output.get(id)),
                  exit: typeof item.exitCode === 'number' ? item.exitCode : undefined
                });
                if (method === 'item/completed') output.delete(id);
              }
            }
            continue;
          }
          const result = obj(item.result);
          if (
            !turn.catalog &&
            type === 'mcp_tool_call' &&
            method === 'item/completed' &&
            item.server === LIVE_SERVER &&
            Array.isArray(result.content)
          ) {
            context?.received(
              name(item.tool),
              result.content.flatMap((b) =>
                b?.type === 'text' && typeof b.text === 'string' ? [b.text] : []
              )
            );
          }
          const isError = result.isError === true || result.is_error === true;
          if (type === 'mcp_tool_call' && method === 'item/completed' && turn.writes) {
            await turn.writes.complete(
              name(item.id),
              item.status === 'completed' && !item.error && !!item.result && !isError,
              item.error ? { isError: true, error: item.error } : item.result
            );
          }
          emit({
            type: method.replace('/', '.'),
            item: {
              type,
              id: item.id,
              server: item.server,
              tool: item.tool,
              arguments: item.arguments,
              status: item.status,
              error: item.error,
              ...(type === 'agent_message' && item.phase === 'commentary'
                ? { phase: 'commentary' }
                : {}),
              text: item.text,
              exit_code: item.exitCode,
              result: item.result
                ? {
                    content: result.content,
                    ...(isError ? { is_error: true } : {}),
                    structured_content: result.structuredContent,
                    _meta: result._meta
                  }
                : undefined
            }
          });
        }
      }
      return fail('eof');
    } finally {
      lines.off('close', disconnect);
      child.stdout.off('close', disconnect);
      child.stdin.off('close', disconnect);
      child.off?.('exit', disconnect);
      disconnect();
      turn.bindInput?.();
      signal.removeEventListener('abort', stopArchive);
      await archive();
      for (const finish of preparing.values()) finish(null);
      for (const comment of comments.values())
        record('chat.linearComment', { ...comment, outcome: 'unconfirmed' });
      signal.removeEventListener('abort', cancel);
      cancel();
      if (!parked) {
        lines.close();
        child.stdin.end();
      }
    }
  };
}
