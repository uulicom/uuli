import { inside } from '../live/scope.ts';
import type { NativeBlock } from './native-approval.ts';
import type { NativeWork } from './native-work.ts';

type Fields = Record<string, unknown>;
const object = (x: unknown): x is Fields => !!x && typeof x === 'object' && !Array.isArray(x);
const text = (x: unknown): x is string => typeof x === 'string' && !!x.trim();
const only = (o: Fields, keys: string[]) => Object.keys(o).every((key) => keys.includes(key));

// Report field names only. Unknown values may contain account data, and an
// unfamiliar restriction cannot safely be dropped from an access grant.
function unfamiliar(input: unknown) {
  if (!object(input)) return [];
  const names: string[] = [];
  const inspect = (record: unknown, known: string[], path = '') => {
    if (!object(record)) return;
    for (const key of Object.keys(record)) {
      if (names.length >= 5 || known.includes(key)) continue;
      names.push(path + (/^[a-zA-Z][a-zA-Z0-9_]{0,39}$/.test(key) ? key : '[unknown field]'));
    }
  };
  inspect(input, ['fileSystem', 'network']);
  inspect(input.network, ['enabled'], 'network.');
  inspect(input.fileSystem, ['read', 'write', 'entries', 'globScanMaxDepth'], 'fileSystem.');
  return names;
}

// A permission profile can outlive the command that requested it. Only return the
// reviewed, recognized capabilities, and never extend them beyond this turn.
function permissions(input: unknown) {
  if (!object(input) || !only(input, ['fileSystem', 'network'])) return;
  const { fileSystem: fs, network } = input;
  const grant: Fields = {};
  if (network != null) {
    if (!object(network) || !only(network, ['enabled'])) return;
    if (network.enabled === true) grant.network = { enabled: true };
  }
  if (fs != null) {
    if (!object(fs) || !only(fs, ['read', 'write', 'entries', 'globScanMaxDepth'])) return;
    for (const list of [fs.read, fs.write])
      if (list != null && (!Array.isArray(list) || !list.every(text))) return;
    if (
      fs.entries != null &&
      (!Array.isArray(fs.entries) ||
        !fs.entries.every(
          (e) => object(e) && object(e.path) && ['read', 'write', 'deny'].includes(String(e.access))
        ))
    )
      return;
    if (!Object.values(fs).some((v) => Array.isArray(v) && v.length)) return;
    grant.fileSystem = fs;
  }
  return Object.keys(grant).length ? grant : undefined;
}

export async function codexReview(
  method: string,
  p: Fields,
  work: NativeWork,
  signal: AbortSignal,
  changes?: unknown,
  blocked?: (reason: NativeBlock) => void,
  routeCommand?: () => void
) {
  const reason = text(p.reason) ? p.reason : 'Codex requests additional access.';
  const cwd = text(p.cwd) ? p.cwd : work.folder;
  const ask = async (label: string, description: string) => {
    if (signal.aborted) return false;
    if (!work.current()) {
      blocked?.('session');
      work.unavailable?.('Uuli could not match this request to the current work session.');
      return false;
    }
    return (
      (await work.command(description, cwd, reason, signal, label, blocked)) &&
      !signal.aborted &&
      work.current()
    );
  };
  const unsupported = () => {
    blocked?.('scope');
    const names = unfamiliar(p.permissions ?? p.additionalPermissions);
    work.unavailable?.(
      names.length
        ? 'Codex requested unsupported permission fields (' +
            names.join(', ') +
            '). No access was granted. Ask for file or network access separately.'
        : 'Uuli could not verify the scope of this Codex request. No access was granted.'
    );
    return { decision: 'decline' };
  };
  // Codex app-server labels the on-device checkout "local". It still
  // needs the same action review as earlier requests without this field.
  if (p.environmentId != null && p.environmentId !== 'local') {
    blocked?.('environment');
    work.unavailable?.(
      'Codex specified an environmentId. Uuli cannot verify this environment against the local checkout. No access was granted.'
    );
    return method === 'item/permissions/requestApproval'
      ? { permissions: {}, scope: 'turn' }
      : { decision: 'decline' };
  }
  if (method === 'item/permissions/requestApproval') {
    const grant = permissions(p.permissions);
    if (!grant) unsupported();
    const approved = grant && (await ask('access for this turn', JSON.stringify(grant, null, 2)));
    return { permissions: approved ? grant : {}, scope: 'turn' };
  }
  if (method === 'item/fileChange/requestApproval') {
    if (
      !Array.isArray(changes) ||
      !changes.length ||
      !changes.every((c) => object(c) && text(c.path) && object(c.kind))
    )
      return unsupported();
    const details = JSON.stringify(
      { changes, ...(p.grantRoot ? { requestedWriteRoot: p.grantRoot } : {}) },
      null,
      2
    );
    return { decision: (await ask('file changes', details)) ? 'accept' : 'decline' };
  }
  if (
    (p.kind != null && p.kind !== 'command' && p.kind !== 'humanCommand') ||
    (p.availableDecisions != null &&
      (!Array.isArray(p.availableDecisions) || !p.availableDecisions.includes('accept')))
  )
    return unsupported();
  const net = p.networkApprovalContext;
  if (net != null && (!object(net) || !text(net.host) || !text(net.protocol))) return unsupported();
  if (!text(p.command) && !net) return unsupported();
  const extra = p.additionalPermissions == null ? undefined : permissions(p.additionalPermissions);
  if (p.additionalPermissions != null && !extra) return unsupported();
  // Accepting would escalate the read-only shell. Route only a fresh command,
  // never a sandbox retry or a request for more permissions.
  if (
    routeCommand &&
    !signal.aborted &&
    !net &&
    !extra &&
    p.approvalId == null &&
    (p.kind == null || p.kind === 'command') &&
    inside(work.folder, cwd) &&
    work.autoCommands?.()
  ) {
    routeCommand();
    return { decision: 'decline' };
  }
  const description =
    net || extra
      ? JSON.stringify({ command: p.command, network: net, additionalPermissions: extra }, null, 2)
      : String(p.command);
  return {
    decision: (await ask(
      net ? 'network access' : extra ? 'command with additional permissions' : 'command',
      description
    ))
      ? 'accept'
      : 'decline'
  };
}
