import { listEvents } from '#lib/server/watch/list-events.ts';
export function GET({ request }) {
  return listEvents(request.signal);
}
