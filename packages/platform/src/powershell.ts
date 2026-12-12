// Windows PowerShell, for what only .NET, COM, WMI or the registry can answer: the
// Windows readers' fixed questions, the list of drives, and the few actions that
// need it. Every PowerShell Uuli starts goes through here, so it is always the one
// in System32, never a powershell.exe earlier on PATH. The script goes in as
// -EncodedCommand, so no quoting can change it, and anything from the user (text,
// a path, a voice's name) goes in on stdin as JSON, never on the command line.
import { win32 } from 'node:path';
import { run, type RunResult } from './exec.ts';

/**
 * JSON with every character past ASCII written as a \u escape: Windows PowerShell reads stdin in
 * the console's code page, which would garble anything else.
 */
function asciiJson(value: unknown): string {
  return JSON.stringify(value).replace(
    /[\u007f-\uffff]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`
  );
}

/** Windows PowerShell by its full path. Every Windows since 7 ships it here. */
function powershellExe(): string {
  return win32.join(
    process.env.SystemRoot || 'C:\\Windows',
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe'
  );
}

/**
 * Runs `script` in Windows PowerShell without the user's profile, with `input` on stdin as JSON
 * (`$in` in the script). An error stops the script unless the script says otherwise, so it ends
 * with a nonzero exit and `ok` is false. The output is UTF-8 without a byte-order mark, so a
 * caller can read it as JSON or line by line.
 */
export function powershell(
  script: string,
  { input, timeoutMs }: { input?: unknown; timeoutMs: number }
): Promise<RunResult> {
  const full = [
    "$ErrorActionPreference = 'Stop'",
    '[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false',
    input === undefined ? '' : '$in = [Console]::In.ReadToEnd() | ConvertFrom-Json',
    script
  ].join('\n');
  const encoded = Buffer.from(full, 'utf16le').toString('base64');
  return run(powershellExe(), ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
    timeoutMs,
    input: input === undefined ? '' : asciiJson(input)
  });
}

/**
 * Runs `script`, which must print one JSON value, and returns the parsed value, or null when
 * PowerShell is missing, fails, runs past `timeoutMs` or prints something that is not JSON.
 * Callers check the shape before they use it.
 */
export async function powershellJson(script: string, timeoutMs: number): Promise<unknown> {
  const r = await powershell(script, { timeoutMs });
  if (!r.ok) return null;
  const text = r.stdout.trim();
  if (!text) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    // Not JSON: the same null as no answer, and the caller says the reader could not answer.
    return null;
  }
}
