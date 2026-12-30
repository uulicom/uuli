import { z } from 'zod';
import { modes, signals, states } from '../voice/diagnostics.ts';

const ms = z.int().nonnegative();
export const nativeEvents = {
  'desktop.startup': z.strictObject({
    action: z.enum(['login', 'background', 'read']),
    outcome: z.enum(['saved', 'cancelled', 'failed'])
  }),
  'voice.state': z.strictObject({
    mode: z.enum(modes),
    reason: z.enum(states),
    ms: ms.max(3600000).optional(),
    signal: z.enum(signals).optional(),
    displays: z.int().min(0).max(128).optional()
  }),
  'voice.model': z.strictObject({
    reason: z.enum(['prepared', 'downloading', 'failed', 'normal', 'warning', 'critical']),
    ms
  }),
  'voice.transcription': z.strictObject({
    dictation: z.boolean(),
    ms,
    reason: z.enum(['short', 'empty', 'ok', 'downloading', 'model-unavailable', 'failed'])
  }),
  'voice.synthesis': z.strictObject({
    ms,
    reason: z.enum(['empty', 'skipped', 'unavailable', 'local', 'elevenlabs', 'failed'])
  }),
  'pill.vision': z.strictObject({
    reason: z.enum(['ready', 'skipped', 'failed']),
    ms
  }),
  'pill.capture': z.strictObject({
    region: z.boolean(),
    annotated: z.boolean(),
    ms,
    reason: z.enum(['ok', 'switch', 'blocked', 'denied', 'no-window', 'unavailable', 'failed'])
  }),
  'pill.action': z.strictObject({
    action: z.enum([
      'launch',
      'presentation',
      'screen',
      'annotate',
      'typing-access',
      'cursor',
      'dictate',
      'cancel',
      'copy-dictation',
      'insert',
      'fill',
      'agent',
      'ask',
      'draft',
      'compose',
      'form',
      'explain'
    ]),
    ms,
    looks: z.int().min(0).max(6).optional(),
    reason: z.enum([
      'ok',
      'denied',
      'unavailable',
      'moved',
      'failed',
      'blocked',
      'unverified',
      'deferred',
      'annotate',
      'agent',
      'draft',
      'compose',
      'form'
    ])
  })
};
