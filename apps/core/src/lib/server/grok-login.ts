import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export function grokSupported(version: string): boolean {
  const match = /^(?:grok\s+)?(\d+)\.(\d+)\.(\d+)\b/i.exec(version.trim());
  if (!match) return false;
  const [, major, minor, patch] = match.map(Number);
  return major > 1 || (major === 1 && (minor > 0 || patch >= 77));
}

// The CLI may report success even when the session is expired. Only use the expiry
// here. Never log the account or pass a credential through command arguments.
function expiry(profile: string) {
  const path = join(profile, 'auth.json');
  try {
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.size > 1024 * 1024) return null;
    const accounts: unknown = JSON.parse(readFileSync(path, 'utf8'));
    if (!accounts || typeof accounts !== 'object') return null;
    const ends = Object.values(accounts)
      .map((a) => Date.parse(a?.expires_at))
      .filter(Number.isFinite);
    return ends.length ? Math.max(...ends) : null;
  } catch {
    return null;
  }
}

const renewing = new Map<string, Promise<void>>();
export async function grokReady(
  profile: string,
  ms: number,
  renew: (args: string[]) => Promise<void>
) {
  if (process.env.XAI_API_KEY) return true;
  const end = expiry(profile);
  if (end === null) return false;
  if (end > Date.now() + ms + 600000) return true;
  let pending = renewing.get(profile);
  if (!pending) {
    pending = renew(['models', '--leader-socket', join(profile, 'leader.sock')]).finally(() =>
      renewing.delete(profile)
    );
    renewing.set(profile, pending);
  }
  try {
    await pending;
  } catch {
    return false;
  }
  return (expiry(profile) ?? 0) > Date.now();
}
