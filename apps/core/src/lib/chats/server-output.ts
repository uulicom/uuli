import { send } from '../api.ts';
import type { PreviewActivity } from './resources.ts';

type Output = {
  text?: string;
  exit?: string;
  revision?: number;
  offset?: number;
  unchanged?: boolean;
};
export async function readLog(
  s: PreviewActivity,
  action?: 'stop' | 'dismiss' | 'tail',
  revision?: number,
  signal?: AbortSignal
) {
  const result = await send<Output & { ok?: boolean }>(
    '/api/chats/' + encodeURIComponent(s.chat) + '/work',
    'POST',
    { session: s.session, previewOutput: s.token, action, lastEventSeq: revision },
    undefined,
    signal
  );
  if (action === 'stop' && !result.ok) throw new Error('This preview changed.');
  return result;
}
