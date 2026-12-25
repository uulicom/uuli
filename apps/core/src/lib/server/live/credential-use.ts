import { worktreeDesktop } from '#lib/server/homes.ts';
import { cliTarget } from '../../credentials.ts';
import { cliOverrides } from '../../credentials.ts';
import type { Credential, CredentialChoice, CredentialPrompt, Service } from '../../credentials.ts';
import {
  context,
  credentials,
  resolveCredential,
  saveBinding,
  validChoice,
  validTarget,
  readCliVariables,
  readBoundSecret
} from '../credentials.ts';
import { logApproval } from '../approval-history.ts';
import { openPermitCall, askLocal, closePermitCall } from '../ai/permits.ts';
import { macCommandsAvailable } from './mac-command.ts';
import { fullTextAllowed } from '../mcp-grants.ts';
import { memory } from '@uuli/memory';
import type { AccessChoice } from '@uuli/contract';
import { chatChoiceKey, idOf } from '../chat-models.ts';
import { connectorKey, folderKey } from '../folder-defaults.ts';
import { sessionOf } from './session.ts';
import type { LiveTurn } from './turn.ts';

// Capture both the selected account and the absence of an override before review.
export async function cliSelection(chat: string, executable: string, requested?: string) {
  const ctx = await context(chat);
  if (!ctx) return null;
  const rows =
    cliOverrides(
      await credentials(),
      ctx.path.map((f) => f.id),
      chat
    ).get(executable) ?? [];
  const row = requested
    ? rows.find(
        (r) => r.target === executable + ' ' + requested || r.variables?.includes(requested)
      )
    : rows.length === 1
      ? rows[0]
      : undefined;
  if (rows.length && !row) return null;
  return { stamp: ctx.stamp, row };
}

export type Grant = {
  row: Credential;
  environment?: () => Promise<Record<string, string> | null>;
  token: () => Promise<string | null>;
};
export async function grantFor(
  turn: LiveTurn,
  service: Service,
  detail: string,
  target?: string,
  name?: string,
  expectedId?: string,
  setupSteps?: string[]
): Promise<Grant | null> {
  if (service === 'preview') return null;
  const chat = turn.chat;
  const signal = service === 'cli' ? turn.write?.cliSignal : turn.write?.credentialSignal;
  if (!chat || !signal || (!macCommandsAvailable() && !(service === 'api' && worktreeDesktop())))
    return null;
  const original = await context(chat);
  if (!original) return null;
  const current = () => !signal.aborted && !turn.closed && !turn.signal.aborted;
  const allowed = async () => {
    const mem = await memory();
    const access = await mem.getSetting<AccessChoice>('access');
    const profile = await mem.getSetting<{ profile: string }>(chatChoiceKey(chat));
    const session = sessionOf(chat);
    if (service === 'cli') {
      if (!session && (await mem.getSetting<boolean>(connectorKey(chat))) === false) return false;
      const folder = original.path[0]?.id;
      if (
        folder &&
        (await mem.getSetting<{ connectors?: boolean }>(folderKey(folder)))?.connectors === false
      )
        return false;
    }
    return (
      current() &&
      (service !== 'npm' || !!access?.liveInstalls) &&
      !!access?.liveReads &&
      !!access.liveWrites &&
      !access.privateMode &&
      !!access.agent &&
      (profile?.profile ?? idOf(access.agent)) === idOf(turn.agent) &&
      session?.id === turn.write?.session?.id &&
      session?.connectors !== false &&
      (await fullTextAllowed(access, turn.agent)) &&
      (await context(chat))?.stamp === original.stamp &&
      current()
    );
  };
  if (!(await allowed())) return null;
  const list = await credentials();
  let bound;
  if (name) {
    if (service !== 'api' || target) return null;
    const matches = list.filter(
      (row) =>
        row.service === 'api' &&
        row.label.toLowerCase() === name.toLowerCase() &&
        resolveCredential(list, 'api', original, row.target)?.id === row.id
    );
    if (matches.length !== 1) return null;
    bound = matches[0];
    target = bound.target;
  } else bound = resolveCredential(list, service, original, target);
  if (
    (!(service === 'cli' && bound?.variables) && !validTarget(service, target)) ||
    (expectedId && bound?.id !== expectedId)
  )
    return null;
  if (bound?.keychain) {
    if (
      !(await logApproval(
        chat,
        `credential:${service}`,
        'allowed',
        bound.chat ? 'chat' : 'folder',
        turn.agent
      ))
    )
      return null;
  } else {
    const reconnect = bound;
    const prompt: CredentialPrompt = {
      ...(reconnect
        ? {
            reconnect: {
              label: reconnect.label,
              folder: reconnect.folder,
              chat: reconnect.chat,
              children: reconnect.children,
              packageScopes: reconnect.packageScopes
            }
          }
        : {}),
      service,
      ...(service === 'cli' && setupSteps ? { setupSteps } : {}),
      target,
      folders: original.path,
      saved: reconnect
        ? []
        : list
            .filter(
              (r) =>
                r.keychain && r.service === service && r.target === target && !r.folder && !r.chat
            )
            .map(({ id, label }) => ({ id, label }))
    };
    const call = openPermitCall({ scope: 'chat:' + chat, chat, where: 'A chat' }, [], true);
    let choice: CredentialChoice | undefined;
    try {
      const yes = await askLocal(
        call,
        {
          credential: prompt,
          title:
            service === 'cli'
              ? 'Share a token with this tool?'
              : service === 'api'
                ? 'Send a token to this service?'
                : 'Use a token for this registry?',
          detail
        },
        {},
        signal,
        undefined,
        (input) => {
          const c = input as CredentialChoice;
          if (
            !validChoice(service, c) ||
            (c.source === 'saved' && !prompt.saved.some((r) => r.id === c.id)) ||
            (c.scope === 'folder' &&
              !prompt.folders.some((f, i) => f.id === c.folder && (i === 0 || c.children === true)))
          )
            return false;
          prompt.scope = c.scope;
          choice = c;
          return true;
        }
      );
      if (!yes || !choice || !(await allowed())) return null;
      if (choice.source === 'saved' && choice.scope === 'once')
        bound = list.find((r) => r.id === choice?.id);
      else bound = await saveBinding(service, choice, original, current, target, reconnect);
    } finally {
      closePermitCall(call);
    }
  }
  if (!bound) return null;
  const row = bound;
  const valid = async () => {
    const all = await credentials();
    const actual = all.find((r) => r.id === row.id);
    if (
      !actual ||
      actual.folder !== row.folder ||
      actual.chat !== row.chat ||
      actual.target !== target ||
      actual.service !== service
    )
      return false;
    if (
      (row.chat || row.folder) &&
      resolveCredential(all, service, original, target)?.id !== row.id
    )
      return false;
    if (service === 'cli' && target && (row.folder || row.chat)) {
      const [tool, variable] = cliTarget(target);
      if ((await cliSelection(chat, tool, variable))?.row?.id !== row.id) return false;
    }
    return allowed();
  };
  return {
    row,
    environment: async () => {
      if (service !== 'cli' || !(await valid())) return null;
      const env = await readCliVariables(row);
      return (await valid()) ? env : null;
    },
    token: async () => {
      if (row.variables) return null;
      if (!(await valid())) return null;
      const value = await readBoundSecret(row);
      return (await valid()) ? value : null;
    }
  };
}
