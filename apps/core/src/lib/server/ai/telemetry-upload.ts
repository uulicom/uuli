import { createHash, createHmac, randomBytes } from 'node:crypto';
import { setImmediate } from 'node:timers/promises';
import { z } from 'zod';
import { openGate } from '../gate/index.ts';
import { recorded } from './ledger.ts';
import { incidentSchema } from '../telemetry-wire.ts';
import { telemetryTarget, type Target } from '../telemetry-release.ts';

const challenge = z.strictObject({
  nonce: z.string().regex(/^[0-9a-f]{32}$/),
  issuedAt: z.int().positive(),
  difficulty: z.int().min(0).max(22),
  sig: z.string().regex(/^[0-9a-f]{64}$/)
});

export async function proof(message: string, difficulty: number, signal: AbortSignal) {
  for (let counter = 0; counter <= 0xffffffff; counter++) {
    if (counter % 256 === 0) {
      signal.throwIfAborted();
      await setImmediate();
    }
    const sum = createHash('sha256')
      .update(message + ':' + counter)
      .digest();
    if (Math.clz32(sum.readUInt32BE()) >= difficulty) return String(counter);
  }
  throw new Error('Challenge expired');
}
export type Outcome = 'sent' | 'retry' | 'drop';
function failure(status: number) {
  return status >= 400 && status < 500 && ![408, 425, 429].includes(status)
    ? ('drop' as const)
    : ('retry' as const);
}

export async function upload(
  target: Target,
  body: string,
  cancel: AbortSignal,
  allowed: () => Promise<boolean>
): Promise<Outcome> {
  // Validate again after offline storage. Reject unknown fields, even in nested event data.
  const parsed = incidentSchema.safeParse(JSON.parse(body));
  if (!parsed.success || Buffer.byteLength(body) > 65536) return 'drop';
  const {
    app: { build, version },
    device: { platform },
    events
  } = parsed.data;
  if (target.build !== build || target.version !== version) return 'drop';
  return submit(target, platform, body, events.length, cancel, allowed, false);
}

// The activity path sends only release metadata and a proof for an empty body.
// Resolve the destination through the same signed shell or loopback fixture as diagnostics.
export async function postActivity(allowed: () => Promise<boolean>, preview = false) {
  if (preview) {
    // Exercise the default work cost locally without requesting a real challenge.
    if (!(await allowed())) return 'drop';
    await proof(proofMessage(randomBytes(16).toString('hex'), ''), 16, AbortSignal.timeout(15000));
    return 'preview';
  }
  const target = telemetryTarget();
  if (!target) return 'drop';
  const platform =
    process.platform === 'darwin' ? 'macos' : process.platform === 'win32' ? 'windows' : 'linux';
  return submit(target, platform, '', 0, AbortSignal.timeout(15000), allowed, true);
}
function proofMessage(nonce: string, body: string) {
  return nonce + ':' + createHash('sha256').update(body).digest('hex');
}
async function submit(
  target: Target,
  platform: string,
  body: string,
  pieces: number,
  cancel: AbortSignal,
  allowed: () => Promise<boolean>,
  activity: boolean
): Promise<Outcome> {
  const { build, version } = target;
  const signal = AbortSignal.any([cancel, AbortSignal.timeout(60_000)]);
  async function post(
    path: 'challenge' | 'ingest',
    content: string,
    headers: Record<string, string> = {}
  ) {
    const gate = await openGate('telemetry');
    const result = await recorded(
      {
        gate,
        to: new URL(target.endpoint).host,
        profile: null,
        model: null,
        tools: false,
        pieces: path === 'challenge' ? 0 : pieces,
        bytes: Buffer.byteLength(content)
      },
      async () => {
        if (!(await allowed())) throw new Error('Sharing paused');
        signal.throwIfAborted();
        const route = activity ? (path === 'challenge' ? 'active/challenge' : 'active') : path;
        const response = await fetch(target.endpoint + '/v1/' + route, {
          method: 'POST',
          headers: content ? { 'Content-Type': 'application/json', ...headers } : headers,
          body: content || undefined,
          redirect: 'error',
          credentials: 'omit',
          signal
        });
        return { ok: response.ok, tokens: null, response };
      }
    );
    if (!result.ledgerId) throw new Error('Ledger unavailable');
    return result.out.response;
  }
  const start = await post('challenge', JSON.stringify({ version, build, platform }));
  if (!start.ok) return failure(start.status);
  const token = challenge.parse(await start.json());
  const message = proofMessage(token.nonce, body);
  const response = await post('ingest', body, {
    'X-Uuli-Build': build,
    'X-Uuli-Version': version,
    'X-Uuli-Platform': platform,
    'X-Uuli-Challenge': Buffer.from(JSON.stringify(token)).toString('base64url'),
    'X-Uuli-Pow': await proof(message, token.difficulty, signal),
    'X-Uuli-Sig': createHmac('sha256', Buffer.from(target.token, 'hex'))
      .update(message)
      .digest('hex')
  });
  return response.status === (activity ? 204 : 202) ? 'sent' : failure(response.status);
}
