import { credentialOutput } from '../credential-output.ts';
import { record } from '../diagnostics.ts';
import { PackageFailure } from '../live/package-failure.ts';
import { setTimeout as delay } from 'node:timers/promises';
import { request } from 'node:https';
import { pinnedLookup, localName } from './page.ts';
import { recorded } from './ledger.ts';
import { openGate } from '../gate/index.ts';
import type { Grant } from '../live/credential-use.ts';
import { validTarget } from '../credentials.ts';

// A token is for one registry base, including its path. Never match a host by prefix.
export function packageRegistry(address: string) {
  const registry =
    /^(https:\/\/[a-z0-9.-]+\/(?:[\w.~-]+\/)*?)(?:@[\w.-]+\/)?[\w.-]+\/-\/[\w.+~-]+\.tgz$/.exec(
      address
    )?.[1];
  if (!registry || !validTarget('npm', registry) || new URL(address).href !== address) return;
  return registry;
}
export async function download(
  grant: Grant,
  operation: 'api' | 'package',
  signal: AbortSignal,
  tarball?: string,
  integrity?: string
) {
  const { service, target } = grant.row;
  let address: string;
  let auth = 'Bearer';
  if (
    operation === 'package' &&
    service === 'npm' &&
    target &&
    tarball &&
    packageRegistry(tarball) === target &&
    (!grant.row.packageScopes ||
      grant.row.packageScopes.includes(tarball.slice(target.length).split('/')[0]))
  )
    address = tarball;
  else if (operation === 'api' && service === 'api' && target && validTarget('api', target))
    [auth, address] = target.split(' ');
  else throw Error('Invalid target');
  let url = new URL(address);
  if (localName(url.hostname) || signal.aborted) throw new PackageFailure('access');
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(20000)]);
  let retried = false;
  for (let hop = 0; ;) {
    const gate = await openGate(operation === 'package' ? 'fetch' : 'service-request');
    const r = await recorded(
      {
        gate,
        to: 'web:' + url.hostname,
        bytes: Buffer.byteLength(url.href),
        pieces: 1,
        tools: false,
        profile: null,
        model: null
      },
      async () => {
        const token = await grant.token();
        if (deadline.aborted)
          throw new PackageFailure(signal.aborted ? 'cancelled' : 'timeout', hop > 0);
        if (!token) throw new PackageFailure('credential');
        // A CDN link is a separate request, even on the original host. Never forward credentials.
        const headers: Record<string, string> = { 'User-Agent': 'Uuli' };
        if (hop === 0) {
          if (auth === 'X-API-Key') headers['X-API-Key'] = token;
          else headers.Authorization = auth + ' ' + token;
        }
        const result = await get(url, headers, deadline, operation === 'package', hop);
        if (typeof result === 'string') {
          if (
            operation !== 'package' ||
            !integrity ||
            !/^sha512-[\w+/]{86}==$/.test(integrity) ||
            hop >= 3
          )
            throw new PackageFailure('redirect');
          return { ok: true, tokens: null, data: packageLink(result, url, token) };
        }
        if (result.includes(token)) throw Error('Unsafe result');
        if (operation === 'api') {
          const { contains } = credentialOutput([token]);
          const text = result.toString('utf8');
          if (contains(text) || contains(JSON.stringify(JSON.parse(text))))
            throw Error('Unsafe result');
        }
        return { ok: true, tokens: null, data: result };
      }
    ).catch(async (error: unknown) => {
      // One retry of an interrupted locked package GET. Account for each attempt and recheck access.
      if (
        operation !== 'package' ||
        !integrity ||
        retried ||
        deadline.aborted ||
        !(error instanceof PackageFailure) ||
        !error.retryable
      )
        throw error;
      record('chat.preview', { step: 'package', outcome: 'retry' });
      retried = true;
      await delay(350);
      return null;
    });
    if (!r) continue;
    if (!('out' in r)) throw new PackageFailure('access');
    if (Buffer.isBuffer(r.out.data)) return r.out.data;
    url = r.out.data;
    hop++;
  }
}

function packageLink(location: string, from: URL, token: string) {
  try {
    const next = new URL(location, from);
    if (
      location &&
      next.href.length <= 8192 &&
      next.protocol === 'https:' &&
      !next.port &&
      !next.username &&
      !next.password &&
      !next.hash &&
      !next.hostname.endsWith('.') &&
      !localName(next.hostname) &&
      !next.href.includes(token) &&
      !decodeURIComponent(next.href).includes(token) &&
      !next.hostname.includes(token.toLowerCase())
    )
      return next;
  } catch {
    /* Invalid or malformed link. */
  }
  throw new PackageFailure('redirect');
}

function get(
  url: URL,
  headers: Record<string, string>,
  signal: AbortSignal,
  isPackage: boolean,
  hop: number
) {
  return new Promise<Buffer | string>((resolve, reject) => {
    const redirected = hop > 0;
    const fail = (error?: NodeJS.ErrnoException) => {
      const code = error?.code ?? '';
      const reason = signal.aborted
        ? signal.reason?.name === 'TimeoutError'
          ? 'timeout'
          : 'cancelled'
        : code === 'UULI_PRIVATE_ADDRESS'
          ? 'private'
          : ['ENOTFOUND', 'EAI_AGAIN'].includes(code)
            ? 'dns'
            : /CERT|TLS|SSL|UNABLE_TO_VERIFY/.test(code)
              ? 'tls'
              : code === 'ETIMEDOUT'
                ? 'timeout'
                : ['ECONNRESET', 'EPIPE', 'ERR_STREAM_PREMATURE_CLOSE'].includes(code)
                  ? 'reset'
                  : 'network';
      reject(new PackageFailure(reason, redirected));
    };
    const req = request(
      url,
      { method: 'GET', agent: false, lookup: pinnedLookup(), signal, headers },
      (res) => {
        res.on('error', fail);
        const status = res.statusCode ?? 0;
        if (status !== 200) {
          if ([301, 302, 303, 307, 308].includes(status) && res.headers?.location)
            resolve(res.headers.location);
          else if (status === 401 || status === 403)
            reject(new PackageFailure(hop ? 'link' : 'denied', redirected, status));
          else if (status === 404) reject(new PackageFailure('missing', redirected, status));
          else reject(new PackageFailure('http', redirected, status));
          res.destroy();
          return;
        }
        const chunks: Buffer[] = [];
        let bytes = 0;
        res.on('data', (buf: Buffer) => {
          bytes += buf.length;
          if (bytes > (isPackage ? 32 * 1024 * 1024 : 1024 * 1024)) {
            reject(new PackageFailure('size'));
            res.destroy();
            return;
          }
          chunks.push(buf);
        });
        res.on('end', () => {
          if (res.complete) resolve(Buffer.concat(chunks));
          else reject(new PackageFailure('reset', redirected));
        });
      }
    );
    req.on('error', fail);
    req.end();
  });
}
