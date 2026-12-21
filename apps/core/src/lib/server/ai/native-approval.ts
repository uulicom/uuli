import { createHash } from 'node:crypto';
import type { PermitAsk } from '../../permits/types.ts';

// A prefix is an argv pattern, never a string prefix. Only known arguments
// are eligible. In particular, options that run another program never match.
const flags = new Map([
  [
    'git status',
    '--short --branch --porcelain --porcelain=v1 --porcelain=v2 -s -b -sb -uno --untracked-files=no --untracked-files=normal --untracked-files=all'
  ],
  [
    'git diff',
    '--stat --numstat --name-only --name-status --shortstat --cached --staged --check --no-color --no-ext-diff --no-textconv HEAD'
  ],
  ['git log', '--oneline --stat --no-decorate --decorate --no-merges -1 -5 -10 -20 --max-count=10'],
  [
    'cargo check',
    '--workspace --all-targets --all-features --tests --locked --offline --release -q'
  ]
]);

export function commandPrefix(command: string) {
  const argv = command.split(' ');
  const prefix = argv.slice(0, 2).join(' ');
  const options = flags.get(prefix)?.split(' ');
  return options && argv.slice(2).every((arg) => options.includes(arg)) ? prefix : undefined;
}

// Only digests live in memory. Session and approval generation prevent reuse
// after an end, revocation, account change or replacement of the checkout.
const remembered = new Set<string>();
type Choice = NonNullable<NonNullable<PermitAsk['local']>['repeat']>;
export function nativeApproval(scope: string[], command: string) {
  if (!/^[A-Za-z0-9_./-]+(?: [A-Za-z0-9_./:@=-]+)*$/.test(command) || command.length > 4096) return;
  const prefix = commandPrefix(command);
  const digest = (kind: string, value: string) =>
    createHash('sha256')
      .update(JSON.stringify([scope, kind, value]))
      .digest('hex');
  const exact = digest('session', command);
  const family = prefix && digest('prefix', prefix);
  const choice: Choice = { prefix, flags: prefix && flags.get(prefix) };
  return {
    choice,
    allowed: remembered.has(exact) || !!(family && remembered.has(family)),
    remember() {
      const key =
        choice.selected === 'session' ? exact : choice.selected === 'prefix' ? family : undefined;
      if (!key) return;
      remembered.add(key);
      if (remembered.size > 512) remembered.delete(remembered.values().next().value!);
    }
  };
}
