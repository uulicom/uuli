import { send } from '../api.ts';
import type { PreviewActivity } from './resources.ts';

type Output = {
  text?: string;
  exit?: string;
  revision?: number;
  offset?: number;
  unchanged?: boolean;
};
export function readLog(
  s: PreviewActivity,
  action?: 'stop' | 'dismiss' | 'tail',
  revision?: number,
  signal?: AbortSignal
) {
  return send<Output>(
    '/api/chats/' + encodeURIComponent(s.chat) + '/work',
    'POST',
    { session: s.session, previewOutput: s.token, action, lastEventSeq: revision },
    undefined,
    signal
  );
}
