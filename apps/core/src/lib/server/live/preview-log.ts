import { credentialOutput, captureSize } from '../credential-output.ts';
import { previewEvidence } from './preview-issues.ts';
import type { LiveRead } from './lines.ts';

const limit = 32 * 1024;

// Keep the overlap until the next chunk so a partial Keychain value is never rendered.
export function previewLog(values: string[] = []) {
  const evidence = previewEvidence();
  const masker = credentialOutput(values);
  const size = captureSize(limit, values);
  let buffer = '';
  let clipped = false;
  let closed = false;
  function read() {
    const start = Math.max(0, buffer.length - limit);
    let end = buffer.length;
    if (!closed)
      for (const value of values) {
        if (value.length < 6) continue;
        for (let i = Math.max(0, buffer.length - value.length + 1); i < end; i++) {
          if (value.startsWith(buffer.slice(i))) {
            end = i;
            break;
          }
        }
      }
    // Mask complete matches before withholding any ambiguous trailing prefix.
    const safe = masker.mask(buffer, start);
    const text = (
      end === buffer.length ? safe : safe.slice(0, Math.max(0, safe.length - (buffer.length - end)))
    )
      .replace(/\x1b\[[\d;?]*[ -/]*[@-~]/g, '')
      .replace(/\r\n?/g, '\n');
    const lines = text.split('\n');
    return (
      (clipped || start || lines.length > 300 ? '[Earlier output trimmed]\n' : '') +
      lines.slice(-300).join('\n')
    );
  }
  return {
    issue: evidence.issue,
    observe(chunk: string) {
      evidence.observe(chunk);
      buffer += chunk;
      if (buffer.length > size) {
        clipped = true;
        buffer = buffer.slice(-size);
      }
    },
    finish() {
      closed = true;
    },
    read
  };
}

// Treat all process output as untrusted passages, including startup failures.
export function withLogs(result: LiveRead, logs: string[]): LiveRead {
  const passage = logs.filter(Boolean).join('\n').slice(-limit);
  if (!passage) return result;
  const head = 'Development server output';
  return {
    ...result,
    heading: head,
    lines: [
      {
        cite: 'command:preview',
        text: '',
        label: head,
        passage: { passage, head, mine: false, file: true }
      }
    ]
  };
}
