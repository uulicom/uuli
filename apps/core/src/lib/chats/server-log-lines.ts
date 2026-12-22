import { previewPath } from './development.ts';

export type LogLevel = 'All' | 'Errors' | 'Warnings';
type Part = { text: string; style: string; path?: string };
type Line = { number: number; text: string; parts: Part[]; level: LogLevel };
const tones = [
  'text-content-muted',
  'text-status-danger-label',
  'text-status-success-label',
  'text-status-caution-label',
  'text-status-busy',
  'text-accent-label',
  'text-[color-mix(in_srgb,var(--color-status-busy),var(--color-status-success-label))]',
  'text-content-primary'
];

// Vite can put bold escapes around the port, splitting one address across several spans.
// Only make a button for the listener this tab owns. Its click rechecks ownership.
function links(parts: Part[], text: string, port: number) {
  const result: Part[] = [];
  let i = 0;
  let position = 0;
  function consume(end: number, keep: boolean) {
    while (position < end) {
      const part = parts[i];
      const size = Math.min(part.text.length, end - position);
      if (keep) result.push({ text: part.text.slice(0, size), style: part.style });
      if (size === part.text.length) i++;
      else part.text = part.text.slice(size);
      position += size;
    }
  }
  for (const match of text.matchAll(
    /\bhttp:\/\/(?:127\.0\.0\.1|localhost):(\d+)(\/[^\s<>"'()]*)?(?=$|[\s<>"'()])/gi
  )) {
    const path = match[2] || '/';
    if (match[1] !== String(port) || !previewPath(path)) continue;
    consume(match.index, true);
    consume(match.index + match[0].length, false);
    result.push({ text: match[0], path, style: '' });
  }
  if (!result.length) return parts;
  consume(text.length, true);
  return result;
}

export function serverLogLines(output: string, offset: number, port?: number): Line[] {
  if (!output) return [];
  let bold = false,
    dim = false,
    color = -1;
  return output.split('\n').map((source, i) => {
    const parts: Part[] = [];
    let red = false,
      yellow = false;
    const raw = source.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\|$)/g, '');
    function append(value: string) {
      const text = value.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '');
      if (!text) return;
      red ||= color === 1;
      yellow ||= color === 3;
      const tone = dim ? 'text-content-muted' : (tones[color] ?? '');
      parts.push({ text, style: bold ? 'font-bold ' + tone : tone });
    }
    let cursor = 0;
    for (const match of raw.matchAll(/\x1b\[([\d;]*)m/g)) {
      append(raw.slice(cursor, match.index));
      cursor = match.index + match[0].length;
      const codes = match[1].split(';').map(Number);
      for (let at = 0; at < codes.length; at++) {
        const code = codes[at];
        if (code === 0) {
          bold = dim = false;
          color = -1;
        } else if (code === 1) bold = true;
        else if (code === 2) dim = true;
        else if (code === 22) bold = dim = false;
        else if (code === 39) color = -1;
        else if (code >= 30 && code <= 37) color = code - 30;
        else if (code >= 90 && code <= 97) color = code - 90;
        // Skip extended color arguments so their RGB values never act as style instructions.
        else if (code === 38 || code === 48) at += codes[at + 1] === 2 ? 4 : 2;
      }
    }
    append(raw.slice(cursor));
    const text = parts.map((part) => part.text).join('');
    const message = text.replace(/\b0 (?:errors?|warnings?|failures?)\b/gi, '');
    const level =
      red ||
      /\b(?:errors?|fail(?:ed|ure)?|fatal|panic|exception|EADDRINUSE|ENOENT|EACCES)\b|\b\w+(?:Error|Exception):/i.test(
        message
      )
        ? 'Errors'
        : yellow || /\b(?:warn(?:ings?)?|deprecated|deprecation)\b/i.test(message)
          ? 'Warnings'
          : 'All';
    return {
      number: offset + i + 1,
      text,
      level,
      parts: port && text.includes('://') ? links(parts, text, port) : parts
    };
  });
}

export function filterLogLines(lines: Line[], level: LogLevel, query: string, cleared: number) {
  const term = query.trim().toLowerCase();
  return lines.filter(
    (line) =>
      line.number > cleared &&
      (level === 'All' || line.level === level) &&
      (!term || line.text.toLowerCase().includes(term))
  );
}
