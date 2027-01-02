import { retryReasons } from './ai/driver-summary.ts';
import { errorCodes } from './workflows/errors.ts';
import { claudeRecovery, type ClaudeStop } from '../chats/claude-recovery.ts';
import { localStops } from './ai/local-stop.ts';
import { issueKinds } from './live/preview-issues.ts';
import { z } from 'zod';
import {
  AI_PURPOSES,
  LIVE_TOOLS,
  MCP_TOOLS,
  type AiPurpose,
  type LiveTool,
  type McpTool
} from './ai/purposes.ts';

const count = z.int().nonnegative();
const acpAgent = z.enum([
  'acp-agy',
  'acp-opencode',
  'acp-cursor',
  'acp-gemini',
  'acp-kiro',
  'acp-muse',
  'acp-pi',
  'acp-goose',
  'acp-codex',
  'acp-claude',
  'acp-other'
]);
const acpTransport = z.enum(['http', 'stdio', 'none']);
const provider = z.enum(['claude', 'codex', 'grok', 'agy', 'acp', 'ollama', 'lmstudio']);
const purpose = z.enum(Object.keys(AI_PURPOSES) as AiPurpose[]);
const model = z.enum([
  'default',
  'other',
  'opus',
  'sonnet',
  'haiku',
  'claude-opus-4-6',
  'claude-sonnet-4-6',
  'claude-haiku-4-5',
  'gpt-5',
  'gpt-5-codex',
  'gpt-5.1',
  'gpt-5.2',
  'gpt-5.3-codex',
  'gpt-5.4',
  'gpt-5.4-mini',
  'gpt-5.5',
  'grok-4',
  'gemini-4-neon-high',
  'gemini-4-neon-xhigh',
  'gemini-4-neon-medium',
  'gemini-4-neon-low',
  'gemini-4-carbon-high',
  'gemini-4-carbon-medium',
  'gemini-4-hydrogen-high',
  'gemini-4-hydrogen-medium',
  'gemini-pro-orchestrator-neon'
]);
export function requestedModel(value?: string) {
  return value ? (model.safeParse(value).data ?? 'other') : 'default';
}
const operation = z.enum(['request', 'auth', 'capabilities', 'version', 'prewarm']);
const status = z.enum(['ok', 'failed', 'no-ledger', 'threw']);
export const aiEvents = {
  'ai.systemSizes': z.strictObject({
    base: count,
    toolsRule: count,
    preview: count,
    login: count,
    liveRule: count,
    project: count,
    skills: count,
    writes: count,
    list: count,
    calendar: count,
    privacy: count,
    capabilityHelp: count.optional(),
    borrowedRule: count
  }),
  'ai.tokenUsage': z.strictObject({
    driver: z.enum(['codex-app', 'claude-sdk']),
    kind: z.enum(['pass', 'snapshot']),
    ordinal: count,
    input: count.nullable(),
    uncached: count.nullable(),
    read: count.nullable(),
    write: count.nullable(),
    output: count.nullable()
  }),
  'ai.toolCatalog': z.strictObject({
    definitions: count,
    bytes: count,
    group: z.enum(['lookups', 'other', 'combined']),
    enabledFlags: count
  }),
  'ai.toolSize': z.strictObject({ chars: count }),
  'ai.started': z.strictObject({
    provider,
    purpose,
    model,
    timeoutMs: count,
    structured: z.boolean(),
    pictures: count
  }),
  'ai.sent': z.strictObject({
    driver: z.enum(['codex-app', 'claude-sdk']).optional(),
    keychain: z.boolean().optional(),
    provider,
    purpose,
    bytes: count,
    promptChars: count,
    systemChars: count,
    schemaChars: count,
    pieces: count.nullable(),
    tools: z.boolean(),
    live: z.boolean()
  }),
  'ai.localIssue': z.strictObject({
    provider: z.enum(['ollama', 'lmstudio']),
    kind: z.enum([
      'http',
      'chunk',
      'stream',
      'incomplete',
      'context',
      'tool_args',
      'tool_repeat',
      'tool_limit',
      'network'
    ]),
    outcome: z.enum(['recovered', 'failed']),
    round: count
  }),
  'ai.ended': z.strictObject({
    provider,
    purpose,
    ms: count,
    reason: z.enum([
      'ok',
      'failed',
      'timeout',
      ...(Object.keys(claudeRecovery) as ClaudeStop[]),
      'unreadable',
      ...(Object.keys(localStops) as (keyof typeof localStops)[]),
      'permission_denied',
      'canceled',
      'binary_changed',
      'no-ledger',
      'blocked',
      'cancelled',
      'threw'
    ]),
    firstLineMs: count.nullable(),
    firstTextMs: count.nullable(),
    apiMs: count.nullable(),
    turns: count.nullable(),
    tokens: count.nullable(),
    inputTokens: count.nullable(),
    outputTokens: count.nullable(),
    liveCalls: count.nullable(),
    toolCalls: count.nullable(),
    toolsDone: count.nullable()
  }),
  'claude.warm': z.strictObject({
    phase: z.enum(['ready', 'claimed', 'failed', 'fallback']),
    ms: count
  }),
  'chat.visible': z.strictObject({ phase: z.enum(['text', 'draft', 'complete']), ms: count }),
  'claude.startup': z.strictObject({
    identity: z.enum(['matched', 'rechecked', 'rejected']),
    ms: count
  }),
  'agy.startup': z.strictObject({ phase: z.enum(['init']), ms: count }),
  'codex.failed': z.strictObject({
    reason: z.enum([
      'turn-failed',
      'pending-at-complete',
      'async-question-invalid',
      'handoff-interrupt',
      'protocol-mismatch',
      'eof',
      'aborted',
      'question-interrupted',
      'turn-interrupted',
      'sign-in'
    ]),
    info: z
      .enum(['unauthorized', 'usageLimitExceeded', 'contextWindowExceeded', 'other'])
      .optional()
  }),
  'codex.startup': z.strictObject({
    phase: z.enum(['fresh', 'reuse', 'fallback', 'initialize', 'config', 'thread']),
    ms: count
  }),
  'cli.started': z.strictObject({
    provider,
    operation,
    timeoutMs: count,
    idleLimitMs: count.optional()
  }),
  'cli.ended': z.strictObject({
    provider,
    operation,
    ms: count,
    code: z.int().nullable(),
    idleMs: count.optional(),
    lastActivity: z.enum(['none', 'accepted', 'tool', 'output']).optional(),
    deadline: z.enum(['startup', 'idle']).optional(),
    stdoutBytes: count.optional(),
    stdoutJson: z.enum(['empty', 'object', 'array', 'lines', 'invalid']).optional(),
    reason: z.enum([
      'ok',
      'timeout',
      'cancelled',
      'startup',
      'exit',
      'signal',
      'missing',
      'permission',
      'sandbox'
    ])
  }),
  'cli.version': z.strictObject({
    provider,
    version: z
      .string()
      .regex(/^\d{1,5}\.\d{1,5}\.\d{1,5}$/)
      .nullable()
  }),
  'sort.retry': z.strictObject({ provider, attempt: count, items: count }),
  'provider.retries': z.strictObject({
    provider,
    retries: count,
    lastRetryReason: z.enum(retryReasons).optional(),
    lastRetryStatus: z.int().min(400).max(599).nullable().optional()
  }),
  'provider.cleanup': z.strictObject({ outcome: z.enum(['recovered', 'failed']) }),
  'provider.failure': z.strictObject({
    provider,
    reason: z.enum([
      'startup',
      'permission',
      'sign-in',
      'arguments',
      'configuration',
      'exit',
      'stream',
      'stream-idle'
    ])
  }),
  'provider.health': z.strictObject({
    provider,
    reason: z.enum(['sign-in', 'limit', 'unavailable', 'verified', 'recovered']),
    failures: count,
    retryInMs: count,
    stalled: z.boolean().optional()
  }),
  'acp.permissionDenied': z.strictObject({
    tool: z.enum(['read_file', 'write_file', 'edit_file', 'run_command', 'mcp', 'other']),
    reason: z.enum([
      'inactive',
      'mismatch',
      'unavailable',
      'path',
      'command',
      'sensitive',
      'declined',
      'unsupported',
      'options'
    ])
  }),
  'acp.failure': z.strictObject({
    agent: acpAgent,
    reason: z.enum([
      'verify',
      'start',
      'initialize',
      'session',
      'auth',
      'save',
      'model',
      'prompt',
      'reply',
      'timeout',
      'mcp_handshake',
      'binary_changed'
    ]),
    phase: z.enum(['connect', 'turn']).optional(),
    transport: acpTransport.optional(),
    startupNoise: z.boolean().optional(),
    ms: count
  }),
  'acp.connect': z.strictObject({
    agent: acpAgent,
    transport: acpTransport,
    httpVerified: z.boolean(),
    images: z.boolean(),
    modelCount: count,
    updated: z.boolean(),
    startupNoise: z.boolean(),
    ms: count
  }),
  'provider.check': z.strictObject({
    provider,
    ms: count,
    step: z.enum(['sign-in', 'mcp']),
    reason: z.enum([
      'ready',
      'signed-out',
      'timeout',
      'missing',
      'permission',
      'unrecognized',
      'sandbox-unavailable',
      'unregistered',
      'unreachable',
      'failed'
    ])
  }),
  'mcp.denied': z.strictObject({
    reason: z.enum(['dev', 'origin', 'unauthorized', 'private-mode', 'pending-profile', 'setup'])
  }),
  'provider.action': z.strictObject({
    provider,
    operation: z.enum(['login', 'install', 'models']),
    ms: count,
    reason: z.enum([...status.options, 'cancelled', 'timeout'])
  }),
  'mcp.answer': z.strictObject({
    tool: z.enum(Object.keys(MCP_TOOLS) as McpTool[]),
    ms: count,
    reason: status
  }),
  'mcp.live': z.strictObject({
    tool: z.enum(Object.keys(LIVE_TOOLS) as LiveTool[]),
    ms: count,
    webFailure: z.enum(['timeout', 'limit', 'unverified', 'cancelled']).optional(),
    beforeTool: z.literal(true).optional(),
    reason: z.enum(['read', 'changed', 'waiting', 'failed', 'refused'])
  }),
  'chat.launch': z.strictObject({
    outcome: z.enum(['opened', 'blocked', 'declined', 'failed', 'revoked'])
  }),
  'chat.linearUpload': z.strictObject({ outcome: z.enum(['confirmed', 'unconfirmed']) }),
  'chat.linearComment': z.strictObject({
    attempt: count,
    uploadOrder: z
      .enum(['pending', 'no-confirmation', 'before-usage-update', 'after-usage-update'])
      .optional(),
    target: z.enum(['approved-issue', 'different-issue', 'other-parent', 'edit', 'missing']),
    body: z.enum(['missing', 'empty', 'text', 'uploaded-file']),
    otherFields: z.boolean(),
    outcome: z.enum([
      'allowed',
      'declined',
      'completed',
      'invalid-input',
      'access',
      'timeout',
      'transport',
      'tool-error',
      'unconfirmed'
    ])
  }),
  'chat.changeHistory': z.strictObject({
    action: z.enum(['measure', 'prune']),
    outcome: z.enum(['done', 'deferred', 'failed'])
  }),
  'chat.folder': z.strictObject({
    action: z.enum(['create', 'move']),
    outcome: z.enum(['saved', 'failed'])
  }),
  'chat.pull': z.strictObject({
    repair: z
      .enum([
        'missing',
        'team',
        'cancelled',
        'session',
        'log',
        'access',
        'chat',
        'limit',
        'unavailable',
        'sent'
      ])
      .optional(),
    outcome: z.enum([
      'planned',
      'planFailed',
      'created',
      'replaced',
      'monitoring',
      'awaitingDraft',
      'ciPassed',
      'ciFailed',
      'ciUnknown',
      'ciStopped',
      'ciSkipped',
      'noCI',
      'draftReady',
      'noDraft',
      'waiting',
      'confirming',
      'green',
      'failed',
      'review',
      'paused',
      'changed',
      'stopped',
      'closed',
      'merged',
      'uncertain',
      'error'
    ])
  }),
  'chat.excerpt': z.strictObject({ outcome: z.enum(['saved', 'failed']) }),
  'chat.rename': z.strictObject({ outcome: z.enum(['saved', 'failed']) }),
  'team.adaptive': z.strictObject({
    outcome: z.enum(['policy', 'applied', 'declined', 'stale', 'refused', 'failed', 'posted'])
  }),
  'team.paths': z.strictObject({
    outcome: z.enum([
      'joined',
      'blocked',
      'expanded',
      'revising',
      'integrated',
      'continued',
      'recovered',
      'conflict',
      'refused'
    ])
  }),
  'team.request': z.strictObject({
    action: z.enum([
      'name',
      'portrait',
      'draft',
      'handoff',
      'consult',
      'summary',
      'worker-limit',
      'evidence',
      'mode',
      'rework'
    ]),
    outcome: z.enum(['completed', 'failed'])
  }),
  'chat.recovery': z.strictObject({
    outcome: z.enum(['restored', 'answered', 'dismissed'])
  }),
  'chat.workerError': z.strictObject({ code: z.enum(errorCodes) }),
  'chat.workerReview': z.strictObject({
    outcome: z.enum(['activated', 'expired', 'revoked', 'answered', 'cancelled', 'changed'])
  }),
  'chat.handoff': z.strictObject({
    outcome: z.enum(['waiting', 'declined', 'failed', 'partial', 'started'])
  }),
  'chat.developer': z.strictObject({
    provider,
    reason: z.enum([
      'active',
      'github',
      'session',
      'access',
      'credential',
      'declined',
      'expired',
      'cancelled',
      'reused',
      'cold',
      'tools',
      'review'
    ])
  }),
  'chat.worktreeSwitch': z.strictObject({
    trigger: z.enum(['ui', 'auto', 'checkout-pr', 'tool']),
    outcome: z.enum(['switched', 'pending', 'blocked', 'declined', 'failed']),
    reason: z
      .enum([
        'team_active',
        'preview_active',
        'busy',
        'unsaved_changes',
        'watch_active',
        'checkout_unverified',
        'session_changed',
        'access'
      ])
      .optional()
  }),
  'chat.worktree': z.strictObject({
    outcome: z.enum(['created', 'resumed', 'failed', 'trashed', 'deleted', 'cleanupFailed'])
  }),
  'chat.fileSaving': z.strictObject({
    mode: z.enum(['ask', 'chat', 'always']),
    scope: z.enum(['chat', 'all']),
    outcome: z.enum(['saved', 'failed'])
  }),
  'chat.packagePermission': z.strictObject({
    outcome: z.enum(['allowed', 'declined', 'unavailable'])
  }),
  'preview.inspect': z.strictObject({ outcome: z.enum(['captured', 'blocked', 'failed']) }),
  'chat.preview': z.strictObject({
    step: z.enum([
      'checkout-pr',
      'dev-server',
      'open-preview',
      'close-preview',
      'inspect',
      'prepare',
      'package',
      'browser'
    ]),
    outcome: z.enum(['automatic', 'review', 'allowed', 'cancelled', 'failed', 'ready', 'retry']),
    reason: z.enum(['setup', 'permission', 'request', 'grant']).optional(),
    ms: count.optional()
  }),
  'chat.environment': z.strictObject({
    phase: z.enum(['discover', 'launch', 'recovery']),
    issue: z.enum(issueKinds).optional(),
    outcome: z.enum(['ready', 'failed', 'cancelled'])
  }),
  'chat.modelChoice': z.strictObject({
    scope: z.enum(['chat', 'defaults', 'folder']),
    outcome: z.enum(['saved', 'reset', 'failed'])
  }),
  'chat.connection': z.strictObject({
    driver: z.enum(['codex-app', 'claude-sdk']),
    outcome: z.enum(['saved', 'used', 'revoked'])
  }),
  'chat.setup': z.strictObject({
    driver: z.enum(['codex-app', 'claude-sdk']),
    setting: z.enum(['interactive', 'connectors', 'keychain']),
    outcome: z.enum(['enabled', 'declined', 'expired', 'cancelled'])
  }),
  'mcp.permit': z.strictObject({
    ms: count,
    reason: z.enum(['allow', 'deny', 'expired']),
    kind: z.enum(['connector', 'file', 'command', 'computer', 'install', 'other']).optional()
  })
};
