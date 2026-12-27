export interface Destination {
  alias: string;
  hostname: string;
  port: number;
  user?: string;
}
export interface SSHHost extends Destination {
  kind: 'ssh';
  folder: string;
  fingerprint: string;
  key: string;
}
export type HostTarget = SSHHost | { kind: 'local' } | { kind: 'uuli-host' };
