import { z } from 'zod';
import { trace, scope, span, resume } from './diagnostics.ts';

const token = z.uuidv4();
const actions = new Map<string, { scope: ReturnType<typeof scope>; expires: number }>();

// Group calls made during the same hold. Only a server-generated ID goes on disk.
export function voiceTrace<T>(request: Request, work: () => T): T {
  const key = request.headers.get('x-uuli-voice');
  if (!key || !token.safeParse(key).success) return trace(work);
  const now = Date.now();
  for (const [key, item] of actions) if (item.expires <= now) actions.delete(key);
  const previous = actions.get(key);
  if (previous) return resume(previous.scope, () => span(work));
  if (actions.size >= 64) actions.delete(actions.keys().next().value!);
  return trace(() => {
    actions.set(key, { scope: scope(), expires: now + 5 * 60_000 });
    return work();
  });
}
