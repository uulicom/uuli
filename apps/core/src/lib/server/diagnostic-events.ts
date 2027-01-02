// Only closed sets and bounded numbers cross the diagnostics boundary.
import { z } from 'zod';
import { aiEvents } from './diagnostic-ai.ts';
import { featureEvents } from './diagnostic-features.ts';
import { nativeEvents } from './diagnostic-native.ts';

export const version = z.string().regex(/^\d{1,5}\.\d{1,5}\.\d{1,5}(?:-alpha\.[1-9]\d{0,8})?$/);
export const step = z.enum([
  'run.start',
  'run.end',
  'setup.done',
  'reveal.investigate',
  'fast.packs',
  'fast.opener',
  'fast.chapter',
  'reveal.shown',
  'topics.load-engine',
  'scan.folders',
  'scan.all',
  'scan.source',
  'scan.mail-read',
  'scan.messages-read',
  'scan.scanners',
  'processor',
  'door',
  'door.start',
  'project.items',
  'held-back',
  'project.things',
  'topics.write',
  'passages.keep',
  'passages.embed',
  'memory.counts',
  'life.buckets',
  'ideas',
  'findings.sphere',
  'findings.passages',
  'findings.summarize',
  'think.early-reveal',
  'think.chapter',
  'think.done',
  'after.embed-observations',
  'after.topics',
  'after.reveal-findings',
  'after.done',
  'after-run.waiting',
  'after-run.release',
  'stall',
  'topics.before-door',
  'think.agent-reveal',
  'scan.messages-from-log',
  'other'
]);
const count = z.int().nonnegative();
const releaseFields = {
  version: version.nullable(),
  build: z
    .string()
    .regex(/^[a-f0-9]{12}$/)
    .nullable()
};
export const events = {
  'artifact.sync': z.strictObject({
    side: z.enum(['desktop', 'phone']),
    stage: z.enum(['open', 'update', 'write', 'conflict', 'blocked']),
    revision: z.int().min(-1).max(2147483647),
    edits: z.int().min(0).max(128)
  }),
  'phone.action': z.strictObject({
    operation: z.enum([
      'start',
      'pause',
      'pair',
      'revoke',
      'session',
      'account',
      'blob',
      'push',
      'frame',
      'request',
      'approval',
      'chat'
    ]),
    outcome: z.enum(['ok', 'blocked', 'failed'])
  }),
  'connection.action': z.strictObject({
    operation: z.enum([
      'create',
      'remove',
      'sync',
      'call',
      'auth',
      'assist',
      'bind',
      'override',
      'rename'
    ]),
    ok: z.boolean(),
    ms: count
  }),
  'app.start': z.strictObject({
    ...releaseFields,
    arch: z.enum(['arm64', 'x64', 'other']),
    system: version.nullable(),
    macOS: version.nullable(),
    memoryGB: count
  }),
  'app.stop': z.strictObject({}),
  'app.interrupted': z.strictObject({}),
  'request.started': z.strictObject({
    area: z.enum(['chat', 'pill', 'panel', 'run', 'models', 'settings', 'updates', 'mcp', 'other'])
  }),
  'request.ended': z.strictObject({ status: z.int().min(100).max(599), ms: count }),
  'request.failed': z.strictObject({}),
  'startup.step': z.strictObject({
    step: z.enum(['signIn', 'memory', 'requests', 'search', 'drafts', 'ready'])
  }),
  'startup.failed': z.strictObject({
    reason: z.enum(['version', 'space', 'access', 'core']).optional()
  }),
  'awake.defaults': z.strictObject({ outcome: z.enum(['saved', 'failed']) }),
  'ui.failed': z.strictObject({
    area: z.enum(['page', 'chat']).optional(),
    source: z.enum(['boundary', 'window-error', 'rejection', 'sveltekit']).optional()
  }),
  'chat.pagePermission': z.strictObject({
    scope: z.enum(['chat', 'always']),
    outcome: z.enum(['saved', 'revoked', 'missed'])
  }),
  'chat.move': z.strictObject({
    outcome: z.enum(['moved', 'active', 'separate-worker', 'missing-folder'])
  }),
  'chat.checkpoint': z.strictObject({
    action: z.enum([
      'capture',
      'stage',
      'unstage',
      'discard',
      'revert',
      'prune',
      'link',
      'branch',
      'move',
      'rebase'
    ]),
    outcome: z.enum(['done', 'failed']),
    files: count.optional()
  }),
  'desktop.runtime': z.strictObject({
    event: z.enum(['sleep', 'wake', 'checkpoint-failed', 'child-exited'])
  }),
  'chat.terminalEnd': z.strictObject({ outcome: z.enum(['ended', 'failed']) }),
  'chat.archiveShortcut': z.strictObject({
    outcome: z.enum(['permanent', 'enabled', 'disabled', 'failed'])
  }),
  'chat.worktreeOpen': z.strictObject({ outcome: z.enum(['opened', 'failed', 'stale']) }),
  'chat.commitSelection': z.strictObject({ outcome: z.enum(['committed', 'stale', 'refused']) }),
  'chat.card': z.strictObject({ outcome: z.enum(['saved', 'missed']) }),
  'chat.save': z.strictObject({
    kind: z.enum(['savedNote', 'savedTask']),
    outcome: z.enum(['saved', 'removed', 'already', 'held', 'changed', 'failed'])
  }),
  'chat.attachments': z.strictObject({ files: count, images: count }),
  'chat.teamReferences': z.strictObject({
    outcome: z.enum(['ready', 'partial', 'unavailable']),
    files: count,
    images: count
  }),
  'chat.exchange': z.strictObject({
    outcome: z.enum([
      'pending',
      'ready',
      'queued',
      'answering',
      'returning',
      'done',
      'failed',
      'stopped',
      'denied',
      'revoked'
    ])
  }),
  'chat.title': z.strictObject({ outcome: z.enum(['named', 'skipped', 'failed']) }),
  'chat.failed': z.strictObject({ reason: z.enum(['exception', 'incomplete']) }),
  'chat.context': z.strictObject({
    outcome: z.enum(['fresh', 'stale', 'undo', 'shortened', 'compacted'])
  }),
  'chat.stopped': z.strictObject({ ms: count }),
  'chat.undoQueued': z.strictObject({ outcome: z.enum(['removed', 'unavailable', 'failed']) }),
  'chat.submitted': z.strictObject({}),
  'chat.answered': z.strictObject({ ms: z.int().nonnegative() }),
  'run.step': z.strictObject({
    step,
    ms: count.optional(),
    failed: z.boolean().optional(),
    by: z.enum(['claude', 'codex', 'grok', 'agy', 'acp', 'ollama', 'lmstudio', 'local']).optional(),
    items: count.optional(),
    scanned: count.optional(),
    chars: count.optional(),
    chapters: count.optional(),
    observations: count.optional(),
    beats: count.optional(),
    topics: count.optional(),
    kept: count.optional(),
    cpu: count.optional(),
    busyRoutes: count.optional(),
    embedded: count.optional(),
    events: count.optional()
  }),
  ...aiEvents,
  ...featureEvents,
  ...nativeEvents
};
export type Kind = keyof typeof events;
export type Fields<K extends Kind> = z.input<(typeof events)[K]>;
export const frame = z.strictObject({
  // Bundle identifiers are derived from app code. Never persist paths or function names.
  file: z.string().regex(/^[a-f0-9]{12}$/),
  line: z.int().min(1).max(10000000),
  column: z.int().min(0).max(10000000)
});
const id = z.uuidv4();
export const envelope = z.strictObject({
  at: z.iso.datetime(),
  ...releaseFields,
  session: id,
  request: id,
  span: id,
  parent: id.optional(),
  uptimeMs: count,
  level: z.enum(['info', 'warn', 'error']),
  event: z.enum(Object.keys(events) as [Kind, ...Kind[]]),
  data: z.unknown(),
  frames: z.array(frame).max(12).optional(),
  reference: z
    .string()
    .regex(/^[0-9A-F]{12}$/)
    .optional()
});
export function validate(value: unknown) {
  const r = envelope.safeParse(value);
  if (!r.success) return;
  const data = events[r.data.event].safeParse(r.data.data);
  if (data.success) return { ...r.data, data: data.data };
}
export type Row = NonNullable<ReturnType<typeof validate>>;
