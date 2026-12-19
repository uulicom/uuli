import { download } from '../ai/credential-request.ts';
import { grantFor } from './credential-use.ts';
import type { LiveTurn } from './turn.ts';
import { said, withoutSecrets, type LiveRead } from './lines.ts';

export function serviceText(bytes: Buffer) {
  const data = JSON.parse(bytes.toString('utf8'));

  return JSON.stringify(data, (k, v) =>
    /(?:token|passw|secret|key|auth|cookie|signature|credential|private)/i.test(k) ? '[omitted]' : v
  ).slice(0, 10000);
}
export async function readService(
  turn: LiveTurn,
  { url, auth, name }: { url?: string; auth?: string; name?: string }
): Promise<LiveRead> {
  const title = 'HTTPS service';
  if (Boolean(url) === Boolean(name) || (name && auth))
    return {
      ...said('Use only a saved service name or one HTTPS address with authentication type.'),
      refused: true
    };
  try {
    const grant = await grantFor(
      turn,
      'api',
      'Read JSON from this address.',
      url ? (auth ?? 'Bearer') + ' ' + url : undefined,
      name
    );
    if (!grant)
      return {
        ...said(
          'Credential unavailable, declined or expired. Do not retry or ask for a token in chat. Check Credentials in Settings.'
        ),
        refused: true
      };
    const bytes = await download(grant, 'api', turn.write!.credentialSignal!);
    const text = serviceText(bytes);
    if (withoutSecrets([text]).held) throw Error('Unsafe response');
    return {
      heading: title,
      lines: [
        {
          cite: 'command:service',
          text: '',
          label: title,
          passage: { passage: text, head: title, mine: false, file: true }
        }
      ],
      notes: ['First 10,000 characters. Sensitive fields omitted.']
    };
  } catch {
    return {
      ...said(
        'Could not read the service. Check the account and token permissions in Settings. Never ask for a token in chat.'
      ),
      failed: true
    };
  }
}
