import { activeBlocker } from '../../chats/review-findings.ts';
import type { HandoffFinding, HandoffReceipt } from '@uuli/contract';

type Checks = HandoffReceipt['checks'];

// Trust the channel, never a source supplied by the agent. Within one
// channel keep a failure visible if a check was reported more than once.
export function mergeChecks(observed: Checks = [], reported: Checks = []): Checks {
  const merged = new Map<string, Checks[number]>();
  for (const source of ['observed', 'reported'] as const) {
    for (const check of source === 'observed' ? observed : reported) {
      const name = check.name.trim().replace(/\s+/gu, ' ');
      const key = name.normalize('NFKC').toLowerCase();
      const previous = merged.get(key);
      if (!previous || (previous.source === source && previous.passed && !check.passed))
        merged.set(key, { ...check, name, source });
    }
  }
  return [...merged.values()];
}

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
      // Ignore closed blockers before attribution or pairing can merge them into a live report.
      if (finding.severity === 'blocking' && !activeBlocker(finding)) continue;
      const key = fingerprint(finding);
      const previous = findings.get(key);
      if (!previous) {
        const id = finding.id.startsWith(reviewer + '/') ? finding.id : reviewer + '/' + finding.id;
        findings.set(key, { ...finding, id, raisedBy: [reviewer] });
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
  const signature = JSON.stringify(records.filter(activeBlocker).map(fingerprint).sort());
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
  const blockers = all.filter(activeBlocker);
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
    ...(report?.parentAction && { parentAction: report.parentAction }),
    ...(report?.items && { items: report.items }),
    ...(report?.guidance && { guidance: report.guidance }),
    // A completed report can still pause on an observed check or a blocking finding.
    // Keep the choices that belong to its question through settlement and recovery.
    ...(report?.options?.length && { options: report.options }),
    checks: report?.checks ?? [],
    findings: report?.findings ?? [],
    commits: [],
    changedFiles: [],
    previewUrls: [],
    branch
  };
}

// Older workers only returned a summary. Keep their wording separate from
// questions that Uuli can ask about a check or an unresolved finding.
export function guidanceFor(result: Partial<HandoffReceipt> | null, next?: string) {
  const request = result?.guidance?.trim();
  const blocker = result?.findings?.find(activeBlocker);
  const failed = result?.checks?.find((c) => !c.passed);
  const summary = result?.summary?.trim();
  const evidence =
    request && summary && summary !== request
      ? summary
      : blocker?.summary
        ? [blocker.summary, blocker.resolution?.note].filter(Boolean).join(' ')
        : failed
          ? 'Failed check: ' + failed.name + (failed.detail ? ' (' + failed.detail + ')' : '')
          : summary;
  const question =
    request ||
    (blocker
      ? 'How should the worker resolve this blocker?'
      : failed
        ? 'What should the worker try before rerunning this check?'
        : next
          ? 'What should change before the handoff to ' + next + '?'
          : 'What should the worker do next?');
  return {
    question: question.slice(0, 800),
    detail: evidence && evidence !== question ? evidence.slice(0, 600) : undefined,
    explicit: !!request
  };
}
