import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import type { AccessChoice } from '@uuli/contract';
import { memory } from '@uuli/memory';
import { run } from '@uuli/platform';
import { chatAccess } from '../chat-context.ts';
import { recorded } from '../ai/ledger.ts';
import { projectKey } from '../folder-defaults.ts';
import { openGate } from '../gate/index.ts';
import { fullTextAllowed } from '../mcp-grants.ts';
import { actionResult, said } from './lines.ts';
import { askMacCommand, macCommandEnv, macCommandsAvailable } from './mac-command.ts';
import { validRef } from './repo.ts';
import { titlesOnlyAt } from './scope.ts';
import { sessionOf } from './session.ts';
import type { LiveTurn } from './turn.ts';
import { addable } from './write-scope.ts';

export const actions = [
  'fetch',
  'branch',
  'checkout',
  'merge',
  'commit',
  'push',
  'deleteBranch'
] as const;
type Request = {
  action: (typeof actions)[number];
  branch?: string;
  message?: string;
  because: string;
};
export function gitArgs({ action, branch, message }: Request) {
  if (action === 'fetch') return ['fetch', '--no-recurse-submodules', '--no-prune', 'origin'];
  if (action === 'commit')
    return message && !/[\x00-\x1f]/.test(message) && message.trim()
      ? ['commit', '-m', message]
      : null;
  if (!branch || !validRef(branch) || branch === 'HEAD' || branch.startsWith('refs/')) return null;
  switch (action) {
    case 'branch':
      return ['branch', '--', branch];
    case 'checkout':
      return ['switch', '--no-guess', '--', branch];
    case 'merge':
      return ['merge', '--ff-only', '--', branch];
    case 'deleteBranch':
      return ['branch', '-d', '--', branch];
    case 'push':
      return [
        'push',
        '--no-follow-tags',
        '--recurse-submodules=no',
        'origin',
        'HEAD:refs/heads/' + branch
      ];
  }
}

export async function gitAction(turn: LiveTurn, q: Request, timeout: AbortSignal) {
  const w = turn.write,
    cwd = turn.project,
    args = gitArgs(q);
  const stop = said('Git action unavailable or state changed. Nothing ran. Do not retry.');
  if (
    !args ||
    !cwd ||
    !w ||
    w.session ||
    turn.mode === 'plan' ||
    !macCommandsAvailable() ||
    !q.because.trim() ||
    !w.typed.includes(q.because)
  )
    return stop;
  const signal = AbortSignal.any([timeout, turn.signal]);
  const mem = await memory();
  const current = async () => {
    const access = chatAccess(await mem.getSetting<AccessChoice>('access'));
    const selected = await mem.getSetting<string>(projectKey(w.chat));
    if (
      !selected ||
      !access?.liveReads ||
      !access.liveWrites ||
      access.privateMode ||
      titlesOnlyAt(cwd, access) ||
      !(await fullTextAllowed(access, turn.agent))
    )
      return false;
    const root = addable(selected, access);
    return (
      root.ok &&
      root.path === cwd &&
      root.shown === selected &&
      !signal.aborted &&
      !turn.closed &&
      !sessionOf(w.chat)
    );
  };
  const env = {
    ...macCommandEnv(),
    GIT_TERMINAL_PROMPT: '0',
    GIT_OPTIONAL_LOCKS: '0',
    GIT_ALLOW_PROTOCOL: 'https:ssh'
  };
  const base = [
    '--git-dir=.git',
    '--no-pager',
    '-c',
    'core.hooksPath=/dev/null',
    '-c',
    'core.fsmonitor=false',
    '-c',
    'protocol.ext.allow=never',
    '-c',
    'remote.origin.mirror=false',
    '-c',
    'push.followTags=false',
    '-c',
    'fetch.prune=false'
  ];
  const git = (a: string[], timeoutMs = 5000) =>
    run('/usr/bin/git', [...base, ...a], { cwd, env, timeoutMs });
  const snapshot = async () => {
    if (!(await current())) return;
    const dir = lstatSync(join(cwd, '.git'), { throwIfNoEntry: false });
    if (!dir || !(dir.isDirectory() || dir.isFile())) return;
    const remote = q.action === 'fetch' || q.action === 'push';
    const checks = [
      ['rev-parse', '--show-toplevel'],
      ['diff', '--cached', '--name-status', '--no-renames', '--no-ext-diff', '--no-textconv', '--'],
      ['for-each-ref', '--format=%(refname) %(objectname)'],
      ['rev-parse', '--abbrev-ref', 'HEAD'],
      ['rev-parse', '--verify', 'HEAD'],
      ['ls-files', '--stage'],
      ['config', '--list', '--null']
    ];
    if (remote)
      checks.push([
        'remote',
        'get-url',
        ...(q.action === 'push' ? ['--push'] : []),
        '--all',
        'origin'
      ]);
    const rows = await Promise.all(checks.map((a) => git(a)));
    if (rows.some((r) => !r.ok) || rows[0].stdout.trim() !== cwd) return;
    const url = remote ? rows.at(-1)!.stdout.trim() : '';
    if (remote && !/^(?:https:\/\/|git@|ssh:\/\/git@)[a-zA-Z0-9.-]+[/:][a-zA-Z0-9._/-]+$/.test(url))
      return;
    const staged = rows[1].stdout
      .trimEnd()
      .split('\n')
      .filter((l) => /^[MADRC]/.test(l));
    if (q.action === 'commit' && (!staged.length || staged.join('\n').length > 1800)) return;
    return {
      id: createHash('sha256')
        .update(JSON.stringify([dir.dev, dir.ino, ...rows.map((r) => r.stdout)]))
        .digest('hex'),
      url,
      head: rows[3].stdout.trim(),
      staged
    };
  };
  const before = await snapshot();
  if (!before)
    return said('Check the selected Git project, access, origin and staged changes. Nothing ran.');
  const command = '/usr/bin/git ' + [...base, ...args].map((a) => JSON.stringify(a)).join(' ');
  const reason = [
    'Git ' + q.action + ' on ' + before.head,
    before.url,
    q.action === 'commit' ? before.staged.join('\n') : '',
    'Only approve a trusted repository. Git settings and helpers can run as you. No automatic Undo.'
  ]
    .filter(Boolean)
    .join('\n');
  const yes = await askMacCommand(
    w.chat,
    turn.agent.cli === 'codex' ? 'Codex' : turn.agent.cli === 'agy' ? 'Antigravity' : 'Claude',
    { command, cwd, reason, ms: 60000 },
    signal
  );
  if (!yes) return said('Git action was not approved. Nothing ran. Do not retry.');
  const gate = await openGate('live:request_mac_command');
  if (!gate.fullText || (await snapshot())?.id !== before.id) return stop;
  let outcome = stop;
  await recorded(
    {
      gate,
      to: 'Mac command',
      profile: null,
      model: null,
      tools: false,
      bytes: Buffer.byteLength(command),
      pieces: 1
    },
    async () => {
      if (!(await current())) return { ok: false, tokens: null };
      const r = await git(args, 60000);
      outcome = r.ok
        ? actionResult(
            'Git ' + q.action + ' succeeded in the selected project. Verify with repo_history.',
            'changed'
          )
        : said('Git ' + q.action + ' did not confirm success. Check state before any retry.');
      return { ok: r.ok, tokens: null };
    }
  );
  return outcome;
}
