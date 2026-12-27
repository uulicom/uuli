// Only Antigravity isolates each session behind a reusable front process.
import type { AgyTurn } from './antigravity.ts';
export { closePool as closeAgyPool } from './acp/acp-protocol.ts';
export { acpDriver } from './acp/acp-driver.ts';

export function acpSupported(help: string) {
  return [
    '--stdio',
    '--process-per-session',
    '--sandbox',
    '--disable-telemetry',
    '--include-default-customizations'
  ].every((flag) => help.includes(flag));
}

export function acpArgs(t: AgyTurn) {
  return [
    'acp',
    '--stdio',
    '--process-per-session',
    '--disable-telemetry',
    '--include-default-customizations=false',
    ...(!t.native || t.native.reviewMode ? ['--sandbox'] : [])
  ];
}
