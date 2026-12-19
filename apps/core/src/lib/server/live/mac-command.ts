import { realpathSync, statSync } from 'node:fs';
import { homedir, tmpdir, userInfo } from 'node:os';
import { isAbsolute, relative } from 'node:path';
import { chatAccess } from '../chat-context.ts';
import { memory } from '@uuli/memory';
import { isSandboxed, runGrouped } from '@uuli/platform';
import type { AccessChoice } from '@uuli/contract';
import { askLocal, closePermitCall, openPermitCall } from '../ai/permits.ts';
import { recorded } from '../ai/ledger.ts';
import { ownProfileDir } from '../agent-env.ts';
import { sensitiveInput } from '../direct-input.ts';
import { openGate } from '../gate/index.ts';
import { openMatcher } from '../gate/match.ts';
import { fullTextAllowed } from '../mcp-grants.ts';
import { OUT_CHARS, tailOf, type BoxResult } from './box.ts';
import { boxRunning } from './guard.ts';
import { withoutSecrets } from './lines.ts';
import { recheckSession, sessionDeadline } from './session.ts';
import type { LiveTurn } from './turn.ts';

export const MAC_COMMAND_RULE =
  'For work the user requested that needs access beyond the work session sandbox, call request_mac_command with the smallest exact command and a clear reason. Use it before reporting an access blocker or asking the user to run a command themselves. Explain external effects, including network destinations and any paid runs. When explicitly asked to deploy to production or preview or list projects or PRs in Auto, try request_mac_command with command "@folder" and a reason only for the matching saved action. Never retry a deployment after an uncertain outcome. First look up saved CLIs with folder_settings lookup_cli. Use verify_cli for a requested connection check. For new credentials provide setupSteps first. Otherwise prefer an installed CLI sign-in. Pass the absolute executable as command with separate args (even []), omitting credentialEnv. Uuli applies the matching chat or folder environment variables to direct CLI calls. When asked to use an account override, use that executable and literal args. Do not print environment variables or infer the account from a sandboxed shell. Use the exact installed executable, never a wrapper or shell to use a saved token. A sandbox login failure does not establish that the Mac is signed out. Prefer a connected tool or dedicated action. Use credentialEnv only for an explicitly requested token or a tool that needs one. Never read login files, print credentials, source shell startup files or replay a potentially completed change. Use ordinary tools and package approvals when sufficient. Never escalate a declined operation, request secrets, push with a command, or use this for unrelated work. If dev_server or pull_request is unavailable in the current checkout, explain how to end the session and start a new worktree for that action. Do not substitute Mac commands for PR checkout or a managed server. For a local development server use dev_server in an isolated worktree. Open the verified preview with dev_server action open and the requested browser. Never request browser history for this or background a run_command. For an existing GitHub PR, use pull_request action checkout with its number in a fresh isolated worktree, never merge it. To push changes back to a checked-out PR when asked, commit the selected files then use pull_request action update with its number. GitHub operations use the signed-in GitHub CLI. Never request GH_TOKEN, GITHUB_TOKEN or a Mac command for this. To publish a new GitHub PR in an isolated worktree, use commit for the selected changes first, then pull_request. Use stopAfter=create by default, checks to monitor, merge to merge when green, ci to also follow post-merge Actions. Only request merge or ci with explicit merge permission. Wait for the result and continue.';

export function macCommandsAvailable() {
  return (
    import.meta.env?.DEV === true &&
    process.platform === 'darwin' &&
    process.env.VITE_UULI_DESKTOP_DEV === 'daily' &&
    process.env.UULI_APP === '1' &&
    !process.env.UULI_SCAN_HOME &&
    !isSandboxed()
  );
}

export type CredentialCommand = { executable: string; variable: string; args: string[] };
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
  ms: number;
};
const stopped = 'Access changed or the session ended. Nothing ran. Do not retry.';
const declined =
  'The user declined this command or the request expired. Nothing ran. Do not retry.';

// Every field is shown in full. Reject hidden formatting and control characters before review.
export function reviewable({ command, reason, cwd }: Request) {
  const fields = [command, reason, cwd];
  return (
    !!command.trim() &&
    !!reason.trim() &&
    command.length <= 4000 &&
    reason.length <= 400 &&
    !fields.some(
      (s) => /[\p{Cf}\p{Cs}\p{Zp}\p{Zl}]/u.test(s) || /\p{Cc}/u.test(s.replaceAll('\n', ''))
    ) &&
    !/[\n]/.test(cwd + reason) &&
    !sensitiveInput(...fields) &&
    !withoutSecrets(fields.flatMap((s) => s.split('\n'))).held
  );
}

export async function askMacCommand(
  chat: string,
  provider: string,
  request: Request,
  signal: AbortSignal,
  credentialLabel?: string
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
        ...(request.credential
          ? {
              Credential:
                'Pass ' +
                (credentialLabel ? '“' + credentialLabel + '” as ' : '') +
                request.credential.variable +
                ' to this tool and its children. Only approve a trusted tool and project. Output is withheld.'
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

// Only this closure can run the reviewed text. No part of the command comes back from the UI.
export async function prepareMacCommand(turn: LiveTurn, request: Request) {
  const work = turn.write;
  const approval = work?.macCommand;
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
      s.commandsFine &&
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
  const cli = request.credential;
  const fingerprint = () => {
    if (!cli) return '';
    try {
      const path = realpathSync(cli.executable);
      const info = statSync(path);
      if (
        !info.isFile() ||
        !(info.mode & 0o111) ||
        !relative(session.folder, path).startsWith('../')
      )
        return '';
      return JSON.stringify([path, info.dev, info.ino, info.size, info.ctimeMs]);
    } catch {
      return '';
    }
  };
  const identityOfTool = fingerprint();
  let grant: import('./credential-use.ts').Grant | null = null;
  if (cli) {
    if (
      command !== JSON.stringify([cli.executable, ...cli.args]) ||
      !identityOfTool ||
      !work.credentialSignal ||
      cli.args.some((a) => /[\p{C}]/u.test(a))
    )
      return stopped;
    if (usesGitHubLogin(cli)) {
      const { context, credentials, resolveCredential } = await import('../credentials.ts');
      const scope = await context(work.chat);
      if (
        !scope ||
        !resolveCredential(await credentials(), 'cli', scope, cli.executable + ' ' + cli.variable)
      )
        return 'No command ran. GitHub CLI uses its existing sign-in. Use pull_request update with the checked-out PR number for requested changes, or open for a new PR. Do not request tokens or push with commands.';
    }
    grant = await (
      await import('./credential-use.ts')
    ).grantFor(
      turn,
      'cli',
      'Use a token for this command. You will review the exact command separately.',
      cli.executable + ' ' + cli.variable
    );
    if (!grant || !current())
      return 'Credential unavailable, declined or expired. Nothing ran. Never request an uncredentialed retry or ask for a token in chat.';
  }
  const yes = await askMacCommand(
    work.chat,
    turn.agent.cli === 'codex' ? 'Codex' : 'Claude',
    request,
    signal,
    grant?.row.label
  );
  approval.decision(
    yes
      ? 'You allowed one command outside the sandbox.'
      : yes === null
        ? 'The Mac command request expired.'
        : 'You declined the Mac command.'
  );
  if (!yes) return declined;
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
        if (profile) {
          if (!ownProfileDir(profile)) return { ok: false, tokens: null };
          env[turn.agent.cli === 'codex' ? 'CODEX_HOME' : 'CLAUDE_CONFIG_DIR'] = profile;
        }
        if (!(await allowed()) || !current()) return { ok: false, tokens: null };
        const end = boxRunning();
        try {
          if (cli) {
            const secret = await grant?.token();
            if (!secret || !current() || fingerprint() !== identityOfTool)
              return { ok: false, tokens: null };
            env[cli.variable] = secret;
          }
          const r = await runGrouped(
            cli?.executable ?? '/bin/bash',
            cli?.args ?? ['--noprofile', '--norc', '-c', command],
            {
              cwd,
              env,
              ms,
              signal,
              keep: OUT_CHARS
            }
          );
          result = {
            ...r,
            out: cli
              ? 'Output withheld for this authenticated command.'
              : r.printed > OUT_CHARS
                ? '(long output withheld)'
                : tailOf(r.out),
            why: 'The Mac command could not start.'
          };
          return { ok: r.started && r.code === 0 && !r.timedOut, tokens: null };
        } finally {
          end();
        }
      }
    );
    return result;
  };
}
