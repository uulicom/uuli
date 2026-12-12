// A cut through an emoji leaves half a UTF-16 pair. Postgres rejects it in JSON history.
export function excerpt(text: string, limit: number): string {
  return text.slice(0, limit).replace(/[\uD800-\uDBFF]$/u, '');
}
