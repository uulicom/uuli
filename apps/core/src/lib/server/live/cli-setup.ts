import { credentialMatch } from '@uuli/funnel';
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
import { runBoxed, type BoxResult } from './box.ts';
import { record } from '../diagnostics.ts';
import type { Fields } from '../diagnostic-events.ts';
import { recorded } from '../ai/ledger.ts';
import { openGate } from '../gate/index.ts';
import { cliSelection } from './credential-use.ts';
import { context, credentials, readCliVariables, saveCliVariables } from '../credentials.ts';
import { sensitiveInput } from '../direct-input.ts';
import { askLocal, openPermitCall, closePermitCall } from '../ai/permits.ts';
import { memory } from '@uuli/memory';
import type { AccessChoice } from '@uuli/contract';
import { folderDefaults, projectKey } from '../folder-defaults.ts';
import { addable } from './write-scope.ts';
import { executablePin, projectToolPin } from './cli-trust.ts';
import { macCommandEnv } from './mac-command.ts';
import { actionResult, said, withoutSecrets, type LiveRead } from './lines.ts';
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

// Classify before masking. Even a module name can cause the entire error line to be withheld.
function commandStatus(run: BoxResult) {
  if (run.timedOut) return 'The connected CLI timed out.';
  if (run.signal) return 'The connected CLI was interrupted.';
  if (run.code === 0) return 'Connected command completed.';
  if (/\b(?:EPERM|EACCES)\b[^\n]*\b(?:open|stat|lstat|scandir|readlink|access)\b/i.test(run.out))
    return 'The CLI reported a file permission error. Check sandbox access and installed dependencies before retrying. Keep the saved connection.';
  if (/\b(?:ERR_)?MODULE_NOT_FOUND\b/.test(run.out))
    return 'The CLI could not load a module. Check the installed dependencies. Keep the saved connection.';
  return 'Connected command failed.';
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

// A provider following up within the same prompt gets the decision again, never another check.
const checks = new WeakMap<LiveTurn, Map<string, string>>();
export async function connectCli(
  turn: LiveTurn,
  chat: string,
  name: string,
  provided: string[],
  signal: AbortSignal,
  stillAllowed: () => Promise<boolean>,
  options: {
    action: 'lookup_cli' | 'connect_cli' | 'verify_cli' | 'run_cli';
    args?: string[];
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
  if (names.some((key) => !cliVariable(key) || sensitiveInput(key)) || sensitiveInput(name))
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
  if (!tool && (session || name.includes('/')))
    return refuse(
      'No matching executable found. Check the source checkout and retry with the exact repo-relative path to the installed CLI, including nested package bins. Do not propose a global installation or request a secret.'
    );
  const needsProject = !tool;
  const rows = tool ? (overrides.get(tool.file) ?? []) : [];
  const existing = rows[0];
  const checking = options.action === 'verify_cli';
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
    const sessionNote =
      'CLI variables are saved for ' +
      savedScope +
      '. Execution is approved for this work session.';
    if (options.action === 'run_cli') {
      const native = turn.native;
      const { file, pin } = tool;
      const args = options.args;
      const argsText = JSON.stringify(args);
      if (
        !native ||
        !session ||
        session.folder !== native.folder ||
        !args ||
        !native.connection(file, existing, pin)
      )
        return refuse(
          'This command or connection is outside the approved session. Nothing ran. Do not switch accounts.'
        );
      if (argsText.length > 4000 || args.some((arg) => /[\p{C}]/u.test(arg)))
        return refuse('CLI arguments are too long or contain control characters. Nothing ran.');
      if (sensitiveCliArgs(args))
        return refuse(
          'A CLI argument looks like a credential. Nothing ran. Keep credentials in the saved connection and omit them from arguments.'
        );
      const matches = async () => {
        const now = await cliSelection(chat, file);
        const current = await resolve();
        return (
          !signal.aborted &&
          now?.stamp === initial.stamp &&
          now.row?.id === existing.id &&
          current?.file === file &&
          current.pin === pin &&
          (await stillAllowed()) &&
          native.connection(file, now.row, pin)
        );
      };
      const gate = await openGate('live:folder_settings');
      const { logApproval } = await import('../approval-history.ts');
      if (
        !gate.fullText ||
        !(await matches()) ||
        !(await logApproval(chat, 'native-cli', 'allowed', 'session', turn.agent))
      )
        return refuse('CLI access changed. Nothing ran.');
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
          let values: string[] = [];
          const run = await runBoxed({
            folder: file.includes('/node_modules/.bin/') ? dirname(dirname(file)) : dirname(file),
            argv: [file, ...args],
            ms: 60000,
            signal,
            connected: {
              checkout: native.folder,
              variables: async () => {
                if (!(await matches())) return null;
                const env = await readCliVariables(existing);
                if (!env || !(await matches())) return null;
                values = Object.values(env);
                return env;
              }
            }
          });
          const ok = run.started && run.code === 0 && !run.signal && !run.timedOut;
          return {
            ok,
            tokens: null,
            started: run.started,
            code: run.code,
            status: commandStatus(run),
            output: filteredOutput(run.out, values)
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
      return {
        ...actionResult(
          [
            result.out.status,
            sessionNote,
            result.out.ok ? '' : 'Check for partial effects before any retry.',
            result.out.output === '[private]'
              ? 'Output withheld. For read-only queries prefer JSON so sensitive fields can be masked separately.'
              : '',
            result.out.output === '(long output withheld)'
              ? 'Output too long. For read-only queries request a smaller page or a shorter time range.'
              : ''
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
              passage: result.out.output || '(no output)',
              mine: false,
              file: true
            }
          }
        ]
      };
    }
    const previous = checks.get(turn)?.get(existing.id);
    if (checking && previous && !turn.native) return receipt(tool.file, previous);
    if (turn.native?.connection(tool.file, existing, tool.pin))
      return actionResult(
        sessionNote +
          ' Use folder_settings run_cli with this name and literal args for requested work. Do not use shell sign-in.',
        'read'
      );
    if (turn.native)
      return refuse(
        'This Keychain override is outside this session’s grant. Keep the selected account. Do not substitute shell credentials or repeat setup. Review it in a new work session.'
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
      'No saved connection matched this tool and project. Nothing ran. Use connect_cli with setupSteps only if the user requested setup.',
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
    native: !checking && tool && turn.native?.current() ? (true as const) : undefined,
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
              /\p{C}/u.test(c.project) ||
              sensitiveInput(c.project))) ||
          (c.scope !== 'chat' && !(c.scope === 'folder' && folder && !setup.folderTaken)) ||
          typeof c.label !== 'string' ||
          !c.label.trim() ||
          c.label.length > 48 ||
          sensitiveInput(c.label) ||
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
    if (!tool)
      return refuse(
        'No supported CLI found in this source repository. Check its path and local dependencies. Nothing saved. Do not propose global installation or ask for a token.'
      );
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
    if (prompt.nativeAccess && savedId && (await current())) {
      const saved = (await cliSelection(chat, tool.file))?.row;
      if (
        saved?.keychain &&
        saved.id === savedId &&
        turn.native?.addConnection(tool.file, saved, tool.pin)
      ) {
        turn.decision?.('You allowed this CLI for the work session.');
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
    if (turn.native)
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

const privateField =
  /(?:token|secret|password|authorization|cookie|private.?key|api.?key|credential|passphrase)/i;
const idField = (key: string) =>
  !privateField.test(key) &&
  (/^(?:id|[a-z][a-z0-9_-]*[_-]id)$/i.test(key) || /^[a-z][a-zA-Z0-9]*(?:Id|ID)$/.test(key));

// Only the random-string heuristic can mistake a generated resource slug for a secret.
// A recognized key, assignment, saved value or sign-in code must still be protected.
function resourceSlug(key: string, value: unknown) {
  return (
    typeof value === 'string' &&
    idField(key) &&
    /^[a-z]{2,16}(?:-[a-z]{2,16}){1,3}-[0-9]{6,10}$/.test(value) &&
    credentialMatch(value)?.rule === 'random-string'
  );
}

// Check the ID value separately from its parameter name. Pass the original argv to the tool.
export function sensitiveCliArgs(args: string[]) {
  const scan = args.map((arg, i) => {
    const previous = args[i - 1];
    if (previous?.startsWith('--') && resourceSlug(previous.slice(2), arg)) return '[id]';
    return arg.replace(
      /(^|[?&])(--?)?([a-zA-Z][a-zA-Z0-9_-]*)=([a-zA-Z0-9_-]+)(?=&|$)/g,
      (part, prefix, flag, key, value) =>
        idField(key)
          ? prefix + (flag ?? '') + key + ': ' + (resourceSlug(key, value) ? '[id]' : value)
          : part
    );
  });
  return sensitiveInput(...scan);
}

// Never return a partial secret or a token-shaped field from a connected command.
export function filteredOutput(raw: string, values: string[]) {
  const hidden = '[private]';
  if (!values.some(Boolean) || raw.length > 12000 || raw.includes('-----BEGIN')) return hidden;
  const masks = [
    ...new Set(
      values
        .filter(Boolean)
        .flatMap((v) => [
          v,
          JSON.stringify(v).slice(1, -1),
          encodeURIComponent(v),
          Buffer.from(v).toString('base64'),
          Buffer.from(v).toString('base64url')
        ])
    )
  ].sort((a, b) => b.length - a.length);
  const mask = (s: string) => masks.reduce((t, m) => t.replaceAll(m, hidden), s);
  const unsafe = (text: string) => /-----BEGIN|[\p{Cf}\p{Cs}]/u.test(text) || sensitiveInput(text);
  try {
    const parsed = JSON.parse(raw, (key, value) => {
      if (privateField.test(key) || unsafe(key)) return undefined;
      if (typeof value !== 'string') return value;
      const clean = mask(value);
      return unsafe(clean) && !resourceSlug(key, clean) ? hidden : clean;
    });
    // Also check the complete document for combinations of fields that reveal a secret.
    const check = JSON.stringify(parsed, (k, v) => (resourceSlug(k, v) ? '[id]' : v));
    if (!check || unsafe(check)) return hidden;
    return mask(JSON.stringify(parsed));
  } catch {
    const text = mask(raw)
      .split('\n')
      .map((line) => (privateField.test(line) ? hidden : line))
      .join('\n');
    return unsafe(text) ? hidden : withoutSecrets(text.split('\n')).lines.join('\n');
  }
}
