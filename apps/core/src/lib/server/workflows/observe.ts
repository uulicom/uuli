import type { Fields } from '../diagnostic-events.ts';
import { record } from '../diagnostics.ts';

export async function teamRequest<T>(
  action: Fields<'team.request'>['action'],
  work: () => Promise<T>
) {
  try {
    const result = await work();
    record('team.request', { action, outcome: 'completed' });
    return result;
  } catch (e) {
    record('team.request', { action, outcome: 'failed' });
    throw e;
  }
}
