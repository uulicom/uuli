import type { HandoffReceipt } from '@uuli/contract';

export function checkLabel(check: HandoffReceipt['checks'][number], agent?: string) {
  const source =
    check.source === 'reported'
      ? ' (reported by ' + (agent || 'agent') + ')'
      : check.source === 'observed'
        ? ' (observed by Uuli)'
        : '';
  return (check.passed ? 'Passed' : 'Failed') + ' · ' + check.name + source;
}
