// The desktop Secret Service is the only persistent store. A missing or locked
// service must not lead to a replacement token or an unencrypted fallback.
import type { SecretId } from './secrets.ts';
import type { runAction } from './run.ts';

const TOOL = '/usr/bin/secret-tool';

function attributes({ service, account }: SecretId) {
  return ['uuli-service', service, 'uuli-account', account];
}

export function linuxSecrets(run: typeof runAction) {
  async function readSecret(id: SecretId, strict = false) {
    const r = await run(TOOL, ['lookup', '--', ...attributes(id)], { timeoutMs: 5000 });
    // With a pipe secret-tool adds no newline. Preserve spaces in a saved key.
    if (r.ok) return r.stdout || null;
    if (strict && (r.code !== 1 || r.timedOut || r.stderr.trim()))
      throw new Error('Could not read the desktop keyring. Check that it is unlocked.');
    return null;
  }

  async function saveSecret(id: SecretId & { label: string }, value: string) {
    if (!value || value.includes('\0')) return false;
    const r = await run(TOOL, ['store', '--label=' + id.label, '--', ...attributes(id)], {
      input: value,
      timeoutMs: 20000
    });
    return r.ok;
  }

  async function deleteSecret(id: SecretId) {
    return (await run(TOOL, ['clear', '--', ...attributes(id)], { timeoutMs: 20000 })).ok;
  }
  return { readSecret, saveSecret, deleteSecret };
}
