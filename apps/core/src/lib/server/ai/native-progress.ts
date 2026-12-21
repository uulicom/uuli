import { developerSensitive } from '../direct-input.ts';

export interface NativeDetail {
  command?: string;
  paths?: string[];
  output?: string;
  exit?: number;
}

// This channel goes straight to the active chat. Never put the provider payload
// in an event, tool log, diagnostic or saved chat transcript.
export function displayValue(value: unknown, max = 1024) {
  if (typeof value !== 'string' || !value.trim() || value.length > 65536) return;
  const plain = value.replace(/\x1b\[[\d;]*m/g, '').replace(/\r\n/g, '\n');
  if (/[\p{Cc}\p{Cf}]/u.test(plain.replace(/[\n\t]/g, '')) || developerSensitive(plain)) return;
  return plain.length > max ? plain.slice(0, max) + '…' : plain;
}

// Retain complete lines rather than a truncated credential or a whole build log.
export function outputWindow(raw: string) {
  if (raw.length <= 8192) return raw;
  const start = raw.indexOf('\n', raw.length - 8192);
  return start < 0 ? '' : raw.slice(start + 1);
}

export function outputTail(raw: unknown) {
  if (typeof raw !== 'string' || raw.includes('PRIVATE KEY-----')) return;
  const text = displayValue(outputWindow(raw), 8192);
  if (text) return text.trimEnd().split('\n').slice(-24).join('\n').slice(-2400);
}

export function nativeInput(tool: string, value: unknown): NativeDetail | undefined {
  const input = value as { command?: unknown; file_path?: unknown; path?: unknown };
  if (!input || typeof input !== 'object') return;
  if (tool === 'Bash') return { command: displayValue(input.command) };
  if (['Read', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Glob', 'Grep'].includes(tool)) {
    const file = displayValue(input.file_path ?? input.path);
    if (file) return { paths: [file] };
  }
}

export function nativePaths(changes: unknown) {
  if (!Array.isArray(changes)) return;
  return changes.slice(0, 12).flatMap((change) => {
    const file = displayValue(change?.path, 256);
    return file ? [file] : [];
  });
}
