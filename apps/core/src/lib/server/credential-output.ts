// Per invocation only. Retain enough extra input for a match crossing the display boundary.
export function captureSize(limit: number, values: readonly string[]) {
  return limit + values.reduce((n, v) => Math.max(n, v.length), 0);
}

export function credentialOutput(values: readonly string[]) {
  const literals = [...new Set(values.filter((value) => value.length >= 6))];
  const contains = (text: string) => literals.some((value) => text.includes(value));

  // Find matches in the original output. Merge overlaps so that one replacement cannot
  // hide another match or change ordinary text that happens to resemble the placeholder.
  function mask(text: string, start = 0, stop = text.length) {
    if (!contains(text)) return text.slice(start, stop);
    const ends = new Uint32Array(text.length);
    for (const literal of literals) {
      for (let i = text.indexOf(literal); i >= 0; i = text.indexOf(literal, i + 1)) {
        ends[i] = Math.max(ends[i], i + literal.length);
      }
    }
    let out = '',
      cursor = start;
    for (let i = 0; i < Math.min(stop, ends.length); i++) {
      if (!ends[i]) continue;
      const first = i;
      let end = ends[i];
      while (i + 1 < end) end = Math.max(end, ends[++i]);
      if (end <= start) continue;
      out += text.slice(cursor, first) + '[private]';
      cursor = end;
    }
    return out + text.slice(cursor, stop);
  }
  return { contains, mask };
}
