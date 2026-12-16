// The desktop shell reads only these fixed markers, even if startup later fails.
import { events, type Fields } from './diagnostic-events.ts';
import { record, framesOf } from './diagnostics.ts';

type Step = Fields<'startup.step'>['step'];

function signal(marker: string) {
  if (process.env.UULI_APP === '1') console.error('uuli: launch ' + marker);
}

export function startupStep(step: Step) {
  if (!events['startup.step'].safeParse({ step }).success) return;
  record('startup.step', { step });
  signal(step);
}

export function startupIssue(error: unknown) {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  const reason =
    code === 'ENOSPC'
      ? 'space'
      : code === 'EACCES' || code === 'EPERM'
        ? 'access'
        : error instanceof Error &&
            /is Postgres \d+; this Uuli runs \d+\.|database files are incompatible with server/i.test(
              error.message
            )
          ? 'version'
          : 'core';
  record('startup.failed', { reason }, 'error', framesOf(error));
  signal('error ' + reason);
}
