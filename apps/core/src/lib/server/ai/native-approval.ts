import { createHash } from 'node:crypto';
import type { PermitAsk } from '../../permits/types.ts';

// Provider replies use fixed reasons only. Never repeat a request or a field value.
export const blockers = {
  empty: 'The request contained no action to review.',
  session: 'The work session, checkout or access grant is no longer current.',
  stopped: 'The request was cancelled.',
  credential:
    'The approval request may contain a credential. Use a saved CLI connection or remove the value.',
  display: 'Uuli cannot show the full request safely. Split it or remove hidden characters.',
  record: 'Uuli could not record the approval.',
  environment: 'Uuli cannot verify this environment against the local checkout.',
  scope: 'Uuli cannot verify the permissions or scope requested for this action.',
  mismatch: 'Uuli could not match this approval to an active tool in this turn.'
} as const;

export type NativeBlock = keyof typeof blockers;
export function blockedMessage(reason: NativeBlock) {
  return (
    'Blocked before approval by Uuli. ' +
    blockers[reason] +
    ' No approval is pending. Do not ask the user to approve or retry the same request. Explain the blocker or use an alternative within existing permissions.'
  );
}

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

// Check syntax only. The card, prefix check and digest always use the original
// text, including quotes, spacing, redirects and every stage of a pipeline.
function repeatable(command: string) {
  if (command.length > 4096 || /[^\x20-\x7e]/.test(command)) return false;
  if (/^[A-Za-z0-9_./-]+(?: [A-Za-z0-9_./:@=-]+)*$/.test(command)) return true;

  // A quoted pipe can be part of a search pattern. Leave unmatched quotes
  // and expanding double quotes in place so the literal word check fails.
  const shape = command.replace(/'[^']*'|"[^"$!`\\]*"/g, '@');
  const steps = shape.split(';');
  return steps.every((step) =>
    step.split('|').every((stage, index) => {
      const [program, ...args] = stage.trim().split(/ +/);
      if (!/^[A-Za-z0-9_./-]+$/.test(program)) return false;
      const name = program.split('/').at(-1)!;
      if (index > 0) {
        if (!/^(?:head|tail|grep|egrep|fgrep|rg|cut|sort|uniq|wc|tr|jq|cat)$/.test(name))
          return false;
      } else if (steps.length > 1) {
        // Tool discovery often checks PATH and then lists project binaries.
        if (!/^(?:which|type|ls)$/.test(name)) return false;
      } else if (/^(?:sh|bash|zsh|fish|dash|ksh|eval|exec|env|sudo)$/.test(name)) return false;
      return args.every((arg) => /^(?:[A-Za-z0-9_./:@=-]+|2>&1|[12]?>\/dev\/null)$/.test(arg));
    })
  );
}

// Only digests live in memory. Session and approval generation prevent reuse
// after an end, revocation, account change or replacement of the checkout.
const remembered = new Set<string>();
// A hint is never a grant. Count successful one-time approvals under the same
// exact scope as a session choice. No new database, command text or path.
const approvedOnce = new Map<string, number>();
type Choice = NonNullable<NonNullable<PermitAsk['local']>['repeat']>;
export function nativeApproval(scope: string[], command: string) {
  if (!repeatable(command)) return;
  const prefix = commandPrefix(command);
  const digest = (kind: string, value: string) =>
    createHash('sha256')
      .update(JSON.stringify([scope, kind, value]))
      .digest('hex');
  const exact = digest('session', command);
  const family = prefix && digest('prefix', prefix);
  const suggestible = prefix === 'git status' || prefix === 'git diff' || prefix === 'git log';
  const choice: Choice = {
    prefix,
    flags: prefix && flags.get(prefix),
    ...(suggestible && approvedOnce.get(exact) === 2 ? { suggestSession: true } : {})
  };
  return {
    choice,
    allowed: remembered.has(exact) || !!(family && remembered.has(family)),
    declined() {
      approvedOnce.delete(exact);
    },
    remember() {
      if (!choice.selected && suggestible) {
        // Show it only on the next card. A third "once" is a choice, too.
        approvedOnce.set(exact, Math.min(3, (approvedOnce.get(exact) ?? 0) + 1));
        if (approvedOnce.size > 512) approvedOnce.delete(approvedOnce.keys().next().value!);
        return;
      }
      const key =
        choice.selected === 'session' ? exact : choice.selected === 'prefix' ? family : undefined;
      if (!key) return;
      approvedOnce.delete(exact);
      remembered.add(key);
      if (remembered.size > 512) remembered.delete(remembered.values().next().value!);
    }
  };
}
