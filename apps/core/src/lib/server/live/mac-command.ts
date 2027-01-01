import { captureSize } from '../credential-output.ts';
import { AI_NAME } from '../../chats/progress.ts';
import { cliTarget } from '../../credentials.ts';
import { realpathSync, statSync } from 'node:fs';
import { homedir, tmpdir, userInfo } from 'node:os';
import { isAbsolute, relative } from 'node:path';

import { chatAccess } from '../chat-context.ts';
import { memory } from '@uuli/memory';
import { macDesktop } from '../homes.ts';
import { runGrouped } from '@uuli/platform';
import type { AccessChoice } from '@uuli/contract';
import { askLocal, closePermitCall, openPermitCall } from '../ai/permits.ts';
import { recorded } from '../ai/ledger.ts';
import { ownProfileDir } from '../agent-env.ts';
import { openGate } from '../gate/index.ts';
import { openMatcher } from '../gate/match.ts';
import { fullTextAllowed } from '../mcp-grants.ts';
import { connectedOutput, OUT_CHARS, tailOf, type BoxResult } from './box.ts';
import { workers } from '../workflows/active.ts';
import { pauseForDecision } from '../decision-time.ts';
import { activeWorkerGrant, autoWorktree, workerMode } from './worker-grants.ts';
import { SCRIPT_NAMES } from './checks.ts';
import { boxRunning } from './guard.ts';

import { recheckSession, sessionDeadline } from './session.ts';
import type { LiveTurn } from './turn.ts';

export const MAC_COMMAND_RULE =
  'For work the user requested that needs access beyond the work session sandbox, call request_mac_command with the smallest exact command and a clear reason. Use it before reporting an access blocker or asking the user to run a command themselves. Explain external effects, including network destinations and any paid runs. When explicitly asked to deploy to production or preview or list projects or PRs in Auto, try request_mac_command with command "@folder" and a reason only for the matching saved action. Never retry a deployment after an uncertain outcome. First look up saved CLIs with folder_settings lookup_cli. Use verify_cli for a requested connection check. For new credentials provide setupSteps first. Otherwise prefer an installed CLI sign-in. Pass the absolute executable as command with separate args (even []), omitting credentialEnv. Uuli applies the matching chat or folder environment variables to direct CLI calls. When asked to use an account override, use that executable and literal args. Do not print environment variables or infer the account from a sandboxed shell. Use the exact installed executable, never a wrapper or shell to use a saved token. A sandbox login failure does not establish that the Mac is signed out. Keep using the selected CLI for CLI work. After approval, use the result to continue the original task. Prefer dedicated actions where required. Use credentialEnv only for an explicitly requested token or a tool that needs one. Never read login files, print credentials, source shell startup files or replay a potentially completed change. Use ordinary tools and package approvals when sufficient. Never escalate a declined operation, request secrets, push with a command, or use this for unrelated work. If dev_server or pull_request is unavailable in the current checkout, explain how to end the session and start a new worktree for that action. Do not substitute Mac commands for PR checkout or a managed server. For a local development server use dev_server in an isolated worktree. Open the verified preview with dev_server action open and the requested browser. Never request browser history for this or background a run_command. For an existing GitHub PR, use pull_request action checkout with its number in a fresh isolated worktree, never merge it. To push changes back to a checked-out PR when asked, commit the selected files then use pull_request action update with its number. GitHub operations use the folder’s GitHub CLI login or the active login by default. Never change the global account. If access fails, suggest Folder settings > CLI access. Never request GH_TOKEN, GITHUB_TOKEN or a Mac command for this. To publish a new GitHub PR in an isolated worktree, use commit for the selected changes first, then pull_request. Use stopAfter=create by default, checks to monitor, merge to merge when green, ci to also follow post-merge Actions. Only request merge or ci with explicit merge permission. Wait for the result and continue.';

export function macCommandsAvailable() {
  return macDesktop();
}

export type CredentialCommand = {
  setupSteps?: string[];
  executable: string;
  variable?: string;
  args: string[];
};

// Providing arguments always requests direct execution, even without an injected token.
export function directCli(
  command: string,
  args?: string[],
  variable?: string,
  setupSteps?: string[]
): CredentialCommand | undefined {
  if (!args && !variable) return;
  return {
    executable: command,
    args: args ?? [],
    ...(variable ? { variable, ...(setupSteps ? { setupSteps } : {}) } : {})
  };
}
export function usesGitHubLogin(cli: CredentialCommand) {
  return (
    /(?:^|\/)gh$/.test(cli.executable) && ['GH_TOKEN', 'GITHUB_TOKEN'].includes(cli.variable ?? '')
  );
}
type Request = {
  credential?: CredentialCommand;
  command: string;
  cwd: string;
  reason: string;
  ms: number | null;
};
const used = new WeakSet<LiveTurn>();
const stopped = 'Access changed or the session ended. Nothing ran. Do not retry.';
const declined =
  'The user declined this command or the request expired. Nothing ran. Do not retry.';

// Every field is shown in full. Reject hidden formatting and control characters before review.
export function reviewableFields({ command, reason, cwd }: Request) {
  const fields = [command, reason, cwd];
  return (
    !!command.trim() &&
    !!reason.trim() &&
    command.length <= 4000 &&
    reason.length <= 400 &&
    !fields.some(
      (s) => /[\p{Cf}\p{Cs}\p{Zp}\p{Zl}]/u.test(s) || /\p{Cc}/u.test(s.replaceAll('\n', ''))
    ) &&
    !/[\n]/.test(cwd + reason)
  );
}

export function reviewable(request: Request) {
  return reviewableFields(request);
}

export async function askMacCommand(
  chat: string,
  provider: string,
  request: Request,
  signal: AbortSignal,
  credentialLabel?: string,
  variables?: string[]
) {
  const call = openPermitCall({ scope: 'chat:' + chat, chat, where: 'A chat' }, [], true);
  try {
    return await askLocal(
      call,
      {
        macCommand: true,
        title: 'Run once outside the sandbox?',
        detail: provider
      },
      {
        Reason: request.reason,
        Folder: request.cwd,
        Command: request.command,
        ...(variables ? { Variables: variables.join(', ') } : {}),
        ...(request.credential?.variable
          ? {
              Credential:
                'Pass ' +
                (credentialLabel ? '“' + credentialLabel + '” as ' : '') +
                (variables ? 'the listed variables' : request.credential.variable) +
                ' to this tool and its children. Only approve a trusted tool and project. Your AI will receive filtered output, including errors.'
            }
          : request.credential
            ? {
                'Sign-in':
                  'Use this tool’s own settings and any active Mac login. Uuli won’t add a token. Check the account and project before running.'
              }
            : {})
      },
      signal
    );
  } finally {
    closePermitCall(call);
  }
}

function directory(cwd: string, root: string) {
  try {
    const path = relative(root, cwd);
    if (path === '..' || path.startsWith('../') || isAbsolute(path) || realpathSync(cwd) !== cwd)
      return;
    const stat = statSync(cwd);
    if (stat.isDirectory()) return stat.dev + ':' + stat.ino;
  } catch {
    /* Moved or removed before approval. */
  }
}

// Claude needs USER to find the current login. Keep provider tokens out of the child.
export function macCommandEnv(): NodeJS.ProcessEnv {
  const { username } = userInfo();
  return {
    HOME: homedir(),
    USER: username,
    LOGNAME: username,
    TMPDIR: tmpdir(),
    LANG: 'en_US.UTF-8',
    SHELL: '/bin/bash',
    PATH: [
      '/usr/bin',
      '/bin',
      '/usr/sbin',
      '/sbin',
      '/opt/homebrew/bin',
      '/usr/local/bin',
      homedir() + '/.local/bin',
      ...(process.env.PATH ?? '').split(':').filter(isAbsolute)
    ].join(':'),
    GIT_TERMINAL_PROMPT: '0',
    TERM: 'dumb'
  };
}

// Output is untrusted. It can trigger a question, never authorize a command.
export function reviewableCheck(command: string) {
  return (
    SCRIPT_NAMES.some((name) => command === 'npm run ' + name) ||
    /^(?:npm test|make (?:test|check)|cargo (?:check|test|build) --offline|go (?:test|vet) \.\/\.\.\.|python3 -m pytest -q)$/.test(
      command
    ) ||
    /^node (?:--experimental-test-module-mocks )?--test(?: [a-zA-Z0-9_.][a-zA-Z0-9_./-]*)*$/.test(
      command
    )
  );
}

type Review = { parent: string; signal: AbortSignal; current: () => boolean };
const attempts = new WeakMap<object, Set<string>>();

export async function prepareBlockedCheck(
  turn: LiveTurn,
  command: string,
  cwd: string,
  ms: number | null,
  delegated?: AbortSignal
) {
  const work = turn.write;
  const session = work?.session;
  if (
    !session ||
    !macCommandsAvailable() ||
    !reviewableCheck(command) ||
    turn.guest ||
    turn.signal.aborted ||
    turn.closed
  )
    return;
  const worker = workers.get(work.chat);
  let review: Review | undefined;
  if (worker || turn.teamWorker || delegated || workerMode(session)) {
    const grant = activeWorkerGrant(session);
    if (
      !worker ||
      worker !== turn.teamWorker ||
      !grant ||
      grant.signal !== delegated ||
      !autoWorktree(session) ||
      worker.run.parent_chat_id !== grant.permissions.parent ||
      !worker.controller
    )
      return;
    review = {
      parent: grant.permissions.parent,
      signal: AbortSignal.any([turn.signal, grant.signal, worker.controller.signal]),
      current: () =>
        workers.get(work.chat) === worker &&
        worker === turn.teamWorker &&
        worker.run.parent_chat_id === grant.permissions.parent &&
        activeWorkerGrant(session)?.signal === delegated &&
        !!autoWorktree(session)
    };
  } else if (turn.mode !== 'auto' || !work.macCommand || turn.native) return;

  const owner = worker ?? turn;
  const seen = attempts.get(owner) ?? new Set<string>();
  const key = JSON.stringify([command, cwd]);
  if (seen.has(key)) return 'Already requested this check. Do not retry.';
  seen.add(key);
  attempts.set(owner, seen);
  const resume = pauseForDecision(work.chat);
  try {
    return await prepare(
      turn,
      {
        command,
        cwd,
        ms: Math.min(ms ?? 600000, 3600000),
        reason:
          (worker ? 'A team worker' : 'The agent') +
          ' saw a permission error. Rerun this check once? Project code can use your Mac account, files and network. Earlier effects may repeat. Only approve trusted code.'
      },
      review
    );
  } finally {
    resume();
  }
}

// Only this closure can run the reviewed text. No part of the command comes back from the UI.
export async function prepareMacCommand(turn: LiveTurn, request: Request) {
  return prepare(turn, request);
}

async function prepare(turn: LiveTurn, request: Request, review?: Review) {
  const work = turn.write;
  const approval = review ?? work?.macCommand;
  const session = work?.session;
  if (!approval || !session || turn.chat !== work.chat || !macCommandsAvailable()) return stopped;
  if (!reviewable(request))
    return 'Use a short, visible command and reason with no credentials or secret values. Nothing ran.';
  const { command, cwd, ms } = request;
  const identity = directory(cwd, session.folder);
  const signal = AbortSignal.any([approval.signal, turn.signal, sessionDeadline(session)]);
  const current = () => {
    const s = recheckSession(work.chat, session);
    return (
      !turn.closed &&
      !signal.aborted &&
      s?.id === session.id &&
      (review ? review.current() : s.commandsFine) &&
      s.folder === session.folder &&
      identity &&
      directory(cwd, session.folder) === identity
    );
  };
  const mem = await memory();
  const allowed = async () => {
    const access = chatAccess(await mem.getSetting<AccessChoice>('access'));
    return (
      access?.liveReads &&
      access.liveWrites &&
      !access.privateMode &&
      (await fullTextAllowed(access, turn.agent)) &&
      current()
    );
  };
  if (!(await allowed())) return stopped;
  const matcher = await openMatcher();
  if (
    (await matcher.judge([command, cwd, request.reason].map((text) => ({ text })))).some(
      (v) => v !== null
    )
  )
    return 'Uuli cannot show the full request under your privacy rules. Nothing ran.';
  if (!current()) return stopped;
  let cli = request.credential;
  let bindingCurrent = async () => true;
  const { executablePin, folderCommand, projectToolPin } = await import('./cli-trust.ts');
  const local =
    cli &&
    (cli.executable.startsWith((session.worktree?.source ?? session.folder) + '/') ||
      cli.executable.includes('/node_modules/'));
  const fingerprint = () => {
    if (!cli) return '';
    if (local) return projectToolPin(cli.executable, session.worktree?.source ?? session.folder);
    return executablePin(cli.executable, session.folder);
  };
  const identityOfTool = fingerprint();
  let grant: import('./credential-use.ts').Grant | null = null;
  if (cli) {
    if (
      command !== JSON.stringify([cli.executable, ...cli.args]) ||
      !identityOfTool ||
      /[\p{C}]/u.test(cli.executable) ||
      cli.args.some((a) => /[\p{C}]/u.test(a))
    )
      return local
        ? 'Use the saved CLI from this session’s source repository. Worktree copies and links outside its dependencies are unavailable. Nothing ran.'
        : 'Use an absolute path to an installed executable outside this worktree, with visible arguments. Nothing ran.';
  }
  if (cli) {
    const { cliSelection, grantFor } = await import('./credential-use.ts');
    const { executable, variable: requested } = cli;
    const selected = await cliSelection(work.chat, executable, requested);
    if (!selected)
      return 'The CLI account is ambiguous or the requested variable conflicts with this folder. Check Folder settings > CLI access. Nothing ran. Do not switch accounts or retry with a shell.';
    if ((local || selected.row?.projectToolPin) && selected.row?.projectToolPin !== identityOfTool)
      return 'Project CLI missing, changed or not approved for this account. Review CLI access in this folder. Do not substitute a global copy or bypass the saved account. Only for a genuinely missing CLI, check the project and PATH first and offer install_tool if needed. Recheck account approval before use.';
    const variable = cliTarget(selected.row?.target)[1] || requested;
    if (usesGitHubLogin(cli) && !selected.row)
      return 'No command ran. GitHub CLI uses its existing sign-in. Use pull_request update with the checked-out PR number for requested changes, or open for a new PR. Do not request tokens or push with commands.';
    if (variable) {
      if (!work.cliSignal)
        return 'This command needs the configured token. Check connected tool access for this session. Nothing ran. Do not retry under a different login.';
      if (!selected.row?.keychain && !cli.setupSteps?.length)
        return 'Provide setupSteps showing where to get each value before requesting a new CLI credential. No card was shown or command run.';
      cli = { ...cli, variable };
      grant = await grantFor(
        turn,
        'cli',
        'Use a token for this command. You will review the exact command separately.',
        executable + ' ' + variable,
        undefined,
        selected.row?.id,
        cli.setupSteps
      );
      if (!grant || !current())
        return 'Credential unavailable, declined or expired. Nothing ran. Never request an uncredentialed retry or ask for a token in chat.';
    }
    const expected = grant?.row.chat || grant?.row.folder ? grant.row.id : undefined;
    bindingCurrent = async () => {
      const now = await cliSelection(work.chat, executable, requested);
      return !!now && now.stamp === selected.stamp && now.row?.id === expected;
    };
    if (!(await bindingCurrent())) return stopped;
  }
  const match = async () => {
    if (local || !grant || !cli || !work.directCliRequest) return;
    const trusted = await folderCommand(turn);
    if (
      trusted &&
      trusted.credential === grant.row.id &&
      trusted.cwd === cwd &&
      command === JSON.stringify([trusted.executable, ...trusted.args])
    )
      return trusted;
  };
  const trusted = await match();
  if (trusted) {
    if (used.has(turn)) return 'This request already used its saved action. Do not repeat it.';
    used.add(turn);
    work.noReplay = true;
    const { logApproval } = await import('../approval-history.ts');
    if (!(await logApproval(work.chat, `cli:${trusted.kind}`, 'allowed', 'always', turn.agent)))
      return stopped;
    work.macCommand?.decision(
      'Auto used Always allow for ' + trusted.kind + ' · ' + trusted.destination + '.'
    );
  } else {
    const yes = await askMacCommand(
      review?.parent ?? work.chat,
      AI_NAME[turn.agent.cli],
      { ...request, credential: cli },
      signal,
      grant?.row.label,
      grant?.row.variables
    );
    work.macCommand?.decision(
      yes
        ? 'You allowed one command outside the sandbox.'
        : yes === null
          ? 'The Mac command request expired.'
          : 'You declined the Mac command.'
    );
    if (!yes) return declined;
  }
  let spent = false;
  return async (): Promise<BoxResult> => {
    const noRun: BoxResult = {
      started: false,
      code: null,
      signal: null,
      timedOut: false,
      ms: 0,
      out: '',
      printed: 0,
      why: stopped
    };
    if (spent) return noRun;
    spent = true;
    const gate = await openGate('live:request_mac_command');
    if (!gate.fullText || !current()) return noRun;
    let result = noRun;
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
        const env = macCommandEnv();
        const profile = turn.agent.profileDir;
        if (!review && profile && (turn.agent.cli === 'codex' || turn.agent.cli === 'claude')) {
          if (!ownProfileDir(profile)) return { ok: false, tokens: null };
          env[turn.agent.cli === 'codex' ? 'CODEX_HOME' : 'CLAUDE_CONFIG_DIR'] = profile;
        }
        if (!(await allowed()) || !current()) return { ok: false, tokens: null };
        const end = boxRunning();
        try {
          if (cli && fingerprint() !== identityOfTool) return { ok: false, tokens: null };
          let connectedValues: string[] = [];
          if (cli?.variable) {
            const variables = await grant?.environment?.();
            if (!variables || !current() || fingerprint() !== identityOfTool)
              return { ok: false, tokens: null };
            connectedValues = Object.values(variables);
            Object.assign(env, variables);
          }
          if (cli && (!(await bindingCurrent()) || !current() || fingerprint() !== identityOfTool))
            return { ok: false, tokens: null };
          if (
            trusted &&
            ((await match())?.id !== trusted.id || !current() || fingerprint() !== identityOfTool)
          )
            return { ok: false, tokens: null };
          const { githubLogin, openGithubLogin } = await import('./github-profile.ts');
          const login = (
            review
              ? false
              : cli
                ? /\/(gh|git)$/.test(cli.executable) && !cli.variable
                : /\b(gh|git)\b/.test(command)
          )
            ? await githubLogin(work.chat)
            : '';
          const gh = login
            ? await openGithubLogin(login, async () => {
                const { githubLedger } = await import('./pull-watch.ts');
                return githubLedger(0, (await import('./github.ts')).signedInUser);
              }).catch(() => null)
            : undefined;
          if (gh === null) {
            result = {
              ...noRun,
              why: 'Check the GitHub CLI login in Folder settings > CLI access. Nothing ran.'
            };
            return { ok: false, tokens: null };
          }
          try {
            if (gh) {
              if (
                !current() ||
                (cli && fingerprint() !== identityOfTool) ||
                (await githubLogin(work.chat)) !== login
              )
                return { ok: false, tokens: null };
              env.GH_CONFIG_DIR = gh.dir;
            }
            const r = await runGrouped(
              cli?.executable ?? '/bin/bash',
              cli?.args ?? ['--noprofile', '--norc', '-c', command],
              { cwd, env, ms, signal, keep: captureSize(OUT_CHARS, connectedValues) }
            );
            result = {
              ...r,
              out: cli?.variable
                ? (await allowed()) &&
                  (await bindingCurrent()) &&
                  current() &&
                  fingerprint() === identityOfTool
                  ? connectedOutput(r, connectedValues)
                  : 'Access changed. Output withheld. Do not retry.'
                : r.printed > OUT_CHARS
                  ? '(long output withheld)'
                  : tailOf(r.out),
              why: 'The Mac command could not start.'
            };
            return { ok: r.started && r.code === 0 && !r.timedOut, tokens: null };
          } finally {
            await gh?.close();
          }
        } finally {
          end();
        }
      }
    );
    return result;
  };
}
