// Which localhost ports a boxed run may not reach: every port something on this Mac already
// listens on when the run starts, unless the program listening works in the session's folder (the
// repo's own dev server). A user's own proxy on localhost (Clash, Charles, `ssh -D`) would
// otherwise carry a command to the internet, and Uuli's own server would answer it. Ports the run
// opens itself are free then, so its own servers and tests still work.
// docs/decisions/2026-12-10_the-box-opens-only-what-a-run-needs.md
import { realpathSync } from 'node:fs';
import { run } from '@uuli/platform';

/** How long a read of the ports may take, and the most it keeps. */
const READ = { timeoutMs: 5_000, maxBuffer: 8 * 1024 * 1024 };

/** What a read-only tool printed, or null when it printed nothing (lsof ends 1 for a gone pid). */
const printed = (r: { ok: boolean; stdout: string }) => (r.ok || r.stdout ? r.stdout : null);

/** Whether a local address as netstat prints it is one localhost reaches: loopback or any. */
const reachable = (addr: string) =>
  addr === '*' || addr.startsWith('127.') || addr === '::1' || addr.includes('%lo0');

/**
 * The ports in `netstat -anv` output that something listens on (TCP) or is bound to (UDP), on
 * loopback or every address. Pure, for tests.
 */
export function listeningPorts(netstat: string): number[] {
  const out = new Set<number>();
  for (const line of netstat.split('\n')) {
    const w = line.trim().split(/\s+/);
    if (!/^(tcp|udp)/.test(w[0] ?? '') || w.length < 5) continue;
    const tcp = w[0].startsWith('tcp');
    if (tcp ? w[5] !== 'LISTEN' : w[4] !== '*.*') continue;
    const local = w[3];
    const dot = local.lastIndexOf('.');
    const port = Number(local.slice(dot + 1));
    if (dot < 1 || !Number.isInteger(port) || port < 1 || port > 65535) continue;
    if (reachable(local.slice(0, dot))) out.add(port);
  }
  return [...out].sort((a, b) => a - b);
}

/** The pid and ports of each process in `lsof -F pn` output. Pure, for tests. */
export function portsByPid(lsof: string): Map<number, number[]> {
  const out = new Map<number, number[]>();
  let pid = 0;
  for (const line of lsof.split('\n')) {
    if (line.startsWith('p')) pid = Number(line.slice(1));
    else if (line.startsWith('n') && pid) {
      const port = Number(/:(\d+)$/.exec(line)?.[1]);
      if (port) out.set(pid, [...(out.get(pid) ?? []), port]);
    }
  }
  return out;
}

/** Each pid's working folder in `lsof -d cwd -F pn` output. Pure, for tests. */
export function cwdByPid(lsof: string): Map<number, string> {
  const out = new Map<number, string>();
  let pid = 0;
  for (const line of lsof.split('\n')) {
    if (line.startsWith('p')) pid = Number(line.slice(1));
    else if (line.startsWith('n') && pid) out.set(pid, line.slice(1));
  }
  return out;
}

const inside = (folder: string, path: string) => path === folder || path.startsWith(folder + '/');

function real(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
}

/**
 * The localhost ports a run in `folder` may not reach, or null when they could not be read (the
 * box then reaches no localhost port at all). Uuli's own ports are always in it.
 */
export async function closedPorts(folder: string): Promise<number[] | null> {
  const [tcp, udp] = await Promise.all([
    run('/usr/sbin/netstat', ['-anv', '-p', 'tcp'], READ).then(printed),
    run('/usr/sbin/netstat', ['-anv', '-p', 'udp'], READ).then(printed)
  ]);
  if (tcp === null || udp === null) return null;
  const closed = new Set(listeningPorts(tcp + '\n' + udp));
  if (!closed.size) return [];
  // The user's own processes (lsof sees no one else's): one working in the folder stays
  // reachable. Uuli's own process never does.
  const owners = portsByPid(
    printed(
      await run('/usr/sbin/lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '-iUDP', '-F', 'pn'], READ)
    ) ?? ''
  );
  owners.delete(process.pid);
  if (owners.size) {
    const cwds = cwdByPid(
      printed(
        await run(
          '/usr/sbin/lsof',
          ['-a', '-d', 'cwd', '-p', [...owners.keys()].join(','), '-F', 'pn'],
          READ
        )
      ) ?? ''
    );
    const isIn = (pid: number) => inside(folder, real(cwds.get(pid) ?? '/'));
    const outs = new Set([...owners].filter(([pid]) => !isIn(pid)).flatMap(([, ps]) => ps));
    // A port shared with a process outside the folder, or with Uuli, stays closed.
    for (const [pid, ports] of owners)
      if (isIn(pid)) for (const p of ports) if (!outs.has(p)) closed.delete(p);
  }
  return [...closed].sort((a, b) => a - b);
}
