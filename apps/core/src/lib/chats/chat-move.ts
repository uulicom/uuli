export const WORKER_MOVE =
  'Workers stay with their parent chat. Move the parent chat instead, or archive/delete workers here.';
export const ACTIVE_MOVE =
  'Finish or stop the active runs before moving this chat. Its workers will move with it.';

export function hasSeparateWorker(rows: { id: string; context?: string | null }[]) {
  const selected = new Set(rows.map((c) => c.id));
  return rows.some(
    (c) => c.context?.startsWith('handoff:') && !selected.has(c.context.slice('handoff:'.length))
  );
}
