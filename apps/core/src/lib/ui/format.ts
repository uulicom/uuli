export function formatDuration(ms: number) {
  if (!Number.isFinite(ms) || ms <= 0) return '0s';
  if (ms < 1000) return '<1s';
  const seconds = Math.floor(ms / 1000);
  const minutes = Math.floor(seconds / 60);
  if (!minutes) return seconds + 's';
  const pair = (first: string, rest: number, unit: string) =>
    first + (rest ? ' ' + rest + unit : '');
  return minutes < 60
    ? pair(minutes + 'm', seconds % 60, 's')
    : pair(Math.floor(minutes / 60) + 'h', minutes % 60, 'm');
}

const compact = new Intl.NumberFormat(undefined, {
  notation: 'compact',
  minimumFractionDigits: 1,
  maximumFractionDigits: 1
});
export const formatCompactTokens = (n: number) =>
  n < 1000 ? n.toLocaleString() : compact.format(n);
export const exactTokens = (n: number) => n.toLocaleString() + (n === 1 ? ' token' : ' tokens');
export const percent = (n: number, total: number) => (total ? Math.round((100 * n) / total) : 0);

export function formatShare(n: number, total: number) {
  const share = percent(n, total);
  if (n > 0 && total && !share) return '<1%';
  if (n < total && share === 100) return '>99%';
  return share + '%';
}
