import { realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { AccessChoice } from '@uuli/contract';
import { memory } from '@uuli/memory';
import { askLocal, closePermitCall, openPermitCall } from '../ai/permits.ts';
import { chatAccess } from '../chat-context.ts';
import { idOf, chatChoiceKey } from '../chat-models.ts';
import { projectKey } from '../folder-defaults.ts';
import { fullTextAllowed } from '../mcp-grants.ts';
import { workers } from '../workflows/active.ts';
import { teamAccess } from '../workflows/references.ts';
import { workerJson } from '../workflows/telemetry.ts';
import * as github from './github.ts';
import { githubLogin, withGithubLogin } from './github-profile.ts';
import { githubLedger } from './pull-watch.ts';
import { said, type LiveRead } from './lines.ts';
import { macCommandsAvailable } from './mac-command.ts';
import { remoteQuery, validRemoteQuery, type RemoteQuery } from './repo-remote.ts';
import { sessionOf } from './session.ts';
import { titlesOnlyAt } from './scope.ts';
import { withPausedIdle, type LiveTurn } from './turn.ts';
import { activeWorkerGrant } from './worker-grants.ts';
import { commonDir, inspectProjectGit } from './worktree.ts';
import { addable } from './write-scope.ts';

const reviewLabel = {
  remote_status: 'Compare GitHub with local revisions',
  branches: 'List branches',
  open_pulls: 'List open pull requests',
  resolve: 'Check the latest commit',
  fetch: 'Download a verified revision'
};

const denied = () => ({
  ...said('Repository access was unavailable, changed or declined. Do not retry.'),
  refused: true as const
});

async function scope(turn: LiveTurn, fetch: boolean) {
  const { chat, project, write, teamWorker: worker } = turn;
  if (
    !chat ||
    !project ||
    write?.chat !== chat ||
    !turn.tools.files ||
    turn.guest ||
    turn.coordinating ||
    turn.mode === 'plan' ||
    turn.closed ||
    turn.signal.aborted ||
    !macCommandsAvailable() ||
    workers.get(chat) !== worker ||
    (turn.handoff && !worker)
  )
    return;
  const mem = await memory();
  const access = chatAccess(await mem.getSetting<AccessChoice>('access'));
  if (
    !access?.agent ||
    !access.liveReads ||
    !access.liveWrites ||
    access.privateMode ||
    (fetch && !access.liveInstalls) ||
    !(await fullTextAllowed(access, turn.agent))
  )
    return;

  const session = sessionOf(chat);
  if (session?.id !== write.session?.id || (session && session.folder !== project)) return;
  const source = session?.worktree?.source ?? project;
  const owner = worker?.run.parent_chat_id ?? chat;
  const grant = session && activeWorkerGrant(session);
  if (worker) {
    if (
      !session?.worktree ||
      worker.turnSession !== session.id ||
      !grant ||
      grant.mode === 'plan' ||
      grant.permissions.parent !== owner ||
      grant.permissions.envelope?.project !== source ||
      worker.run.stages[0]?.envelope?.project?.path !== source ||
      !(await teamAccess(worker, chat, turn.agent))
    )
      return;
  } else {
    const choice = await mem.getSetting<{ profile: string }>(chatChoiceKey(chat));
    if (grant || (choice?.profile ?? idOf(access.agent)) !== idOf(turn.agent)) return;
    if (!session) {
      const saved = await mem.getSetting<string>(projectKey(chat));
      const selected = saved && addable(saved, access);
      if (!selected || !selected.ok || selected.path !== project || selected.shown !== saved)
        return;
    }
  }

  const common = commonDir(source);
  if (
    !common ||
    commonDir(project) !== common ||
    (session?.worktree && session.worktree.common !== common) ||
    realpathSync(join(common, 'objects')) !== join(common, 'objects')
  )
    return;
  for (const path of new Set([source, project, dirname(common)])) {
    const root = addable(path, access);
    if (!root.ok || root.path !== path || titlesOnlyAt(path, access)) return;
  }
  const repo = await github.origin(source);
  if (source !== project && (await github.origin(project)) !== repo) return;
  const login = await githubLogin(owner);
  const preset = session?.preset;
  const automatic =
    turn.mode === 'auto' &&
    (worker
      ? grant?.mode === 'auto' && grant.permissions.envelope?.posture === 'auto_worktree'
      : !!session?.worktree &&
        preset?.mode === 'auto' &&
        preset.profile === idOf(turn.agent) &&
        (!fetch || preset.downloads || !!session.fetchesFine));
  return { owner, source, project, common, repo, login, automatic, grant: grant?.signal };
}

export async function remoteAccess(
  turn: LiveTurn,
  q: RemoteQuery,
  timeout: AbortSignal
): Promise<LiveRead> {
  const fetch = q.action === 'fetch';
  try {
    if (!validRemoteQuery(q) || timeout.aborted) return denied();
    const start = await scope(turn, fetch);
    if (!start) return denied();
    const { owner, project, common, repo, login, grant } = start;
    const end = turn.write?.macCommand?.signal;
    const signal = AbortSignal.any([
      turn.signal,
      timeout,
      ...(grant ? [grant] : []),
      ...(end ? [end] : [])
    ]);
    const current = async () => {
      if (signal.aborted) return false;
      const now = await scope(turn, fetch);
      return (
        !!now &&
        now.automatic === start.automatic &&
        now.grant === grant &&
        now.owner === owner &&
        now.source === start.source &&
        now.project === project &&
        now.common === common &&
        now.repo === repo &&
        now.login === login &&
        !signal.aborted
      );
    };
    if (!start.automatic) {
      const call = openPermitCall(
        { scope: 'chat:' + owner, chat: owner, where: 'A chat' },
        [],
        true
      );
      try {
        const ok = await withPausedIdle(turn, () =>
          askLocal(
            call,
            {
              repository: true,
              title: fetch ? 'Fetch this GitHub revision once?' : 'Read from GitHub once?',
              detail:
                (turn.teamWorker ? 'A team worker requested this. ' : '') +
                (fetch
                  ? 'Download this revision without changing your files or branches.'
                  : 'Share branch and revision details with this AI. No files will change.')
            },
            {
              Repository: repo,
              Account: login || 'Active GitHub CLI account',
              Action: reviewLabel[q.action],
              ...(q.branch && { Branch: q.branch }),
              ...(q.number && { PR: String(q.number) }),
              ...(q.expectedSha && { Commit: q.expectedSha }),
              ...(q.page && { Page: String(q.page) })
            },
            signal
          )
        );
        if (!ok || !(await current())) return denied();
      } finally {
        closePermitCall(call);
      }
    }

    // Keep the same login throughout a multi-request operation, even if gh switches accounts.
    const account =
      login ||
      (await githubLedger(0, async () => {
        if (!(await current())) throw Error();
        return (await github.signedInUser()).login;
      }));
    const request = <T>(input: string, run: () => Promise<T>) =>
      githubLedger(Buffer.byteLength(input), async () => {
        if (signal.aborted) throw Error();
        return withGithubLogin(account, github.signedInUser, async () => {
          if (signal.aborted || !(await current())) throw Error();
          return run();
        });
      });
    const result = await remoteQuery(repo, q, {
      current,
      get: (path, projection) =>
        request(path, async () =>
          JSON.parse(await github.forgeOutput('gh', ['api', path, '--jq', projection]))
        ),
      local: (ref) =>
        inspectProjectGit(project, common, ['rev-parse', '--verify', '--end-of-options', ref]),
      fetchCommit: (sha) => request(repo + sha, () => github.fetchCommit(common, repo, sha))
    });
    if ('moved' in result)
      return { ...said('The remote head moved. Resolve it again before using it.'), failed: true };
    return {
      heading: 'Verified on GitHub',
      actionOutcome: fetch ? 'changed' : 'read',
      lines: [
        {
          cite: `repo:github#${q.action}`,
          text: '',
          label: 'GitHub repository',
          passage: { head: 'GitHub', passage: workerJson(result), mine: false, file: true }
        }
      ],
      notes: fetch ? ['Only Git objects were downloaded. Local refs and files are unchanged.'] : []
    };
  } catch {
    return {
      ...said('Could not verify this repository, account or revision. No checkout was requested.'),
      failed: true
    };
  }
}
