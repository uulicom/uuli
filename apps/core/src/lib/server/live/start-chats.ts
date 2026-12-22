import { randomUUID } from 'node:crypto';
import { workers, type Worker } from '../workflows/active.ts';
import { receipt } from '../workflows/receipt.ts';
import { track, finish, roster, trackedWorker } from '../workflows/store.ts';
import { workflowUsage } from '../ai/ledger.ts';
import { folderDefaults } from '../folder-defaults.ts';
import { catalog, checkedChoice } from '../chat-models.ts';
import { supportsAuto } from '../../chats/models.ts';
import type { AgentDefinition, AccessChoice } from '@uuli/contract';
import { memory } from '@uuli/memory';
import type { ChatChoice } from '../../chats/models.ts';
import { HANDOFF_REQUEST, type ChatBatch } from '../../permits/types.ts';
import { askChats } from '../ai/permits.ts';
import { sameProfile } from '../chat-context.ts';
import { chatTarget, chatChoiceKey, idOf } from '../chat-models.ts';
import { markedPrivate } from '../chat-privacy.ts';
import { createChat, type Chat, say } from '../chats.ts';
import { record } from '../diagnostics.ts';
import { developerChat } from './developer-chat.ts';
import { developerFolder, projectKey, isolationKey, connectorKey } from '../folder-defaults.ts';
import { hasToken } from '../gate/stand-ins.ts';
import { boxMissing } from './box.ts';
import { said, type LiveRead } from './lines.ts';
import { setPreset, sessionOf, setSessionSaving, setCommandsFine } from './session.ts';
import type { LiveTurn } from './turn.ts';
import { beginWork, preferredBase } from './worktree.ts';
import { addable } from './write-scope.ts';

// Resolve the destination here. The model can supply only text, never a profile, path or grant.
async function destination(parent: string, turn: LiveTurn) {
  const mem = await memory();
  const access = await mem.getSetting<AccessChoice>('access');
  if (!access || access.privateMode || access.aiReadsText === false) return;
  // A large source conversation can have hundreds of review cards. Recheck only
  // the source row and request identity as each approved worker starts.
  const source = (
    await mem.db.query<Chat>(
      "select c.* from chats c join chat_messages m on m.chat_id=c.id where c.id=$1 and m.id=$2 and m.role='you'",
      [parent, turn.list?.line]
    )
  ).rows[0];
  if (!source) return;
  const target = await chatTarget(parent);
  if (!target || !sameProfile(turn.agent, target.agent)) return;
  const choice = (await mem.getSetting<ChatChoice>(chatChoiceKey(parent))) ?? {
    profile: idOf(target.agent)
  };
  const hidden = (await markedPrivate([source])).has(parent);
  const session = sessionOf(parent);
  const path =
    session?.worktree?.source ??
    session?.folder ??
    (await mem.getSetting<string>(projectKey(parent)));
  const project = path ? addable(path, access) : undefined;
  if (project && !project.ok) return;
  const base =
    project?.kind === 'code' && access.liveWrites && access.liveReads && !boxMissing()
      ? await preferredBase(project.path, access)
      : undefined;
  const connectors = session?.connectors ?? (await mem.getSetting<boolean>(connectorKey(parent)));
  const developer =
    turn.native?.trusted && project && target.mode === 'auto'
      ? await developerChat(parent, target.agent)
      : undefined;
  return {
    developer:
      developer?.saved?.scope === 'folder'
        ? {
            identity: developer.saved.identity,
            isolated: developer.defaults.isolated !== false
          }
        : undefined,
    connectors,
    folder: source.folder_id ?? undefined,
    hidden,
    target: { ...target, mode: undefined, autoProject: undefined },
    choice: { profile: choice.profile, override: choice.override },
    project,
    base
  };
}
type Destination = NonNullable<Awaited<ReturnType<typeof destination>>>;

async function startOne(
  parent: string,
  where: Destination,
  task: ChatBatch['tasks'][number],
  choice: NonNullable<ChatBatch['choice']>,
  signal: AbortSignal,
  batch: string,
  specialist?: AgentDefinition,
  gate?: 'pause' | 'auto'
) {
  const mem = await memory();
  const child = await createChat(
    {
      folder: where.folder,
      context: 'handoff:' + parent,
      title: where.hidden ? 'Private chat' : task.title
    },
    false
  );
  const id = child.id;
  // Only a reviewed developer brief can start with the folder's saved access.
  // Never copy the parent session's permissions, overrides or checkout.
  async function note(text: string, reviewed = false) {
    await mem.db.query(
      "insert into chat_messages (id,chat_id,role,text,others_read) values ($1,$2,'uuli',$3,$4)",
      [randomUUID(), id, text, !reviewed]
    );
  }
  try {
    if (where.hidden)
      await mem.db.query('update chats set title_private=true,title=$2 where id=$1', [
        id,
        task.title
      ]);
    const pick = specialist?.target;
    const developer = choice.developer && where.developer;
    const project = where.project;
    if (
      developer &&
      (!project ||
        (await developerFolder(id, pick?.profileId ?? where.choice.profile, project.path))?.saved
          ?.identity !== developer.identity)
    )
      throw Error();
    const mode = developer && project ? { mode: 'auto' as const, autoProject: project.shown } : {};
    const requested = pick?.mode ?? 'ask';
    if (pick && !['ask', 'plan'].includes(requested) && !developer) throw Error();
    const selected = pick
      ? await checkedChoice({
          profile: pick.profileId,
          override: { model: pick.model ?? '', effort: pick.effort ?? '' },
          mode: supportsAuto(pick.cli) ? requested : undefined
        })
      : { ...where.choice, ...mode };
    if (pick && selected.mode === 'auto' && project)
      Object.assign(selected, { autoProject: project.shown });
    await mem.setSetting(chatChoiceKey(id), selected);
    const resolved = pick ? await chatTarget(id) : { ...where.target, ...mode };
    if (!resolved || (pick && pick.cli !== resolved.agent.cli)) throw Error();
    if (where.connectors === false) await mem.setSetting(connectorKey(id), false);
    if (where.project) {
      await mem.setSetting(projectKey(id), where.project.shown);
      if (developer || where.project.kind === 'code')
        await mem.setSetting(isolationKey(id), developer ? developer.isolated : true);
    } else await mem.db.query('delete from settings where key=$1', [projectKey(id)]);
    if (developer && project) {
      const { prepareAutoProject } = await import('./mode.ts');
      const limitedPreset = selected.mode === 'edits' || selected.mode === 'approve';
      if (limitedPreset) await mem.setSetting(chatChoiceKey(id), { ...selected, mode: 'ask' });
      const session = await prepareAutoProject(
        id,
        HANDOFF_REQUEST,
        resolved.agent,
        project.shown,
        signal,
        selected.mode === 'auto' ? undefined : selected.mode === 'plan' ? 'plan' : 'ask'
      );
      if (
        !session ||
        !!session.worktree !== developer.isolated ||
        (selected.mode === 'auto' && !(await developerChat(id, resolved.agent))) ||
        (await developerFolder(id, selected.profile, project.path))?.saved?.identity !==
          developer.identity
      )
        throw Error();
      if (limitedPreset) {
        if (!setPreset(id, session.id, selected.profile, selected.mode, false)) throw Error();
        await mem.setSetting(chatChoiceKey(id), selected);
      }
    }
    await note('Handoff from the source chat\n\n' + task.title + '\n\n' + task.brief, !!developer);
    if (choice.worktrees) {
      if (!where.project || !where.base) throw Error();
      const session = await beginWork(
        id,
        where.project.path,
        where.base,
        undefined,
        choice.commands === true,
        signal
      );
      if (!session.ok) {
        await note('Work did not start. ' + session.message);
        return false;
      }
      const sid = session.session.id;
      if (
        !setSessionSaving(id, sid, choice.autoSave ? 'auto' : 'review') ||
        (choice.commands && !setCommandsFine(id, sid, true))
      )
        throw Error();
    }
    // Wait for the normal chat queue to accept the line, not for the worker to finish.
    // Each new chat owns its own cancellation and approval state.
    const ids = await track(mem.db, {
      parent,
      child: id,
      batch,
      folder: where.folder,
      project: where.project?.shown,
      title: task.title,
      brief: task.brief,
      isolated: choice.worktrees || !!(developer && developer.isolated),
      gate,
      agentId: specialist?.id.startsWith('inline-') ? undefined : specialist?.id,
      target: {
        profileId: selected.profile,
        cli: resolved.agent.cli,
        model: resolved.model,
        effort: resolved.effort,
        mode: selected.mode ?? 'ask'
      }
    });
    const worker: Worker = await trackedWorker(mem.db, ids);
    worker.controller = new AbortController();
    workers.set(id, worker);
    const checkout = sessionOf(id);
    const accepted = await new Promise<boolean>((resolve) => {
      void workflowUsage
        .run(ids, () =>
          say(id, HANDOFF_REQUEST, {
            target: resolved,
            signal: worker.controller?.signal,
            onAccepted: () => resolve(true)
          })
        )
        .then(
          async (answer) => {
            const result = receipt(
              answer?.reply.text ?? 'Interrupted',
              worker.report,
              checkout?.worktree?.branch
            );
            result.checks = worker.checks ?? [];
            if (checkout?.worktree) {
              const { collectReceipt } = await import('../workflows/runtime.ts');
              await collectReceipt(id, checkout, result).catch(() => undefined);
            }
            await finish(
              mem.db,
              ids,
              !answer
                ? 'interrupted'
                : answer.reply.trail?.stopped
                  ? 'cancelled'
                  : answer.reply.failed
                    ? 'failed'
                    : 'completed',
              result
            );
          },
          () => finish(mem.db, ids, 'failed')
        )
        .catch(() => console.error('uuli: could not record handoff outcome'))
        .finally(() => {
          if (workers.get(id) === worker) workers.delete(id);
          resolve(false);
        });
    });
    if (!accepted) throw Error();
    return true;
  } catch {
    await note('The chat could not start. Check the project and AI settings before retrying.');
    return false;
  }
}

export async function startChats(turn: LiveTurn, tasks: ChatBatch['tasks']) {
  const parent = turn.chat;
  if (!turn.canStartChats || !parent || turn.closed || turn.signal.aborted)
    return said('Separate chats are unavailable in this turn.');
  if (
    new Set(tasks.map((t) => t.title.toLowerCase())).size !== tasks.length ||
    tasks.some((t) => hasToken(t.title + t.brief) || /[\r\n]/.test(t.title))
  )
    return said('Use distinct titles and omit sensitive or withheld details from each handoff.');
  const where = await destination(parent, turn);
  if (!where || turn.signal.aborted)
    return said('Check the current chat, AI and project before starting chats.');
  const profiles = (await catalog().catch(() => ({ profiles: [] }))).profiles.filter(
    (p) => !p.signInId
  );
  const agents = await roster(
    (await memory()).db,
    where.folder,
    profiles.map((p) => ({ cli: p.cli, profileId: p.id, mode: 'plan' }))
  );
  const notes = where.folder ? (await folderDefaults(where.folder)).agentNotes : undefined;
  for (const profile of profiles) {
    for (const model of [{ id: '', efforts: [] as string[] }, ...profile.models]) {
      for (const effort of ['', ...model.efforts.filter((x) => x !== 'persistent')]) {
        agents.push({
          id: 'inline-' + agents.length,
          name: 'Profile',
          slug: 'inline',
          role: 'custom',
          icon: 'layers',
          summary: '',
          instructions: '',
          scope: 'global',
          createdAt: '',
          updatedAt: '',
          target: { profileId: profile.id, cli: profile.cli, model: model.id, effort, mode: 'plan' }
        });
      }
    }
  }
  tasks = tasks.map((t) => ({
    ...t,
    brief: t.goal ? 'Goal: ' + t.goal + '\n\n' + t.brief : t.brief
  }));
  if (tasks.some((t) => hasToken(t.brief)))
    return said('Omit sensitive or withheld details from the goal.');
  const batch: ChatBatch = {
    specialists: agents.flatMap((a) => {
      const profile = profiles.find((p) => p.id === a.target.profileId && p.cli === a.target.cli);
      return profile
        ? [
            {
              id: a.id,
              preferred: supportsAuto(profile.cli) ? a.target.mode : undefined,
              label: [a.name, profile.cli, profile.label, a.target.model, a.target.effort]
                .filter(Boolean)
                .join(' · '),
              instructions: [a.instructions, notes?.[a.id]].filter(Boolean).join('\n')
            }
          ]
        : [];
    }),
    tasks,
    provider:
      (
        {
          claude: 'Claude',
          codex: 'Codex',
          grok: 'Grok',
          agy: 'Antigravity',
          lmstudio: 'LM Studio',
          ollama: 'Ollama'
        } as Record<string, string>
      )[turn.agent.cli] ?? turn.agent.cli,
    project: where.project?.shown,
    developer: where.developer ? (where.developer.isolated ? 'isolated' : 'direct') : undefined,
    base:
      where.base &&
      { main: 'local origin/main', local: 'local main', head: 'the current commit' }[where.base]
  };
  if (tasks.some((t) => t.agentId && !batch.specialists?.some((a) => a.id === t.agentId)))
    return said(
      'Choose a saved agent available in this folder or omit agentId for user selection.'
    );
  // At most one batch per turn, even when a driver retries the tool or issues concurrent calls.
  if (!turn.canStartChats) return said('This turn already requested separate chats.');
  turn.canStartChats = false;
  const result = await askChats(parent, batch, turn.signal);
  const choice = batch.choice;
  if (!result.allow || !choice) {
    record('chat.handoff', { outcome: 'declined' });
    return said('No chats started. The request was declined or expired.');
  }
  const batchId = randomUUID();
  const started: number[] = [];
  // Serialise only setup (Git shares repository metadata). Accepted turns run concurrently.
  for (const i of choice.selected) {
    const current = await destination(parent, turn).catch(() => undefined);
    if (turn.signal.aborted || JSON.stringify(current) !== JSON.stringify(where)) break;
    const key = choice.specialists?.[i];
    const saved = agents.find((a) => a.id === key);
    const specialist = saved
      ? { ...saved, target: { ...saved.target, mode: choice.modes?.[i] ?? saved.target.mode } }
      : undefined;
    const instructions = batch.specialists?.find((a) => a.id === key)?.instructions;
    if (key && (!specialist || instructions === undefined)) break;
    const brief = [instructions, choice.briefs?.[i] ?? tasks[i].brief].filter(Boolean).join('\n\n');
    if (hasToken(brief)) break;
    const reviewed = { title: tasks[i].title, brief };
    if (
      await startOne(
        parent,
        where,
        reviewed,
        choice,
        turn.signal,
        batchId,
        specialist,
        choice.gates?.[i]
      ).catch(() => false)
    )
      started.push(i + 1);
  }
  const outcome = !started.length
    ? 'failed'
    : started.length === choice.selected.length
      ? 'started'
      : 'partial';
  record('chat.handoff', { outcome });
  if (!started.length)
    return {
      ...said(
        'No chats started. Check the project, current AI and sidebar for setup errors. Do not retry automatically.'
      ),
      failed: true
    } satisfies LiveRead;
  return {
    heading: 'Separate chats',
    lines: [
      {
        cite: 'change:chats',
        text:
          'Started ' +
          started.length +
          ' of ' +
          choice.selected.length +
          ' selected chats. Started task numbers (in original order): ' +
          started.join(', ') +
          '.'
      }
    ],
    notes: [
      'Check each chat in the sidebar for progress or approvals. Do not claim completion or retry skipped tasks.'
    ]
  } satisfies LiveRead;
}
