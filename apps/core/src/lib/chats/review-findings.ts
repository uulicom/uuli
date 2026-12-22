import type { HandoffFinding } from '@uuli/contract';

export function activeBlocker(finding: HandoffFinding) {
  return finding.severity === 'blocking' && finding.resolution?.status !== 'fixed';
}

// Stored reviews can predate the exclusion of resolved findings.
export function activeReview<T extends { agreed?: HandoffFinding[]; single?: HandoffFinding[] }>(
  review: T | undefined
) {
  if (!review) return;
  return {
    ...review,
    agreed: review.agreed?.filter(activeBlocker),
    single: review.single?.filter(activeBlocker)
  };
}
