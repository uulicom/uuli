import { SessionSupervisor } from './session-supervisor.ts';
import { credentialOutput, captureSize } from '../credential-output.ts';
import { previewEvidence } from './preview-issues.ts';
import type { LiveRead } from './lines.ts';

const limit = 32 * 1024;
const displayLimit = 512 * 1024;
const linesKept = 2000;

export function plainOutput(text: string) {
  return text.replace(/\x1b\[[\d;]*m/g, '');
}

// Keep the overlap until the next chunk so a partial Keychain value is never rendered.
export function previewLog(values: string[] = [], supervise = false) {
  type Frame = { text: string; offset: number; revision: number };
  // Journal only the same masked, normalized snapshots used in the viewer.
  const ring = supervise ? new SessionSupervisor<Frame>() : undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const evidence = previewEvidence();
  const masker = credentialOutput(values);
  const size = captureSize(displayLimit, values);
  let buffer = '';
  let clipped = false;
  let closed = false;
  let revision = 0;
  let skipped = 0;
  let cached: { text: string; offset: number; revision: number } | undefined;
  function snapshot() {
    if (cached) return cached;
    const start = Math.max(0, buffer.length - displayLimit);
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
      .replace(/\x1b\[[\d;?]*[ -/]*[@-~]/g, (code) => (/^\x1b\[[\d;]*m$/.test(code) ? code : ''))
      .replace(/\r\n?/g, '\n');
    const lines = text.split('\n');
    if (!lines.at(-1)) lines.pop();
    const offset =
      skipped +
      (buffer.slice(0, start).match(/\r\n?|\n/g)?.length ?? 0) +
      Math.max(0, lines.length - linesKept);
    cached = { text: lines.slice(-linesKept).join('\n'), offset, revision };
    if (!closed) ring?.publish(cached);
    return cached;
  }
  // Keep the existing, smaller tool passage budget independent of the local viewer.
  function read() {
    const { text, offset } = snapshot();
    return logPassage({ text, offset }, clipped);
  }
  return {
    snapshot,
    issue: evidence.issue,
    observe(chunk: string) {
      cached = undefined;
      revision++;
      evidence.observe(chunk);
      if (ring && !timer) {
        timer = setTimeout(() => {
          timer = undefined;
          snapshot();
        }, 500);
        timer.unref();
      }
      buffer += chunk;
      if (buffer.length > size) {
        skipped += buffer.slice(0, -size).match(/\r\n?|\n/g)?.length ?? 0;
        clipped = true;
        buffer = buffer.slice(-size);
      }
    },
    finish() {
      cached = undefined;
      revision++;
      closed = true;
      clearTimeout(timer);
      void ring?.finish();
    },
    read
  };
}

export function logPassage({ text, offset }: { text: string; offset: number }, clipped = false) {
  const plain = plainOutput(text);
  const lines = plain.slice(-limit).split('\n');
  return (
    (clipped || offset || plain.length > limit || lines.length > 300
      ? '[Earlier output trimmed]\n'
      : '') + lines.slice(-300).join('\n')
  );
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
