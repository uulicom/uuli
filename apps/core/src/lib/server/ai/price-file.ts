// Opens a signed price catalog (`docs/price-catalog.md`). Pure: `price-updates.ts` does the fetching.
import { verify, type KeyLike } from 'node:crypto';
import { z } from 'zod';
import { parseCatalog, type PriceCatalog } from './prices.ts';

const signedFile = z.strictObject({
  schema: z.literal(1),
  /** Which public key checks this file, so a key can be replaced. */
  key: z.string().min(1).max(40),
  /** Ed25519 over the exact UTF-8 bytes of `catalog`. */
  signature: z.base64(),
  /** The catalog's JSON, as text, so both sides read the same bytes. */
  catalog: z.string()
});

/** The catalog inside a signed file. Throws unless a known key signed it and all of it is valid. */
export function openSigned(text: string, keys: ReadonlyMap<string, KeyLike>): PriceCatalog {
  const file = signedFile.parse(JSON.parse(text));
  const key = keys.get(file.key);
  if (!key || !verify(null, Buffer.from(file.catalog), key, Buffer.from(file.signature, 'base64')))
    throw new Error('The price catalog is not signed by a key Uuli knows.');
  return parseCatalog(JSON.parse(file.catalog));
}
