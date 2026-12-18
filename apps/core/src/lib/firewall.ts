export type FirewallState = 'on' | 'off' | 'unverified';

// Only a successful, recognizable socketfilterfw response is evidence.
export function firewallState({ ok, out }: { ok: boolean; out: string }): FirewallState {
  if (!ok) return 'unverified';
  const match = /^Firewall is (enabled|disabled)\.?\s*(?:\(State = ([012])\)\.?)?$/i.exec(
    out.trim()
  );
  if (!match) return 'unverified';
  const enabled = match[1].toLowerCase() === 'enabled';
  if (match[2] && enabled === (match[2] === '0')) return 'unverified';
  return enabled ? 'on' : 'off';
}

type Snapshot = {
  at: string;
  findings: { id: string; firewall?: FirewallState }[];
};

export function firewallValue(report: Snapshot | null): FirewallState {
  return report?.findings.find((f) => f.id === 'firewall')?.firewall ?? 'unverified';
}

export function firewallComparison(before: Snapshot, after: Snapshot | null, attempted: string) {
  const fresh = after && Date.parse(after.at) > Date.parse(before.at) ? after : null;
  return {
    before: firewallValue(before),
    result: firewallValue(fresh),
    at: fresh?.at ?? attempted
  };
}
