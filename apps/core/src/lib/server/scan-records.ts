import type { RawItem } from '@uuli/contract';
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
export function sanitizeScan(items: RawItem[]): RawItem[] {
  const report = scanReporter();
  return items.map((item) => {
    let changed = false;
    function clean(value: string) {
      const result = value.replaceAll('\0', '\uFFFD').toWellFormed();
      if (value !== result) changed = true;
      return result;
    }
    const copy = { ...item };
    for (const [key, value] of Object.entries(item))
      if (typeof value === 'string') Object.assign(copy, { [key]: clean(value) });
    if (item.tokens) copy.tokens = item.tokens.map(clean);
    if (item.facts)
      copy.facts = Object.fromEntries(
        Object.entries(item.facts).map(([key, value]) => [
          clean(key),
          typeof value === 'string' ? clean(value) : value
        ])
      );
    if (!changed) return item;
    report(item.source, item.kind, 'repaired', 'none');
    return copy;
  });
}
