import type { AccessChoice } from '@uuli/contract';
import { memory } from '@uuli/memory';
import type { Transport } from '@uuli/remote-protocol';
import { recorded } from '../ai/ledger.ts';
import { record } from '../diagnostics.ts';
import { openGate } from '../gate/index.ts';

export async function assertActive(active: () => boolean) {
  const access = await (await memory()).getSetting<AccessChoice>('access');
  if (!access || access.privateMode || !active()) throw Error('Phone access paused');
}

type Operation = 'account' | 'session' | 'frame' | 'blob' | 'push';

export function phoneLedger(
  active: () => boolean,
  hosts: { authUrl?: string; relayUrl?: string; devPush?: boolean } = {}
) {
  const auth = hosts.authUrl ? new URL(hosts.authUrl).host : 'auth.uuli.com';
  const relay = hosts.relayUrl ? new URL(hosts.relayUrl).host : 'relay.uuli.com';
  return async function transfer<T>(
    operation: Operation,
    bytes: number,
    via: Transport,
    send: () => Promise<T>
  ): Promise<T> {
    try {
      if (!Number.isSafeInteger(bytes) || bytes < 0 || !active()) throw Error();
      const to =
        operation === 'push' && hosts.devPush
          ? 'uuli-push-dev.uuli.workers.dev'
          : via === 'direct'
            ? 'phone-direct'
            : operation === 'account'
              ? auth
              : relay;
      const result = await recorded(
        {
          gate: await openGate(`remote-${operation}` as const),
          to,
          bytes,
          pieces: 1,
          profile: null,
          model: null,
          tools: false
        },
        async () => {
          await assertActive(active);
          return { ok: true, tokens: null, value: await send() };
        }
      );
      if (!result.ledgerId) throw Error('Ledger unavailable');
      if (operation !== 'frame') record('phone.action', { operation, outcome: 'ok' });
      return result.out.value;
    } catch (error) {
      record('phone.action', { operation, outcome: active() ? 'failed' : 'blocked' }, 'warn');
      throw error;
    }
  };
}
