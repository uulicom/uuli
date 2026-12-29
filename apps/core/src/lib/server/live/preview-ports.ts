import { createServer } from 'node:net';

// One short-lived reservation per session, owned by the turn that requested it.
// A local socket excludes other apps as well as concurrent Uuli launches.
export type PreviewPortClaim = {
  handoff: (port: number) => boolean;
  release: () => void;
};
type Lease = {
  turn: AbortSignal;
  ready: Promise<number | undefined>;
  port?: number;
  release: () => void;
  claim: () => PreviewPortClaim | undefined;
};
const state = globalThis as typeof globalThis & { uuliPortLeases?: Map<string, Lease> };
const leases = (state.uuliPortLeases ??= new Map<string, Lease>());

export function reservePreviewPort(
  id: string,
  turn: AbortSignal,
  busy: (port: number) => boolean,
  ttl = 90000
) {
  const prior = leases.get(id);
  if (prior) return prior.turn === turn ? prior.ready : Promise.resolve(undefined);
  if (turn.aborted) return Promise.resolve(undefined);
  const socket = createServer((client) => client.destroy());
  const { promise, resolve } = Promise.withResolvers<number | undefined>();
  const expires = Date.now() + ttl;
  let claimed = false;
  const lease: Lease = {
    turn,
    ready: promise,
    release,
    claim() {
      if (claimed || !socket.listening || leases.get(id) !== lease) return;
      if (Date.now() >= expires) {
        release();
        return;
      }
      // Review may outlast the initial reservation. Only this launch can consume it.
      claimed = true;
      clearTimeout(timer);
      return {
        release,
        handoff(port) {
          if (turn.aborted || leases.get(id) !== lease || !socket.listening) return false;
          const address = socket.address();
          if (
            !address ||
            typeof address === 'string' ||
            address.address !== '127.0.0.1' ||
            address.port !== port ||
            lease.port !== port
          )
            return false;
          release();
          return true;
        }
      };
    }
  };
  function release() {
    if (leases.get(id) !== lease) return;
    leases.delete(id);
    turn.removeEventListener('abort', release);
    clearTimeout(timer);
    if (socket.listening) socket.close();
    resolve(undefined);
  }
  const timer = setTimeout(release, ttl);
  timer.unref();
  leases.set(id, lease);
  turn.addEventListener('abort', release, { once: true });
  socket.once('error', release);
  socket.unref();
  socket.listen({ host: '127.0.0.1', port: 0, exclusive: true }, () => {
    if (leases.get(id) !== lease) {
      socket.close();
      return;
    }
    const addr = socket.address();
    if (!addr || typeof addr === 'string' || addr.port < 1024 || busy(addr.port)) return release();
    lease.port = addr.port;
    resolve(addr.port);
  });
  return promise;
}

export function claimPreviewPort(id: string, turn: AbortSignal, port: number) {
  const lease = leases.get(id);
  if (lease && lease.turn === turn && lease.port === port) return lease.claim();
}

export function portReserved(port: number) {
  return [...leases.values()].some((lease) => lease.port === port);
}

export function releasePreviewPort(id: string) {
  leases.get(id)?.release();
}
