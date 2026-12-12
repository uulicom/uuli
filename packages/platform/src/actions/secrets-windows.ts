// Secrets in the Windows Credential Manager: one generic credential per secret,
// named `<service>:<account>` with the account as its user name, and the label
// as its comment. The value is kept as UTF-8 bytes, only on this PC (never
// roamed to other computers).
//
// Any program running as this Windows user can read the value back, not only
// Uuli: Credential Manager has no per-app access. The Mac Keychain does: each
// item lists the apps that may read it.
import type { SecretId } from './secrets.ts';
import { bindings } from './win32.ts';

const CRED_TYPE_GENERIC = 1;
const CRED_PERSIST_LOCAL_MACHINE = 2;

interface Credential {
  TargetName: string;
  UserName: string;
  Comment: string;
  CredentialBlobSize: number;
  CredentialBlob: unknown;
}

const win = bindings((k) => {
  const advapi32 = k.load('advapi32.dll');
  k.struct('CREDENTIALW', {
    Flags: 'uint32_t',
    Type: 'uint32_t',
    TargetName: 'str16',
    Comment: 'str16',
    LastWritten: 'uint64_t',
    CredentialBlobSize: 'uint32_t',
    CredentialBlob: 'void *',
    Persist: 'uint32_t',
    AttributeCount: 'uint32_t',
    Attributes: 'void *',
    TargetAlias: 'str16',
    UserName: 'str16'
  });
  return {
    decode: (ptr: unknown): Credential => k.decode(ptr, 'CREDENTIALW'),
    blob: (c: Credential): Buffer =>
      Buffer.from(k.decode(c.CredentialBlob, 'uint8_t', c.CredentialBlobSize) as Uint8Array),
    CredWriteW: advapi32.func('bool __stdcall CredWriteW(CREDENTIALW *cred, uint32_t flags)') as (
      cred: object,
      flags: number
    ) => boolean,
    CredReadW: advapi32.func(
      'bool __stdcall CredReadW(str16 target, uint32_t type, uint32_t flags, _Out_ void **cred)'
    ) as (target: string, type: number, flags: number, out: [unknown]) => boolean,
    CredDeleteW: advapi32.func(
      'bool __stdcall CredDeleteW(str16 target, uint32_t type, uint32_t flags)'
    ) as (target: string, type: number, flags: number) => boolean,
    CredFree: advapi32.func('void __stdcall CredFree(void *buffer)') as (ptr: unknown) => void
  };
});

const target = (id: SecretId) => `${id.service}:${id.account}`;

export async function readSecret(id: SecretId): Promise<string | null> {
  const w = await win();
  const out: [unknown] = [null];
  if (!w.CredReadW(target(id), CRED_TYPE_GENERIC, 0, out)) return null;
  try {
    return w.blob(w.decode(out[0])).toString('utf8').trim() || null;
  } finally {
    w.CredFree(out[0]);
  }
}

export async function saveSecret(
  id: SecretId & { label: string },
  value: string
): Promise<boolean> {
  const w = await win();
  const blob = Buffer.from(value, 'utf8');
  return w.CredWriteW(
    {
      Flags: 0,
      Type: CRED_TYPE_GENERIC,
      TargetName: target(id),
      Comment: id.label,
      LastWritten: 0,
      CredentialBlobSize: blob.length,
      CredentialBlob: blob,
      Persist: CRED_PERSIST_LOCAL_MACHINE,
      AttributeCount: 0,
      Attributes: null,
      TargetAlias: null,
      UserName: id.account
    },
    0
  );
}

/** False when there was nothing to delete, as the Mac's `security` answers. */
export async function deleteSecret(id: SecretId): Promise<boolean> {
  return (await win()).CredDeleteW(target(id), CRED_TYPE_GENERIC, 0);
}
