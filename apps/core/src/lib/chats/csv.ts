// Keep the displayed bytes. Only offer rectangular CSV with complete quotes,
// and leave potentially executable spreadsheet formulas in the chat.
export function validCsv(text: string) {
  if (!text || text.length > 1_000_000 || /[\0-\x08\x0b\x0c\x0e-\x1f]/.test(text)) return false;
  let width = 0,
    rows = 0,
    n = 0,
    i = 0;
  const cell = /(?:"((?:[^"]|"")*)"|([^,"\r\n]*))(,|\r?\n|$)/y;
  while (i < text.length) {
    cell.lastIndex = i;
    const match = cell.exec(text);
    if (!match || cell.lastIndex === i) return false;
    const value = (match[1] ?? match[2]).normalize('NFKC').trimStart();
    if (/^[=+@-]/.test(value) && !/^[+-]\d+(?:\.\d+)?(?:[Ee][+-]?\d+)?$/.test(value)) return false;
    i = cell.lastIndex;
    n++;
    if (match[3] === ',') {
      if (i < text.length) continue;
      n++;
    }
    if (!width) width = n;
    if (n !== width) return false;
    n = 0;
    rows++;
  }
  return rows >= 2 && width >= 2;
}

export function csvBlocks(text: string) {
  const result: string[] = [];
  let fence = '',
    csv = false;
  let lines: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (!fence) {
      const open = /^\s*(`{3,}|~{3,})(.*)$/.exec(line);
      if (open) {
        fence = open[1];
        csv = /^csv$/i.test(open[2].trim());
        lines = [];
      }
    } else if (line.trim() === fence) {
      if (csv && validCsv(lines.join('\n'))) result.push(lines.join('\n') + '\n');
      fence = '';
    } else if (csv) lines.push(line);
  }
  return result;
}
