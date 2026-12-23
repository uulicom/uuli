// Secrets live in the system keychain, never in a file (hard rule 6). On the
// Mac that is the login Keychain through `/usr/bin/security`; on Windows the
// Credential Manager. On Linux the Secret Service through libsecret.
// A process that is not the app (a test, the eval) puts a store of its own in the keychain's place
// with `useSecretStore`; in a sandbox (`isSandboxed`) one kept in memory is
// used when none is set, so no sandboxed process ever reaches the keychain.
import { os } from '../os.ts';
import { isSandboxed } from '../sandbox.ts';
import { runAction } from './run.ts';
import { linuxSecrets } from './secrets-linux.ts';
import * as windows from './secrets-windows.ts';
import { unavailable, type Unavailable } from './unavailable.ts';

const linux = linuxSecrets(runAction);

/** Which secret: the keychain's service and account names. */
export interface SecretId {
  service: string;
  account: string;
}

/** A keychain kept somewhere else than the system's, which `useSecretStore` puts in its place. */
export interface SecretStore {
  read(id: SecretId): Promise<string | null>;
  save(id: SecretId & { label: string }, value: string): Promise<boolean>;
  delete(id: SecretId): Promise<boolean>;
}

let store: SecretStore | null = null;
let systemService: string | string[] | undefined;
let sandboxStore: SecretStore | null = null;

/**
 * For a process that is not the app (a test, the eval): every read, save and delete goes to
 * `next` instead of the system keychain, where the feature works on this system. `null` gives the
 * keychain back, or in a sandbox the store kept in memory.
 */
export function useSecretStore(next: SecretStore | null, keepInKeychain?: string | string[]): void {
  store = next;
  systemService = next ? keepInKeychain : undefined;
}

/**
 * The store `useSecretStore` set; else in a sandbox one kept in this process's memory, the same
 * one each time; else null, when the system keychain is in use.
 */
export function secretStore(id?: SecretId): SecretStore | null {
  // An isolated Dev profile can keep one service durable. Tests never reach the Keychain.
  if (
    id &&
    (Array.isArray(systemService)
      ? systemService.includes(id.service)
      : id.service === systemService) &&
    !isSandboxed()
  )
    return null;
  if (store) return store;
  return isSandboxed() ? (sandboxStore ??= memorySecrets()) : null;
}

/** A keychain kept in this process's memory, so the system's is never read or written. */
export function memorySecrets(): SecretStore {
  const items = new Map<string, string>();
  const key = (id: SecretId) => `${id.service}\n${id.account}`;
  return {
    read: async (id) => items.get(key(id)) ?? null,
    save: async (id, value) => {
      items.set(key(id), value);
      return true;
    },
    delete: async (id) => items.delete(key(id))
  };
}

/**
 * The secret, or null when the keychain holds none. With `strict`, a keychain that could not answer
 * (locked, a prompt left unanswered, a read that timed out) throws instead of reading as empty, for
 * a caller that would otherwise put a new secret over one that is there. On Windows a
 * failed read still reads as empty.
 */
export async function readSecret(
  id: SecretId,
  opts: { strict?: boolean } = {}
): Promise<string | null | Unavailable> {
  const off = unavailable('secrets');
  if (off) return off;
  const own = secretStore(id);
  if (own) return own.read(id);
  if (os === 'linux') return linux.readSecret(id, opts.strict);
  if (os === 'win32') return windows.readSecret(id);
  const r = await runAction(
    '/usr/bin/security',
    ['find-generic-password', '-s', id.service, '-a', id.account, '-w'],
    { timeoutMs: 5_000 }
  );
  if (r.ok) return r.stdout.trim() || null;
  // 44 is security's "The specified item could not be found in the keychain."
  if (opts.strict && r.code !== 44)
    throw new Error(
      `The keychain could not be read (${r.timedOut ? 'it timed out' : `exit ${String(r.code)}`})`
    );
  return null;
}

/** Keeps `value`, replacing any earlier one; `label` is the name the keychain shows. */
export async function saveSecret(
  id: SecretId & { label: string },
  value: string
): Promise<boolean | Unavailable> {
  const off = unavailable('secrets');
  if (off) return off;
  const own = secretStore(id);
  if (own) return own.save(id, value);
  if (os === 'linux') return linux.saveSecret(id, value);
  if (os === 'win32') return windows.saveSecret(id, value);
  // The command goes in on stdin, never as arguments: every account on the Mac can read a
  // process's arguments with `ps` while it runs, and the value is the secret itself. A line break
  // would end the command early and start another, so a field holding one is never saved.
  const fields = [id.service, id.account, id.label, value];
  if (fields.some((f) => /[\r\n\0]/.test(f))) return false;
  const [service, account, label, secret] = fields.map(quoted);
  const input = `add-generic-password -U -s ${service} -a ${account} -l ${label} -w ${secret}\n`;
  // security -i can execute a truncated first line. Include escaping and the newline.
  if (Buffer.byteLength(input) > 4095) return false;
  const r = await runAction('/usr/bin/security', ['-i'], {
    input,
    timeoutMs: 20_000
  });
  return r.ok;
}

/** One word for `security -i`, which reads double quotes and backslash escapes as a shell does. */
function quoted(field: string): string {
  return `"${field.replace(/[\\"]/g, '\\$&')}"`;
}

export async function deleteSecret(id: SecretId): Promise<boolean | Unavailable> {
  const off = unavailable('secrets');
  if (off) return off;
  const own = secretStore(id);
  if (own) return own.delete(id);
  if (os === 'linux') return linux.deleteSecret(id);
  if (os === 'win32') return windows.deleteSecret(id);
  const r = await runAction(
    '/usr/bin/security',
    ['delete-generic-password', '-s', id.service, '-a', id.account],
    { timeoutMs: 20_000 }
  );
  return r.ok;
}
