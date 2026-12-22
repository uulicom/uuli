import type { HandoffFinding, HandoffReceipt } from '@uuli/contract';

export function fingerprint(f: HandoffFinding) {
  return JSON.stringify([
    f.file ?? '',
    f.line ?? null,
    f.summary.toLowerCase().trim().replace(/\s+/g, ' ')
  ]);
}

export type Review = { reviewer: string; receipt: HandoffReceipt };
export function reviewRecords(reviews: Review[]) {
  const findings = new Map<string, HandoffFinding>();
  for (const { reviewer, receipt } of reviews) {
    for (const finding of receipt.findings ?? []) {
      const key = fingerprint(finding);
      const previous = findings.get(key);
      if (!previous) {
        findings.set(key, { ...finding, id: reviewer + '/' + finding.id, raisedBy: [reviewer] });
      } else {
        if (!previous.raisedBy.includes(reviewer)) previous.raisedBy.push(reviewer);
        if (finding.severity === 'blocking') previous.severity = 'blocking';
      }
    }
  }
  return findings;
}
export function reconcile(reviews: Review[], pairs: unknown = []) {
  const findings = reviewRecords(reviews);
  // A judgement can link two reports. It cannot change severity or drop evidence.
  const records = [...findings.values()];
  const signature = JSON.stringify(
    records
      .filter((f) => f.severity === 'blocking')
      .map(fingerprint)
      .sort()
  );
  const paired = new Set<number>();
  if (Array.isArray(pairs))
    for (const pair of pairs) {
      if (!Array.isArray(pair) || pair.length !== 2 || !pair.every(Number.isSafeInteger)) continue;
      const [i, j] = pair;
      const a = records[i],
        b = records[j];
      if (
        !a ||
        !b ||
        i === j ||
        paired.has(i) ||
        paired.has(j) ||
        a.file !== b.file ||
        a.severity !== b.severity ||
        a.raisedBy.some((id) => b.raisedBy.includes(id))
      )
        continue;
      paired.add(i);
      paired.add(j);
      findings.delete(fingerprint(b));
      a.raisedBy.push(...b.raisedBy);
      a.summary += '\n' + (b.line ? 'Line ' + b.line + ' · ' : '') + b.summary;
    }
  const all = [...findings.values()];
  const blockers = all.filter((f) => f.severity === 'blocking');
  return {
    agreed: blockers.filter((f) => f.raisedBy.length > 1),
    single: blockers.filter((f) => f.raisedBy.length === 1),
    suggestions: all.filter((f) => f.severity === 'suggestion'),
    signature
  };
}

export function receipt(
  summary: string,
  report?: Partial<HandoffReceipt>,
  branch?: string
): HandoffReceipt {
  return {
    outcome: report?.outcome ?? 'completed',
    summary: report?.summary || summary,
    checks: report?.checks ?? [],
    findings: report?.findings ?? [],
    commits: [],
    changedFiles: [],
    previewUrls: [],
    branch
  };
}
