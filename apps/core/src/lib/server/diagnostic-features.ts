import { z } from 'zod';
const count = z.int().nonnegative();
// Written by the previous shell. Its build may differ from the one reading it.
const pending = {
  sourceBuild: z
    .string()
    .regex(/^[a-f0-9]{12}$/)
    .nullable(),
  occurredAtMs: count
};
export const featureEvents = {
  'chat.branch': z.strictObject({ outcome: z.enum(['offered', 'forked', 'failed']) }),
  'github.star': z.strictObject({
    outcome: z.enum(['unavailable', 'failed', 'confirmed', 'preference-failed'])
  }),
  'scan.record': z.strictObject({
    source: z.enum([
      'apps',
      'system',
      'tools',
      'git',
      'agents',
      'browser',
      'files',
      'screenshots',
      'music',
      'messages',
      'calendar',
      'mail',
      'other'
    ]),
    recordType: z.enum([
      'hardware',
      'os',
      'locale',
      'dock',
      'desktop',
      'device',
      'login-item',
      'shell',
      'app',
      'repo',
      'domain',
      'file',
      'tool',
      'doc',
      'page',
      'search',
      'prompt',
      'gone',
      'other'
    ]),
    outcome: z.enum(['repaired', 'skipped', 'failed']),
    code: z.enum([
      'none',
      '22001',
      '22003',
      '22007',
      '22008',
      '22021',
      '22P02',
      '22P05',
      '53100',
      '53200',
      '08006',
      '23505',
      'XX000',
      '54000',
      'other'
    ])
  }),
  'project.change': z.strictObject({
    action: z.enum(['create', 'import', 'edit', 'folder', 'link', 'prepare']),
    ok: z.boolean()
  }),
  'project.discovery': z.strictObject({
    sessions: z.boolean(),
    outcome: z.enum(['ready', 'disabled', 'unavailable', 'failed'])
  }),
  'connector.writeBlocked': z.strictObject({
    reason: z.enum(['duplicate_payload', 'duplicate_target', 'uncertain', 'missing_line'])
  }),
  'app.crash': z.strictObject({
    reason: z
      .enum(['native-panic', 'backend-exit', 'backend-signal', 'renderer-exit', 'interrupted'])
      .optional(),
    recovery: z.enum(['restarted', 'reload-requested', 'quit', 'unknown']).optional(),
    signalOrCode: z.int32(),
    hashedFile: z
      .string()
      .regex(/^[a-f0-9]{12}$/)
      .nullable(),
    line: z.int().min(0).max(2147483647),
    reference: z.string().regex(/^[A-F0-9]{12}$/)
  }),
  'file.preview': z.strictObject({
    reason: z.enum(['snapshot', 'render', 'revision']).optional(),
    kind: z.enum(['image', 'audio', 'video', 'pdf', 'html']),
    outcome: z.enum(['ready', 'unavailable'])
  }),
  'file.reuse': z.strictObject({
    outcome: z.enum(['ready', 'unavailable', 'changed', 'large', 'pending', 'ambiguous'])
  }),
  'cli.check': z.strictObject({
    outcome: z.enum([
      'unavailable',
      'interrupted',
      'failed',
      'unreadable',
      'signed-out',
      'account-unconfirmed',
      'verified',
      'exited'
    ])
  }),
  'openBrain.import': z.strictObject({
    outcome: z.enum(['complete', 'review', 'cancelled', 'failed', 'local', 'remote', 'stale'])
  }),
  'read.slow': z.strictObject({
    phase: z.enum([
      'search.vector',
      'search.index',
      'recall.entities',
      'recall.names',
      'recall.people',
      'recall.claims',
      'ideas.prepare',
      'order.list',
      'cares.refresh',
      'processors.run',
      'usage.report',
      'usage.summary',
      'usage.cost',
      'usage.subscriptions'
    ]),
    ms: count
  }),
  'prices.check': z.strictObject({
    outcome: z.enum(['updated', 'current', 'older', 'refused', 'failed', 'stopped']),
    ms: count
  }),
  'usage.failed': z.strictObject({
    view: z.enum(['report', 'summary', 'cost', 'subscriptions']),
    ms: count
  }),
  'usage.fee': z.strictObject({
    action: z.enum(['save', 'remove']),
    outcome: z.enum(['done', 'failed'])
  }),
  'database.operation': z.strictObject({
    operation: z.enum([
      'connect',
      'migration',
      'schema',
      'read',
      'write',
      'other',
      'transaction',
      'fallback'
    ]),
    engine: z.enum(['postgres', 'pglite']).optional(),
    ms: count,
    failed: z.boolean()
  }),
  'setup.permissions': z.strictObject({
    fullDisk: z.boolean(),
    accessibility: z.boolean(),
    messages: z.boolean()
  }),
  'reveal.outcome': z.strictObject({
    outcome: z.enum(['generated', 'recovered', 'fallback', 'disabled', 'failed'])
  }),
  'reveal.result': z.strictObject({
    by: z.enum(['local', 'claude', 'codex', 'grok', 'agy', 'acp', 'ollama', 'lmstudio']),
    ms: count,
    chapters: count,
    observations: count,
    reason: z.enum(['generated', 'disabled', 'failed', 'limit', 'sign-in', 'timeout', 'unreadable'])
  }),
  'reveal.validation': z.strictObject({
    stage: z.enum(['portrait', 'summary']),
    outcome: z.enum(['empty', 'rejected', 'partial', 'filtered']),
    proposed: count,
    kept: count,
    reasons: z.strictObject({
      relationship: count,
      person: count,
      citation: count,
      reused: count,
      unsupported: count,
      duplicate: count,
      limit: count,
      missing: count
    })
  }),
  'reveal.failed': z.strictObject({ ms: count }),
  'update.channel': z.strictObject({ channel: z.enum(['stable', 'alpha']), ok: z.boolean() }),
  'update.phase': z.strictObject({
    phase: z.enum([
      'checking',
      'available',
      'downloading',
      'ready',
      'current',
      'failed',
      'installing',
      'idle'
    ]),
    version: z
      .string()
      .regex(/^\d{1,5}\.\d{1,5}\.\d{1,5}(?:-alpha\.[1-9]\d{0,8})?$/)
      .nullable()
  }),
  'model.download': z.strictObject({ phase: z.enum(['started', 'received', 'failed']), ms: count }),
  'app.resources': z.strictObject({
    diskGB: z.enum(['under1', '1-5', '5-20', '20+', 'unknown']),
    pressure: z.enum(['normal', 'warning', 'critical', 'unknown']),
    freeMemory: z.enum(['under5', '5-20', '20+']),
    rssMB: count
  }),
  'core.exception': z.strictObject({}),
  'shell.panic': z.strictObject({
    ...pending,
    offsets: z
      .array(
        z
          .int()
          .nonnegative()
          .max(2 ** 32)
      )
      .max(16)
  }),
  'update.installFailed': z.strictObject(pending),
  'core.restarted': z.strictObject({ exitCode: z.int().nullable(), attempt: count }),
  'hud.notification': z.strictObject({
    outcome: z.enum(['shown', 'opened', 'failed', 'answered'])
  }),
  'ui.screen': z
    .strictObject({
      screen: z.enum([
        'home',
        'chats',
        'people',
        'settings',
        'run',
        'reveal',
        'onboarding',
        'memory',
        'list',
        'today',
        'pill',
        'panel',
        'other'
      ])
    })
    .or(
      z.strictObject({
        screen: z.enum(['multi-chat']),
        outcome: z.enum(['enter', 'exit', 'clear', 'undo', 'restore', 'storage-failed'])
      })
    )
};
