import { diffArrays } from 'diff';
// A line diff of a file Uuli changed: how many lines were added and removed, and the changed lines
// with a few around them, for the card. Common lines at both ends are trimmed first; the middle is
// matched by its longest common run of lines when it is small enough, else shown as replaced.

/** One line of a shown diff: kept, added or removed, or a gap between changed parts. */
export interface DiffLine {
  op: ' ' | '+' | '-' | '…';
  text: string;
}

/** The largest middle (lines before times lines after) matched line by line. */
const MATCH_MAX = 4_000_000;
/** Lines of context shown around each change. */
const AROUND = 3;

export const linesOf = (text: string | null): string[] => {
  if (text === null || text === '') return [];
  const l = text.replace(/\r\n?/g, '\n').split('\n');
  if (l.at(-1) === '') l.pop();
  return l;
};

/** Every line of `a` and `b` as kept, removed or added, in order. */
function ops(a: string[], b: string[]): DiffLine[] {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const head = a.slice(0, start).map((text) => ({ op: ' ' as const, text }));
  const tail = a.slice(endA).map((text) => ({ op: ' ' as const, text }));
  const x = a.slice(start, endA);
  const y = b.slice(start, endB);
  let mid: DiffLine[];
  if (x.length * y.length > MATCH_MAX || !x.length || !y.length) {
    const spans =
      x.length && y.length ? diffArrays(x, y, { maxEditLength: 1024, timeout: 25 }) : undefined;
    if (spans)
      return [
        ...head,
        ...spans.flatMap((part) =>
          part.value.map((text) => ({
            op: (part.added ? '+' : part.removed ? '-' : ' ') as DiffLine['op'],
            text
          }))
        ),
        ...tail
      ];
    mid = [
      ...x.map((text) => ({ op: '-' as const, text })),
      ...y.map((text) => ({ op: '+' as const, text }))
    ];
  } else {
    // The longest common run of lines, by a table filled from the end.
    const n = x.length;
    const m = y.length;
    const t = new Uint32Array((n + 1) * (m + 1));
    for (let i = n - 1; i >= 0; i--)
      for (let j = m - 1; j >= 0; j--)
        t[i * (m + 1) + j] =
          x[i] === y[j]
            ? t[(i + 1) * (m + 1) + j + 1] + 1
            : Math.max(t[(i + 1) * (m + 1) + j], t[i * (m + 1) + j + 1]);
    mid = [];
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (x[i] === y[j]) {
        mid.push({ op: ' ', text: x[i] });
        i++;
        j++;
      } else if (t[(i + 1) * (m + 1) + j] >= t[i * (m + 1) + j + 1])
        mid.push({ op: '-', text: x[i++] });
      else mid.push({ op: '+', text: y[j++] });
    }
    while (i < n) mid.push({ op: '-', text: x[i++] });
    while (j < m) mid.push({ op: '+', text: y[j++] });
  }
  return [...head, ...mid, ...tail];
}

/** How many lines `after` adds and removes from `before`. */
export function counts(
  before: string | null,
  after: string | null
): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const o of ops(linesOf(before), linesOf(after))) {
    if (o.op === '+') added++;
    else if (o.op === '-') removed++;
  }
  return { added, removed };
}

/** The changed lines with `AROUND` lines around each part, the rest folded into a gap line. */
export function shownDiff(before: string | null, after: string | null, max = 800): DiffLine[] {
  const all = ops(linesOf(before), linesOf(after));
  const near = new Set<number>();
  all.forEach((o, i) => {
    if (o.op === ' ') return;
    for (let k = i - AROUND; k <= i + AROUND; k++) near.add(k);
  });
  const out: DiffLine[] = [];
  let gap = false;
  all.forEach((o, i) => {
    if (near.has(i)) {
      out.push(o);
      gap = false;
    } else if (!gap) {
      out.push({ op: '…', text: '' });
      gap = true;
    }
  });
  if (out.length > max)
    return [...out.slice(0, max), { op: '…', text: `${out.length - max} more lines` }];
  return out;
}

/** Preserve both source coordinates across collapsed context, including pure deletions. */
export function reviewLines(before: string | null, after: string | null, limit = 20_000) {
  const all = ops(linesOf(before), linesOf(after));
  const lines: import('../../chats/diff-types.ts').ReviewLine[] = [];
  let old = 0,
    next = 0,
    last = -AROUND - 1,
    bytes = 0;
  for (let i = 0; i < all.length; i++) {
    const { op, text } = all[i];
    if (op !== '+') old++;
    if (op !== '-') next++;
    if (op !== ' ') last = i;
    const gap = i - last > AROUND && !all.slice(i + 1, i + 1 + AROUND).some((l) => l.op !== ' ');
    if (gap && lines.at(-1)?.op === '…') continue;
    if (lines.length >= limit || (bytes += text.length) > 2 * 1024 * 1024)
      return { lines, truncated: true };
    lines.push(
      gap
        ? { op: '…', text: '', old: null, new: null }
        : { op, text, old: op === '+' ? null : old, new: op === '-' ? null : next }
    );
  }
  return { lines, truncated: false };
}
