import { record } from '../diagnostics.ts';

export async function teamRequest<T>(
  action: 'name' | 'portrait' | 'draft' | 'handoff' | 'consult',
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
