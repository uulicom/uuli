import { validSvg, svgError } from './svg.ts';
// One worker per render. Uuli supplies the libraries and this turn's pictures.
// Only the finished bytes and a structural report come back.
import { Worker } from 'node:worker_threads';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { savedInputs } from './inputs.ts';
import { picturesFor } from './visuals.ts';
import type { LiveTurn } from './turn.ts';

export interface Design {
  format: string;
  code: string;
  sources?: string[];
  generated?: number[];
  drawings?: string[];
}
type Failure = { ok: false; message: string; crash?: true };
type Result = {
  ok: true;
  name: string;
  detail?: string;
  report?: string;
  source?: string;
  bytes: Uint8Array;
};
type Ready = {
  format: string;
  version: string;
  name: string;
  detail?: string;
  source: string;
  bytes: Buffer;
};
const ready = new WeakMap<LiveTurn, Ready>();
const busy = new WeakSet<LiveTurn>();
let workers = 0;
const stopped: Failure = { ok: false, message: 'The file request stopped.' };

function render(
  code: string,
  ext: string,
  pictures: { width: number; height: number; data: string }[],
  sources: Buffer[],
  signal: AbortSignal
) {
  return new Promise<Result | Failure>((resolve) => {
    if (signal.aborted) return resolve(stopped);
    const worker = new Worker(join(dirname(fileURLToPath(import.meta.url)), 'generator.mjs'), {
      workerData: { code, ext, pictures, sources },
      env: {},
      execArgv: [],
      resourceLimits: { maxOldGenerationSizeMb: 192, maxYoungGenerationSizeMb: 32, stackSizeMb: 4 },
      stdout: true,
      stderr: true
    });
    const cancel = () => finish(stopped);
    const timer = setTimeout(
      () => finish({ ok: false, message: 'The generator timed out. Simplify the program.' }),
      20000
    );
    const failed = () =>
      finish({
        ok: false,
        crash: true,
        message: 'The generator could not finish. Try a smaller program.'
      });
    let done = false;
    function finish(value: Result | Failure) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
      void worker.terminate();
      resolve(value);
    }
    signal.addEventListener('abort', cancel, { once: true });
    worker.once('error', failed);
    worker.once('exit', failed);
    worker.once('message', finish);
  });
}

export async function design(
  turn: LiveTurn,
  input: Design
): Promise<Failure | { ok: true; summary: string }> {
  if (!turn.write || turn.closed || turn.signal.aborted) return stopped;
  if (busy.has(turn) || workers >= 2)
    return { ok: false, message: 'A render is still in progress. Wait for it to finish.' };
  const format = input.format.toLowerCase().replace(/^\./, '');
  if (!/^[a-z0-9][a-z0-9_+-]{0,19}$/.test(format))
    return { ok: false, message: 'Give just the file extension.' };
  ready.delete(turn);
  busy.add(turn);
  workers++;
  try {
    const ids = [
      ...(input.generated ?? []).map((n) => 'generated:' + n),
      ...(input.drawings ?? []).map((_, i) => 'drawing:' + (i + 1))
    ];
    if (ids.length > 16) return { ok: false, message: 'Use at most 16 pictures.' };
    const pictures = await picturesFor(ids.map((id) => '![](' + id + ')').join('\n'), {
      imageHome: turn.write.imageHome,
      drawings: input.drawings
    });
    if (typeof pictures === 'string') return { ok: false, message: pictures };
    const inputs = ids.map((id) => {
      const { width, height, bytes } = pictures.get(id)!;
      return { width, height, data: 'data:image/png;base64,' + bytes.toString('base64') };
    });
    const sources = input.sources?.length ? await savedInputs(turn, input.sources) : [];
    if (typeof sources === 'string') return { ok: false, message: sources };
    const result = await render(input.code, format, inputs, sources, turn.signal);
    if (!result.ok) return result;
    if (format === 'svg' && !validSvg(result.bytes)) return { ok: false, message: svgError };
    if (turn.signal.aborted || turn.closed) return stopped;
    const version = 'v' + turn.calls;
    const size = result.bytes.byteLength;
    const summary = [version, result.name, result.detail, size + ' bytes']
      .filter(Boolean)
      .join(', ');
    ready.set(turn, {
      version,
      format,
      name: result.name,
      detail: result.detail,
      source: result.source || summary,
      bytes: Buffer.from(result.bytes)
    });
    return {
      ok: true,
      summary:
        summary +
        '. In memory only. Review the report, then call finish_file with this version or revise with design_file.\n' +
        (result.report ?? '')
    };
  } finally {
    busy.delete(turn);
    workers--;
  }
}

// A completed render can be delivered once, and only in its original turn.
export function takeDesign(turn: LiveTurn, version: string, format: string) {
  const file = ready.get(turn);
  if (
    turn.closed ||
    turn.signal.aborted ||
    !file ||
    file.version !== version ||
    file.format !== format
  )
    return null;
  ready.delete(turn);
  return file;
}
