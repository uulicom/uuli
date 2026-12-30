import { queueApproval } from '../ai/approval-queue.ts';
import { createHash } from 'node:crypto';
import { fullTextAllowed } from '../mcp-grants.ts';
import { memory } from '@uuli/memory';
import type { AgentCli, AccessChoice } from '@uuli/contract';
import { effective, type Account } from '../../connections.ts';
import { resolvedFolder } from '../folder-defaults.ts';
import { roster } from '../workflows/store.ts';
import { workers } from '../workflows/active.ts';
import { developerChat } from '../live/developer-chat.ts';
import { sessionOf } from '../live/session.ts';
import { askLocal, openPermitCall, closePermitCall } from '../ai/permits.ts';
import { withPausedIdle, type LiveTurn } from '../live/turn.ts';
import { said, type LiveRead } from '../live/lines.ts';
import { accounts } from './store.ts';
import { discover, resultLimit, supportedConfig } from './catalog.ts';
import { run, ToolFailure } from './hub.ts';

export type Scope = Account & { folder: string; access: 'read' | 'write' };
export async function resolveConnections(
  chat: string,
  cli: AgentCli,
  mode?: string
): Promise<Scope[]> {
  const mem = await memory();
  const access = await mem.getSetting<AccessChoice>('access');
  if (!(await fullTextAllowed(access))) return [];
  const [row] = (
    await mem.db.query<{ folder_id: string; context: string | null }>(
      'select folder_id,context from chats where id=$1 and archived_at is null',
      [chat]
    )
  ).rows;
  const folder = row?.folder_id;
  if (!folder) return [];
  const { grants } = await resolvedFolder(mem.db, folder);
  if (!Object.keys(grants).length) return [];
  const worker = workers.get(chat);
  if (worker && worker.run.folder_id !== folder) return [];
  const id =
    worker?.task.agent_id ?? (row.context?.startsWith('agent:') ? row.context.slice(6) : undefined);
  const agent = id
    ? (await roster(mem.db, folder, [{ cli, mode: 'plan' }])).find((a) => a.id === id)
    : undefined;
  if (id && !agent && !(worker && id.startsWith('inline-'))) return [];
  const role = worker?.run.stages[worker.run.current_stage_index]?.role;
  return (await accounts()).flatMap((a) => {
    if (!supportedConfig(a.config)) return [];
    const level = effective(
      grants[a.id],
      a.kind,
      agent ?? (role ? { role } : undefined),
      worker?.task.target.mode === 'plan' ? 'plan' : mode
    );
    return level && a.status !== 'disabled' ? [{ ...a, access: level, folder }] : [];
  });
}
const sessions = new Map<string, number>();
async function approve(turn: LiveTurn, a: Scope, tool: string, args: Record<string, unknown>) {
  const chat = turn.chat!;
  if (turn.mode === 'auto' && (await developerChat(chat, turn.agent))) return true;
  const hash = createHash('sha256')
    .update(JSON.stringify([a.folder, a.id, a.updated_at, tool]))
    .digest('hex');
  const key = 'connection-write:' + a.id + ':' + hash;
  return queueApproval(key, async () => {
    if (turn.closed || turn.signal.aborted) return false;
    const session = hash + ':' + chat + ':' + (sessionOf(chat)?.id ?? 'chat');
    const mem = await memory();
    if ((sessions.get(session) ?? 0) > Date.now() || (await mem.getSetting(key)) === true)
      return true;
    const permit = openPermitCall({ scope: 'chat:' + chat, chat, where: 'A chat' }, [], true);
    const choice: { selected?: 'session' | 'always' } = {};
    try {
      const yes = await withPausedIdle(turn, () =>
        askLocal(
          permit,
          {
            title: a.label + ' · ' + tool,
            detail: 'Allow this tool to make changes?',
            connectionWrite: true,
            privatePreview: choice
          },
          { Arguments: JSON.stringify(args, null, 2) },
          turn.signal
        )
      );
      if (!yes || turn.closed) return false;
      if (choice.selected === 'session') sessions.set(session, Date.now() + 8 * 60 * 60 * 1000);
      if (choice.selected === 'always') await mem.setSetting(key, true);
      return true;
    } finally {
      closePermitCall(permit);
    }
  });
}

async function confirmGoogle(
  turn: LiveTurn,
  account: Scope,
  tool: string,
  confirmation: { title: string; message: string }
) {
  const chat = turn.chat!;
  const permit = openPermitCall({ scope: 'chat:' + chat, chat, where: 'A chat' }, [], true);
  try {
    return await withPausedIdle(turn, () =>
      askLocal(
        permit,
        {
          title: 'Google Workspace · ' + account.label + ' · ' + tool,
          detail: 'Google requires a separate decision for this request. Allow once or decline.'
        },
        { Preview: confirmation.message, Question: confirmation.title },
        turn.signal
      )
    );
  } finally {
    closePermitCall(permit);
  }
}

export async function dispatch(
  turn: LiveTurn,
  input: { connection: string; query?: string; tool?: string; arguments?: Record<string, unknown> }
): Promise<LiveRead> {
  const initial = turn.connections?.find((a) => a.slug === input.connection);
  const refuse = (s: string) => ({ ...said(s), refused: true as const });
  if (!turn.chat || !initial || turn.closed || !(await fullTextAllowed(turn.access, turn.agent)))
    return refuse('Account unavailable here.');
  const current = async () =>
    (await resolveConnections(turn.chat!, turn.agent.cli, turn.mode)).find(
      (a) =>
        a.id === initial.id &&
        a.folder === initial.folder &&
        a.slug === initial.slug &&
        JSON.stringify(a.updated_at) === JSON.stringify(initial.updated_at)
    );
  const reconnect = 'Ask the user to reconnect ' + initial.slug + ' in Agents > Connections.';
  try {
    const a = await current();
    if (!a || a.status !== 'connected') return refuse(reconnect);
    const write = a.access === 'write' && initial.access === 'write';
    let value: unknown;
    let changed = false;
    let failed = false;
    if (input.tool === undefined) value = discover(a.tools, write, input.query);
    else {
      const tool = a.tools.find((t) => t.name === input.tool);
      if (!tool) return refuse('Unknown tool.');
      const args = input.arguments ?? {};
      const change = (tool.accessOverride ?? tool.access) === 'write';
      if (change) {
        if (!write) return refuse('This account is read only for this turn.');
        if (!(await approve(turn, a, tool.name, args)) || (await current())?.access !== 'write')
          return refuse('Change declined or access changed.');
        turn.setupBlocked = true;
        (turn.made ??= []).push('connection_call');
      }
      const start = Date.now();
      let ok = false;
      try {
        const request = {
          name: tool.name,
          arguments: args,
          signal: turn.signal,
          version: JSON.stringify(a.updated_at),
          allowed: async () => {
            const latest = await current();
            return (
              !turn.closed &&
              !!latest &&
              (!change || latest.access === 'write') &&
              (await fullTextAllowed(turn.access, turn.agent))
            );
          }
        };
        let result = await run(a.id, request);
        if (result.confirmation) {
          // Release the account queue while waiting. Recheck access and log the continuation.
          const allow = await confirmGoogle(turn, a, tool.name, result.confirmation);
          if (allow == null || turn.closed || turn.signal.aborted || !(await request.allowed()))
            return refuse('Google confirmation cancelled or access changed.');
          result = await run(a.id, {
            ...request,
            answer: { requestState: result.requestState, allow }
          });
          if (!allow) return refuse('Google confirmation declined. Do not repeat the request.');
        }
        ok = result.ok;
        changed = change && ok;
        failed = !ok;
        value = result.value;
      } finally {
        turn.decision?.(
          a.label +
            ' · ' +
            tool.name +
            ' · ' +
            (ok ? 'Done' : 'Failed') +
            ' · ' +
            (Date.now() - start) +
            ' ms'
        );
      }
    }
    const raw = JSON.stringify(value);
    const text =
      input.tool !== undefined && raw.length > resultLimit
        ? raw.slice(0, resultLimit - 40) + '\n[Result truncated]'
        : raw;
    return {
      heading: 'Connected app',
      failed: failed || undefined,
      actionOutcome: failed ? undefined : changed ? 'changed' : 'read',
      notes: [],
      lines: [
        {
          cite: 'command:connection',
          label: a.label,
          text: '',
          passage: { passage: text, head: a.slug, mine: false, file: true }
        }
      ]
    };
  } catch (e) {
    if (e instanceof ToolFailure)
      return {
        ...said(
          'The tool call failed. Check the arguments and verify any changes before retrying.'
        ),
        failed: true
      };
    return refuse(reconnect);
  }
}
