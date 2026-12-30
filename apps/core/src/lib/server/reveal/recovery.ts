import { record } from '../diagnostics.ts';
import { z } from 'zod';
import { restoreOptionalFields } from '../ai/codex-schema.ts';

// Only take complete objects from a top-level array. Never complete a string,
// an observation, or a citation on the model's behalf. JSON.parse also checks
// the entire prefix, so nested keys and quoted brackets cannot create a chapter.
export function completedItems<T>(text: string, key: string, schema: Record<string, unknown>): T[] {
  let depth = 0,
    quoted = false,
    last = -1,
    target = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '\\') i++;
      else if (ch === '"') quoted = false;
      continue;
    }
    if (ch === '"') quoted = true;
    else if (ch === '[' || ch === '{') {
      if (
        depth === 1 &&
        ch === '[' &&
        text.slice(0, i).trimEnd().replace(/:\s*$/, '').trimEnd().endsWith(JSON.stringify(key))
      )
        target = true;
      depth++;
    } else if (ch === ']' || ch === '}') {
      depth--;
      if (target && depth === 2 && ch === '}') last = i;
      if (target && depth === 1) break;
    }
  }
  if (last < 0) return [];
  try {
    const parsed = JSON.parse(text.slice(0, last + 1) + ']}');
    if (!Array.isArray(parsed[key])) return [];
    const validator = z.fromJSONSchema(schema);
    const result: T[] = [];
    for (const item of parsed[key]) {
      restoreOptionalFields(item, schema);
      const checked = validator.safeParse(item);
      if (checked.success) result.push(checked.data as T);
    }
    return result;
  } catch {
    return [];
  }
}

export const rejectionCounts = () => ({
  relationship: 0,
  person: 0,
  citation: 0,
  reused: 0,
  unsupported: 0,
  duplicate: 0,
  limit: 0,
  missing: 0
});
export function validation(
  stage: 'portrait' | 'summary',
  proposed: number,
  kept: number,
  partial: boolean,
  reasons = rejectionCounts(),
  fallbackSucceeded = false
) {
  if (!partial && proposed === kept && kept) return;
  record(
    'reveal.validation',
    {
      stage,
      proposed,
      kept,
      reasons,
      outcome: !proposed ? 'empty' : !kept ? 'rejected' : partial ? 'partial' : 'filtered'
    },
    kept || fallbackSucceeded ? 'warn' : 'error'
  );
}
