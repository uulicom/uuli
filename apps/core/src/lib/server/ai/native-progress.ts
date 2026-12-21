import { developerSensitive } from '../direct-input.ts';

export interface NativeDetail {
  cli?: 'lookup_cli' | 'connect_cli' | 'verify_cli' | 'run_cli';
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

// Only the tool name and command verbs go into the live preview. Never
// forward arbitrary arguments, account labels, setup steps or token fields.
export function cliInput(value: unknown): NativeDetail | undefined {
  const input = value as { action?: unknown; cli?: unknown; args?: unknown };
  const cli = input?.action;
  if (cli !== 'run_cli' && cli !== 'lookup_cli' && cli !== 'verify_cli' && cli !== 'connect_cli')
    return;
  const file = typeof input.cli === 'string' ? input.cli.split('/').at(-1) : undefined;
  if (!file || !/^[a-zA-Z][\w.-]{0,63}$/.test(file)) return { cli };
  const parts = [file];
  if (cli === 'run_cli' && Array.isArray(input.args)) {
    for (const word of input.args.slice(0, 2)) {
      if (
        typeof word !== 'string' ||
        !/^(?:list|ls|status|show|auth|login|whoami|version|--version|--help|get|deploy|build|test|check|preview|workers|projects|accounts|config)$/.test(
          word
        )
      )
        break;
      parts.push(word);
    }
    if (input.args.length > parts.length - 1) parts.push('…');
  }
  return { cli, command: displayValue(parts.join(' ')) };
}

export function cliResult(text: unknown): NativeDetail | undefined {
  if (typeof text !== 'string') return;
  const status = /Connected command · exit (\d+)\b/.exec(text);
  if (!status) return;
  return { exit: Number(status[1]), output: outputTail(text) };
}

export function nativeInput(tool: string, value: unknown): NativeDetail | undefined {
  const input = value as { command?: unknown; file_path?: unknown; path?: unknown };
  if (!input || typeof input !== 'object') return;
  if (tool === 'mcp__uuli-local__folder_settings') return cliInput(value);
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
