import { linkPull } from './resources.ts';
import { memory } from '@uuli/memory';
import type { AccessChoice } from '@uuli/contract';
import { logApproval } from '../approval-history.ts';
import { askLocal, closePermitCall, openPermitCall } from '../ai/permits.ts';
import { chatChoiceKey, idOf } from '../chat-models.ts';
import { record } from '../diagnostics.ts';
import { fullTextAllowed } from '../mcp-grants.ts';
import { openMatcher } from '../gate/match.ts';
import type { Session } from './session.ts';
import { effectiveSession } from './mode.ts';
import { linked } from './worktree.ts';
import { steps, recordPublished } from './journal.ts';
import { checkout } from './commit.ts';
import { macCommandsAvailable, reviewable } from './mac-command.ts';
import { said, actionResult } from './lines.ts';
import type { LiveTurn } from './turn.ts';
import * as github from './github.ts';
import { githubCall, load, save } from './pull-watch.ts';
import { directRequest } from './pull-policy.ts';
import { watching, pullLabels, merges, type PullStep } from '../../chats/pull-status.ts';

const busy = new Set<string>();
const stopped = 'The session, checkout or access changed. Review it before publishing.';
export async function publish(turn: LiveTurn, title: string, step: PullStep) {
  const work = turn.write;
  const session = work?.session;
  const tree = session?.worktree;
  const chat = turn.chat;
  if (
    !work?.macCommand ||
    !session ||
    !tree ||
    !chat ||
    chat !== work.chat ||
    !macCommandsAvailable()
  )
    return said('Start an isolated worktree in Uuli Dev with commands enabled.');
  if (busy.has(chat)) return said('A pull request is already being prepared.');
  busy.add(chat);
  let phase = 'Check the origin and your GitHub CLI sign-in.';
  try {
    const signal = AbortSignal.any([turn.signal, work.macCommand.signal]);
    const { folder, branch, common } = tree;
    const profile = idOf(turn.agent);
    const valid = async () => {
      const access = await (await memory()).getSetting<AccessChoice>('access');
      const active = await effectiveSession(chat);
      const choice = await (await memory()).getSetting<{ profile: string }>(chatChoiceKey(chat));
      return (
        !signal.aborted &&
        !turn.closed &&
        access?.agent &&
        (choice?.profile ?? idOf(access.agent)) === profile &&
        access.liveReads &&
        access.liveWrites &&
        (await fullTextAllowed(access, turn.agent)) &&
        active?.id === session.id &&
        active.commandsFine &&
        active.folder === folder &&
        active.worktree?.branch === branch &&
        linked(tree)
      );
    };
    if (!(await valid()) || !/^uuli\/[\w.-]+$/.test(branch)) return said(stopped);
    const { parent: sha } = await checkout(folder);
    const history = steps().filter(
      (s) =>
        s.chat === chat && s.ok && !s.undone && s.path === folder && s.commit?.branch === branch
    );
    const publishing: string[] = [];
    let parent = sha;
    for (const item of history.reverse())
      if (item.commit?.sha === parent) {
        publishing.push(item.id);
        parent = item.commit.parent;
      }
    if (!/^[a-f0-9]{40}$/.test(sha) || parent === sha || !/^[a-f0-9]{40}$/.test(parent))
      return said(
        'First commit the requested files using the commit tool. Only commits made by this chat can be published.'
      );
    const previous = await load(chat);
    if (previous?.state === 'uncertain')
      return said('Verify the previous merge on GitHub before dismissing it in chat.');
    if (previous && watching(previous.state))
      return said(
        'Already watching PR #' +
          previous.number +
          '. Stop that watch in chat before changing its scope.'
      );
    const repo = await github.origin(folder);
    if (!reviewable({ command: title, reason: repo, cwd: branch, ms: 0 }) || /[\r\n]/.test(title))
      return said('Choose a short, plain pull request title.');
    const matcher = await openMatcher();
    if (
      (await matcher.judge([title, repo, branch].map((text) => ({ text })))).some((v) => v !== null)
    )
      return said('Your privacy rules blocked the GitHub request.');
    const auto =
      session.preset?.mode === 'auto' &&
      session.preset.profile === profile &&
      (step === 'create' || step === 'merge') &&
      directRequest(work.typed, merges(step));
    if (!auto) {
      const call = openPermitCall({ scope: 'chat:' + chat, chat, where: 'A chat' }, [], true);
      try {
        const pullRequest: { suggested: PullStep; selected?: PullStep } = { suggested: step };
        const ok = await askLocal(
          call,
          {
            pullRequest,
            title: 'Create a pull request?',
            detail: repo
          },
          {
            Title: title,
            Branch: branch,
            Commit: sha,
            Destination: 'Default branch of ' + repo
          },
          signal
        );
        if (!ok || !pullRequest.selected)
          return said('The request was declined or expired. Do not retry.');
        step = pullRequest.selected;
      } finally {
        closePermitCall(call);
      }
    } else if (!(await logApproval(chat, `pull-request:${step}`, 'allowed', 'request', turn.agent)))
      return said('Could not save the approval.');
    const stillValid = async () =>
      (await valid()) &&
      (!auto || ((await effectiveSession(chat)) as Session | null)?.preset?.mode === 'auto') &&
      (await checkout(folder)).parent === sha &&
      (await github.origin(folder)) === repo;
    if (!(await stillValid())) return said(stopped);
    const result = await githubCall(Buffer.byteLength(title + branch + repo), async () => {
      const account = await github.account();
      const base = await github.destination(repo);
      if (base === branch || !(await github.compareBase(repo, base, parent)))
        return said(
          'The worktree includes earlier work outside this chat. Review its base before publishing.'
        );
      if (!(await stillValid()) || (await github.account()) !== account) return said(stopped);
      phase = 'Could not confirm the push. Check the branch on GitHub before retrying.';
      await github.push(common, repo, sha, branch);
      for (const id of publishing) recordPublished(id);
      phase = 'Branch pushed. Check GitHub for the PR before retrying.';
      if (!(await stillValid()) || (await github.account()) !== account)
        return said('Branch pushed. ' + stopped);
      const number = await github.openPull(repo, branch, base, sha, title);
      phase = 'PR #' + number + ' exists. Monitoring could not start.';
      if (!(await stillValid())) return said(phase);
      await save(chat, {
        repo,
        number,
        branch,
        sha,
        base,
        account,
        auto,
        profile,
        step,
        merge: merges(step),
        state: step === 'create' ? 'created' : 'waiting',
        until: Date.now() + 86400000
      });
      await linkPull(chat, { repo, number, sha, kind: 'published' }).catch(() => {
        work.macCommand?.decision('Could not keep a separate link to the PR.');
      });
      const text =
        'PR #' +
        number +
        ' on GitHub. ' +
        {
          create: 'PR only. Leave it open without monitoring.',
          checks: 'Watching checks only.',
          merge: 'Watching to merge when green.',
          ci: 'Watching to merge when green and monitor post-merge CI.'
        }[step];
      work.macCommand?.decision(text);
      return actionResult(
        text +
          ' https://github.com/' +
          repo +
          '/pull/' +
          number +
          (step === 'create'
            ? ' Do not poll or merge.'
            : ' Uuli checks in the background for up to 24 hours. Do not poll or wait in chat.'),
        'changed'
      );
    });
    return result;
  } catch {
    record('chat.pull', { outcome: 'error' }, 'warn');
    return said(phase);
  } finally {
    busy.delete(chat);
  }
}

export async function pullStatus(chat: string) {
  const job = await load(chat);
  return said(
    job
      ? 'PR #' +
          job.number +
          '. ' +
          pullLabels[job.state] +
          '. ' +
          (job.step === 'create' ? 'PR only.' : job.merge ? 'Merge requested.' : 'Watch only.')
      : 'No pull request tracked for this chat.'
  );
}
