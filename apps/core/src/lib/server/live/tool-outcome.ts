import { randomUUID } from 'node:crypto';

// Identifies a call for correlation. Never a grant or a replay token.
export function toolOutcome(
  outcome: 'blocked' | 'waiting' | 'accepted' | 'completed',
  reasonCode: string,
  supportedNextActions: (
    'wait_for_user' | 'report_handoff' | 'correct_input' | 'check_workers' | 'request_access_review'
  )[] = []
) {
  return { operationId: randomUUID(), outcome, reasonCode, supportedNextActions };
}
