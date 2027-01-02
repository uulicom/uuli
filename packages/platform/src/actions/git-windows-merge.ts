// A line merge over exact bytes. Latin-1 maps every byte to one character, so
// encodings and mixed line endings survive. Nothing here reads a merge driver.
import { diffArrays } from 'diff';

const limit = 2 * 1024 * 1024;
const lines = (data: Buffer) => data.toString('latin1').match(/[^\n]*\n|[^\n]+$/g) ?? [];
type Hunk = { start: number; end: number; lines: string[] };

function hunks(base: string[], side: string[]): Hunk[] | undefined {
  const parts = diffArrays(base, side, { timeout: 2000 });
  if (!parts) return;
  const result: Hunk[] = [];
  let at = 0;
  let open: Hunk | undefined;
  for (const part of parts) {
    if (!part.added && !part.removed) {
      at += part.value.length;
      open = undefined;
      continue;
    }
    if (!open) result.push((open = { start: at, end: at, lines: [] }));
    if (part.removed) open.end = at += part.value.length;
    else open.lines.push(...part.value);
  }
  return result;
}

function applied(base: string[], changes: Hunk[], start: number, end: number) {
  const result: string[] = [];
  let at = start;
  for (const hunk of changes) {
    result.push(...base.slice(at, hunk.start), ...hunk.lines);
    at = hunk.end;
  }
  return [...result, ...base.slice(at, end)];
}

/** Undefined means no text merge is possible, such as for a binary file. */
export function mergeText(base: Buffer, ours: Buffer, theirs: Buffer, incoming: string) {
  if ([base, ours, theirs].some((data) => data.length > limit || data.includes(0))) return;
  const original = lines(base);
  const first = lines(ours);
  const left = hunks(original, first);
  const right = hunks(original, lines(theirs));
  if (!left || !right) return;
  const eol = (first[0] ?? original[0] ?? '').endsWith('\r\n') ? '\r\n' : '\n';
  const closed = (side: string[]) =>
    side.length && !side.at(-1)!.endsWith('\n') ? [...side.slice(0, -1), side.at(-1) + eol] : side;
  const result: string[] = [];
  let clean = true;
  let at = 0;
  let l = 0;
  let r = 0;
  while (l < left.length || r < right.length) {
    const start = Math.min(left[l]?.start ?? Infinity, right[r]?.start ?? Infinity);
    const from = [l, r];
    let end = start;
    // Like Git, treat changes to neighbouring lines as one overlap.
    for (;;) {
      if (l < left.length && left[l].start <= end) end = Math.max(end, left[l++].end);
      else if (r < right.length && right[r].start <= end) end = Math.max(end, right[r++].end);
      else break;
    }
    result.push(...original.slice(at, start));
    at = end;
    const mine = applied(original, left.slice(from[0], l), start, end);
    const other = applied(original, right.slice(from[1], r), start, end);
    if (r === from[1] || mine.join('') === other.join('')) result.push(...mine);
    else if (l === from[0]) result.push(...other);
    else {
      clean = false;
      let head = 0;
      while (head < mine.length && head < other.length && mine[head] === other[head]) head++;
      let tail = 0;
      while (
        tail < mine.length - head &&
        tail < other.length - head &&
        mine.at(-1 - tail) === other.at(-1 - tail)
      )
        tail++;
      result.push(
        ...mine.slice(0, head),
        '<<<<<<< HEAD' + eol,
        ...closed(mine.slice(head, mine.length - tail)),
        '=======' + eol,
        ...closed(other.slice(head, other.length - tail)),
        '>>>>>>> ' + incoming + eol,
        ...mine.slice(mine.length - tail)
      );
    }
  }
  result.push(...original.slice(at));
  return { data: Buffer.from(result.join(''), 'latin1'), clean };
}
