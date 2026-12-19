import type { Credential } from '../../credentials.ts';

export interface NativeWork {
  folder: string;
  provider: 'codex' | 'claude';
  current: () => boolean;
  hasOverrides?: boolean;
  connection: (file: string, row: Credential, pin: string) => boolean;
  addConnection: (file: string, row: Credential, pin: string) => boolean;
  review: (decision: 'allowed' | 'declined' | 'expired' | 'cancelled') => Promise<void>;
  command: (command: string, cwd: string, reason: string, signal: AbortSignal) => Promise<boolean>;
}
