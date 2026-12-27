import type { RawItem } from '@uuli/contract';
import { breathe } from '@uuli/memory';
import { featureEvents } from './diagnostic-features.ts';
import { record } from './diagnostics.ts';

// Bound repeated reports within one scan. Never serialize driver errors or scanner strings.
export function scanReporter() {
  const seen = new Set<string>();
  const fields = featureEvents['scan.record'].shape;
  return (
    source: unknown,
    kind: unknown,
    outcome: 'repaired' | 'skipped' | 'failed',
    code: unknown
  ) => {
    const data = {
      source: fields.source.safeParse(source).data ?? 'other',
      recordType: fields.recordType.safeParse(kind).data ?? 'other',
      outcome,
      code: fields.code.safeParse(code).data ?? 'other'
    };
    const key = JSON.stringify(data);
    if (seen.has(key)) return;
    seen.add(key);
    record('scan.record', data, outcome === 'repaired' ? 'warn' : 'error');
  };
}

// PostgreSQL text and JSONB cannot store U+0000 or unpaired UTF-16 surrogates.
// Normalize before deriving identities, topics, handles and fingerprints.
export async function sanitizeScan(items: RawItem[]): Promise<RawItem[]> {
  const report = scanReporter();
  const out: RawItem[] = [];
  for (const item of items) {
    // A scanner can hand back thousands of records at once. Share the thread with requests.
    if (out.length % 64 === 0) await breathe();
    let changed = false;
    function clean(value: string) {
      const result = value.replaceAll('\0', '\uFFFD').toWellFormed();
      if (value !== result) changed = true;
      return result;
    }
    const copy = { ...item };
    for (const [key, value] of Object.entries(item)) {
      if (typeof value !== 'string') continue;
      const text = clean(value);
      if (text !== value) Object.assign(copy, { [key]: text });
    }
    if (item.tokens) copy.tokens = item.tokens.map(clean);
    if (item.facts)
      copy.facts = Object.fromEntries(
        Object.entries(item.facts).map(([key, value]) => [
          clean(key),
          typeof value === 'string' ? clean(value) : value
        ])
      );
    if (changed) report(item.source, item.kind, 'repaired', 'none');
    out.push(changed ? copy : item);
  }
  return out;
}
