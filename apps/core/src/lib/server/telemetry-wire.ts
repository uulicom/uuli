// The same strict schema runs at both ends. Every event also passes its local typed validator.
import { z } from 'zod';
import { envelope, events, validate, version, type Row } from './diagnostic-events.ts';

const row = z.transform((input, ctx): Row => {
  const result = validate(input);
  if (result) return result;
  ctx.issues.push({ code: 'custom', message: 'Invalid diagnostic event', input });
  return z.NEVER;
});
export const platformName = z.enum(['macos', 'windows', 'linux']);
export const buildId = z.string().regex(/^[a-f0-9]{12}$/);
export const reportReference = z.string().regex(/^[0-9A-F]{12}$/);
export const deviceSchema = z
  .strictObject({
    platform: platformName,
    osVersion: z.string().regex(/^\d{1,5}(\.\d{1,5}){0,3}$/),
    distro: z.enum(['ubuntu', 'debian', 'fedora', 'arch', 'opensuse', 'nixos', 'other']).optional(),
    arch: events['app.start'].shape.arch,
    memoryGB: z.int().min(1).max(2048),
    resources: events['app.resources']
  })
  .refine((v) => !v.distro || v.platform === 'linux');
export const summarySchema = z.strictObject({
  primaryEvent: envelope.shape.event,
  provider: z
    .union([events['ai.started'].shape.provider, events['acp.failure'].shape.agent])
    .optional(),
  model: events['ai.started'].shape.model.optional(),
  cliVersion: version.optional(),
  reason: z
    .union([
      events['ai.ended'].shape.reason,
      events['acp.failure'].shape.reason,
      events['provider.check'].shape.reason,
      events['chat.failed'].shape.reason,
      events['mcp.live'].shape.reason,
      events['startup.failed'].shape.reason.unwrap(),
      events['app.crash'].shape.reason.unwrap(),
      events['connector.writeBlocked'].shape.reason
    ])
    .optional(),
  durationMs: z.int().nonnegative().optional(),
  topFrame: z
    .string()
    .regex(/^[0-9a-f]{12}:[1-9]\d{0,9}$/)
    .optional()
});
export const incidentSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    sentAt: z.iso.datetime(),
    tier: z.enum(['crash', 'manual', 'perf']),
    ephemeralSession: z.uuidv4(),
    reference: reportReference.nullable(),
    app: z.strictObject({
      version,
      build: buildId,
      channel: z.enum(['stable', 'beta', 'dev']),
      dbEngine: z.enum(['postgres', 'pglite'])
    }),
    device: deviceSchema,
    summary: summarySchema,
    events: z.array(row).min(1).max(200)
  })
  .refine((v) => v.tier === 'perf' || !v.events.some((r) => r.event === 'reveal.outcome'))
  .refine((v) =>
    v.events.some(
      (r) =>
        r.event === v.summary.primaryEvent &&
        (v.tier === 'perf'
          ? v.reference === null
          : !!v.reference && v.reference === r.reference && r.level === 'error')
    )
  );
export type Incident = z.output<typeof incidentSchema>;
