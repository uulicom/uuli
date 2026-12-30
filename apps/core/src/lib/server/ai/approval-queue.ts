// Serialize prompts only. A one-time click never authorizes the next operation.
// Each queued caller must recheck its own grant and cancellation before asking.
const queues = new Map<string | object, Promise<void>>();
export async function queueApproval<T>(key: string | object, work: () => Promise<T>) {
  const before = queues.get(key) ?? Promise.resolve();
  const result = before.then(work);
  const next = result.then(
    () => {},
    () => {}
  );
  queues.set(key, next);
  try {
    return await result;
  } finally {
    if (queues.get(key) === next) queues.delete(key);
  }
}
