import { networkInterfaces, type NetworkInterfaceInfo } from 'node:os';
import { available } from '../capabilities.ts';
import { os } from '../os.ts';
import { isSandboxed } from '../sandbox.ts';
import { runAction } from './run.ts';

type Address = Pick<NetworkInterfaceInfo, 'address' | 'internal' | 'family'>;

export function privateInterface(list: Address[], status: string, allowLan: boolean) {
  const local = list.filter((a) => a.family === 'IPv4' && !a.internal).map((a) => a.address);
  try {
    const { Self, BackendState } = JSON.parse(status);
    const ip = local.find(
      (ip) =>
        /^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(ip) && Self.TailscaleIPs.includes(ip)
    );
    if (BackendState === 'Running' && ip) {
      const name = String(Self.DNSName).replace(/\.$/, '');
      return { ip, host: /^[a-z\d-]+\.[a-z\d-]+\.ts\.net$/i.test(name) ? name : ip };
    }
  } catch {
    /* Tailscale is optional. */
  }
  const ip =
    allowLan && local.find((ip) => /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(ip));
  return ip ? { ip, host: ip } : undefined;
}

export async function directInterface(allowLan: boolean) {
  if (isSandboxed()) return { ip: '127.0.0.1', host: '127.0.0.1' };
  if (!available('phone-direct')) return;
  return privateInterface(
    Object.values(networkInterfaces()).flatMap((list) => list ?? []),
    await tailscaleStatus(),
    allowLan
  );
}

export async function tailscaleStatus() {
  if (isSandboxed()) return '';
  const executables =
    os === 'darwin'
      ? [
          '/usr/local/bin/tailscale',
          '/opt/homebrew/bin/tailscale',
          '/Applications/Tailscale.app/Contents/MacOS/Tailscale'
        ]
      : os === 'win32'
        ? ['C:\\Program Files\\Tailscale\\tailscale.exe']
        : ['/usr/bin/tailscale'];
  let status = '';
  for (const path of executables) {
    const result = await runAction(path, ['status', '--json'], {
      // The standalone Mac app defaults to opening its UI outside a terminal.
      env: os === 'darwin' ? { ...process.env, TAILSCALE_BE_CLI: 'true' } : undefined,
      timeoutMs: 3000,
      maxBuffer: 1024 * 1024
    });
    if (result.ok) {
      status = result.stdout;
      break;
    }
  }
  return status;
}
