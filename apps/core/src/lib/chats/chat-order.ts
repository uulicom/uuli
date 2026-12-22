export const orders = {
  recent: 'Recent activity',
  manual: 'Manual order',
  alpha: 'Name (A to Z)',
  attention: 'Needs you first'
} as const;
export type Order = keyof typeof orders;
export type Layout = { order: Order; compact: boolean; chats: string[]; folders: string[] };
export function layoutOf(raw: string | null): Layout {
  const ids = (a: unknown) =>
    Array.isArray(a) ? [...new Set(a.filter((v): v is string => typeof v === 'string'))] : [];
  let data;
  try {
    data = JSON.parse(raw ?? 'null');
  } catch {
    /* unreadable preferences */
  }
  return {
    order:
      typeof data?.order === 'string' && Object.hasOwn(orders, data.order) ? data.order : 'recent',
    compact: data?.compact !== false,
    chats: ids(data?.chats),
    folders: ids(data?.folders)
  };
}
export function arrange<T extends { id: string }>(
  rows: T[],
  mode: Order,
  ids: string[],
  name: (r: T) => string,
  priority?: (r: T) => number
) {
  if (mode === 'alpha')
    return [...rows].sort((a, b) =>
      name(a).localeCompare(name(b), undefined, { numeric: true, sensitivity: 'base' })
    );
  if (mode === 'attention' && priority) return [...rows].sort((a, b) => priority(a) - priority(b));
  if (mode !== 'manual') return rows;
  const rank = new Map(ids.map((id, i) => [id, i]));
  return [...rows].sort((a, b) => (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity));
}
export function placeAt(ids: string[], id: string, target: string, after: boolean) {
  if (id === target || !ids.includes(id) || !ids.includes(target)) return ids;
  const next = ids.filter((i) => i !== id);
  next.splice(next.indexOf(target) + Number(after), 0, id);
  return next;
}
