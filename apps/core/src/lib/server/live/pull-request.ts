import { isDeepStrictEqual } from 'node:util';
import { forgeProgram } from '@uuli/platform';
import { forge } from './forges/index.ts';
import { reviewURL, reviewNumber, forgeName } from '../../chats/forge.ts';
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
import { validRef } from './repo.ts';
import { commonDir, linked, featureBranch } from './worktree.ts';
import { steps, recordPublished } from './journal.ts';
import { bindProposal, type PullProposal } from './proposal.ts';
import { checkout, nativeRange } from './commit.ts';
import { macCommandsAvailable, reviewable } from './mac-command.ts';
import { said, actionResult, type LiveRead } from './lines.ts';
import type { LiveTurn } from './turn.ts';
import * as github from './github.ts';
import {
  clearSettledWatch,
  githubCall,
  guestReviews,
  load,
  repairMessage,
  replaceWatch,
  withWatchLock,
  type Job
} from './pull-watch.ts';
import { directRequest, matchesReview } from './pull-policy.ts';
import {
  settledPull,
  watching,
  pullLabels,
  pullProgress,
  merges,
  type PullStep
} from '../../chats/pull-status.ts';
import type { LinkedPull } from '../../chats/resources.ts';

async function pullLinks(chat: string) {
  return Object.values(
    (await (await memory()).getSetting<Record<string, LinkedPull>>('linked-pulls:' + chat)) ?? {}
  );
}

const reviewedUpdates = new WeakSet<LiveTurn>();
const usedPublication = new WeakSet<LiveTurn>();

// Only a direct request in this turn. Without a number there must be a single linked PR.
export function directUpdate(text: string, number: number, single: boolean) {
  const words = text.trim().replace(/\s+/g, ' ').replace(/[.!]$/, '');
  const m =
    /^(?:please |go ahead and )?(?:commit(?: (?:my |the |these )?changes)? and )?push(?: up)?(?: (?:it|this|these|(?:(?:my|our|the|these|those|this|all|your) )?(?:pr )?(?:changes|commits?|updates?|fixes)))?(?: (?:back )?to (?:github|(?:the |this )?(?:pr|pull request)(?: ?#?(\d+))?))?$/i.exec(
      words
    );
  return !!m && (m[1] ? Number(m[1]) === number : single);
}

// A poll may refresh counts while the card is open without changing the approved scope.
function watchScope(job: Job | null) {
  return (
    job && {
      ...job,
      failedCount: undefined,
      threadCount: undefined,
      errors: undefined,
      retryAt: undefined
    }
  );
}

const busy = new Set<string>();
const stopped = 'The session, checkout or access changed. Review it before publishing.';
export async function publish(
  turn: LiveTurn,
  title: string,
  step: PullStep,
  update?: number,
  cancel?: AbortSignal
) {
  if (turn.teamWorker || turn.coordinating)
    return said('Only the parent chat can publish. Return your changes for review.');
  const work = turn.write;
  const session = work?.session;
  const tree = session?.worktree;
  const native = turn.native;
  const chat = turn.chat;
  const guest = !macCommandsAvailable();
  if (
    !work?.macCommand ||
    !session ||
    (!tree && !native) ||
    !chat ||
    chat !== work.chat ||
    (guest && (!guestReviews() || !tree || native || update !== undefined))
  )
    return said('Start an isolated worktree in Uuli with commands enabled.');
  if (busy.has(chat)) return said('A pull request is already being prepared.');
  busy.add(chat);
  let phase = 'Check the origin and your code host sign-in.';
  let host = 'GitHub';
  try {
    const signal = AbortSignal.any([
      turn.signal,
      work.macCommand.signal,
      ...(cancel ? [cancel] : [])
    ]);
    const { folder } = session;
    if (guest) {
      if (!tree || !session.commandsFine || tree.folder !== folder || !linked(tree))
        return said(stopped);
      if (!forgeProgram('git')) {
        record('chat.pull', { outcome: 'error' }, 'warn');
        return said('Install Git in its standard location before opening a code review.');
      }
    }
    const { branch, parent: sha } = await checkout(folder);
    const common = tree?.common ?? commonDir(folder);
    if (!common || !validRef(branch) || branch === 'HEAD' || branch.startsWith('refs/'))
      return said(stopped);
    const profile = idOf(turn.agent);
    const valid = async () => {
      const access = await (await memory()).getSetting<AccessChoice>('access');
      const active: Session | null = await effectiveSession(chat);
      const choice = await (await memory()).getSetting<{ profile: string }>(chatChoiceKey(chat));
      return (
        (!guest ||
          (guestReviews() &&
            active?.worktree?.common === common &&
            active.worktree.folder === folder)) &&
        !signal.aborted &&
        !turn.closed &&
        access?.agent &&
        (choice?.profile ?? idOf(access.agent)) === profile &&
        !access.privateMode &&
        access.liveReads &&
        access.liveWrites &&
        (await fullTextAllowed(access, turn.agent)) &&
        active?.id === session.id &&
        active.commandsFine &&
        active.folder === folder &&
        (native
          ? native.current() &&
            native.folder === folder &&
            commonDir(folder) === common &&
            (!tree || (active.worktree?.branch === branch && linked({ ...tree, branch })))
          : !!tree && tree.branch === branch && active.worktree?.branch === branch && linked(tree))
      );
    };
    if (
      !(await valid()) ||
      (!native && !/^uuli\/[\w.-]+$/.test(branch) && !featureBranch.test(branch))
    )
      return said(stopped);

    const previous = await load(chat);
    if (previous?.state === 'uncertain')
      return said('Verify the previous merge on the code host before dismissing it in chat.');
    const saved =
      previous?.branch === branch && (update === undefined || previous.number === update)
        ? previous
        : undefined;
    const replacing = previous && watching(previous.state) ? previous : undefined;
    const alreadyWatching = () =>
      said(
        'Already watching ' +
          reviewNumber(previous!.repo, previous!.number) +
          '. Stop that watch in chat before changing its scope.'
      );
    if (previous && !saved && !settledPull(previous.state))
      return said(
        'Already watching ' +
          reviewNumber(previous.repo, previous.number) +
          '. Use another chat for a different PR, or stop and dismiss the existing watch first.'
      );
    if (
      replacing &&
      (!saved ||
        saved.state !== 'waiting' ||
        saved.mergeSha ||
        saved.sha === sha ||
        update !== undefined)
    )
      return alreadyWatching();
    const history = steps().filter(
      (s) =>
        s.chat === chat && s.ok && !s.undone && s.path === folder && s.commit?.branch === branch
    );
    const publishing: string[] = [];
    let parent = sha;
    for (const item of history.reverse())
      if (item.commit?.sha === parent) {
        // A follow-up must start at the revision the user already published.
        if (item.published || parent === saved?.sha) break;
        publishing.push(item.id);
        parent = item.commit.parent;
      }
    if (
      !native &&
      (!/^[a-f0-9]{40}$/.test(sha) ||
        (parent === sha && sha !== saved?.sha) ||
        !/^[a-f0-9]{40}$/.test(parent))
    )
      return said(
        'First commit the requested files using the commit tool. Only commits made by this chat can be published.'
      );
    const repo = await github.origin(folder, true);
    const adapter = forge(repo);
    host = forgeName[adapter.kind];
    const gitHub = adapter.kind === 'github';
    if (guest) {
      const tool = gitHub ? 'gh' : adapter.kind === 'gitlab' ? 'glab' : 'az';
      if (!forgeProgram(tool)) {
        record('chat.pull', { outcome: 'error' }, 'warn');
        return said(
          'Install the ' +
            (tool === 'az'
              ? 'Azure CLI (az) and its Azure DevOps extension'
              : host + ' CLI (' + tool + ')') +
            ' in its standard location and sign in before opening a review.'
        );
      }
    }
    const noun = adapter.kind === 'gitlab' ? 'merge request' : 'pull request';
    if (!gitHub && step === 'ci')
      return said(
        'Post-merge Actions monitoring is only available on GitHub. Choose checks or merge.'
      );

    if (!guest && update === undefined && work.directPush && step === 'create') {
      const links = await pullLinks(chat);
      const request = work.directPush;
      const matches = links.filter(
        (p) =>
          p.kind === 'checkout' &&
          p.repo === repo &&
          directUpdate(request, p.number, links.length === 1)
      );
      if (matches.length === 1) update = matches[0].number;
    }
    if (
      previous &&
      !settledPull(previous.state) &&
      update !== undefined &&
      (replacing || previous.number !== update || previous.repo !== repo || previous.suspendedSha)
    )
      return alreadyWatching();
    if (update !== undefined && !gitHub)
      return said(
        'Use open to update a review on this managed branch. Review the branch and new commit before pushing.'
      );
    if (update !== undefined) {
      if (step !== 'create' || !Number.isSafeInteger(update) || update < 1)
        return said('Supply the checked-out PR number. An update only pushes commits.');
      const result = await updateCheckedOut(turn, {
        chat,
        repo,
        number: update,
        branch,
        folder,
        common,
        sha,
        history,
        profile,
        valid: async () => isDeepStrictEqual(await load(chat), previous) && (await valid()),
        signal
      });
      if (
        result.actionOutcome === 'changed' &&
        previous &&
        settledPull(previous.state) &&
        (previous.repo !== repo || previous.number !== update)
      )
        await clearSettledWatch(chat, previous.branch, previous).catch(() => {});
      return result;
    }
    if (saved && (saved.repo !== repo || saved.profile !== profile)) return said(stopped);
    // A fix may already have landed on the branch after checks failed.
    // Keep the saved watch intact until the newly reviewed update succeeds.
    let revision = saved?.sha;
    if (
      native &&
      gitHub &&
      saved &&
      (saved.state === 'failed' || saved.afterFailure) &&
      !saved.mergeSha &&
      sha !== saved.sha
    ) {
      const view = await githubCall(
        chat,
        Buffer.byteLength(repo),
        async () => {
          if (!(await valid()) || (await adapter.authStatus()) !== saved.account) return;
          return adapter.getChecks(saved);
        },
        repo
      );
      if (
        !view ||
        view.state !== 'OPEN' ||
        !matchesReview({ ...saved, sha: view.headRefOid }, view)
      )
        return said('The account or pull request changed. Check the open PR and its branches.');
      if (view.headRefOid !== saved.sha) {
        if (!(await nativeRange(folder, view.headRefOid, saved.sha)))
          return said(
            'The PR head changed. Verify that it includes the last published commit before updating.'
          );
        revision = view.headRefOid;
      }
    }
    const recovering = saved && revision !== saved.sha;
    const prior = saved && revision ? { ...saved, sha: revision } : saved;
    const range =
      native && sha !== prior?.sha
        ? await nativeRange(folder, sha, prior?.sha ?? tree?.initial)
        : undefined;
    if (native && sha !== prior?.sha && !range)
      return said(
        'No new commits verified on the checkout base. Check the branch and local history.'
      );
    if (range) parent = range.base;
    if (prior && prior.sha !== parent) return said(stopped);
    if (!reviewable({ command: title, reason: repo, cwd: branch, ms: 0 }) || /[\r\n]/.test(title))
      return said('Choose a short, plain pull request title.');
    const matcher = await openMatcher();
    if (
      (await matcher.judge([title, repo, branch].map((text) => ({ text })))).some((v) => v !== null)
    )
      return said('Your privacy rules blocked this request.');
    const parentBranch = tree?.parentBranch;
    if (parentBranch && (!validRef(parentBranch) || parentBranch.startsWith('refs/')))
      return said(stopped);
    // Only a continuation of this exact user request can reuse its publication decision.
    const source = turn.questionSource;
    const continuation = !!(
      prior?.auto &&
      prior.request &&
      source &&
      !source.stop?.aborted &&
      prior.request.line === source.line &&
      prior.request.session === session.id &&
      prior.step === step &&
      (!merges(step) || prior.sha === sha) &&
      prior.until > Date.now() &&
      (prior.state === 'created' || prior.state === 'failed') &&
      turn.mode === 'auto' &&
      !turn.teamWorker &&
      !turn.coordinating &&
      !turn.guest &&
      !work.typed.trim()
    );
    const auto =
      !replacing &&
      !turn.teamRun &&
      (!prior || prior.sha === sha || (prior.state === 'created' && step === 'create')) &&
      !usedPublication.has(turn) &&
      !guest &&
      gitHub &&
      !parentBranch &&
      !native &&
      session.preset?.mode === 'auto' &&
      session.preset.profile === profile &&
      (step === 'create' || step === 'merge') &&
      (continuation || directRequest(work.typed, merges(step)));
    // A single Auto request cannot authorize another revision in this turn.
    usedPublication.add(turn);
    const proposal: PullProposal = {
      kind: 'pull',
      folder,
      head: sha,
      target: parentBranch ?? prior?.base,
      current: async () =>
        !!(await valid()) &&
        (await github.origin(folder, true)) === repo &&
        (await checkout(folder)).branch === branch
    };
    if (!auto) {
      const call = openPermitCall({ scope: 'chat:' + chat, chat, where: 'A chat' }, [], true);
      try {
        const pullRequest: { suggested: PullStep; selected?: PullStep; service?: string } = {
          suggested:
            (replacing || recovering || (prior && prior.sha !== sha)) && merges(step)
              ? 'checks'
              : step,
          ...(!gitHub ? { service: host } : {})
        };
        const ok = await askLocal(
          call,
          bindProposal(
            {
              pullRequest,
              title: prior
                ? 'Update ' + reviewNumber(repo, prior.number) + '?'
                : 'Create a ' + noun + '?',
              detail: repo
            },
            proposal
          ),
          {
            Title: title,
            Branch: branch,
            Commit: sha,
            ...(recovering
              ? {
                  Watch:
                    'GitHub advanced since checks failed. Review the current base and choose whether to merge this revision.'
                }
              : {}),
            ...(replacing
              ? {
                  Watch:
                    'This push replaces the watch on ' +
                    reviewNumber(repo, replacing.number) +
                    '. Earlier merge permission ends. Choose a merge option now to allow this revision to merge.'
                }
              : {}),
            ...(range ? { Base: range.base, Commits: range.count, Files: range.paths } : {}),
            Destination: parentBranch ? repo + ' · ' + parentBranch : 'Default branch of ' + repo
          },
          signal
        );
        if (!ok || !pullRequest.selected) {
          if (!replacing && prior?.request)
            await (await import('./pull-watch.ts')).forgetRequest(chat, prior);
          return said('The request was declined or expired. Do not retry.');
        }
        step = pullRequest.selected;
        if (!gitHub && step === 'ci') return said(stopped);
      } finally {
        closePermitCall(call);
      }
    } else if (!(await logApproval(chat, `pull-request:${step}`, 'allowed', 'request', turn.agent)))
      return said('Could not save the approval.');
    return await withWatchLock(chat, async () => {
      const expected = await load(chat);
      if (!isDeepStrictEqual(watchScope(expected), watchScope(previous))) return said(stopped);
      const stillValid = async () =>
        isDeepStrictEqual(await load(chat), expected) &&
        (!continuation || (!source?.stop?.aborted && prior!.until > Date.now())) &&
        (await valid()) &&
        (!auto || ((await effectiveSession(chat)) as Session | null)?.preset?.mode === 'auto') &&
        (await checkout(folder).then((local) => local.branch === branch && local.parent === sha)) &&
        (await github.origin(folder, true)) === repo;
      if (!(await stillValid())) return said(stopped);
      let retireOldGrant = false;
      let installed = false;
      try {
        return await githubCall(
          chat,
          Buffer.byteLength(title + branch + repo),
          async () => {
            const account = await adapter.authStatus();
            const base = parentBranch ?? (await adapter.destination());
            if (prior) {
              if (prior.base !== base || prior.account !== account) return said(stopped);
              const view = await adapter.getChecks(prior);
              if (view.state !== 'OPEN' || !matchesReview(prior, view))
                return said(
                  'The PR closed or its branch, base or head changed. Check the PR before publishing.'
                );
            }
            if (base === branch || (!prior && !(await adapter.compareBase(base, parent))))
              return said(
                'The worktree includes earlier work outside this chat. If asked to update the checked-out PR, use pull_request update with its number. Never request tokens or push via commands.'
              );
            if (!(await stillValid()) || (await adapter.authStatus()) !== account)
              return said(stopped);
            // A phone reviewed a specific comparison. Never publish it against
            // a different destination, even if the original branch moved forward.
            const reviewed = proposal.approved;
            if (
              reviewed &&
              (base !== reviewed.target ||
                (await adapter.tip(base)) !== reviewed.oid ||
                !(await stillValid()))
            )
              return said(stopped);
            // A change of monitoring scope for the same revision needs no new push.
            if (sha !== prior?.sha) {
              phase = 'Could not confirm the push. Check the remote branch before retrying.';
              try {
                await adapter.updateReview(common, sha, branch, prior?.sha ?? '0'.repeat(40));
              } catch (error) {
                if (!replacing && !prior?.suspendedSha) throw error;
                if (!replacing) {
                  retireOldGrant = true;
                  throw error;
                }
                // Git can lose the reply after the host accepts the push. Never retry it.
                retireOldGrant = true;
                if (!(await stillValid()) || (await adapter.authStatus()) !== account)
                  return said(phase);
                const tip = await adapter.tip(branch);
                if (tip === replacing.sha) {
                  const view = await adapter.getChecks(replacing);
                  if (
                    view.state === 'OPEN' &&
                    matchesReview(replacing, view) &&
                    (await adapter.authStatus()) === account &&
                    (await stillValid())
                  ) {
                    retireOldGrant = false;
                    return said('The push failed. The original watch is still active.');
                  }
                }
                if (tip !== sha) return said(phase);
              }
              retireOldGrant = true;
              phase = 'Branch pushed. Check the review before retrying.';
              for (const id of publishing) recordPublished(id);
              if (!(await stillValid()) || (await adapter.authStatus()) !== account)
                return said('Branch pushed. ' + stopped);
              if (prior) {
                const updated = { ...prior, sha };
                const view = await adapter.getChecks(updated);
                if (view.state !== 'OPEN' || !matchesReview(updated, view)) return said(phase);
              }
            }
            const number = prior?.number ?? (await adapter.createReview(branch, base, sha, title));
            phase = reviewNumber(repo, number) + ' exists. Monitoring could not start.';
            if (!(await stillValid()) || (await adapter.authStatus()) !== account)
              return said(
                phase +
                  (host === 'GitHub' && !guest
                    ? ' Check the GitHub CLI login in Folder settings > CLI access.'
                    : ' Check your ' + host + ' CLI login.')
              );
            const previousRepair =
              source &&
              saved?.repairSource?.line === source.line &&
              saved.number === number &&
              saved.repo === repo
                ? saved.repairSource
                : undefined;
            const parentRun =
              turn.teamRun ??
              (previousRepair?.session === session.id ? previousRepair.parentRun : undefined);
            installed = await replaceWatch(chat, expected, {
              repo,
              number,
              branch,
              sha,
              base,
              account,
              auto,

              ...(source &&
                step !== 'create' && {
                  repairSource: {
                    line: source.line,
                    ...(parentRun && { parentRun }),
                    session: session.id,
                    attempts: previousRepair?.attempts ?? 0
                  },
                  ...(saved?.sha === sha &&
                    saved.repairSource?.line === source.line && { repair: saved.repair })
                }),
              ...(auto && source && { request: { line: source.line, session: session.id } }),
              ...(guest ? { reviewedOnGuest: true as const } : {}),
              profile,
              step,
              merge: merges(step),
              ...(reviewed ? { reviewedBase: reviewed.oid } : {}),
              state: step === 'create' ? 'created' : 'waiting',
              until: continuation ? prior!.until : Date.now() + 86400000
            });
            if (!installed) return said(phase);
            if (replacing) record('chat.pull', { outcome: 'replaced' });
            await linkPull(chat, {
              repo,
              number,
              sha,
              kind: 'published',
              title,
              state: step === 'create' ? 'created' : 'waiting'
            }).catch(() => {
              work.macCommand?.decision('Could not keep a separate link to the PR.');
            });
            const text =
              reviewNumber(repo, number) +
              ' on ' +
              host +
              '. ' +
              {
                create: 'Leave the review open without monitoring.',
                checks: 'Watching checks only.',
                merge: 'Watching to merge when green.',
                ci: 'Watching to merge when green and monitor post-merge CI.'
              }[step];
            work.macCommand?.decision(text);
            return actionResult(
              text +
                ' ' +
                reviewURL(repo, number) +
                (step === 'create'
                  ? ' Do not poll or merge.'
                  : ' Uuli checks in the background for up to 24 hours. Do not poll or wait in chat.'),
              'changed'
            );
          },
          repo
        );
      } finally {
        // Never leave a merge grant on a moved or unverifiable head.
        if (retireOldGrant && !installed && (replacing || expected?.suspendedSha) && expected)
          await replaceWatch(chat, expected, {
            ...expected,
            state: 'changed',
            suspendedSha: undefined,
            merge: false,
            request: undefined
          });
      }
    });
  } catch {
    record('chat.pull', { outcome: 'error' }, 'warn');
    return said(
      phase +
        (host === 'GitHub' && !guest
          ? ' Check the GitHub CLI login in Folder settings > CLI access.'
          : ' Check your ' + host + ' CLI login.')
    );
  } finally {
    busy.delete(chat);
  }
}

async function updateCheckedOut(
  turn: LiveTurn,
  context: {
    chat: string;
    repo: string;
    number: number;
    branch: string;
    folder: string;
    common: string;
    sha: string;
    history: ReturnType<typeof steps>;
    profile: string;
    valid: () => Promise<boolean | undefined>;
    signal: AbortSignal;
  }
) {
  const { chat, repo, number, branch, folder, common, sha, history, profile, valid, signal } =
    context;
  const work = turn.write!;
  const decision = work.macCommand!.decision;
  const checkedOut = (p: LinkedPull) =>
    p.kind === 'checkout' && p.repo === repo && p.number === number;
  const all = await pullLinks(chat);
  const original = all.find(checkedOut);
  if (!original || !/^[a-f0-9]{40}$/.test(original.sha))
    return said(
      'This chat did not check out that PR. Ask which checked-out PR to update. Do not push or request a token.'
    );
  const expected = original.sha;
  if (sha === expected) return said('No new committed changes to push.');
  const ids: string[] = [];
  let cursor = sha;
  for (const item of history) {
    if (item.commit?.sha !== cursor) continue;
    if (item.published) break;
    ids.push(item.id);
    cursor = item.commit.parent;
    if (cursor === expected) break;
  }
  const range = turn.native ? await nativeRange(folder, sha, expected) : undefined;
  if ((turn.native ? !range : cursor !== expected) || !(await valid()))
    return said(
      'Only commits by this chat directly on the checked-out PR can be pushed. Ask whether to review local history or keep the changes local.'
    );
  if (reviewedUpdates.has(turn))
    return said('Already handled an update request this turn. Do not retry.');
  reviewedUpdates.add(turn);
  const matcher = await openMatcher();
  if ((await matcher.judge([{ text: repo }])).some((v) => v !== null))
    return said('Your privacy rules blocked the GitHub request.');
  const bytes = Buffer.byteLength(repo + number + sha);
  const read = () =>
    githubCall(chat, bytes, async () => ({
      user: await github.signedInUser(),
      target: await github.updateTarget(repo, number)
    }));
  // Keep recovery inside the same live question and privacy gates as provider questions.
  const recover = async (
    why: string,
    options: { follow?: boolean; uncertain?: boolean } = {}
  ): Promise<LiveRead | null> => {
    if (!(await valid())) return said(stopped);
    const choice = await recovery(turn, number, signal, why, options);
    if (choice === 'separate') return null;
    if (choice !== 'review') return choice;
    const reviewOnly = ' Review only. Do not edit, push, merge or request tokens.';
    if (!(await valid())) return said(stopped);
    const info = await read().catch(() => null);
    if (!info?.target)
      return said(
        why +
          ' No open same-repository branch with push access could be verified. Check the linked PR and active CLI account.' +
          reviewOnly
      );
    const head = info.target.sha;
    if (head === sha) return said('GitHub already shows the local commit on this PR.' + reviewOnly);
    if (head === expected)
      return said(
        'The PR still points to the original commit. Review the local changes with git diff ' +
          expected +
          ' HEAD.' +
          reviewOnly
      );
    const active = await effectiveSession(chat);
    if (active?.fetchesFine && (await valid())) {
      const fetched = await githubCall(chat, bytes, () =>
        github.fetchPull(common, repo, number)
      ).catch(() => null);
      if (fetched === head)
        return said(
          'Compare ' +
            expected +
            ' to ' +
            head +
            ' using git diff in the sandbox. The remote objects are available locally. Summarize overlap with local changes.' +
            reviewOnly
        );
    }
    return said(
      'The PR has moved to ' +
        head +
        '. The updated files could not be fetched. Explain how to enable Git downloads.' +
        reviewOnly
    );
  };
  const pause = async (why: string, uncertain = false) =>
    (await recover(why, { uncertain })) ?? said(stopped);
  const first = await read().catch(() => null);
  if (!first)
    return pause(
      'Uuli couldn’t verify your GitHub CLI login or repository access. Check Folder settings > CLI access.'
    );
  const { user, target } = first;
  const request = work.directPush ?? '';
  const explicit =
    !turn.native &&
    turn.mode === 'auto' &&
    work.session?.preset?.mode === 'auto' &&
    work.session.preset.profile === profile &&
    directUpdate(request, number, all.length === 1);
  const current = async () => {
    const active: Session | null = await effectiveSession(chat);
    const local = await checkout(folder);
    const latest = await pullLinks(chat);
    return (
      (!explicit ||
        (active?.preset?.mode === 'auto' &&
          active.preset.profile === profile &&
          (latest.length === 1 || directUpdate(request, number, false)))) &&
      latest.some((p) => checkedOut(p) && p.sha === expected) &&
      local.parent === sha &&
      local.branch === branch &&
      (await github.origin(folder)) === repo &&
      (await valid())
    );
  };
  if (!(await current())) return pause('The local commit or checkout changed.');
  if (!target) return pause('The PR is closed, comes from a fork or has an unsupported branch.');
  if (
    !reviewable({ command: target.branch, reason: repo, cwd: branch, ms: 0 }) ||
    (await matcher.judge([{ text: target.branch }, { text: user.login }])).some((v) => v !== null)
  )
    return said('Your privacy rules blocked the GitHub request.');

  const separate = target.sha !== expected;
  if (separate) {
    const ahead = await githubCall(chat, bytes, () =>
      github.compareBase(repo, target.sha, expected)
    ).catch(() => false);
    const result = await recover('The PR changed since checkout.', { follow: ahead });
    if (result) return result;
  }
  const destination = separate ? branch + '-followup-' + sha.slice(0, 10) : target.branch;
  const title = 'Follow-up to PR #' + number;
  const auto = explicit && !separate;
  const proposal: PullProposal = {
    kind: 'pull',
    folder,
    head: sha,
    target: separate ? target.branch : target.baseRef,
    current: async () => !!(await current())
  };
  if (!(await current())) return pause('The local commit or checkout changed.');
  if (auto) {
    if (!(await logApproval(chat, 'update-pr', 'allowed', 'request', turn.agent)))
      return said('Could not save the approval. Nothing was pushed.');
  } else {
    const call = openPermitCall({ scope: 'chat:' + chat, chat, where: 'A chat' }, [], true);
    try {
      const ok = await askLocal(
        call,
        bindProposal(
          {
            preview: 'update-pr',
            title: separate ? 'Open a separate PR?' : 'Push changes to PR #' + number + '?',
            detail: separate
              ? 'Push a new branch for review against the PR branch. The original stays unchanged. GitHub may run checks.'
              : 'Use your GitHub CLI account to update this branch. GitHub may run checks. Uuli will leave the PR open.'
          },
          proposal
        ),
        {
          Repository: repo,
          Account: '@' + user.login,
          Branch: destination,
          ...(separate ? { Title: title, Base: target.branch } : {}),
          'Current PR head': target.sha,
          'New head': sha,
          Commits: range?.count ?? String(ids.length),
          ...(range ? { Files: range.paths } : {})
        },
        signal
      );
      if (!ok) return said('Request declined or expired. Nothing was pushed. Do not retry.');
    } finally {
      closePermitCall(call);
    }
  }
  decision(
    (auto ? 'Auto approved' : 'You approved') +
      ' pushing ' +
      sha.slice(0, 10) +
      (separate ? ' as a separate follow-up to ' : ' to ') +
      repo +
      ' PR #' +
      number +
      '.'
  );
  const latest = await read().catch(() => null);
  if (!(await current())) return pause('The local commit or checkout changed.');
  if (
    !latest ||
    latest.user.id !== user.id ||
    latest.target?.branch !== target.branch ||
    latest.target.sha !== target.sha ||
    (proposal.approved &&
      (proposal.approved.target !== (separate ? latest.target.branch : latest.target.baseRef) ||
        proposal.approved.oid !== (separate ? latest.target.sha : latest.target.baseSha)))
  )
    return pause('The GitHub account or destination changed during review.');
  let pushed = false;
  try {
    return await githubCall(chat, bytes, async () => {
      await withWatchLock(chat, async () => {
        if (!(await current()) || (await github.account()) !== user.id || !(await valid())) return;
        await github.push(common, repo, sha, destination, separate ? '0'.repeat(40) : expected);
        pushed = true;
      });
      if (!pushed) return pause('The account, watch or checkout changed just before the push.');
      for (const id of ids) recordPublished(id);
      const after = await github.updateTarget(repo, number);
      if (
        after?.branch !== target.branch ||
        after.sha !== (separate ? target.sha : sha) ||
        !(await current())
      )
        return pause('Push succeeded but the PR changed.', true);
      if (separate && (await github.account()) !== user.id)
        return said('Pushed the new branch. Sign-in changed before opening the PR.');
      const linkedNumber = separate
        ? await github.openPull(repo, destination, target.branch, sha, title)
        : number;
      await linkPull(chat, {
        repo,
        number: linkedNumber,
        sha,
        kind: separate ? 'published' : 'checkout',
        ...(separate ? { title, state: 'created' as const } : {})
      });
      const receipt =
        (separate
          ? 'Opened follow-up PR #' + linkedNumber
          : 'Pushed ' + sha.slice(0, 10) + ' to PR #' + number) + ' on GitHub.';
      decision(receipt);
      return actionResult(
        receipt +
          ' https://github.com/' +
          repo +
          '/pull/' +
          linkedNumber +
          ' Leave the PR open. Do not merge.',
        'changed'
      );
    });
  } catch {
    return pause(
      pushed
        ? 'The push succeeded but the PR could not be confirmed.'
        : 'GitHub did not confirm the push.',
      true
    );
  }
}

async function recovery(
  turn: LiveTurn,
  number: number,
  signal: AbortSignal,
  why: string,
  { follow: separate, uncertain }: { follow?: boolean; uncertain?: boolean }
): Promise<LiveRead | 'review' | 'separate'> {
  const review = 'Review the latest changes';
  const follow = 'Open a separate PR';
  const local = uncertain ? 'Leave it here' : 'Keep changes local';
  const question = 'PR #' + number + '. ' + why + ' What would you like to do?';
  if (!turn.ask) return said(question + ' Ask the user before continuing. Do not push.');
  const answer = (
    await turn.ask(
      [
        {
          id: 'pull-recovery',
          question,
          multiple: false,
          choices: [
            { label: review, description: 'Check what changed without editing files or pushing.' },
            ...(separate
              ? [
                  {
                    label: follow,
                    description:
                      'Review a new PR against the updated branch. Keep the original PR intact.'
                  }
                ]
              : []),
            { label: local, description: 'Leave your worktree as it is.' }
          ]
        }
      ],
      signal
    )
  )?.[0]?.[0];
  if (!answer || signal.aborted || answer === local)
    return said('Leave the worktree as it is. Do not retry or push.');
  if (separate && answer === follow) return 'separate' as const;
  if (answer === review) return 'review';
  return {
    ...said('Follow the user’s reply. Do not treat it as authorization to publish.'),
    heading: 'Your answer',
    lines: [{ cite: 'chat' as const, text: answer, mine: true }]
  };
}

export async function planPulls(
  turn: LiveTurn,
  items: import('../../chats/resources.ts').PlannedPull[]
) {
  const chat = turn.chat;
  if (!chat || turn.write?.chat !== chat || turn.access?.privateMode || turn.mode === 'plan')
    return said('PR planning is unavailable here.');
  const matcher = await openMatcher();
  if (
    new Set(items.map((i) => i.title)).size !== items.length ||
    items.some((i) => /[\x00-\x1f]/.test(i.title)) ||
    (items.length &&
      (await matcher.judge(items.map(({ title }) => ({ text: title })))).some((v) => v !== null))
  )
    return said('Use distinct, short, plain PR titles.');
  try {
    await (await memory()).setSetting('pull-plan:' + chat, items);
    record('chat.pull', { outcome: 'planned' });
    return said('Saved the PR plan for this chat. No publication or merge authorized.');
  } catch {
    record('chat.pull', { outcome: 'planFailed' });
    return said('Could not save the PR plan.');
  }
}

export async function pullStatus(chat: string) {
  const job = await load(chat);
  if (!job) {
    const numbers = (await pullLinks(chat))
      .filter((p) => p.kind === 'checkout' && Number.isSafeInteger(p.number))
      .map((p) => '#' + p.number);
    if (numbers.length)
      return said(
        'Checked out in this chat: PR ' +
          numbers.join(', ') +
          '. To push requested commits, use pull_request update with the PR number. Uuli uses the signed-in GitHub CLI.'
      );
  }
  return said(
    job
      ? reviewNumber(job.repo, job.number) +
          '. ' +
          pullLabels[job.state] +
          '. ' +
          pullProgress({ ...job, retryAt: job.errors ? job.retryAt : undefined }) +
          (job.failedCount && job.repair === 'blocked' ? ' ' + repairMessage(job) : '')
      : 'No pull request tracked for this chat.'
  );
}
