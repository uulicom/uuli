import { settledPull } from '#lib/chats/pull-status.ts';
import { desktopBoxAvailable } from '#lib/server/live/desktop-box.ts';
import { approvedRepoConfig } from '#lib/server/repo-config.ts';
import { developerStatus } from '#lib/server/ai/developer-status.ts';
import { macCommandsAvailable } from '#lib/server/live/mac-command.ts';
import { isSelection } from '#lib/server/live/checkout-review.ts';
import { compatibleCheckout } from '#lib/chats/checkout.ts';
import { previewRows, stopPreview, workerPreviewPort } from '#lib/server/live/dev-server.ts';
import { endReview } from '#lib/end-review.ts';
import { effectiveSession } from '#lib/server/live/mode.ts';
import { chatChoiceKey } from '#lib/server/chat-models.ts';
import { faster, type ChatChoice } from '#lib/chats/models.ts';
import { setPreset } from '#lib/server/live/session.ts';
import { logApproval } from '#lib/server/approval-history.ts';
import { finishWorkRequest, workRequest } from '#lib/server/live/work-wait.ts';
import { keepCardAction } from '#lib/server/chat-actions.ts';
import { error, json } from '@sveltejs/kit';
import { record } from '#lib/server/diagnostics.ts';
import type { AccessChoice } from '@uuli/contract';
import { memory } from '@uuli/memory';
import { continueTurn, getChat, waiting } from '#lib/server/chats.ts';
import { readHome } from '#lib/server/homes.ts';
import { isolateByDefault, projectKey, treeKey } from '#lib/server/folder-defaults.ts';
import {
  beginWork,
  switchWorktree,
  branchChoices,
  reviewCheckout,
  checkoutGuidance,
  linked,
  reviewRemoval,
  removeWorktree,
  preferredBase,
  type Worktree
} from '#lib/server/live/worktree.ts';
import { addable } from '#lib/server/live/write-scope.ts';
import { boxMissing } from '#lib/server/live/box.ts';
import { addItem, newSet, saveSet, sessionFiles } from '#lib/server/live/changes.ts';
import { commitFiles, COMMIT_WORDS } from '#lib/server/live/commit.ts';
import { available } from '@uuli/platform';
import { installsOn } from '#lib/server/live/installs.ts';
import { shown } from '#lib/server/live/scope.ts';
import {
  clearOffers,
  offersOf,
  offerAnswer,
  pendingGrant,
  takeGrant,
  purposeOf,
  sessionOf,
  renewSession,
  setSessionConnectors,
  setCommandsFine,
  setSessionSaving,
  setCommitsFine,
  setFetchesFine,
  stopSession
} from '#lib/server/live/session.ts';

/**
 * A chat's work (docs/decisions/2026-12-07_uuli-writes-on-the-mac.md): its work session and the
 * repos offered for one. Each answer's change sets, with their one-time Apply codes, come with the
 * answer in the chat read (`/api/chats/<id>`), never from here.
 */
async function viewOf(chat: string, ending = false, latest?: string) {
  const answerId = !waiting(chat).thinking ? latest : undefined;
  const session: import('#lib/server/live/session.ts').Session | null =
    await effectiveSession(chat);
  const home = readHome();
  const mem = await memory();
  const access = await mem.getSetting<AccessChoice>('access');
  const offers = offersOf(chat);
  const saved =
    !session && access?.liveReads && access.liveWrites && !access.privateMode
      ? await mem.getSetting<Worktree>(treeKey(chat))
      : null;
  const project =
    !session && access?.liveReads && access.liveWrites && !access.privateMode
      ? await mem.getSetting<string>(projectKey(chat))
      : null;
  const root = project ?? saved?.source;
  const repo = root ? addable(root, access) : null;
  const suggested = repo?.ok && repo.kind === 'code' ? repo.path : null;
  const isolated =
    !session && (suggested || offers.length) ? await isolateByDefault(chat, 'review') : false;
  const choice = !session ? await mem.getSetting<ChatChoice>(chatChoiceKey(chat)) : null;
  const watch = saved ? await (await import('#lib/server/live/pull-watch.ts')).load(chat) : null;
  const option = async (path: string) => {
    const tips: { local?: string; main?: string } = {};
    const resume = saved?.source === path && linked(saved) ? saved.branch : null;
    return {
      chat,
      tips,
      preferredBranch:
        project &&
        suggested === path &&
        isolated &&
        access?.liveReads &&
        access.liveWrites &&
        !access.privateMode
          ? (await approvedRepoConfig(project))?.worktree?.baseBranch
          : undefined,
      mode: choice?.mode,
      purpose: purposeOf(chat, path),
      previews: macCommandsAvailable() || desktopBoxAvailable(),
      downloads: available('live-commands') && installsOn(access),
      path,
      requestId: workRequest(chat, 'start', path),
      answerId: offerAnswer(chat, path) === answerId ? answerId : undefined,
      shown: shown(path, home),
      isolated,
      base:
        access?.liveReads && access.liveWrites && !access.privateMode
          ? await preferredBase(path, access, tips)
          : 'head',
      resume,
      resumeSettled: !!(resume && watch?.branch === resume && settledPull(watch.state)),
      resumeUnavailable: saved?.source === path && !resume ? shown(saved!.folder, home) : undefined
    };
  };
  // An offer arrives while the provider is still answering. Auto can only start
  // after that answer finishes. Publish the card if the handoff actually waits
  // for the user, or leave it available after an interrupted handoff.
  // A new tree can already appear resumable before its session is registered.
  const projectOption = suggested ? await option(suggested) : null;
  const preparing =
    projectOption &&
    offers.includes(projectOption.path) &&
    choice?.mode === 'auto' &&
    choice.autoProject === projectOption.shown &&
    !projectOption.requestId &&
    waiting(chat).thinking
      ? projectOption.path
      : null;
  const pending = session && pendingGrant(chat, session, answerId);
  const grant =
    access?.liveReads &&
    access.liveWrites &&
    !access.privateMode &&
    pending &&
    (pending.kind === 'commitsFine' ||
      (!boxMissing() &&
        (pending.kind === 'commandsFine' || (session?.commandsFine && installsOn(access)))))
      ? pending
      : undefined;
  const ready =
    session &&
    (!session.preset?.native || (access?.liveReads && access.liveWrites && !access.privateMode))
      ? await sessionFiles(
          session,
          'review',
          !!(
            ending &&
            !session.worktree &&
            access?.liveReads &&
            access.liveWrites &&
            !access.privateMode
          )
        )
      : null;
  const cleanup =
    ending && session?.worktree
      ? waiting(chat).thinking
        ? { reason: 'Finish or stop the answer before cleaning up this worktree.' }
        : await reviewRemoval(session)
      : undefined;
  return {
    session: session && {
      requestId: workRequest(chat, 'commands', session.id),
      grant,
      id: session.id,
      base: session.worktree?.initial
        ? (session.worktree.base === 'main'
            ? 'origin/main'
            : session.worktree.base === 'local'
              ? 'main'
              : (session.worktree.baseRef ?? 'Commit')) +
          ' @ ' +
          session.worktree.initial.slice(0, 10)
        : undefined,
      services:
        session.connectors !== false && session.preset?.native
          ? developerStatus(session.id, session.preset.profile)
          : undefined,
      native: session.preset?.native
        ? 'Native tools'
        : session.preset?.mode === 'auto' && session.preset.native !== false
          ? 'Auto · pending review'
          : 'Managed tools',
      connectors: session.connectors !== false,
      commandsFine: session.commandsFine === true,
      fileSaving: session.fileSaving ?? 'default',
      folder: session.shown,
      absolutePath:
        session.worktree && access?.liveReads && access.liveWrites && !access.privateMode
          ? session.folder
          : undefined,
      isolated: !!session.worktree,
      freshBase:
        session.worktree && access?.liveReads && access.liveWrites && !access.privateMode
          ? await preferredBase(session.worktree.source, access)
          : undefined,
      cleanup,
      endReview: ending ? endReview(cleanup, ready?.counts) : undefined,
      ends: session.ends,
      developerSession: !!session.developerSession,
      checks: session.checks.map((c) => c.name),
      commitsFine: session.commitsFine,
      // Package downloads in this session, and whether the switch allows them at all.
      fetchesFine: session.fetchesFine ?? null,
      fetches: available('live-commands') && installsOn(access),
      commands: boxMissing() === null,
      branch: ready?.branch ?? '',
      files: ready?.files ?? [],
      review: ready?.review,
      excluded: ready?.excluded ?? 0,
      exclusions: ready?.exclusions ?? [],
      unavailable: ready?.unavailable,
      blocked: ready?.blocked
    },
    offers: await Promise.all(offers.filter((path) => path !== preparing).map(option)),
    project: preparing ? null : projectOption
  };
}

/** The chat's work session and offers. */
export async function GET({ params, url }) {
  const chat = await getChat(params.id);
  if (!chat) error(404);
  const last = chat.messages.at(-1);
  return json(
    await viewOf(
      params.id,
      url?.searchParams.get('ending') === '1',
      last?.role === 'uuli' && !last.failed && !last.trail?.stopped ? last.id : undefined
    )
  );
}

/**
 * { start: folder }: a work session in that repo for this chat, on the user's click.
 * { stop: true, session }: ends that session. Cleanup requires a fresh token specific to the chosen action.
 * { commitsFine: boolean }: the standing yes for commits, on or off. { fetchesFine: boolean }: package downloads in the session.
 * { notNow: true }: drops the offers. { commit, files, review }: commits the selection from this
 * session, on the user's click. Every answer carries the work as it is after the click (`view`), so
 * the bar needs no second read.
 */
export async function POST({ params, request }) {
  const body = (await request.json()) as Record<string, unknown>;
  if (body.terminalEnd === 'ended' || body.terminalEnd === 'failed') {
    record('chat.terminalEnd', { outcome: body.terminalEnd });
    return json({ ok: true });
  }
  if (typeof body.endTerminal === 'string') {
    const { terminalEndGrant } = await import('#lib/server/sign-in.ts');
    const grant = terminalEndGrant(params.id, body.endTerminal);
    if (!grant) error(403);
    return json(grant, { headers: { 'cache-control': 'no-store' } });
  }
  if (body.terminal === true) {
    const { terminalScope, actionRequest } = await import('#lib/server/live/terminal.ts');
    const task = actionRequest.optional().safeParse(body.projectAction);
    if (!task.success) error(400);
    const grant =
      typeof body.session === 'string' &&
      (body.original === undefined || typeof body.original === 'string')
        ? await terminalScope(
            params.id,
            body.session,
            body.original,
            task.data,
            body.openTerminal === true
          )
        : null;
    if (!grant || grant === 'unavailable') {
      record('chat.worktreeOpen', { outcome: 'stale' });
      if (grant === 'unavailable') error(409, 'This worktree is no longer available.');
      error(403, 'Check this chat’s project and file access.');
    }
    if ('recovery' in grant) record('chat.worktreeOpen', { outcome: 'stale' });
    return json(grant, { headers: { 'cache-control': 'no-store' } });
  }
  if (body.terminalOutcome === 'opened' || body.terminalOutcome === 'failed') {
    record('chat.worktreeOpen', { outcome: body.terminalOutcome });
    return json({ ok: true });
  }
  const chat = await getChat(params.id);
  if (!chat) error(404);
  if (body.workspace !== undefined) {
    const { remoteHost } = await import('#lib/server/hosts/ssh-transport.ts');
    if (await remoteHost(params.id).catch(() => true))
      error(409, 'Switch to this computer to manage local worktrees.');
    const { workspaceRequest } = await import('#lib/server/live/workspace-group.ts');
    return json(
      await workspaceRequest(
        params.id,
        body.workspace,
        (id) => !!waiting(id).thinking,
        request.signal
      ),
      { headers: { 'cache-control': 'no-store' } }
    );
  }
  const last = chat.messages.at(-1);
  const line = last?.id;
  const latest =
    last?.role === 'uuli' && !last.failed && !last.trail?.stopped && !waiting(params.id).thinking
      ? line
      : undefined;
  if (
    typeof body.pull === 'number' &&
    typeof body.sha === 'string' &&
    typeof body.state === 'string'
  ) {
    const { reviewsAvailable, stopWatch } = await import('#lib/server/live/pull-watch.ts');
    if (!reviewsAvailable()) return json({ ok: false });
    return json({ ok: await stopWatch(params.id, body.pull, body.sha, body.state) });
  }
  if (typeof body.reviewChanges === 'string') {
    const source = body.reviewChanges;
    const view = await viewOf(params.id);
    const offer =
      view.offers.find((o) => o.path === source) ??
      (view.project?.path === source ? view.project : undefined);
    if (
      !offer ||
      offer.purpose === 'checkout-pr' ||
      (body.resumeBranch !== undefined &&
        (typeof body.resumeBranch !== 'string' || offer.resume !== body.resumeBranch))
    )
      error(400);
    const review = await reviewCheckout(params.id, source, body.resumeBranch);
    return json(
      { review, message: review ? undefined : await checkoutGuidance() },
      { headers: { 'cache-control': 'no-store' } }
    );
  }
  if (typeof body.branches === 'string') {
    const view = await viewOf(params.id);
    const source = body.branches;
    if (!view.offers.some((o) => o.path === source) && view.project?.path !== source) error(400);
    return json({ branches: await branchChoices(source) });
  }
  if (typeof body.worktreeTool === 'string') {
    const s = await effectiveSession(params.id);
    if (!s?.worktree || s.id !== body.session) {
      record('chat.worktreeOpen', { outcome: 'stale' });
      return json({ ok: false });
    }
    const { worktreeTool } = await import('#lib/server/live/worktree-tools.ts');
    const result = await worktreeTool(s.worktree, body.worktreeTool);
    record('chat.worktreeOpen', { outcome: result.ok ? 'opened' : 'failed' });
    return json(result);
  }
  if (body.checkoutFile === true) {
    const { checkoutFile } = await import('#lib/server/live/checkout-file.ts');
    const summary = chat.messages.find((m) => m.id === body.message && m.role === 'uuli')?.trail
      ?.checkout;
    return json(await checkoutFile(params.id, body, () => !!waiting(params.id).thinking, summary), {
      headers: { 'cache-control': 'no-store' }
    });
  }
  if (body.viewDiff === true) {
    const { reviewDiff } = await import('#lib/server/live/commit-message.ts');
    return json(await reviewDiff(params.id, body));
  }
  if (typeof body.previewOutput === 'string') {
    if (body.action === 'stop' && typeof body.session === 'string') {
      const { stopListedPreview } = await import('#lib/server/live/resources.ts');
      if (await stopListedPreview(params.id, body.session, body.previewOutput))
        return json({ ok: true });
    }
    const current = sessionOf(params.id);
    if (
      !(macCommandsAvailable() || desktopBoxAvailable()) ||
      !current ||
      current.id !== body.session
    )
      return json({ ok: false });
    const { previewOutput } = await import('#lib/server/live/dev-server.ts');
    const result = previewOutput(
      params.id,
      current.id,
      body.previewOutput,
      body.action === 'stop' || body.action === 'dismiss' || body.action === 'tail'
        ? body.action
        : undefined,
      typeof body.lastEventSeq === 'number'
        ? body.lastEventSeq
        : typeof body.revision === 'number'
          ? body.revision
          : undefined
    );
    return json(result ?? { ok: false }, { headers: { 'cache-control': 'no-store' } });
  }
  if (typeof body.previewNotice === 'string' || typeof body.restartPreview === 'string') {
    if (!(macCommandsAvailable() || desktopBoxAvailable())) return json({ ok: false });
    const session = await effectiveSession(params.id);
    if (!session?.worktree || session.id !== body.session) return json({ ok: false });
    const { retryPreview, dismissPreview, restartFromLogs } =
      await import('#lib/server/live/dev-server.ts');
    if (body.dismiss === true && typeof body.previewNotice === 'string')
      return json({ ok: dismissPreview(params.id, session.id, body.previewNotice) });
    const { chatAgent } = await import('#lib/server/chat-models.ts');
    const { supportsAuto } = await import('#lib/chats/models.ts');
    const { sharingSignal } = await import('#lib/server/mcp-grants.ts');
    const { toolsAllowed } = await import('#lib/server/agent-tools.ts');
    const { openTurn, closeTurn, enableCredentialRequests } =
      await import('#lib/server/live/turn.ts');
    const target = await chatAgent(params.id);
    if (!target || target.pick?.mode === 'plan' || !supportsAuto(target.agent.cli))
      return json({
        ok: false,
        message: 'Choose a chat mode that allows commands to restart this preview.'
      });
    const access = await (await memory()).getSetting<AccessChoice>('access');
    const signal = AbortSignal.any([request.signal, sharingSignal()]);
    const turn = openTurn({
      agent: target.agent,
      mode: target.pick?.mode,
      access,
      chat: params.id,
      signal,
      firstLine: 1,
      now: new Date()
    });
    if (!turn) return json({ ok: false });
    try {
      if (turn.write?.session?.id !== session.id) return json({ ok: false });
      turn.write.canPreview = true;
      turn.write.macCommand = { signal, decision: () => {} };
      enableCredentialRequests(turn, signal, await toolsAllowed(true));
      const result =
        typeof body.restartPreview === 'string'
          ? await restartFromLogs(turn, body.restartPreview)
          : await retryPreview(
              turn,
              typeof body.previewNotice === 'string' ? body.previewNotice : ''
            );
      return json({ ok: result.actionOutcome === 'changed', message: result.notes.join(' ') });
    } finally {
      closeTurn(turn);
    }
  }
  if (body.openPreview === true) {
    if (!(macCommandsAvailable() || desktopBoxAvailable())) return json({ ok: false });
    const session = await effectiveSession(params.id);
    if (
      session?.worktree &&
      session.id === body.session &&
      typeof body.port === 'number' &&
      typeof body.token === 'string' &&
      (session.commandsFine || workerPreviewPort(session.id, body.port, body.token))
    ) {
      const { openPreview } = await import('#lib/server/live/preview-browser.ts');
      const row = previewRows().find(
        (r) =>
          r.chat === params.id &&
          r.session === session.id &&
          r.port === body.port &&
          r.token === body.token
      );
      if (row?.ready && (await logApproval(params.id, 'open-preview', 'allowed'))) {
        const ok = await openPreview(
          session.id,
          row.port,
          row.token,
          row.browser ?? 'Default',
          undefined,
          async () => {
            const current = await effectiveSession(params.id);
            return (
              (macCommandsAvailable() || desktopBoxAvailable()) &&
              current?.id === session.id &&
              current.folder === session.folder &&
              current.worktree?.source === session.worktree?.source &&
              (!!current.commandsFine || workerPreviewPort(session.id, row.port, row.token))
            );
          },
          typeof body.previewPath === 'string' ? body.previewPath : undefined
        );
        return json({ ok });
      }
    }
    return json({ ok: false });
  }
  if (body.renew === true) {
    const access = await (await memory()).getSetting<AccessChoice>('access');
    const ok =
      !!access?.liveReads &&
      !!access.liveWrites &&
      !access.privateMode &&
      typeof body.session === 'string' &&
      typeof body.ends === 'string' &&
      renewSession(params.id, body.session, body.ends);
    if (ok) await logApproval(params.id, 'renew-work-session', 'allowed', 'session');
    return json({
      ok,
      ...(!ok ? { message: 'Could not renew. Check the current session and file access.' } : {}),
      view: await viewOf(params.id)
    });
  }
  if (typeof body.dismissGrant === 'string') {
    const session = await effectiveSession(params.id);
    const grant = session && pendingGrant(params.id, session, latest);
    if (!grant || grant.session !== body.session || grant.answerId !== body.dismissGrant)
      return json({ ok: false, message: 'This request has ended.' });
    takeGrant(params.id, grant.session, grant.kind);
    const category = {
      commandsFine: 'commands',
      fetchesFine: 'downloads',
      commitsFine: 'commit'
    } as const;
    await logApproval(params.id, category[grant.kind], 'declined', 'session');
    return json({ ok: true, view: await viewOf(params.id, false, latest) });
  }
  const { receipt, grant, ...done } = await change(params.id, body, request.signal);
  if (typeof body.commit === 'string')
    record('chat.commitSelection', {
      outcome: done.ok ? 'committed' : done.message === COMMIT_WORDS.stale ? 'stale' : 'refused'
    });
  if (done.ok) {
    const log = (
      category: Parameters<typeof logApproval>[1],
      decision: Parameters<typeof logApproval>[2] = 'allowed',
      scope: Parameters<typeof logApproval>[3] = 'session'
    ) => logApproval(params.id, category, decision, scope);
    if (typeof body.start === 'string' || body.switchWorktree === true) {
      await log('work-session');
      const session = await effectiveSession(params.id);
      if (session?.fetchesFine) await log('downloads');
      if (session?.commandsFine) await log('commands');
      if (session?.fileSaving === 'auto') await log('file-saving');
    } else if (body.stop === true) {
      await log('work-session', 'revoked');
      if (body.trash !== undefined) await log('trash-worktree', 'allowed', 'once');
      if (body.deletePermanently !== undefined) await log('delete-worktree', 'allowed', 'once');
    } else if (body.skipCommands === true) await log('commands', 'declined');
    else if (body.notNow === true) await log('work-session', 'declined');
    else if (typeof body.fileSaving === 'string')
      await log('file-saving', body.fileSaving === 'auto' ? 'allowed' : 'revoked');
    else if (typeof body.connectors === 'boolean')
      await log('connectors', body.connectors ? 'allowed' : 'revoked');
    else if (typeof body.commandsFine === 'boolean')
      await log('commands', body.commandsFine ? 'allowed' : 'revoked');
    else if (typeof body.commitsFine === 'boolean')
      await log('commit', body.commitsFine ? 'allowed' : 'revoked');
    else if (typeof body.fetchesFine === 'boolean')
      await log('downloads', body.fetchesFine ? 'allowed' : 'revoked');
    else if (typeof body.commit === 'string') await log('commit', 'allowed', 'once');
  }
  if (done.ok && line && receipt)
    await keepCardAction(params.id, line, crypto.randomUUID(), receipt);
  // A running tool or worktree handoff already owns its continuation. Only
  // resume a deferred request from the exact offer and answer on the screen.
  let continued = false;
  if (
    done.ok &&
    grant &&
    latest &&
    body.continue === true &&
    body.requestId === undefined &&
    body.answerId === latest &&
    grant.answerId === latest
  ) {
    const current = await effectiveSession(params.id);
    if (current?.id === grant.session && (grant.kind === 'start' || current[grant.kind])) {
      const update = {
        start: current.worktree
          ? 'The user started a work session in an isolated worktree.'
          : 'The user started a work session in this folder.',
        commandsFine: 'The user enabled checks and commands for this work session.',
        fetchesFine: 'The user enabled package and Git downloads for this work session.',
        commitsFine: 'The user enabled local commits for this work session.'
      };
      continued = await continueTurn(params.id, latest, update[grant.kind]);
    }
  }
  return json({ ...done, continued, view: await viewOf(params.id, false, latest) });
}

/** What a click on the bar does, and its answer. */
async function change(
  chat: string,
  body: Record<string, unknown>,
  signal: AbortSignal
): Promise<{
  ok: boolean;
  message?: string;
  receipt?: string;
  grant?: {
    session: string;
    answerId?: string;
    kind: 'start' | 'commandsFine' | 'fetchesFine' | 'commitsFine';
  };
  [k: string]: unknown;
}> {
  const target = typeof body.start === 'string' ? body.start : body.session;
  const id =
    typeof target === 'string'
      ? workRequest(
          chat,
          typeof body.start === 'string' || body.notNow === true ? 'start' : 'commands',
          target
        )
      : undefined;
  if (body.requestId !== undefined && (!id || body.requestId !== id))
    return { ok: false, message: 'This request has ended. Open the session again.' };
  if (body.switchWorktree === true) {
    if (waiting(chat).thinking)
      return {
        ok: false,
        message: 'Finish or stop the current answer before switching worktrees.'
      };
    const current: import('#lib/server/live/session.ts').Session | null =
      await effectiveSession(chat);
    if (!current?.worktree || current.id !== body.session)
      return { ok: false, message: 'The session changed. Review the checkout again.' };
    const mode = body.checkout;
    if (
      mode !== undefined &&
      mode !== 'main' &&
      mode !== 'local' &&
      mode !== 'head' &&
      mode !== 'branch'
    )
      error(400, 'Choose a fresh checkout.');
    if (body.resumeBranch !== undefined && typeof body.resumeBranch !== 'string') error(400);
    const result = await switchWorktree({
      chat,
      previous: current.worktree,
      expectedSessionId: current.id,
      mode,
      expectedBranch: body.resumeBranch,
      setup: !!current.commandsFine,
      signal,
      trigger: 'ui',
      valid: () => !waiting(chat).thinking
    });
    if (!result.ok) return result;
    return {
      ok: true,
      receipt:
        'You switched to a fresh isolated worktree in ' +
        result.session.shown +
        '. Your previous worktree (' +
        result.previous.branch +
        ') was kept.'
    };
  }
  if (typeof body.start === 'string') {
    const mode = body.checkout;
    if (
      mode !== 'current' &&
      mode !== 'main' &&
      mode !== 'local' &&
      mode !== 'head' &&
      mode !== 'branch' &&
      mode !== 'resume'
    )
      error(400, 'Choose a checkout.');
    const selection = body.continuation;
    if (selection !== undefined) {
      if (!isSelection(selection) || (mode !== 'head' && mode !== 'resume')) error(400);
      const view = await viewOf(chat);
      if (!view.offers.some((o) => o.path === body.start) && view.project?.path !== body.start)
        return { ok: false, message: 'This project changed. Reopen the chat to review it again.' };
    }
    const purpose = purposeOf(chat, body.start);
    const answerId = offerAnswer(chat, body.start);
    if (!compatibleCheckout(purpose, mode))
      return { ok: false, message: 'Choose a new worktree for this request.' };
    if (purpose && body.commands !== true)
      return { ok: false, message: 'Allow checks and commands to continue with this request.' };
    if (body.resumeBranch !== undefined && typeof body.resumeBranch !== 'string') error(400);
    const r = await beginWork(
      chat,
      body.start,
      mode,
      body.resumeBranch,
      body.commands === true && purpose !== 'checkout-pr',
      signal,
      [],
      selection
    );
    if (!r.ok) return r;
    const mem = await memory();
    const choice = await mem.getSetting<ChatChoice>(chatChoiceKey(chat));
    const commands = body.commands === true && !boxMissing();
    const auto = body.fileSaving === 'auto';
    const downloads =
      commands &&
      available('live-commands') &&
      body.downloads === true &&
      installsOn(await mem.getSetting<AccessChoice>('access'));
    if (choice && faster(choice.mode) && body.mode === choice.mode) {
      setPreset(chat, r.session.id, choice.profile, choice.mode, downloads, auto, commands);
    } else {
      if (commands) setCommandsFine(chat, r.session.id, true);
      if (auto) setSessionSaving(chat, r.session.id, 'auto');
      if (downloads) setFetchesFine(chat, true);
    }
    if (id) finishWorkRequest(chat, id, body.requestId === id ? r.session.id : null);
    clearOffers(chat);
    return {
      ok: true,
      grant: id ? undefined : { session: r.session.id, kind: 'start', answerId },
      receipt:
        'You started a work session in ' +
        r.session.shown +
        '.' +
        (selection?.files.length
          ? ' You brought ' +
            selection.files.length +
            (selection.files.length === 1 ? ' edited file' : ' edited files') +
            ' into the copy.'
          : '') +
        (commands ? ' You allowed checks and commands.' : '') +
        (downloads ? ' You allowed package and Git downloads.' : '') +
        (auto ? ' You allowed automatic file creation and edits here for this session.' : '')
    };
  }
  if (body.stopPreviews !== undefined) {
    const { stopListedPreviews } = await import('#lib/server/live/resources.ts');
    if (
      typeof body.session !== 'string' ||
      !(await stopListedPreviews(chat, body.session, body.stopPreviews))
    )
      return { ok: false, message: 'The running services changed. Check the list again.' };
    return { ok: true, receipt: 'You stopped all running development services in this chat.' };
  }
  if (body.stopPreview === true) {
    const { stopListedPreview } = await import('#lib/server/live/resources.ts');
    if (
      typeof body.session !== 'string' ||
      typeof body.port !== 'number' ||
      typeof body.token !== 'string' ||
      !(await stopListedPreview(chat, body.session, body.token, body.port))
    )
      return { ok: false, message: 'This preview changed.' };
    return { ok: true, receipt: 'You stopped the development server.' };
  }
  if (body.stop === true) {
    const session = sessionOf(chat);
    if (!session || body.session !== session.id)
      return { ok: false, message: 'This work session already ended.' };
    await stopPreview(session.id);
    if (sessionOf(chat)?.id !== session.id)
      return { ok: false, message: 'This work session already ended.' };
    if (body.trash !== undefined || body.deletePermanently !== undefined) {
      const permanent = body.deletePermanently !== undefined;
      if (permanent && body.trash !== undefined) error(400, 'Choose one cleanup option.');
      const result = await removeWorktree(
        session,
        permanent ? 'permanent' : 'trash',
        permanent ? body.deletePermanently : body.trash,
        () => waiting(chat).thinking
      );
      if (!result.ok) return result;
      finishWorkRequest(chat, workRequest(chat, 'commands', session.id), null);
      return {
        ok: true,
        warning: result.warning,
        receipt:
          result.warning ??
          (permanent
            ? 'You ended the work session and permanently deleted the worktree. Your branch and commits stayed in Git.'
            : 'You ended the work session and moved the worktree to Trash. Your Git branch and commits stayed in the project.')
      };
    }
    finishWorkRequest(chat, workRequest(chat, 'commands', session.id), null);
    return {
      ok: stopSession(chat),
      receipt: 'You ended the work session. Your files stayed on this computer.'
    };
  }
  if (body.skipCommands === true && id && body.requestId === id) {
    finishWorkRequest(chat, id, null);
    return { ok: true };
  }
  if (body.notNow === true) {
    if (id) finishWorkRequest(chat, id, null);
    clearOffers(chat);
    return { ok: true, receipt: 'You declined a work session.' };
  }
  if (
    typeof body.session === 'string' &&
    (body.fileSaving === 'auto' || body.fileSaving === 'review' || body.fileSaving === 'default')
  ) {
    const ok = setSessionSaving(chat, body.session, body.fileSaving);
    return ok
      ? {
          ok,
          receipt:
            body.fileSaving === 'auto'
              ? 'You allowed automatic file creation and edits here for this session.'
              : body.fileSaving === 'review'
                ? 'You chose to review file changes in this session.'
                : 'This session uses your file saving settings.'
        }
      : { ok, message: 'This work session ended.' };
  }
  if (typeof body.connectors === 'boolean' && typeof body.session === 'string') {
    if (waiting(chat).thinking)
      return {
        ok: false,
        message: 'Wait for this answer to finish before changing connected tools.'
      };
    return setSessionConnectors(chat, body.session, body.connectors)
      ? {
          ok: true,
          receipt: body.connectors
            ? 'This session uses your profile’s connected tools.'
            : 'You turned off connected tools for this session.'
        }
      : { ok: false, message: 'This session ended.' };
  }
  if (typeof body.commandsFine === 'boolean' && typeof body.session === 'string') {
    const access = await (await memory()).getSetting<AccessChoice>('access');
    if (
      body.commandsFine &&
      (access?.liveReads !== true ||
        access.liveWrites !== true ||
        access.privateMode ||
        boxMissing())
    )
      return { ok: false, message: 'File access and a sandbox are required.' };
    const current = await effectiveSession(chat);
    if (!current || current.id !== body.session)
      return { ok: false, message: 'This work session ended.' };
    const ok = setCommandsFine(chat, body.session, body.commandsFine);
    const request = ok ? takeGrant(chat, current.id, 'commandsFine') : undefined;
    if (ok && id)
      finishWorkRequest(chat, id, body.requestId === id && body.commandsFine ? body.session : null);
    return {
      ok,
      grant: !id && body.commandsFine && !current.commandsFine ? request : undefined,
      receipt: body.commandsFine
        ? 'You allowed checks and commands for this session.'
        : 'You stopped allowing checks and commands.'
    };
  }
  if (typeof body.commitsFine === 'boolean') {
    const access = await (await memory()).getSetting<AccessChoice>('access');
    const current = await effectiveSession(chat);
    if (!current || current.id !== body.session)
      return { ok: false, message: 'This work session ended.' };
    if (body.commitsFine && (!access?.liveReads || !access.liveWrites || access.privateMode))
      return { ok: false, message: 'File access is required.' };
    const ok = !!setCommitsFine(chat, body.commitsFine);
    const request = ok ? takeGrant(chat, current.id, 'commitsFine') : undefined;
    return {
      ok,
      grant: body.commitsFine && !current.commitsFine ? request : undefined,
      receipt: body.commitsFine
        ? 'You allowed commits for this session.'
        : 'You stopped allowing commits.'
    };
  }
  // Package downloads in this session, on the user's click
  // (docs/decisions/2026-12-07_uuli-installs-tools-with-a-yes.md).
  if (typeof body.fetchesFine === 'boolean') {
    const access = await (await memory()).getSetting<AccessChoice>('access');
    const current = await effectiveSession(chat);
    if (!current || current.id !== body.session || (body.fetchesFine && !current.commandsFine))
      return { ok: false, message: 'Check the current session and command access.' };
    if (
      body.fetchesFine &&
      (!access?.liveReads ||
        !access.liveWrites ||
        access.privateMode ||
        !available('live-commands') ||
        !installsOn(access))
    )
      return {
        ok: false,
        message: 'Turn on "Let Uuli install tools when you say yes" first.'
      };
    const ok = !!setFetchesFine(chat, body.fetchesFine);
    const request = ok ? takeGrant(chat, current.id, 'fetchesFine') : undefined;
    return {
      ok,
      grant: body.fetchesFine && !current.fetchesFine ? request : undefined,
      receipt: body.fetchesFine
        ? 'You allowed package downloads for this session.'
        : 'You stopped allowing package downloads.'
    };
  }
  if (typeof body.commit === 'string') {
    const s: import('#lib/server/live/session.ts').Session | null = await effectiveSession(chat);
    if (!s) return { ok: false, message: 'There is no work session in this chat.' };
    const access = await (await memory()).getSetting<AccessChoice>('access');
    if (s.preset?.native && (!access?.liveReads || !access.liveWrites || access.privateMode))
      return { ok: false, message: COMMIT_WORDS.stale };
    const { select, review, unavailable } = await sessionFiles(s, 'review');
    if (unavailable || body.session !== s.id || body.review !== review)
      return { ok: false, message: COMMIT_WORDS.stale };
    const selection = select(body.files, body.confirmUnverified);
    if (!selection) return { ok: false, message: 'Review the selected files before committing.' };
    const { files, stillCurrent } = selection;
    const set = newSet(chat, 'session', s.folder, s.id);
    saveSet(set);
    const r = await commitFiles({
      repo: s.folder,
      files,
      message: body.commit,
      stillCurrent,
      set: set.id,
      chat
    });
    if (!r.ok) return r;
    addItem(set, {
      kind: 'commit',
      path: s.folder,
      shown: s.shown,
      root: s.folder,
      state: 'applied',
      added: 0,
      removed: 0,
      sha: r.sha,
      command: body.commit.split('\n')[0]?.slice(0, 120) ?? '',
      changed: files,
      steps: [r.step]
    });
    return {
      ok: true,
      sha: r.sha,
      files: r.files,
      receipt: `You committed ${r.files} ${r.files === 1 ? 'file' : 'files'} locally.`
    };
  }
  error(400, 'start, stop, notNow, commitsFine, fetchesFine or commit');
}
