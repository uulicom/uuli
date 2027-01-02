<script lang="ts">
  import { scopeLabels } from '#lib/permits/scope-labels.ts';
  import { permits } from '#lib/permits/permits.svelte.ts';
  import { getContext, tick, untrack } from 'svelte';
  import { reviewKey, type OpenChanges } from './diff-review.ts';
  const openReview = getContext<OpenChanges | undefined>(reviewKey);
  import { platform } from '#lib/platform.svelte.ts';
  import CommandApproval from './CommandApproval.svelte';
  import { clock } from '@uuli/contract';
  import Icon from '#lib/ui/Icon.svelte';
  import Drawer from '#lib/ui/Drawer.svelte';
  import Confirm from '#lib/ui/Confirm.svelte';
  import Button from '#lib/ui/Button.svelte';
  import Toggle from '#lib/ui/Toggle.svelte';
  import Dropdown from '#lib/ui/Dropdown.svelte';
  import {
    activeReviewedSession,
    applyEndingReview,
    buildEndSessionPayload,
    endSessionCopy,
    initialEndReviewState,
    reconcileSessionUpdate,
    summarizeEndReview,
    type EndReviewState
  } from './end-session.ts';
  import { captureReturnFocus } from '#lib/ui/confirm-focus.ts';
  import type { WorkSession, WorkView } from './work.svelte.ts';

  let {
    chat,
    canContinue = false,
    session,
    post,
    busy,
    answering,
    read
  }: {
    chat: string;
    canContinue?: boolean;
    session: WorkSession;
    post: (body: Record<string, unknown>) => Promise<boolean>;
    busy: boolean;
    answering: boolean;
    read: (ending?: boolean) => Promise<WorkView | null>;
  } = $props();

  const uid = $props.id();
  let now = $state(Date.now());
  const deadline = $derived(Date.parse(session.ends));
  const remaining = $derived(session.developerSession ? Infinity : deadline - now);
  const soon = $derived(remaining <= 30 * 60_000);
  const until = $derived(clock(new Date(session.ends)));
  const when = $derived(
    until + (new Date(deadline).toDateString() !== new Date(now).toDateString() ? ' tomorrow' : '')
  );
  $effect(() => {
    if (session.developerSession) return;
    const end = deadline;
    let timer: ReturnType<typeof setTimeout>;
    function update() {
      const current = Date.now();
      now = current;
      const left = end - current;
      if (left <= 0) {
        void read();
        return;
      }
      timer = setTimeout(update, Math.min(left, 30_000));
    }
    update();
    window.addEventListener('focus', updateOnFocus);
    function updateOnFocus() {
      clearTimeout(timer);
      update();
    }
    return () => {
      clearTimeout(timer);
      window.removeEventListener('focus', updateOnFocus);
    };
  });
  const grant = $derived(!answering && !session.requestId ? session.grant : undefined);
  const pending = $derived(
    !!grant || (!!session.requestId && session.commands && !session.commandsFine)
  );

  let panel = $state<'details' | null>(null);
  const native = $derived(session.native === 'Native tools');
  $effect(() => {
    if (!native || busy) return;
    const refresh = () => void read();
    window.addEventListener('focus', refresh);
    const timer = answering ? setInterval(refresh, 5000) : undefined;
    return () => {
      window.removeEventListener('focus', refresh);
      clearInterval(timer);
    };
  });

  let reviewState = $state<EndReviewState>(initialEndReviewState());
  let checking = $state(false);
  let returnFocus = $state<HTMLElement | null>(null);
  let reviewSeq = 0;

  const reviewedSession = $derived(activeReviewedSession(reviewState, session));
  const summary = $derived(summarizeEndReview(reviewedSession ?? session, answering));
  const copy = $derived(endSessionCopy(reviewState.choice, session.isolated, platform.words.trash));
  const payload = $derived(
    reviewedSession ? buildEndSessionPayload(reviewedSession, reviewState.choice, answering) : null
  );
  const cleanupOptions = $derived([
    { id: 'keep' as const, label: 'Keep', available: true },
    {
      id: 'trash' as const,
      label: 'Move to ' + platform.words.trash,
      available: summary.canTrash
    },
    {
      id: 'permanent' as const,
      label: 'Delete Permanently',
      available: summary.canDeletePermanently
    }
  ]);

  // Preserve the reviewed snapshot across background refreshes, invalidate on session change,
  // and reset destructive choices whenever the review snapshot changes.
  $effect(() => {
    const current = session;
    const prev = untrack(() => reviewState);
    const next = reconcileSessionUpdate(prev, current);
    if (next !== prev) reviewState = next;
  });

  // Never change a pending cleanup confirmation into a different action.
  $effect(() => {
    if (answering && reviewState.open && reviewState.choice !== 'keep' && !busy) {
      reviewState = initialEndReviewState();
    }
  });

  async function checkBeforeEnding() {
    if (checking) return;
    const trigger = captureReturnFocus(document.activeElement);
    const expectedSessionId = session.id;
    const seq = ++reviewSeq;
    checking = true;
    try {
      const view = await read(true);
      await tick();
      if (seq !== reviewSeq || session.id !== expectedSessionId) return;
      const result = applyEndingReview(reviewState, expectedSessionId, view, true);
      reviewState = result.state;
      if (result.ok) returnFocus = trigger;
    } finally {
      checking = false;
    }
  }

  async function refreshReview() {
    if (checking || busy) return;
    const expectedSessionId = session.id;
    const seq = ++reviewSeq;
    checking = true;
    try {
      const view = await read(true);
      await tick();
      if (seq !== reviewSeq || session.id !== expectedSessionId) return;
      const result = applyEndingReview(reviewState, expectedSessionId, view, false);
      let nextState = result.state;
      if (result.ok && nextState.snapshot) {
        const next = summarizeEndReview(nextState.snapshot, answering);
        if (
          (nextState.choice === 'trash' && !next.canTrash) ||
          (nextState.choice === 'permanent' && !next.canDeletePermanently)
        ) {
          nextState = { ...nextState, choice: 'keep' };
        }
      }
      reviewState = nextState;
    } finally {
      checking = false;
    }
  }

  function openChanges() {
    reviewState = initialEndReviewState();
    returnFocus = null;
    panel = null;
    openReview?.();
  }

  export function showDetails() {
    panel = 'details';
  }
  let fresh = $state<WorkSession['freshBase']>();
  export function requestNewWorktree() {
    if (busy || answering || !session.isolated || !session.freshBase) return;
    panel = null;
    fresh = session.freshBase;
  }
  export function endSession() {
    return checkBeforeEnding();
  }
  export function expiresSoon() {
    return soon;
  }
  function close() {
    panel = null;
  }
</script>

{#if fresh}
  <Confirm
    title="Switch to a fresh worktree?"
    confirm="New worktree"
    {busy}
    disabled={answering}
    oncancel={() => (fresh = undefined)}
    onconfirm={async () => {
      if (busy || answering || !fresh) return;
      if (await post({ switchWorktree: true, session: session.id, checkout: fresh }))
        fresh = undefined;
    }}
  >
    <p>
      This chat will start a new isolated worktree from <bdi>
        {fresh === 'main' ? 'origin/main' : fresh === 'local' ? 'main' : 'HEAD'}
      </bdi>.
    </p>
    <p>
      Your current worktree, branch and edits stay untouched in ~/Uuli Worktrees. The new session
      clears native tool, CLI and commit permissions.
    </p>
  </Confirm>
{/if}

{#if reviewState.open && reviewedSession}
  <Confirm
    wide={session.isolated}
    title={copy.title}
    confirm={copy.confirm}
    danger={copy.danger}
    {busy}
    {returnFocus}
    disabled={checking || !payload}
    oncancel={() => {
      if (!busy) {
        reviewState = initialEndReviewState();
        returnFocus = null;
      }
    }}
    onconfirm={async () => {
      if (busy || checking || !payload) return;
      const removing = reviewState.choice !== 'keep';
      if ((await post(payload)) || removing) {
        reviewState = initialEndReviewState();
        returnFocus = null;
      }
    }}
  >
    <div class="bg-surface-inset border-border-subtle flex flex-col gap-1.5 rounded-10 border p-3">
      <div class="flex flex-wrap items-center justify-between gap-2">
        {#if summary.unavailable}
          <span class="text-status-caution-label text-small flex items-center gap-1.5 font-medium">
            <Icon name="alert" size={15} />
            Couldn’t check Git for uncommitted changes
          </span>
        {:else if summary.staged > 0 || summary.unstaged > 0 || summary.dirty}
          <span class="text-content-primary text-small flex items-center gap-1.5 font-medium">
            <Icon name="alert" size={15} class="text-status-caution-label" />
            Uncommitted changes in this {session.isolated ? 'worktree' : 'folder'}
          </span>
        {:else}
          <span class="text-status-success-label text-small flex items-center gap-1.5 font-medium">
            <Icon name="check" size={15} />
            Clean working copy
          </span>
        {/if}
        {#if openReview && summary.needsReview}
          <Button variant="secondary" size="sm" disabled={busy} onclick={openChanges}>
            Review changes
          </Button>
        {/if}
      </div>
      {#if summary.unavailable}
        <p class="text-caption text-content-secondary">
          Change counts are unknown. Check Git or keep your files in place.
        </p>
      {:else if summary.staged > 0 || summary.unstaged > 0}
        <div class="text-small flex flex-wrap gap-x-4 gap-y-1">
          {#if summary.staged > 0}
            <span class="text-status-caution-label font-medium">
              {summary.staged.toLocaleString()} staged
              {summary.staged === 1 ? 'file' : 'files'}
            </span>
          {/if}
          {#if summary.unstaged > 0}
            <span class="text-content-primary">
              {summary.unstaged.toLocaleString()} unstaged
              {summary.unstaged === 1 ? 'file' : 'files'}
            </span>
          {/if}
        </div>
      {:else if !summary.dirty}
        <p class="text-caption text-content-secondary">No uncommitted changes found.</p>
      {/if}
      {#if summary.staged > 0 && session.isolated}
        <p class="text-caption text-status-caution-label">
          Staged changes are protected from cleanup. Keep this worktree, or save the staged versions
          in a commit and review again.
        </p>
      {/if}
      {#if summary.separateGitReview}
        <p class="text-caption text-content-secondary">Some files need separate review in Git.</p>
      {/if}
    </div>

    {#if session.isolated}
      <p class="text-caption copyable text-content-muted break-all font-mono">{session.folder}</p>
      <fieldset aria-label="Worktree cleanup" disabled={busy || checking} class="min-w-0">
        <legend class="text-small text-content-primary mb-1.5 font-medium">
          Worktree files after ending
        </legend>
        <div
          class="bg-surface-window border-border-subtle grid grid-cols-[1fr_1.4fr_1.7fr] gap-1 rounded-10 border p-1 max-[420px]:grid-cols-1"
        >
          {#each cleanupOptions as option}
            <button
              type="button"
              aria-pressed={reviewState.choice === option.id}
              disabled={busy || checking || !option.available}
              class="pressable text-small flex min-h-8 items-center justify-center gap-1 rounded-6 px-2 py-1 font-medium disabled:cursor-not-allowed disabled:opacity-45 {reviewState.choice ===
              option.id
                ? option.id === 'permanent'
                  ? 'bg-status-danger-surface text-status-danger-label ring-status-danger-label/40 ring-1 ring-inset'
                  : 'bg-accent-surface text-accent-label ring-accent/40 ring-1 ring-inset'
                : 'hover:bg-surface-card-hover text-content-secondary hover:text-content-primary'}"
              onclick={() => {
                if (option.available) reviewState = { ...reviewState, choice: option.id };
              }}
            >
              {#if !option.available}
                <Icon name="lock" size={13} />
              {/if}
              {option.label}
            </button>
          {/each}
        </div>
      </fieldset>

      {#if summary.cleanupLocked}
        <div
          role="status"
          class="bg-surface-inset border-border-subtle flex flex-col gap-2 rounded-10 border p-3"
        >
          <p class="text-small text-content-primary flex items-start gap-2">
            <Icon name="lock" size={15} class="text-content-muted mt-0.5 shrink-0" />
            <span>{summary.lockReason}</span>
          </p>
          <div class="flex flex-wrap items-center gap-2">
            {#if summary.lockKind === 'staged' && openReview}
              <Button variant="secondary" size="sm" disabled={busy} onclick={openChanges}>
                Review changes
              </Button>
            {/if}
            <Button
              variant="quiet"
              size="sm"
              disabled={busy}
              busy={checking}
              onclick={refreshReview}
            >
              <Icon name="refresh" size={14} />
              Check again
            </Button>
          </div>
        </div>
      {/if}

      <div aria-live="polite" class="flex flex-col gap-1">
        {#if reviewState.choice === 'permanent'}
          <p role="alert" class="text-status-danger-label font-medium">
            This ends the session and permanently deletes the folder, including uncommitted and
            ignored files. You can’t undo this.
          </p>
          <p class="text-small">Your branch and commits stay in Git.</p>
        {:else if reviewState.choice === 'trash'}
          <p class="text-small">
            This ends the session and moves the whole folder to {platform.words.trash}, including
            uncommitted and ignored files. Your branch and commits stay in Git.
          </p>
        {:else}
          <p class="text-small">
            Ends session permissions. Your worktree, branch and edits stay on this {platform.words
              .computer}.
          </p>
        {/if}
      </div>
    {:else}
      <p class="text-small">Session permissions end. Your files stay in this folder.</p>
      {#if answering}<p class="text-small">
          To interrupt the current answer, use Stop answering.
        </p>{/if}
    {/if}
  </Confirm>
{/if}

{#snippet endSessionButton()}
  <Button
    variant="secondary"
    size="md"
    disabled={busy}
    title={session.isolated ? 'Review changes and choose whether to keep this worktree' : undefined}
    busy={checking}
    onclick={checkBeforeEnding}
  >
    <Icon name="stop" size={15} />
    End session
  </Button>
{/snippet}

<section
  hidden={!pending}
  aria-label="Work session"
  aria-busy={busy}
  class="text-small mx-auto mb-2 w-full max-w-[44rem] {pending || panel ? 'card' : ''}"
>
  {#if grant}
    {const allow = $derived({ session: session.id, [grant.kind]: true, answerId: grant.answerId })}
    <div class="border-border-subtle flex flex-wrap items-center gap-2 border-b px-3.5 py-3">
      <div class="min-w-0 flex-[1_1_17rem]">
        <h3 class="font-semibold">
          {grant.kind === 'commandsFine'
            ? 'Allow checks and commands?'
            : grant.kind === 'fetchesFine'
              ? 'Allow package and Git downloads?'
              : 'Allow local commits?'}
        </h3>
        <p class="text-content-secondary">
          {grant.kind === 'commandsFine'
            ? 'Commands can read and edit files here.'
            : grant.kind === 'fetchesFine'
              ? 'Package managers and Git can use the internet.'
              : 'Uuli can commit its changes here without asking again. This does not allow pushing.'}
          Access lasts until {session.developerSession
            ? 'you end the session or turn off Developer Mode'
            : when}.
        </p>
      </div>
      <div class="ms-auto flex flex-wrap gap-1">
        {#if canContinue}
          <Button size="sm" disabled={busy} onclick={() => void post({ ...allow, continue: true })}>
            {scopeLabels.continue}
          </Button>
          <Button variant="secondary" size="sm" disabled={busy} onclick={() => void post(allow)}>
            Allow only
          </Button>
        {:else}
          <Button size="sm" disabled={busy} onclick={() => void post(allow)}>Allow</Button>
        {/if}
        <Button
          variant="quiet"
          size="sm"
          disabled={busy}
          onclick={() => void post({ session: session.id, dismissGrant: grant.answerId })}
        >
          {scopeLabels.no}
        </Button>
      </div>
    </div>
  {:else if pending}
    <CommandApproval {session} {post} {busy} />
  {/if}
</section>
{#if panel}
  <Drawer title="Session details" onclose={close} locked={busy}>
    <div class="text-small">
      <p class="mb-3 flex items-center gap-2 font-medium text-content-primary">
        <Icon name="clock" size={15} />
        {#if session.developerSession}Developer Mode{:else if soon}
          {remaining <= 0
            ? 'Access ended'
            : 'Access ends in ' + Math.ceil(remaining / 60000) + ' min'}
        {:else}Access until {when}{/if}
      </p>
      <dl class="text-caption mb-3 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5">
        <dt class="text-content-muted">{session.isolated ? 'Worktree' : 'Folder'}</dt>
        <dd class="copyable break-all">{session.folder}</dd>
        {#if session.base}<dt class="text-content-muted">Started from</dt>
          <dd class="font-mono">{session.base}</dd>{/if}
        {#if session.native}<dt class="text-content-muted">Access</dt>
          <dd>
            {session.native} · Connected tools {session.connectors === false
              ? 'off'
              : 'follow profile'}
          </dd>{/if}
        {#if session.services}
          <dt class="text-content-muted">Last turn</dt>
          <dd class="break-all">
            {#each session.services as service}
              <div>{service.name} · {service.status}</div>
            {:else}No external tools supplied. Check the profile’s connected tools and sign-in.{/each}
          </dd>
        {/if}
        {#if session.branch}
          <dt class="text-content-muted">Branch</dt>
          <dd class="copyable font-mono break-all">{session.branch}</dd>
        {/if}
      </dl>
      <div class="border-border-subtle divide-border-subtle divide-y border-y">
        {#if session.developerSession}
          <p class="text-caption text-content-muted py-2">
            Access stays on until you end this session or turn off Developer Mode.
          </p>
        {:else}
          <div class="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 py-2">
            <div class="min-w-0 flex-1 basis-56">
              <p class="font-medium">Session access until {when}</p>
              <p class="text-caption text-content-muted">
                Renew current permissions for 8 hours from now. When access ends, servers stop and
                your files stay here.
              </p>
            </div>
            <Button
              variant="secondary"
              size="sm"
              disabled={busy || remaining <= 0}
              onclick={() => void post({ session: session.id, renew: true, ends: session.ends })}
            >
              Renew for 8 hours
            </Button>
          </div>
        {/if}
        <div class="flex flex-wrap items-center justify-between gap-3 py-2">
          <div class="min-w-0 flex-1 basis-56">
            <p class="font-medium">New files and edits</p>
            <p class="text-caption text-content-muted">
              Auto-save includes large edits and changes after reading other sources in this
              checkout. Sensitive files still need review.
            </p>
          </div>
          {#key busy}
            <Dropdown
              label="New files and edits"
              size="sm"
              disabled={busy}
              value={session.fileSaving ?? 'default'}
              options={[
                { value: 'default', label: 'Use my settings' },
                { value: 'review', label: 'Ask every time' },
                { value: 'auto', label: 'Auto-save this session' }
              ]}
              onchange={(fileSaving) => void post({ session: session.id, fileSaving })}
            />
          {/key}
        </div>
        <div class="flex items-center justify-between gap-3 py-2">
          <div>
            <p class="font-medium">Connected tools</p>
            <p class="text-caption text-content-muted" id="{uid}-connections">
              Use this profile’s tools and approval rules for this session.
            </p>
          </div>
          {#key busy}<Toggle
              label="Connected tools"
              describedBy="{uid}-connections"
              disabled={busy || answering}
              checked={session.connectors !== false}
              onchange={(connectors) => void post({ session: session.id, connectors })}
            />{/key}
        </div>
        {#if session.commands && !session.requestId}
          <div class="flex items-center justify-between gap-3 py-2">
            <div>
              <p class="font-medium">Checks and commands</p>
              <p class="text-caption text-content-muted" id="{uid}-commands">
                Can read and edit files here for this session.
              </p>
            </div>
            {#key busy}
              <Toggle
                label="Checks and commands"
                describedBy="{uid}-commands"
                disabled={busy ||
                  (!session.commandsFine &&
                    permits.asks.some((a) => a.chat === chat && a.local?.commands))}
                checked={session.commandsFine}
                onchange={(commandsFine) => void post({ session: session.id, commandsFine })}
              />
            {/key}
          </div>
        {/if}
        {#if session.commands && session.commandsFine && session.fetches}
          <div class="flex items-center justify-between gap-3 py-2">
            <div>
              <p class="font-medium">Package downloads</p>
              <p class="text-caption text-content-muted" id="{uid}-fetches">
                Package managers and Git can use the internet.
              </p>
            </div>
            {#key busy}
              <Toggle
                label="Package downloads"
                describedBy="{uid}-fetches"
                disabled={busy ||
                  (!session.fetchesFine &&
                    permits.asks.some((a) => a.chat === chat && a.local?.downloads))}
                checked={!!session.fetchesFine}
                onchange={(fetchesFine) => void post({ session: session.id, fetchesFine })}
              />
            {/key}
          </div>
        {/if}
        <div class="flex flex-wrap items-center justify-between gap-1 py-2">
          <p class="text-caption text-content-secondary">
            {session.commitsFine ? 'Local commits are allowed.' : 'Commits need your approval.'} Moves
            and deletions wait for Apply.
          </p>
          {#if session.commitsFine}
            <Button
              variant="secondary"
              size="sm"
              disabled={busy}
              onclick={() => void post({ session: session.id, commitsFine: false })}
            >
              Ask before commits
            </Button>
          {/if}
        </div>
      </div>
    </div>
    {#snippet footer()}
      <div class="flex flex-wrap items-center justify-between gap-3">
        {#if session.isolated}
          <p class="text-content-secondary text-caption min-w-0 flex-1">
            End session keeps your worktree unless you choose cleanup.
          </p>
        {:else}
          <p class="text-content-secondary text-caption min-w-0 flex-1">
            End session revokes access and keeps your files in place.
          </p>
        {/if}
        {#if session.isolated}
          <Button
            variant="secondary"
            size="sm"
            disabled={busy || answering || !session.freshBase}
            onclick={requestNewWorktree}
          >
            Switch to a fresh worktree
          </Button>
        {/if}
        {@render endSessionButton()}
      </div>
    {/snippet}
  </Drawer>
{/if}
