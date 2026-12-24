import { createHash, createHmac } from 'node:crypto';
import { setImmediate } from 'node:timers/promises';
import { z } from 'zod';
import { openGate } from '../gate/index.ts';
import { recorded } from './ledger.ts';
import { incidentSchema } from '../telemetry-wire.ts';
import type { Target } from '../telemetry-release.ts';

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
        pieces: path === 'challenge' ? 0 : events.length,
        bytes: Buffer.byteLength(content)
      },
      async () => {
        if (!(await allowed())) throw new Error('Sharing paused');
        signal.throwIfAborted();
        const response = await fetch(target.endpoint + '/v1/' + path, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...headers },
          body: content,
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
  const message = token.nonce + ':' + createHash('sha256').update(body).digest('hex');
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
  return response.status === 202 ? 'sent' : failure(response.status);
}

// Independent of diagnostic consent. No build credentials, incident fields or client identifiers.
export async function postActivity(allowed: () => Promise<boolean>) {
  const gate = await openGate('telemetry');
  await recorded(
    {
      gate,
      to: 'telemetry.uuli.com',
      profile: null,
      model: null,
      tools: false,
      pieces: 0,
      bytes: 0
    },
    async () => {
      if (!(await allowed())) throw new Error('Counting paused');
      const response = await fetch('https://telemetry.uuli.com/v1/active', {
        method: 'POST',
        credentials: 'omit',
        redirect: 'error',
        signal: AbortSignal.timeout(5000)
      });
      return { ok: response.ok, tokens: null };
    }
  );
}
