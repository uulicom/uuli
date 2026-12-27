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
  /** Bound at browser selection to the real local checkout, never a client-supplied path. */
  project?: string;
}
export type HostTarget = SSHHost | { kind: 'local' } | { kind: 'uuli-host' };
