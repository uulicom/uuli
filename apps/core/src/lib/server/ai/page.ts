// A page a chat asked to read, got from its own site: the only request Uuli makes to a web page.
// The page's address goes to that site, recorded in the ledger first. GET only, http and https, no
// cookies or login, a plain user agent, 2 MB and 10 seconds at most, three redirects at most, and
// never an address on this Mac or its network. The name is looked up only after the ledger row,
// once per hop, and the socket connects to exactly the address that was checked, so a name that
// answers differently the second time (DNS rebinding) cannot reach this Mac. A scan copy reads its
// invented `.example` pages from its own home instead and never touches the network.
// docs/decisions/2026-12-07_uuli-keeps-page-addresses-and-reads-pages-on-ask.md
import { here } from '../words.ts';
import { lookup } from 'node:dns/promises';
import { readFile, realpath, stat } from 'node:fs/promises';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import { join, resolve, sep } from 'node:path';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';
import { pageAddress } from '@uuli/funnel';
import { openGate } from '../gate/index.ts';
import { isScratchCopy, macDesktop } from '../homes.ts';
import { hostedVideos, playableVideoTypes } from '../../chats/hosted-video.ts';
import { checkedVideo, VideoSpaceError, type VideoOptions } from './video-download.ts';
import { recorded } from './ledger.ts';

export const PAGE_BYTES = 2 * 1024 * 1024;
export const PAGE_MS = 10_000;
export const PAGE_REDIRECTS = 3;
/** Names no person: only what the request is. */
export const PAGE_AGENT = 'Uuli/1.0 (reads one page its user asked about)';

export type GotPage =
  { ok: true; html: string; address: string; fromDisk: boolean } | { ok: false; why: string };

/** Uuli's own words for each way a page could not be read. */
export const PAGE_WORDS = {
  notWeb: 'Uuli reads only web pages, with an address that starts http or https.',
  local: `That address is on this ${here.computer} or its own network, so Uuli did not open it.`,
  scratch: 'This copy of Uuli reads only the invented pages in its own home, never the internet.',
  missing: 'That page is not there.',
  notPage: 'That address is a file, not a page Uuli can read.',
  failed: 'The site did not give the page just now.',
  slow: 'The site took too long, so Uuli stopped.',
  redirects: 'The site sent Uuli on too many times, so it stopped.',
  noLedger: 'Uuli could not write its record of this page first, so it did not ask the site.'
} as const;

const blocked = new BlockList();
for (const [net, bits] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 3]
] as const)
  blocked.addSubnet(net, bits, 'ipv4');
for (const [net, bits] of [
  ['::', 127],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8]
] as const)
  blocked.addSubnet(net, bits, 'ipv6');

/** IPv6 forms that carry an IPv4 address in their last 32 bits: mapped, compatible-mapped, NAT64. */
const CARRIES_V4 = new BlockList();
CARRIES_V4.addSubnet('::ffff:0:0', 96, 'ipv6');
CARRIES_V4.addSubnet('64:ff9b::', 96, 'ipv6');

/** The IPv4 address in the last 32 bits of an IPv6 address, in either written form. */
function lastV4(ip: string): string | null {
  const dotted = /(\d+\.\d+\.\d+\.\d+)$/.exec(ip);
  if (dotted) return dotted[1];
  const hex = /:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(ip);
  if (!hex) return null;
  const hi = parseInt(hex[1], 16);
  const lo = parseInt(hex[2], 16);
  return [hi >> 8, hi & 255, lo >> 8, lo & 255].join('.');
}

/** Whether an IP address is on this Mac, its own network, or no one's. Not an IP: true. */
export function privateIp(ip: string): boolean {
  const v = isIP(ip);
  if (v === 4) return blocked.check(ip, 'ipv4');
  if (v !== 6) return true;
  if (CARRIES_V4.check(ip, 'ipv6')) {
    const v4 = lastV4(ip);
    return !v4 || isIP(v4) !== 4 || blocked.check(v4, 'ipv4');
  }
  return blocked.check(ip, 'ipv6');
}

/**
 * Whether a host is this Mac or its own network by its name alone: localhost, a local suffix, or
 * an IP literal that is private. Asks no DNS, so it may run before the ledger row.
 */
export function localName(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, '').toLowerCase();
  if (h === 'localhost' || /\.(localhost|local|internal|lan|home|arpa)$/.test(h)) return true;
  return isIP(h) ? privateIp(h) : false;
}

/** Every address a name resolves to. Tests pass their own to play a DNS server. */
export type Resolve = (host: string) => Promise<{ address: string; family: number }[]>;

const systemResolve: Resolve = (host) => lookup(host, { all: true, verbatim: true });

/** Whether a host is this Mac or its own network, by name or by every address it resolves to. */
export async function localHost(
  host: string,
  resolveName: Resolve = systemResolve
): Promise<boolean> {
  if (localName(host)) return true;
  try {
    const found = await resolveName(host.replace(/^\[|\]$/g, ''));
    return !found.length || found.some((a) => privateIp(a.address));
  } catch {
    return false;
  }
}

/** Raised by `pinnedLookup` for a name that resolves to this Mac or its network, or to nothing. */
export class PrivateAddress extends Error {
  readonly code = 'UULI_PRIVATE_ADDRESS';
  constructor(host: string) {
    super(`${host} resolves to this ${here.computer} or its own network`);
  }
}

/**
 * A socket's lookup that resolves the name once, refuses it when any address is private, and
 * gives the socket only the addresses it checked. Nothing resolves the name a second time.
 */
export function pinnedLookup(resolveName: Resolve = systemResolve): LookupFunction {
  return (hostname, options, callback) => {
    resolveName(hostname).then(
      (found) => {
        const checked = found.filter((a) => isIP(a.address) !== 0);
        if (
          !checked.length ||
          found.length !== checked.length ||
          checked.some((a) => privateIp(a.address))
        ) {
          callback(new PrivateAddress(hostname), '', 0);
          return;
        }
        const family = (a: { address: string }) => isIP(a.address);
        const wanted = options.family === 4 || options.family === 6 ? options.family : 0;
        const fit = wanted ? checked.filter((a) => family(a) === wanted) : checked;
        if (!fit.length) {
          callback(new PrivateAddress(hostname), '', 0);
          return;
        }
        if (options.all)
          callback(
            null,
            fit.map((a) => ({ address: a.address, family: family(a) }))
          );
        else callback(null, fit[0].address, family(fit[0]));
      },
      (e: unknown) => callback(e instanceof Error ? e : new Error(String(e)), '', 0)
    );
  };
}

/**
 * Where a scan copy keeps an invented page: `<home>/Sites/web/<host>/<path>.html`, or the folder's
 * `index.html`. Null for any host but `.example`, or a path that would leave the folder.
 */
export function pageFiles(home: string, address: string): string[] | null {
  const url = new URL(address);
  if (!url.hostname.endsWith('.example')) return null;
  const root = resolve(home, 'Sites', 'web', url.hostname);
  const pieces = url.pathname
    .split('/')
    .filter(Boolean)
    .map((p) => {
      try {
        return decodeURIComponent(p);
      } catch {
        return p;
      }
    });
  if (pieces.some((p) => p === '.' || p === '..' || p.includes('/') || p.includes('\\')))
    return null;
  const base = join(root, ...pieces);
  if (base !== root && !base.startsWith(root + sep)) return null;
  const last = pieces.at(-1) ?? '';
  return !pieces.length
    ? [join(root, 'index.html')]
    : last.endsWith('.html')
      ? [base]
      : [`${base}.html`, join(base, 'index.html')];
}

async function fromDisk(home: string, address: string): Promise<GotPage> {
  const files = pageFiles(home, address);
  if (!files) return { ok: false, why: PAGE_WORDS.scratch };
  const root = await realpath(resolve(home, 'Sites', 'web')).catch(() => null);
  for (const f of files) {
    const real = await realpath(f).catch(() => null);
    if (!real || !root || !real.startsWith(root + sep)) continue;
    const st = await stat(real).catch(() => null);
    if (!st?.isFile() || st.size > PAGE_BYTES) continue;
    return { ok: true, html: await readFile(real, 'utf8'), address, fromDisk: true };
  }
  return { ok: false, why: PAGE_WORDS.missing };
}

/** The body as text, read up to `PAGE_BYTES` after any decompression; the rest is left unread. */
async function bodyOf(res: IncomingMessage): Promise<string> {
  const type = String(res.headers['content-type'] ?? '');
  const charset = /charset=([\w-]+)/i.exec(type)?.[1];
  let decoder: TextDecoder;
  try {
    decoder = new TextDecoder(charset ?? 'utf-8');
  } catch {
    decoder = new TextDecoder('utf-8');
  }
  const coding = String(res.headers['content-encoding'] ?? '')
    .trim()
    .toLowerCase();
  const unpack =
    coding === 'gzip' || coding === 'x-gzip'
      ? createGunzip()
      : coding === 'deflate'
        ? createInflate()
        : coding === 'br'
          ? createBrotliDecompress()
          : null;
  const stream: NodeJS.ReadableStream = unpack ? res.pipe(unpack) : res;
  if (unpack) res.on('error', (e) => unpack.destroy(e));
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    for await (const chunk of stream) {
      const value = typeof chunk === 'string' ? Buffer.from(chunk) : (chunk as Uint8Array);
      const room = PAGE_BYTES - size;
      parts.push(value.byteLength > room ? value.subarray(0, room) : value);
      size += Math.min(value.byteLength, room);
      if (size >= PAGE_BYTES) break;
    }
  } finally {
    unpack?.destroy();
    res.destroy();
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const p of parts) {
    all.set(p, at);
    at += p.byteLength;
  }
  return decoder.decode(all);
}

const PAGE_TYPE = /^(text\/html|application\/xhtml\+xml|text\/plain)\b/i;

/** One GET to one address, its socket on the address `pinnedLookup` checked. */
function askOnce(
  at: URL,
  resolveName: Resolve,
  signal: AbortSignal,
  video = false
): Promise<IncomingMessage> {
  return new Promise((done, fail) => {
    const req = (at.protocol === 'https:' ? httpsRequest : httpRequest)(
      at,
      {
        method: 'GET',
        // A new socket for every request: none is shared or kept, so each one is checked.
        agent: false,
        lookup: pinnedLookup(resolveName),
        signal,
        headers: {
          'user-agent': PAGE_AGENT,
          accept: video
            ? playableVideoTypes.join(', ')
            : 'text/html,application/xhtml+xml,text/plain;q=0.8',
          'accept-encoding': video ? 'identity' : 'gzip, deflate, br'
        }
      },
      done
    );
    req.on('error', fail);
    req.end();
  });
}

/** Whether an error came from `pinnedLookup` refusing the name, however the socket wrapped it. */
function refusedName(e: unknown): boolean {
  for (let x: unknown = e; x && typeof x === 'object'; x = (x as { cause?: unknown }).cause) {
    if (x instanceof PrivateAddress) return true;
    if (x instanceof AggregateError && x.errors.some(refusedName)) return true;
  }
  return false;
}

// Never echo Location, the response body or statusText in a failure.
// Even a syntactically valid hostname can be a local name or carry a token.
function publicHost(url: URL) {
  const host = url.hostname.replace(/\.$/, '');
  if (
    localName(host) ||
    host.length > 253 ||
    !host.includes('.') ||
    !host.split('.').every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
  )
    return;
  return host;
}

function loginRedirect(url: URL) {
  return (
    /^(?:\/cdn-cgi\/access\/login|\/(?:auth\/)?(?:log-?in|sign-?in)|\/oauth2?\/(?:v2\.0\/)?authorize)(?:\/|$)/i.test(
      url.pathname
    ) ||
    /(?:^|\.)cloudflareaccess\.com\.?$/i.test(url.hostname) ||
    (/^(?:login|signin|accounts)\./i.test(url.hostname) &&
      /^\/(?:sso|oauth2?|authorize|servicelogin)(?:\/|$)/i.test(url.pathname))
  );
}

async function fromSite(
  address: string,
  signal: AbortSignal,
  resolveName: Resolve
): Promise<GotPage> {
  let at = address;
  for (let hop = 0; hop <= PAGE_REDIRECTS; hop++) {
    const url = new URL(at);
    if (localName(url.hostname)) return { ok: false, why: PAGE_WORDS.local };
    let res: IncomingMessage;
    try {
      res = await askOnce(url, resolveName, signal);
    } catch (e) {
      if (refusedName(e)) return { ok: false, why: PAGE_WORDS.local };
      return { ok: false, why: signal.aborted ? PAGE_WORDS.slow : PAGE_WORDS.failed };
    }
    const status = res.statusCode ?? 0;
    if (status < 200 || status >= 300) {
      res.destroy();
      const host = hop ? publicHost(url) : undefined;
      const source = host ? `The redirect destination ${host}` : 'The site';
      const failure = {
        ok: false as const,
        why: status ? `${source} returned HTTP ${status}.` : PAGE_WORDS.failed
      };
      if (![301, 302, 303, 307, 308].includes(status)) return failure;
      const location = res.headers.location?.trim();
      const target = location && URL.parse(location, at);
      if (
        !target ||
        !['http:', 'https:'].includes(target.protocol) ||
        target.username ||
        target.password
      )
        return failure;
      if (localName(target.hostname.replace(/\.$/, '')))
        return { ok: false, why: PAGE_WORDS.local };
      const login = loginRedirect(target);
      if (login || hop === PAGE_REDIRECTS) {
        const destination = publicHost(target);
        const page = login ? 'a sign-in page' : 'another page';
        const where = destination ? `${page} on ${destination}` : page;
        const stop = login
          ? 'Uuli stopped before signing in.'
          : `Uuli stopped after ${PAGE_REDIRECTS} redirects.`;
        return { ok: false, why: `The site redirected to ${where} (HTTP ${status}). ${stop}` };
      }
      const next = pageAddress(target.href);
      if (!next) return failure;
      at = next;
      continue;
    }
    if (!PAGE_TYPE.test(String(res.headers['content-type'] ?? 'text/html'))) {
      res.destroy();
      return { ok: false, why: PAGE_WORDS.notPage };
    }
    try {
      return { ok: true, html: await bodyOf(res), address: at, fromDisk: false };
    } catch {
      return { ok: false, why: signal.aborted ? PAGE_WORDS.slow : PAGE_WORDS.failed };
    }
  }
  return { ok: false, why: PAGE_WORDS.redirects };
}

/**
 * One page, got for a chat's question. Before the ledger row, only checks that ask nothing of the
 * network: the scheme, the scan copy, and a name or IP that is plainly this Mac. Then its row in
 * What left this Mac (the address, to its site). Then, inside that row, the name is looked up once
 * and the page asked of exactly the address checked. A scan copy reads its `.example` pages from
 * `<home>/Sites/web` and reaches nothing else; a real copy never reads that folder. `resolve`
 * stands in for DNS in tests.
 */
export async function getPage(
  address: string,
  opts: { signal?: AbortSignal; env?: NodeJS.ProcessEnv; resolve?: Resolve } = {}
): Promise<GotPage> {
  const env = opts.env ?? process.env;
  const url = URL.parse(address);
  if (!url || (url.protocol !== 'http:' && url.protocol !== 'https:'))
    return { ok: false, why: PAGE_WORDS.notWeb };
  const scanHome = isScratchCopy(env) ? (env.UULI_SCAN_HOME ?? null) : null;
  if (isScratchCopy(env) && (!scanHome || !url.hostname.endsWith('.example')))
    return { ok: false, why: PAGE_WORDS.scratch };
  if (!scanHome && localName(url.hostname)) return { ok: false, why: PAGE_WORDS.local };
  const gate = await openGate('page');
  const row = await recorded(
    {
      gate,
      to: `web:${url.hostname}`,
      profile: null,
      model: null,
      tools: false,
      bytes: Buffer.byteLength(address),
      pieces: 1
    },
    async () => {
      const timeout = AbortSignal.timeout(PAGE_MS);
      const signal = opts.signal ? AbortSignal.any([timeout, opts.signal]) : timeout;
      const got = scanHome
        ? await fromDisk(scanHome, address)
        : await fromSite(address, signal, opts.resolve ?? systemResolve);
      return { ok: got.ok, tokens: null, got };
    }
  );
  return row.ledgerId === null ? { ok: false, why: PAGE_WORDS.noLedger } : row.out.got;
}

// One pinned request inside the ledger, including for a host the user enabled.
export async function playHostedVideo(
  text: string,
  slot: number,
  signal: AbortSignal,
  expectedHost: string | null,
  opts: VideoOptions = {}
) {
  if (!macDesktop() || signal.aborted) return null;
  const video = hostedVideos(text)[slot];
  if (!video || video.source !== expectedHost || localName(video.source)) return null;
  const url = new URL(video.address);
  try {
    const row = await recorded(
      {
        gate: await openGate('page'),
        to: 'web:' + url.hostname,
        profile: null,
        model: null,
        tools: false,
        bytes: Buffer.byteLength(video.address),
        pieces: 1
      },
      async () => {
        const idle = new AbortController();
        const timer = setTimeout(() => idle.abort(), 30_000);
        try {
          const res = await askOnce(
            url,
            systemResolve,
            AbortSignal.any([signal, idle.signal]),
            true
          );
          timer.refresh();
          const data = await checkedVideo(res, {
            ...opts,
            progress(received, total) {
              timer.refresh();
              opts.progress?.(received, total);
            }
          });
          return { ok: !!data, tokens: null, data };
        } finally {
          clearTimeout(timer);
        }
      }
    );
    return row.ledgerId === null ? null : row.out.data;
  } catch (e) {
    if (e instanceof VideoSpaceError) throw e;
    return null;
  }
}
