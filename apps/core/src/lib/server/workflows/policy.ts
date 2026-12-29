import { z } from 'zod';
export const policySchema = z.strictObject({
  level: z.enum(['follow', 'adapt', 'own']),
  changes: z.number().int().min(1).max(12),
  minutes: z.number().int().min(1).max(1440),
  tokens: z.number().int().min(1000).max(100000000)
});
