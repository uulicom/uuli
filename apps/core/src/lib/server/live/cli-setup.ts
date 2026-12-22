import { randomUUID } from 'node:crypto';
import { CLI_SETUP_RULE } from './cli-rule.ts';
import { cliInput } from '../ai/native-progress.ts';
import { addSessionCli, sessionOf, sessionDeadline } from './session.ts';
import { idOf } from '../chat-models.ts';
import { binding, checkoutIdentity, type NativeWork } from '../ai/native-work.ts';

import { readdirSync } from 'node:fs';
import { cliReference } from '../../credentials.ts';
import { basename, dirname, join, isAbsolute } from 'node:path';
import {
  cliOverrides,
  cliVariable,
  validExecutable,
  type CredentialPrompt,
  type CliAnswer
} from '../../credentials.ts';
import { runBoxed } from './box.ts';
import { record } from '../diagnostics.ts';
import type { Fields } from '../diagnostic-events.ts';
import { recorded } from '../ai/ledger.ts';
import { openGate } from '../gate/index.ts';
import { cliSelection } from './credential-use.ts';
import { context, credentials, readCliVariables, saveCliVariables } from '../credentials.ts';
import { askLocal, openPermitCall, closePermitCall } from '../ai/permits.ts';
import { memory } from '@uuli/memory';
import type { AccessChoice } from '@uuli/contract';
import {
  folderDefaults,
  projectKey,
  rememberDeveloperCli,
  developerFolder,
  developerIdentityMatches
} from '../folder-defaults.ts';
import { addable } from './write-scope.ts';
import { executablePin, projectToolPin } from './cli-trust.ts';
import { macCommandEnv } from './mac-command.ts';
import { actionResult, said, type LiveRead } from './lines.ts';
import type { LiveTurn } from './turn.ts';

// PATH lookup is only for bare names. Never run a proposed tool to discover it.
function installed(name: string, project?: string) {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(name)) return;
  for (const dir of (macCommandEnv().PATH ?? '').split(':')) {
    if (!isAbsolute(dir) || dir.split('/').includes('node_modules')) continue;
    const file = join(dir, name);
    if (!validExecutable(file)) continue;
    const pin = executablePin(file, project);
    if (pin) return { file, pin, root: undefined };
  }
}

function candidate(file: string, root: string) {
  if (!validExecutable(file)) return;
  const pin = projectToolPin(file, root);
  if (pin) return { file, pin, root };
}

// Search package bins without walking dependencies or following directory links.
// An explicit relative path works at any depth, including a standalone executable.
function candidates(name: string, root: string) {
  if (!cliReference(name)) return [];
  if (name.includes('/')) return [candidate(join(root, name), root)].filter((t) => !!t);
  const queue = [root],
    found = [];
  for (let i = 0; i < queue.length && found.length < 2; i++) {
    const dir = queue[i];
    const bin = candidate(join(dir, 'node_modules', '.bin', name), root);
    if (bin) found.push(bin);
    if (queue.length >= 384) continue;
    try {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (queue.length >= 384) break;
        if (
          entry.isDirectory() &&
          !entry.name.startsWith('.') &&
          !['node_modules', 'dist', 'build', 'target', 'vendor', 'coverage'].includes(entry.name)
        )
          queue.push(join(dir, entry.name));
      }
    } catch {
      /* Explicit paths remain available in sparse projects. */
    }
  }
  return found;
}
export function localExecutable(name: string, root: string) {
  const matches = candidates(name, root);
  return matches.length === 1 ? matches[0] : undefined;
}

function receipt(file: string, message: string, changed = false): LiveRead {
  return {
    ...actionResult(
      message +
        ' Use this exact executable with literal args and omit credentialEnv for requested work. Never use a shell to locate it or ask for values again.',
      changed ? 'changed' : 'read'
    ),
    lines: [
      {
        cite: 'folder:settings',
        text: '',
        passage: {
          head: 'Approved CLI executable for direct calls',
          passage: JSON.stringify(file),
          mine: false,
          file: true
        }
      }
    ]
  };
}

// No shell, work session, inherited login, or output to the agent. Only a fixed status leaves here.
async function verify(
  file: string,
  args: string[],
  chat: string,
  id: string,
  signal: AbortSignal,
  current: () => Promise<boolean>
) {
  const report = (outcome: Fields<'cli.check'>['outcome'], message: string) => {
    record('cli.check', { outcome });
    return message;
  };
  const unavailable = 'The check could not start. Review CLI access and the installed tool.';
  try {
    const gate = await openGate('live:folder_settings');
    if (!gate.fullText || !(await current())) return report('unavailable', unavailable);
    const result = await recorded(
      {
        gate,
        to: 'CLI identity check',
        profile: null,
        model: null,
        tools: false,
        bytes: Buffer.byteLength(JSON.stringify([file, ...args])),
        pieces: 1
      },
      async () => {
        let account: string | undefined;
        const selected = async () => (await cliSelection(chat, file))?.row;
        const r = await runBoxed({
          folder: file.includes('/node_modules/.bin/') ? dirname(dirname(file)) : dirname(file),
          argv: [file, ...args],
          ms: 20000,
          signal,
          identity: async () => {
            const row = await selected();
            if (!row?.keychain || row.id !== id || !(await current())) return null;
            const env = await readCliVariables(row);
            if (!env || (await selected())?.id !== id || !(await current())) return null;
            const ids = Object.keys(env).filter((key) => /(?:^|_)ACCOUNT_ID$/.test(key));
            if (ids.length === 1) account = env[ids[0]];
            return env;
          }
        });
        const status = (outcome: Fields<'cli.check'>['outcome'], message: string) => ({
          ok: outcome === 'verified' || outcome === 'exited',
          tokens: null,
          message: report(outcome, message)
        });
        if (!r.started) return status('unavailable', unavailable);
        if (r.timedOut || signal.aborted)
          return status('interrupted', 'The connection check timed out or was interrupted.');
        if (r.code !== 0 || r.signal)
          return status(
            'failed',
            'The identity command failed. Check network access, CLI version and token permissions. This does not confirm an invalid token.'
          );
        // A CLI can exit zero when signed out. Report only what the check demonstrated.
        if (account && args.includes('--json')) {
          let found = false;
          try {
            JSON.parse(r.out, (_key, value) => {
              if (value === account) found = true;
              return value;
            });
          } catch {
            return status(
              'unreadable',
              'The identity command did not return usable JSON. The account is unconfirmed.'
            );
          }
          if (!found)
            return status(
              'account-unconfirmed',
              'The identity response did not include the selected account ID. Check the account and token permissions.'
            );
          return status(
            'exited',
            'The identity command succeeded and its response included the selected account ID. No other access was checked.'
          );
        }
        return status(
          'exited',
          'The identity command exited successfully. Its output is private. No specific account or permissions were confirmed.'
        );
      }
    );
    return result.ledgerId === null ? report('unavailable', unavailable) : result.out.message;
  } catch {
    return report('failed', 'Uuli could not confirm the connection check.');
  }
}

const pages = new WeakMap<LiveTurn, Map<string, { key: string; rest: string }>>();
// Only keep fully screened output, within one turn and one pinned account.
export function cliPage(turn: LiveTurn, key: string, output: string) {
  // For oversized builds, put the actual exit context in the first response.
  const notice = '(showing the end of long output)\n';
  if (output.startsWith(notice) && output.length > 8000) {
    let start = output.length - 8000 + notice.length;
    if (/[\uDC00-\uDFFF]/.test(output.charAt(start))) start++;
    return { text: notice + output.slice(start), hint: '' };
  }
  let end = 8000;
  if (/[\uD800-\uDBFF]/.test(output.charAt(end - 1))) end--;
  const text = output.slice(0, end);
  if (output.length <= end) return { text, hint: '' };
  const cache = pages.get(turn) ?? new Map<string, { key: string; rest: string }>();
  pages.set(turn, cache);
  if (cache.size >= 8) cache.delete(cache.keys().next().value!);
  const id = randomUUID();
  cache.set(id, { key, rest: output.slice(end) });
  return {
    text,
    hint:
      'Read more with run_cli, same cli and connections, outputPage ' +
      id +
      ' only. Omit args. Do not repeat the command.'
  };
}
export function nextCliPage(turn: LiveTurn, key: string, id: string) {
  const cache = pages.get(turn);
  const page = cache?.get(id);
  if (!page || page.key !== key || turn.closed || turn.signal.aborted) return;
  cache!.delete(id);
  return cliPage(turn, key, page.rest);
}
// A failed lookup is neither a request for credentials nor proof that the
// user needs a global copy. Check both sources before proposing an install.
const missingCli =
  'No matching executable found. Check the source checkout including nested node_modules/.bin and PATH. Prefer an existing project CLI and retry with its exact source-relative path. If the required CLI is genuinely missing from both, offer install_tool now and continue the task after approval. In Developer Mode use native install approval if install_tool is unavailable. Do not ask for secrets or bypass a refusal.';

// A provider following up within the same prompt gets the decision again, never another check.
const reviews = new WeakMap<LiveTurn, Set<string>>();
const checks = new WeakMap<LiveTurn, Map<string, string>>();

// A session review authorizes only this pinned CLI in Uuli's box. Folder-wide
// Auto approvals never carry over to a sandboxed provider, even in the same chat.
type CliAccess = Pick<
  NativeWork,
  'folder' | 'trusted' | 'current' | 'connection' | 'addConnection' | 'developerFolder'
> & { boxedDeveloper?: boolean; recheck?: () => Promise<boolean> };
async function boxedAccess(turn: LiveTurn, chat: string): Promise<CliAccess | undefined> {
  const s = turn.write?.session;
  if (
    !s ||
    s.chat !== chat ||
    !turn.write?.cliSignal ||
    turn.mode === 'plan' ||
    turn.mode === 'auto'
  )
    return;
  const profile = idOf(turn.agent);
  const project = s.worktree?.source ?? s.folder;
  const target = await developerFolder(chat, profile, project);
  if (target?.saved?.scope !== 'folder') return;
  const root = checkoutIdentity(s.folder);
  const live = () => {
    const now = sessionOf(chat);
    if (
      !root ||
      now?.id !== s.id ||
      now.folder !== s.folder ||
      now.connectors === false ||
      turn.write?.cliSignal?.aborted ||
      turn.closed ||
      turn.signal.aborted ||
      checkoutIdentity(s.folder) !== root ||
      !developerIdentityMatches(target.identity, target.id, project, undefined, target.direct)
    )
      return;
    return now;
  };
  const key = (...args: Parameters<typeof binding>) =>
    JSON.stringify([profile, turn.mode, root, target.path, binding(...args)]);
  return {
    folder: s.folder,
    trusted: false,
    boxedDeveloper: true,
    recheck: async () => {
      const latest = await developerFolder(chat, profile, project);
      return (
        latest?.saved?.scope === 'folder' &&
        latest.identity === target.identity &&
        JSON.stringify(latest.path) === JSON.stringify(target.path) &&
        !!live()
      );
    },
    current: () => !!live(),
    connection: (...args) => {
      const grant = live()?.cli;
      return grant?.developer === target.identity && grant.connections.includes(key(...args));
    },
    addConnection: (...args) =>
      !!live() && addSessionCli(s, target.identity, target.path, key(...args))
  };
}

export async function connectCli(
  turn: LiveTurn,
  chat: string,
  name: string,
  provided: string[],
  signal: AbortSignal,
  permitted: () => Promise<boolean>,
  options: {
    action: 'lookup_cli' | 'connect_cli' | 'verify_cli' | 'run_cli';
    args?: string[];
    outputPage?: string;
    connections?: string[];
    steps?: string[];
    identity?: string;
    optional?: string[];
    override?: boolean;
  }
): Promise<LiveRead> {
  const refuse = (message: string) => ({ ...said(message), refused: true as const });
  const session = turn.write?.session;
  const initial = await context(chat);
  if (!initial || signal.aborted || session?.connectors === false)
    return refuse('CLI setup is unavailable in this chat.');
  if (!cliReference(name))
    return refuse('Use a CLI name or an exact source-relative executable path without traversal.');
  const overrides = cliOverrides(
    await credentials(),
    initial.path.map((f) => f.id),
    chat
  );
  let unavailable = false;
  let ambiguous = false;
  let selectedFile: string | undefined;
  const optional = [...new Set(options.optional ?? [])];
  const names = [...new Set([...provided, ...optional])];
  if (names.some((key) => !cliVariable(key)))
    return refuse('Supply only documented service variable names. Never supply values.');
  const folder = initial.path[0];
  const mem = await memory();
  const resolve = async (entered?: string) => {
    const defaults = folder && (await folderDefaults(folder.id));
    if (defaults?.connectors === false) return;
    const project =
      session?.worktree?.source ??
      session?.folder ??
      (await mem.getSetting<string>(projectKey(chat))) ??
      defaults?.project;
    if (entered || project) {
      const root = addable(entered || project!, await mem.getSetting<AccessChoice>('access'));
      if (root.ok && root.kind === 'code') {
        if (session && root.path !== (session.worktree?.source ?? session.folder)) return;
        if (selectedFile) return candidate(selectedFile, root.path);
        const saved = name.includes('/')
          ? []
          : [...overrides.keys()].filter(
              (file) => file.startsWith(root.path + '/') && basename(file) === name
            );
        const matches = saved.length ? [] : candidates(name, root.path);
        if (saved.length > 1 || matches.length > 1) {
          ambiguous = true;
          return;
        }
        if (saved.length) {
          const result = candidate(saved[0], root.path);
          unavailable = !result;
          return result;
        }
        if (matches.length) return matches[0];
        if (name.includes('/')) return;
      }
    }
    if (!entered) return installed(name, session?.folder);
  };
  if (folder && (await folderDefaults(folder.id)).connectors === false)
    return refuse('Connected tools are off for this folder.');
  let tool = await resolve();
  if (unavailable)
    return refuse(
      'The saved project executable is missing or outside this checkout. Review CLI access in Folder settings. Do not substitute another login.'
    );
  if (ambiguous)
    return refuse(
      'Multiple project tools match. Inspect the project and retry with the exact source-relative executable path. Ask which path if unclear. No credential was requested.'
    );
  selectedFile = tool?.root ? tool.file : undefined;
  if (!tool && (session || name.includes('/') || options.action === 'lookup_cli'))
    return refuse(missingCli);
  const needsProject = !tool;
  const rows = tool ? (overrides.get(tool.file) ?? []) : [];
  const existing = rows[0];
  if (options.action === 'run_cli' && (!existing || !tool))
    return refuse('The saved CLI is unavailable. No command ran. Check the folder connection.');
  const checking = options.action === 'verify_cli';
  const access: CliAccess | undefined =
    turn.native ?? (checking ? undefined : await boxedAccess(turn, chat));
  const stillAllowed = async () =>
    (await permitted()) && (!access?.recheck || (await access.recheck()));
  if (options.action === 'run_cli' && !access && turn.mode === 'auto')
    return refuse('Native session approval is missing or has changed. Nothing ran.');
  if (options.action === 'run_cli' && !access)
    return refuse(
      'This session has no approved Developer Mode project for connected commands. Check the chat folder and work session. Nothing ran.'
    );
  const args = options.identity?.split(' ');
  if (tool && existing && (!options.override || existing.chat)) {
    if (
      rows.length !== 1 ||
      !existing.keychain ||
      ((tool.root || existing.projectToolPin) && tool.pin !== existing.projectToolPin)
    )
      return refuse(
        'This CLI has conflicting, outdated or changed access. Review CLI access in Folder settings. Do not request another account.'
      );
    if (!(await stillAllowed()) || (await context(chat))?.stamp !== initial.stamp || signal.aborted)
      return refuse('CLI access changed. Nothing ran.');
    const savedScope = existing.chat ? 'this chat' : 'all chats in this folder';
    const selected = tool;
    const allowAccount = async () => {
      const { file, pin } = selected;
      if (!access || !session || session.folder !== access.folder || !access.current())
        return false;
      if (access.connection(file, existing, pin)) return true;
      if (options.outputPage || !existing.variables?.length || !turn.write?.cliSignal) return false;
      const seen = reviews.get(turn) ?? new Set<string>();
      if (seen.has(existing.id)) return false;
      seen.add(existing.id);
      reviews.set(turn, seen);
      const grant = access.developerFolder;
      const developer: { selected?: boolean } | undefined =
        grant && grant.id === existing.folder && grant.id === folder?.id && !existing.chat
          ? {}
          : undefined;
      const key = binding(file, existing, pin);
      const fresh = async () => {
        const current = await resolve();
        const now = await cliSelection(chat, file);
        return (
          current?.file === file &&
          current.pin === pin &&
          now?.stamp === initial.stamp &&
          !!now.row?.keychain &&
          binding(file, now.row, pin) === key &&
          (await stillAllowed()) &&
          !signal.aborted &&
          access.current()
        );
      };
      if (!(await fresh())) return false;
      const call = openPermitCall({ scope: 'chat:' + chat, chat, where: 'A chat' }, [], true);
      try {
        const yes = await askLocal(
          call,
          {
            nativeCli: true,
            developer,
            title: developer
              ? 'Allow this saved CLI in Developer Mode?'
              : 'Allow this saved CLI for this session?',
            detail: developer
              ? 'Folder access allows any command with this account in current and future Auto chats in this folder. Commands can write to this checkout, change or delete resources and spend money.'
              : 'Any command using this tool can use the selected account until this session ends. In Developer Mode it can write to this checkout. It can change or delete remote resources and spend money.'
          },
          {
            Account: existing.label,
            'Saved for': savedScope,
            Executable: file,
            Checkout: session.shown
          },
          signal
        );
        if (!yes || !(await fresh())) return false;
        if (developer?.selected && grant) {
          if (
            !(await rememberDeveloperCli(grant.id, grant.identity, file, existing, pin)) ||
            !(await fresh())
          )
            return false;
        }
        return access.addConnection(file, existing, pin);
      } finally {
        closePermitCall(call);
      }
    };
    const sessionNote =
      'CLI variables are saved for ' +
      savedScope +
      '. Execution is approved for this work session.';
    if (options.action === 'run_cli') {
      const { file, pin } = tool;
      const args = options.args ?? [];
      const argsText = JSON.stringify(args);
      if (
        !access ||
        !session ||
        session.folder !== access.folder ||
        !!options.args === !!options.outputPage
      )
        return refuse(
          'This command or connection is outside the approved session. Nothing ran. Do not switch accounts.'
        );
      if (
        argsText.length > 32768 ||
        args.some((arg) => /[\p{C}]/u.test(arg.replace(/[\n\r\t]/g, '')))
      )
        return refuse('CLI arguments are too long or contain control characters. Nothing ran.');
      // A grant is tied to one executable. Combining accounts also needs permission
      // to give this executable the other credentials for this invocation only.
      const developer = !!(access.trusted || access.boxedDeveloper);
      const extras = options.connections ?? [];
      if (
        extras.length &&
        (!developer || !folder || existing.chat || existing.folder !== folder.id)
      )
        return refuse(
          'Multiple connections require approved accounts from the same Developer Mode folder.'
        );
      const project = session.worktree?.source ?? session.folder;
      const selectedExtras = () => {
        const accounts = [];
        const used = new Set([existing.id]);
        const keys = new Set(existing.variables);
        for (const ref of extras) {
          if (!cliReference(ref)) return;
          const files = [...overrides.keys()].filter((f) =>
            ref.includes('/') ? f === join(project, ref) : basename(f) === ref
          );
          if (files.length !== 1) return;
          const [path] = files;
          const rows = overrides.get(path)!;
          const row = rows[0];
          if (
            rows.length !== 1 ||
            !row?.keychain ||
            !row.variables?.length ||
            row.chat ||
            row.folder !== folder.id ||
            used.has(row.id) ||
            row.variables.some((v) => keys.has(v))
          )
            return;
          const cli = path.startsWith(project + '/')
            ? candidate(path, project)
            : installed(ref, session.folder);
          if (
            !cli ||
            cli.file !== path ||
            ((cli.root || row.projectToolPin) && row.projectToolPin !== cli.pin) ||
            !access.connection(path, row, cli.pin)
          )
            return;
          used.add(row.id);
          for (const variable of row.variables) keys.add(variable);
          accounts.push({ row, file: path, pin: cli.pin });
        }
        return accounts;
      };
      const others = selectedExtras();
      if (!others)
        return refuse(
          'Check each additional CLI with lookup_cli. Use distinct approved folder accounts with unique variable names. Nothing ran.'
        );
      const matches = async () => {
        for (const extra of others) {
          const selected = await cliSelection(chat, extra.file);
          if (
            selected?.stamp !== initial.stamp ||
            selected.row?.id !== extra.row.id ||
            binding(extra.file, selected.row, extra.pin) !==
              binding(extra.file, extra.row, extra.pin)
          )
            return false;
        }
        if (!selectedExtras()) return false;
        const now = await cliSelection(chat, file);
        const current = await resolve();
        return (
          !signal.aborted &&
          now?.stamp === initial.stamp &&
          now.row?.id === existing.id &&
          current?.file === file &&
          current.pin === pin &&
          (await stillAllowed()) &&
          access.connection(file, now.row, pin)
        );
      };
      const gate = await openGate('live:folder_settings');
      const key = JSON.stringify([
        binding(file, existing, pin),
        ...others.map((c) => binding(c.file, c.row, c.pin))
      ]);
      if (options.outputPage) {
        const page =
          gate.fullText && (await matches()) && nextCliPage(turn, key, options.outputPage);
        if (!page)
          return refuse(
            'This page expired or access changed. No command ran. Do not repeat the command.'
          );
        return {
          ...actionResult('Saved command output. ' + page.hint, 'read'),
          lines: [
            {
              cite: 'folder:settings',
              text: '',
              passage: {
                head: 'Connected command continued',
                passage: page.text,
                mine: false,
                file: true
              }
            }
          ]
        };
      }
      const { logApproval } = await import('../approval-history.ts');
      if (!gate.fullText || !(await allowAccount()) || !(await matches()))
        return refuse(
          'The saved CLI was not approved or access changed. Nothing ran. Do not retry or switch accounts. Continue unrelated local work.'
        );
      if (others.length) {
        const call = openPermitCall({ scope: 'chat:' + chat, chat, where: 'A chat' }, [], true);
        try {
          const approved = await askLocal(
            call,
            {
              nativeCli: true,
              title: 'Share these accounts for one command?',
              detail:
                'The executable and its child processes can use all listed credentials together. They can change resources and spend money.'
            },
            {
              Executable: file,
              Arguments: argsText,
              Account: existing.label,
              'Additional accounts': others
                .map((c) => c.row.label + ' (' + c.file + ') ' + c.row.variables!.join(', '))
                .join('\n'),
              Checkout: session.shown
            },
            signal
          );
          if (!approved || !(await matches()))
            return refuse('Additional access was declined or changed. Nothing ran.');
        } finally {
          closePermitCall(call);
        }
      }
      if (
        !(await logApproval(
          chat,
          'native-cli',
          'allowed',
          others.length ? 'once' : 'session',
          turn.agent
        ))
      )
        return refuse('The approval could not be recorded. Nothing ran.');
      const command = cliInput({ action: 'run_cli', cli: name, args })?.command;
      const result = await recorded(
        {
          gate,
          to: 'Connected CLI',
          profile: null,
          model: null,
          tools: false,
          bytes: Buffer.byteLength(argsText),
          pieces: 1
        },
        async () => {
          const run = await runBoxed({
            folder: file.includes('/node_modules/.bin/') ? dirname(dirname(file)) : dirname(file),
            argv: [file, ...args],
            signal: AbortSignal.any([signal, sessionDeadline(session)]),
            connected: {
              checkout: access.folder,
              developer,
              output:
                command && turn.connectedOutput
                  ? (tail) => {
                      if (!signal.aborted && access.current())
                        turn.connectedOutput?.(command, tail);
                    }
                  : undefined,
              variables: async () => {
                if (!(await matches())) return null;
                const env = await readCliVariables(existing);
                if (!env) return null;
                for (const { row } of others) {
                  const variables = await readCliVariables(row);
                  if (!variables || Object.keys(variables).some((k) => Object.hasOwn(env, k)))
                    return null;
                  Object.assign(env, variables);
                }
                return (await matches()) ? env : null;
              }
            }
          });
          const ok = run.started && run.code === 0 && !run.signal && !run.timedOut;
          return {
            ok,
            tokens: null,
            started: run.started,
            code: run.code,
            status: run.cliStatus ?? 'The connected CLI could not start.',
            output: run.cliStatus ? run.out : ''
          };
        }
      );
      if (result.ledgerId === null || !result.out.started)
        return refuse(
          'The saved CLI could not start. Review the connection and project executable. Do not switch accounts.'
        );
      if (!(await matches()))
        return refuse('Access changed during execution. Output withheld. Do not retry.');
      if (!result.out.ok) turn.decision?.(result.out.status);
      const page = cliPage(turn, key, result.out.output);
      return {
        ...actionResult(
          [
            result.out.status,
            sessionNote,
            page.hint,
            result.out.ok ? '' : 'Check for partial effects before any retry.'
          ]
            .filter(Boolean)
            .join(' '),
          'read'
        ),
        failed: result.out.ok ? undefined : true,
        lines: [
          {
            cite: 'folder:settings',
            text: '',
            passage: {
              head: 'Connected command · exit ' + (result.out.code ?? 'unknown'),
              passage: page.text || '(no output)',
              mine: false,
              file: true
            }
          }
        ]
      };
    }
    const previous = checks.get(turn)?.get(existing.id);
    if (checking && previous && !access) return receipt(tool.file, previous);
    if (
      access?.connection(tool.file, existing, tool.pin) ||
      (options.action === 'lookup_cli' && (await allowAccount()))
    )
      return actionResult(
        sessionNote +
          ' Use folder_settings run_cli with this name and literal args for requested work. Do not use shell sign-in.',
        'read'
      );
    if (access)
      return refuse(
        'This account was not approved or access changed. Nothing ran. Do not retry or switch accounts. Continue unrelated local work.'
      );
    if (!checking || !args)
      return receipt(
        tool.file,
        'This CLI already has a saved ' +
          (existing.chat ? 'chat' : 'folder') +
          ' connection. Nothing ran. Authentication is unverified.' +
          (checking ? ' No supported identity check was provided.' : '')
      );
  } else if (options.action !== 'connect_cli') {
    return actionResult(
      'No saved connection matched this tool and project. Nothing ran. Keep a working installed login for ordinary tasks unless an override was requested. ' +
        CLI_SETUP_RULE,
      'read'
    );
  }
  const steps = options.steps;
  if (
    !checking &&
    (!provided.length || !steps?.length || provided.some((key) => optional.includes(key)))
  )
    return said(
      'No card was shown. Provide required variableNames and separate optionalVariableNames without overlaps. Include setupSteps explaining where to obtain each required or optional value, with minimum permissions. Never request values in chat.'
    );
  const setup = {
    developerFolder: !!folder && access?.developerFolder?.id === folder.id,
    native: !checking && tool && access?.current() ? (true as const) : undefined,
    check: tool && args ? [name, ...args].join(' ') : undefined,
    existing: checking ? (existing.chat ? ('chat' as const) : ('folder' as const)) : undefined,
    executable: tool?.file ?? 'node_modules/.bin/' + name,
    projectTool: needsProject || !!tool?.root,
    needsProject,
    names,
    optional,
    folder: initial.path
      .map((f) => f.name)
      .reverse()
      .join(' / '),
    folderTaken: !!existing
  };
  const prompt: CredentialPrompt = {
    service: 'cli',
    folders: folder ? [folder] : [],
    saved: [],
    cliSetup: setup,
    setupSteps: checking ? undefined : steps
  };
  const current = async () => {
    const fresh = await context(chat);
    const resolved = await resolve(choice?.project);
    return (
      fresh?.stamp === initial.stamp &&
      fresh.path[0]?.name === folder?.name &&
      (await stillAllowed()) &&
      !turn.closed &&
      !signal.aborted &&
      !!tool &&
      resolved?.file === tool.file &&
      resolved.pin === tool.pin
    );
  };
  let choice: Extract<CliAnswer, { scope: string }> | undefined;
  const decisions = checks.get(turn) ?? new Map<string, string>();
  checks.set(turn, decisions);
  if (checking && existing)
    decisions.set(existing.id, 'A check was already requested. Do not repeat it.');
  const call = openPermitCall({ scope: 'chat:' + chat, chat, where: 'A chat' }, [], true);
  try {
    const ok = await askLocal(
      call,
      {
        credential: prompt,
        title: (checking ? 'Check ' : 'Connect ') + basename(name) + '?',
        detail: setup.native
          ? 'Choose where to save this connection and whether to use it now.'
          : checking
            ? 'Check the saved ' + setup.existing + ' connection once. No credentials will change.'
            : needsProject
              ? 'Choose a project where this tool is already installed. No command will run.'
              : setup.check
                ? 'Save in Mac Keychain and optionally check the connection now.'
                : 'Save variables for this installed tool. No command will run.'
      },
      {},
      signal,
      undefined,
      (selection) => {
        if (!selection || typeof selection !== 'object') return false;
        const c = selection as CliAnswer;
        if (checking) return c.verify === true && !!setup.check && Object.keys(c).length === 1;
        if (
          !('scope' in c) ||
          (c.useNow !== undefined &&
            (!setup.native || c.useNow !== true || c.verify !== undefined)) ||
          (setup.native && c.verify !== undefined) ||
          (c.verify !== undefined && (typeof c.verify !== 'boolean' || !setup.check))
        )
          return false;
        if (
          (needsProject &&
            (typeof c.project !== 'string' ||
              !/^(~?\/)/.test(c.project) ||
              c.project.length > 4096 ||
              /\p{C}/u.test(c.project))) ||
          (c.scope !== 'chat' && !(c.scope === 'folder' && folder && !setup.folderTaken)) ||
          typeof c.label !== 'string' ||
          !c.label.trim() ||
          c.label.length > 48 ||
          !Array.isArray(c.values) ||
          c.values.length !== names.length ||
          !names.every(
            (key, i) => typeof c.values[i] === 'string' && (optional.includes(key) || !!c.values[i])
          )
        )
          return false;
        prompt.nativeAccess = c.useNow;
        prompt.scope = c.scope;
        prompt.verify = c.verify === true;
        choice = {
          label: c.label,
          scope: c.scope,
          values: [...c.values],
          project: needsProject ? c.project : undefined
        };
        return true;
      }
    );
    if (!ok || (!choice && !checking))
      return refuse('CLI setup was declined or expired. Nothing ran. Do not retry.');
    if (checking && tool && args && existing) {
      const message = await verify(tool.file, args, chat, existing.id, signal, current);
      decisions.set(existing.id, message);
      turn.decision?.('You allowed one sandboxed connection check. ' + message);
      return receipt(tool.file, message);
    }
    if (!choice) return refuse('Nothing ran.');
    if (!tool) tool = await resolve(choice.project);
    if (!tool) return refuse('Nothing saved. ' + missingCli);
    if (!(await current()))
      return refuse('Access, folder or executable changed. No variables saved.');
    const scope = choice.scope;
    const values = choice.values;
    let savedId: string | undefined;
    if (
      !(await saveCliVariables(
        {
          folder: folder?.id ?? '',
          ...(scope === 'chat' ? { chat } : {}),
          label: choice.label,
          children: false,
          executable: tool.file,
          variables: names.map((key, i) => ({ name: key, value: values[i] })).filter((v) => v.value)
        },
        current,
        (id) => {
          savedId = id;
        },
        tool.root
      ))
    )
      return refuse(
        'Could not save the variables. Check CLI access for an existing set and check Keychain access. Never request values in chat.'
      );
    const destination = scope === 'chat' ? 'this chat' : 'all chats in this folder';
    const savedNote = 'Saved CLI variables in Keychain for ' + destination + '. ';
    turn.decision?.('You saved CLI variables in Keychain for ' + destination + '.');
    if (access && savedId && !prompt.nativeAccess) {
      const seen = reviews.get(turn) ?? new Set<string>();
      seen.add(savedId);
      reviews.set(turn, seen);
    }
    if (prompt.nativeAccess && savedId && (await current())) {
      const saved = (await cliSelection(chat, tool.file))?.row;
      if (
        saved?.keychain &&
        saved.id === savedId &&
        access?.addConnection(tool.file, saved, tool.pin)
      ) {
        const grant = access.developerFolder;
        if (scope === 'folder' && grant && setup.developerFolder) {
          const remembered = await rememberDeveloperCli(
            grant.id,
            grant.identity,
            tool.file,
            saved,
            tool.pin
          ).catch(() => undefined);
          turn.decision?.(
            remembered
              ? 'You allowed this CLI for Auto chats in this folder.'
              : 'Folder approval changed. CLI access applies to this session only.'
          );
        } else turn.decision?.('You allowed this CLI for the work session.');
        return actionResult(
          savedNote +
            'CLI access approved for this work session. Continue now with folder_settings run_cli using this CLI name and literal args. No command ran yet.',
          'changed'
        );
      }
      return refuse(savedNote + 'Session access changed before the tool could be enabled.');
    }
    let message = 'No command ran. Authentication is unverified. Respect the save-only choice.';
    if (prompt.verify && args && savedId) {
      decisions.set(savedId, 'A check is already in progress. Do not repeat it.');
      message = await verify(tool.file, args, chat, savedId, signal, current);
      turn.decision?.('You allowed one sandboxed connection check. ' + message);
    }
    if (savedId) decisions.set(savedId, message);
    if (access)
      return actionResult(
        savedNote + 'No command ran. Respect the save-only choice. Do not try another account.',
        'changed'
      );
    return receipt(
      tool.file,
      'Saved CLI variables in Mac Keychain for ' +
        (scope === 'chat' ? 'this chat' : 'the current folder') +
        '. ' +
        message,
      true
    );
  } catch {
    return refuse('Could not confirm CLI setup. Check CLI access before trying again.');
  } finally {
    closePermitCall(call);
  }
}
