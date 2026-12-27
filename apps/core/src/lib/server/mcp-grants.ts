import { currentTarget } from './chat-context.ts';
import { AsyncLocalStorage } from 'node:async_hooks';
import { readHome, NO_HOME } from './homes.ts';
import type { AccessChoice } from '@uuli/contract';
import { defaultProfileDir } from '@uuli/funnel';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { basename } from 'node:path';
import type { AgentChoice } from '@uuli/contract';
import { memory } from '@uuli/memory';
import { deleteSecret, readSecret, saveSecret } from './secrets.ts';

export const TOKEN_SERVICE = 'ai.uuli.mcp';
type Profile = Pick<AgentChoice, 'cli'> & { profileDir: string };
export type Grant = { id: string; label: string; level: 'read' | 'changes' | 'pending' };
export function profileId(agent: Profile) {
  return createHash('sha256')
    .update(agent.cli + '\0' + agent.profileDir)
    .digest('hex')
    .slice(0, 32);
}
const valid = (id: string) => /^[a-f0-9]{32}$/.test(id);
const key = (id: string) => 'mcp-grant:' + id;
const secret = (id: string) => ({ service: TOKEN_SERVICE, account: 'uuli-' + id });

export async function grants() {
  const mem = await memory();
  return (
    await mem.db.query<{ value: Grant }>(
      "select value from settings where key like 'mcp-grant:%' order by key"
    )
  ).rows.map((r) => r.value);
}

export async function grantFor(id: string) {
  if (!valid(id)) return null;
  return (await memory()).getSetting<Grant>(key(id));
}

export async function provision(agent: Profile) {
  const id = profileId(agent);
  const mem = await memory();
  const old = await grantFor(id);
  const existing = await readSecret(secret(id), { strict: true });
  if (old && typeof existing === 'string' && existing.startsWith(id + '.')) return existing;
  // A reset removes the grant. Rotate even if a stale Keychain item still exists.
  const token = id + '.' + randomBytes(32).toString('base64url');
  if (
    (await saveSecret({ ...secret(id), label: 'Uuli: ' + agent.cli + ' profile' }, token)) !== true
  )
    throw new Error('Uuli could not keep its MCP token in the system keychain');
  const label = agent.cli + ' · ' + basename(agent.profileDir) + ' · ' + id.slice(0, 6);
  await mem.setSetting(key(id), { id, label, level: 'pending' } satisfies Grant);
  return token;
}

export async function changeGrant(id: string, level: 'read' | 'changes' | 'revoke') {
  const mem = await memory();
  if (!valid(id)) return false;
  if (level === 'revoke') {
    // Remove authority before touching Keychain, even if the Keychain is locked.
    await mem.db.query('delete from settings where key=$1', [key(id)]);
    await deleteSecret(secret(id)).catch(() => false);
    return true;
  }
  const updated = await mem.db.query('update settings set value=value || $2::jsonb where key=$1', [
    key(id),
    JSON.stringify({ level })
  ]);
  return updated.affectedRows === 1;
}

export async function authenticate(token: string) {
  const id = token.split('.')[0];
  const grant = await grantFor(id);
  if (!grant || grant.id !== id || !['pending', 'read', 'changes'].includes(grant.level))
    return null;
  const saved = await readSecret(secret(id), { strict: true }).catch(() => null);
  if (typeof saved !== 'string') return null;
  const a = Buffer.from(token),
    b = Buffer.from(saved);
  return a.length === b.length && timingSafeEqual(a, b) ? grant : null;
}

export const caller = new AsyncLocalStorage<Grant>();
function profileOf(agent: AgentChoice) {
  return {
    cli: agent.cli,
    profileDir: agent.profileDir || defaultProfileDir(readHome() ?? NO_HOME, agent.cli)
  };
}

// A narrower limit survives disconnect and reconnect. Existing profiles inherit the global switch.
async function profileText(id: string) {
  const limit = await (await memory()).getSetting<boolean>('profile-text:' + id);
  return limit === null || limit === true;
}

export async function fullTextAllowed(
  access?: AccessChoice | null,
  agent = currentTarget()?.agent ?? access?.agent
) {
  if (access?.privateMode || access?.aiReadsText !== true) return false;
  const id = caller.getStore()?.id ?? (agent && profileId(profileOf(agent)));
  return id ? profileText(id) : true;
}

/** For display only. The gate checks again before sending anything. */
export async function textLimit(
  access: AccessChoice,
  agent: AgentChoice
): Promise<import('../no-ai.ts').TextLimit | undefined> {
  if (await fullTextAllowed(access, agent)) return;
  if (access.privateMode) return 'private-mode';
  return access.aiReadsText === true ? 'profile-access' : 'full-text';
}

export async function profilesForSettings() {
  const access = await (await memory()).getSetting<AccessChoice>('access');
  const agent = access?.agent && profileOf(access.agent);
  const primary = agent && profileId(agent);
  const rows: (Grant | { id: string; label: string; level: 'local' })[] = await grants();
  const { acpProfiles } = await import('./ai/acp/registry.ts');
  for (const p of await acpProfiles())
    rows.push({ id: p.id, label: 'ACP · ' + p.label, level: 'local' });
  if (agent && primary && !rows.some((row) => row.id === primary))
    rows.push({
      id: primary,
      label: agent.cli + ' · ' + basename(agent.profileDir),
      level: 'local'
    });
  return Promise.all(
    rows.map(async (row) => ({
      ...row,
      primary: row.id === primary,
      fullText: await profileText(row.id)
    }))
  );
}

let sharing = new AbortController();
export function sharingSignal() {
  return sharing.signal;
}
export function stopSharing() {
  sharing.abort();
  sharing = new AbortController();
}
