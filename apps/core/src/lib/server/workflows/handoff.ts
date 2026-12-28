import { markedPrivate, type TitledChat } from '../chat-privacy.ts';
import { memory } from '@uuli/memory';
import type { AccessChoice, AgentChoice } from '@uuli/contract';
import { chatChoiceKey, chatTarget, idOf } from '../chat-models.ts';
import {
  developerFolder,
  developerIdentityMatches,
  resolvedFolder,
  projectKey,
  treeKey,
  connectorKey
} from '../folder-defaults.ts';
import { sessionOf, setSessionSaving, setPreset } from '../live/session.ts';
import { addable } from '../live/write-scope.ts';
import { beginWork, linked } from '../live/worktree.ts';
import { startAuto } from '../live/mode.ts';
import type { Run } from './engine.ts';

// A task ID is a reference, never permission to adopt a path provided by a model.
export async function shareableCheckout(parent: string, task: string, project: string) {
  const mem = await memory();
  const { rows } = await mem.db.query<TitledChat & { checkout: string }>(
    `
    select c.id,c.title,c.created_at,c.title_private,t.workspace->>'checkout' as checkout
    from workflow_tasks t join workflow_runs r on r.id=t.run_id
    join chats c on c.id=t.child_chat_id join chats p on p.id=r.parent_chat_id
    where t.id=$1 and p.id=$2 and c.context='handoff:'||p.id
      and c.folder_id=p.folder_id and p.folder_id=r.folder_id
      and c.archived_at is null and p.archived_at is null
      and t.status='completed' and r.status in ('completed','waiting_gate')
      and not exists (select 1 from workflow_tasks w where w.status='running'
        and w.workspace->>'checkout'=t.workspace->>'checkout')`,
    [task, parent]
  );
  const row = rows[0];
  if (!row?.checkout || (await markedPrivate(rows)).size) return;
  const tree =
    sessionOf(row.id)?.worktree ??
    (await mem.getSetting<import('../live/worktree.ts').Worktree>(treeKey(row.id)));
  if (tree && tree.folder === row.checkout && tree.source === project && linked(tree)) return tree;
}

export async function checkHandoff(run: Run, id: string, access: AccessChoice) {
  const mem = await memory();
  const { handoff: h, project } = run.stages[0];
  if (!h) throw Error();
  const parent = await chatTarget(run.parent_chat_id);
  const active = sessionOf(run.parent_chat_id);
  const defaults = run.folder_id
    ? (await resolvedFolder(mem.db, run.folder_id)).defaults
    : undefined;
  const path =
    active?.worktree?.source ??
    active?.folder ??
    (await mem.getSetting<string>(projectKey(run.parent_chat_id))) ??
    defaults?.project;
  const root = path ? addable(path, access) : undefined;
  if (
    !parent ||
    idOf(parent.agent) !== h.parentProfile ||
    (root && !root.ok) ||
    root?.path !== h.path ||
    defaults?.project !== h.folderProject ||
    ((await mem.getSetting<string>(projectKey(id))) ?? undefined) !== project
  )
    throw Error();
  if (
    h.connectors === false ||
    defaults?.connectors === false ||
    active?.connectors === false ||
    (await mem.getSetting<boolean>(connectorKey(run.parent_chat_id))) === false
  )
    await mem.setSetting(connectorKey(id), false);
  if (h.developer) {
    const grant = h.path && (await developerFolder(id, h.choice.profile, h.path));
    if (
      !grant ||
      grant.saved?.scope !== 'folder' ||
      !developerIdentityMatches(h.developer.identity, grant.id, h.path!, undefined, grant.direct) ||
      grant.direct === h.developer.isolated
    )
      throw Error();
  }
}

export async function handoffWorkspace(
  run: Run,
  id: string,
  agent: AgentChoice,
  signal: AbortSignal
) {
  const { handoff: h, project } = run.stages[0];
  if (!h) throw Error();
  const mem = await memory();
  let session = sessionOf(id);
  if (!h.base && !h.developer) {
    if (session) throw Error();
    return;
  }
  if (!project || !h.path || signal.aborted) throw Error();
  let saved = await mem.getSetting<import('../live/worktree.ts').Worktree>(treeKey(id));
  if (h.shared) {
    if (!h.developer?.isolated) throw Error();
    const tree =
      session?.worktree ??
      saved ??
      (await shareableCheckout(run.parent_chat_id, h.shared.task, h.path));
    if (
      !tree ||
      tree.folder !== h.shared.folder ||
      tree.branch !== h.shared.branch ||
      tree.source !== h.path ||
      !linked(tree)
    )
      throw Error();
    if (!saved) {
      await mem.setSetting(treeKey(id), tree);
      saved = tree;
    }
  }
  if (!session && saved) {
    const result = await beginWork(id, h.path, 'resume', undefined, false, signal);
    if (!result.ok) throw Error();
    session = result.session;
  }
  if (!session && h.developer) {
    const mode = h.choice.mode;
    const review =
      mode === 'auto' && !run.stages[0].permissions ? undefined : mode === 'plan' ? 'plan' : 'ask';
    if (review && mode !== review)
      await mem.setSetting(chatChoiceKey(id), { ...h.choice, mode: review });
    try {
      session =
        (await startAuto(
          id,
          h.path,
          agent,
          project,
          signal,
          true,
          review && !run.stages[0].permissions?.commands ? false : 'links',
          review,
          false
        )) ?? null;
    } finally {
      if (review && mode !== review) await mem.setSetting(chatChoiceKey(id), h.choice);
    }
  } else if (!session && h.base) {
    const result = await beginWork(
      id,
      h.path,
      h.base,
      undefined,
      run.stages[0].permissions?.commands ? 'links' : false,
      signal
    );
    if (!result.ok) throw Error();
    session = result.session;
    if (!setSessionSaving(id, session.id, 'review')) throw Error();
  }
  if (!session || signal.aborted) throw Error();
  if (h.developer?.isolated === false) {
    if (session.worktree || session.folder !== h.path) throw Error();
  } else if (!session.worktree || session.worktree.source !== h.path || !linked(session.worktree))
    throw Error();
  const mode = h.choice.mode;
  if (
    h.developer &&
    !run.stages[0].permissions &&
    mode &&
    mode !== 'ask' &&
    mode !== 'plan' &&
    !setPreset(id, session.id, h.choice.profile, mode, false, !(h.preview && h.shared))
  )
    throw Error();
  return session;
}
