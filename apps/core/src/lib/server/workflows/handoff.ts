import { memory } from '@uuli/memory';
import type { AccessChoice, AgentChoice } from '@uuli/contract';
import { chatChoiceKey, chatTarget, idOf } from '../chat-models.ts';
import {
  developerFolder,
  folderDefaults,
  projectKey,
  treeKey,
  connectorKey
} from '../folder-defaults.ts';
import { sessionOf, setCommandsFine, setSessionSaving, setPreset } from '../live/session.ts';
import { addable } from '../live/write-scope.ts';
import { beginWork, linked } from '../live/worktree.ts';
import { startAuto } from '../live/mode.ts';
import type { Run } from './engine.ts';

export async function checkHandoff(run: Run, id: string, access: AccessChoice) {
  const mem = await memory();
  const { handoff: h, project } = run.stages[0];
  if (!h) throw Error();
  const parent = await chatTarget(run.parent_chat_id);
  const active = sessionOf(run.parent_chat_id);
  const path =
    active?.worktree?.source ??
    active?.folder ??
    (await mem.getSetting<string>(projectKey(run.parent_chat_id)));
  const root = path ? addable(path, access) : undefined;
  const defaults = run.folder_id ? await folderDefaults(run.folder_id) : undefined;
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
      grant.saved.identity !== h.developer.identity ||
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
  const saved = await mem.getSetting(treeKey(id));
  if (!session && saved) {
    const result = await beginWork(id, h.path, 'resume', undefined, false, signal);
    if (!result.ok) throw Error();
    session = result.session;
  }
  if (!session && h.developer) {
    const mode = h.choice.mode;
    const review = mode === 'auto' ? undefined : mode === 'plan' ? 'plan' : 'ask';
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
          review ? false : 'links',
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
      h.commands ? 'links' : false,
      signal
    );
    if (!result.ok) throw Error();
    session = result.session;
    if (
      !setSessionSaving(id, session.id, h.autoSave ? 'auto' : 'review') ||
      (h.commands && !setCommandsFine(id, session.id, true))
    )
      throw Error();
  }
  if (!session || signal.aborted) throw Error();
  if (h.developer?.isolated === false) {
    if (session.worktree || session.folder !== h.path) throw Error();
  } else if (!session.worktree || session.worktree.source !== h.path || !linked(session.worktree))
    throw Error();
  const mode = h.choice.mode;
  if (
    h.developer &&
    mode &&
    mode !== 'ask' &&
    mode !== 'plan' &&
    !setPreset(id, session.id, h.choice.profile, mode, false)
  )
    throw Error();
  return session;
}
