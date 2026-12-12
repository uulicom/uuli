// Sign webhook payloads with HMAC-SHA256, so a receiver can check that a
// request came from Tidewater, was not changed, and is not a replay.
//
// Header: tidewater-signature: t=<unix seconds>,v1=<hex HMAC of "<t>.<body>">
// Each subscription has its own secret, made when it is created.

import { createHmac, timingSafeEqual } from 'node:crypto';

/** How old a signature may be before a receiver should refuse it. */
export const TOLERANCE_SECONDS = 300;

/** The header name. Receivers read it in lower case. */
export const SIGNATURE_HEADER = 'tidewater-signature';

export function sign(payload: string, secret: string, timestamp: number): string {
  return createHmac('sha256', secret).update(`${timestamp}.${payload}`).digest('hex');
}

/** A fresh header for each attempt, so a retry is never refused as too old. */
export function signatureHeader(payload: string, secret: string, now = Date.now()): string {
  const t = Math.floor(now / 1000);
  return `t=${t},v1=${sign(payload, secret, t)}`;
}

/** The receiver's side. Kept here for our tests and the docs example. */
export function verify(payload: string, header: string, secret: string, now = Date.now()): boolean {
  const parts = new Map(header.split(',').map((kv) => kv.split('=', 2) as [string, string]));
  const t = Number(parts.get('t'));
  const given = Buffer.from(parts.get('v1') ?? '', 'hex');
  if (!Number.isInteger(t) || given.length === 0) return false;
  if (Math.abs(now / 1000 - t) > TOLERANCE_SECONDS) return false;
  const expected = Buffer.from(sign(payload, secret, t), 'hex');
  return expected.length === given.length && timingSafeEqual(expected, given);
}
