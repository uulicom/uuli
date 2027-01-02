<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import { get, send } from '#lib/api.ts';
  import { platform } from '#lib/platform.svelte.ts';
  import Button from '#lib/ui/Button.svelte';
  import Confirm from '#lib/ui/Confirm.svelte';
  import Dropdown from '#lib/ui/Dropdown.svelte';
  import ActionCard from './ActionCard.svelte';
  import TeamDiff from './TeamDiff.svelte';
  import {
    choiceLabel,
    conflictWords,
    movedWords,
    names,
    nextFile,
    unresolved,
    type MergeFile,
    type MergeReview
  } from './merge-review.ts';
  import type { Details } from './workflow-activity.ts';

  /** The team's diff, and what to do when its merge stopped. */
  let {
    task,
    details,
    docked = false,
    version = ''
  }: { task: string; details: Details; docked?: boolean; version?: string } = $props();

  type Result = { ok: boolean; stale?: boolean; continued?: boolean; message?: string };
  const every = 4000;
  let latest = $state.raw<MergeReview | null>(null);
  /** The exact state the person is reviewing. Newer files never slip under a Merge button. */
  let reviewed = $state.raw<MergeReview>();
  let outdated = $state(false);
  let busy = $state(false);
  let paused = $state(false);
  let problem = $state('');
  let note = $state('');
  let picked = $state<string>();
  let replacing = $state.raw<{ file: MergeFile; side: 'mine' | 'worker' }>();
  const words = $derived(platform.words);
  const review = $derived(reviewed ?? latest);
  const stale = $derived(
    !!reviewed && (outdated || (!!latest && latest.token !== reviewed.token) || !latest)
  );
  const left = $derived(review ? unresolved(review).length : 0);
  const moved = $derived(latest?.moved ?? []);
  const path = $derived(review?.state === 'conflict' ? nextFile(review, picked) : picked);
  const file = $derived(review?.files.find((f) => f.path === path));
  const changed = $derived(
    reviewed && latest
      ? reviewed.files
          .filter((f) => latest?.files.find((l) => l.path === f.path)?.hash !== f.hash)
          .map((f) => f.path)
      : []
  );
  const shown = $derived<Details>(
    review && details.receipt
      ? { ...details, receipt: { ...details.receipt, changedFiles: review.changedFiles } }
      : details
  );
  const comparing = $derived(review?.state === 'conflict' && !reviewed);
  const sides = $derived<[string, string] | undefined>(
    comparing && file
      ? [
          file.own ? 'Your branch' : 'Merged so far',
          'Worker' + (review?.worker ? ' · ' + review.worker : '')
        ]
      : undefined
  );
  const focus = $derived(
    path ? { path, version: comparing ? 'compare' : (file?.hash ?? '') + review?.token } : undefined
  );
  const address = $derived('/api/agents/merge?task=' + encodeURIComponent(task));
  const patch = (name: string) =>
    get<{ patch: string }>(
      address +
        '&path=' +
        encodeURIComponent(name) +
        (comparing && review?.files.some((f) => f.path === name) ? '&compare=1' : '')
    ).then((r) => r.patch);

  async function refresh() {
    try {
      latest = (await get<{ review: MergeReview | null }>(address)).review;
    } catch {
      // The merge may be running. Keep the last state and look again.
    }
  }
  // Read again with each team update, and keep what the person is doing here.
  $effect(() => {
    void version;
    untrack(() => void refresh());
  });
  onMount(() => {
    const timer = setInterval(() => {
      if (!busy && !document.hidden) void refresh();
    }, every);
    return () => clearInterval(timer);
  });

  async function act(body: Record<string, unknown>) {
    if (busy) return;
    busy = true;
    problem = '';
    note = '';
    try {
      const result = await send<Result>('/api/agents/merge', 'POST', { task, ...body });
      if (!result.ok) {
        if (result.stale && reviewed) outdated = true;
        else problem = result.message ?? 'That didn’t finish. Try again.';
      }
      await refresh();
      return result;
    } catch {
      problem = 'That didn’t finish. Try again.';
    } finally {
      busy = false;
    }
  }
  /** A confirmation passes the file it asked about. A refresh may show another by now. */
  async function choose(side: 'mine' | 'worker', confirmed?: MergeFile) {
    const target = confirmed ?? file;
    if (!target) return;
    if (!confirmed && target.edited) {
      replacing = { file: target, side };
      return;
    }
    replacing = undefined;
    const name = target.path;
    picked = name;
    const result = await act({ action: 'choose', path: name, side, hash: target.hash });
    // Move on by itself to the next file that still needs a choice.
    if (result?.ok && latest && left) picked = nextFile(latest, name);
  }
  async function manual() {
    if (!file) return;
    picked = file.path;
    const result = await act({ action: 'show', path: file.path });
    if (result?.ok)
      note = `Edit ${file.path} and remove the conflict markers. Uuli checks it here.`;
  }
  async function merge() {
    if (!reviewed) return;
    const result = await act({ action: 'merge', token: reviewed.token });
    if (!result?.ok) return;
    reviewed = undefined;
    if (!result.continued)
      note = 'The merge is saved in the integration copy. Continue from the team’s chat.';
  }
  function reopen() {
    reviewed = undefined;
    outdated = false;
    problem = '';
    void refresh();
  }
</script>

{#snippet strip(title: string)}
  <div class="flex items-center gap-2">
    <strong class="min-w-0 flex-1">{title}</strong>
    <Button size="sm" variant="quiet" onclick={() => (paused = true)}>Leave paused</Button>
  </div>
{/snippet}
{#snippet showFile(name?: string)}
  <Button
    size="sm"
    variant="secondary"
    disabled={busy || !platform.can('show-in-folder')}
    title={platform.why('show-in-folder')}
    onclick={() => act({ action: 'show', path: name })}
  >
    Show in {words.fileManager}
  </Button>
{/snippet}

<div class="flex min-h-0 min-w-0 flex-1 flex-col">
  {#if review && paused}
    <div
      class="flex items-center gap-2 border-b border-border-subtle bg-surface-card px-4 py-2 text-small"
    >
      <strong class="flex-1">Merge paused · {review.project}</strong>
      <Button size="sm" variant="quiet" onclick={() => (paused = false)}>Show options</Button>
    </div>
  {:else if review}
    <section
      aria-label="Merge review"
      aria-busy={busy}
      class="border-b border-border-subtle bg-surface-card px-4 py-3 text-small wrap-anywhere"
    >
      {#if stale}
        {@render strip('Review out of date')}
        <p role="status">
          {#if moved.length}
            {movedWords(moved)}
          {:else}
            {changed.length ? names(changed) : 'The merge'} changed after your review. This is the previous
            diff. Review the latest changes and choose again before merging.
          {/if}
        </p>
        <div class="mt-3 flex flex-wrap items-center gap-2">
          <Button size="sm" disabled={busy} onclick={reopen}>Review latest changes</Button>
          <Button size="sm" variant="secondary" disabled>Merge</Button>
        </div>
      {:else if reviewed}
        {@render strip('Review merge · ' + review.project)}
        <p>
          Every conflict has a choice. Check the combined files below. Merge saves them in the
          integration copy and lets the team continue.
        </p>
        <div class="mt-3 flex flex-wrap items-center gap-2">
          <Button size="sm" {busy} onclick={merge}>Merge</Button>
          <Button size="sm" variant="quiet" disabled={busy} onclick={reopen}>
            Change a choice
          </Button>
        </div>
      {:else if review.state === 'conflict'}
        {@render strip(
          `Merge paused · ${left || review.files.length} ${(left || review.files.length) === 1 ? 'conflict' : 'conflicts'}${left ? '' : ' resolved'}`
        )}
        {#if review.files.length > 1}
          <div class="my-2 flex flex-wrap items-center gap-2">
            <Dropdown
              label="Conflicting file"
              size="sm"
              class="w-auto max-w-full"
              options={review.files.map((f) => ({
                value: f.path,
                label: (f.choice ? '✓ ' : '') + f.path
              }))}
              value={path ?? ''}
              onchange={(next) => (picked = next)}
            />
            <span class="text-caption text-content-secondary tabular-nums">
              {review.files.length - left} of {review.files.length} resolved
            </span>
          </div>
        {/if}
        {#if moved.length}<p role="status" class="mb-2 text-status-caution-label">
            {movedWords(moved)}
          </p>{/if}
        {#if file}<p>{conflictWords(file, review.worker)}</p>{/if}
        <div class="mt-3 flex flex-wrap items-center gap-2">
          {#if file}
            {#each ['mine', 'worker'] as const as side}
              <Button
                size="sm"
                variant="secondary"
                disabled={busy}
                aria-pressed={file.choice === side}
                class="aria-pressed:bg-accent-surface aria-pressed:text-accent-label"
                onclick={() => choose(side)}
              >
                {choiceLabel(file, side)}
              </Button>
            {/each}
            <Button
              size="sm"
              variant="quiet"
              disabled={busy || !platform.can('show-in-folder')}
              title={platform.why('show-in-folder')}
              aria-pressed={file.choice === 'manual'}
              class="aria-pressed:bg-accent-surface aria-pressed:text-accent-label"
              onclick={manual}
            >
              {file.choice === 'manual' ? 'Resolved manually' : 'Resolve manually'}
            </Button>
          {/if}
          <span class="flex-1"></span>
          <Button
            size="sm"
            disabled={busy || left > 0 || moved.length > 0}
            onclick={() => (reviewed = review)}
          >
            Review merge
          </Button>
        </div>
      {:else if review.state === 'interrupted'}
        {@render strip('Merge interrupted · ' + review.project)}
        <p>
          {#if review.edited.length}
            You have uncommitted edits in {names(review.edited)}. Save them separately before
            resuming or undoing the merge.
          {:else}
            Uuli stopped partway through this merge. None of your edits are affected. {moved.length
              ? movedWords(moved) + ' Undo this one to put the files back.'
              : 'Resume it, or undo it to put the files back.'}
          {/if}
        </p>
        <div class="mt-3 flex flex-wrap items-center gap-2">
          {#if review.edited.length}
            <Button
              size="sm"
              disabled={busy}
              onclick={() => {
                picked = review.edited[0];
                void act({ action: 'show', path: review.edited[0] });
              }}
            >
              Review my edits
            </Button>
          {/if}
          <Button
            size="sm"
            variant={review.edited.length ? 'secondary' : 'primary'}
            disabled={busy || review.edited.length > 0 || moved.length > 0}
            onclick={() => act({ action: 'resume' })}
          >
            Resume merge
          </Button>
          <Button
            size="sm"
            variant="quiet"
            disabled={busy || review.edited.length > 0}
            onclick={() => act({ action: 'undo' })}
          >
            Undo merge
          </Button>
        </div>
      {:else if review.state === 'denied'}
        <ActionCard icon="key" label="Project access" title="Permission denied" {busy}>
          <p>
            {words.system} denied write access to the {review.project} project. The worker’s changes are
            still in its worktree. Check your folder permissions before trying again.
          </p>
          <div class="flex flex-wrap gap-2">
            <Button size="sm" disabled={busy} onclick={() => act({ action: 'retry' })}>
              Try again
            </Button>
            {@render showFile(review.held[0])}
            <Button size="sm" variant="quiet" onclick={() => (paused = true)}>Leave paused</Button>
          </div>
        </ActionCard>
      {:else if review.state === 'locked'}
        {@render strip('File in use')}
        <p>
          {words.system} couldn’t replace {review.held.length ? names(review.held) : 'a file'}.
          Close the file in other apps, then try again. The worker’s copy is safe.
        </p>
        <div class="mt-3 flex flex-wrap items-center gap-2">
          <Button size="sm" disabled={busy} onclick={() => act({ action: 'retry' })}>
            Try again
          </Button>
          {@render showFile(review.held[0])}
        </div>
      {:else}
        {@render strip('Merge stopped · ' + review.project)}
        <p>{review.message ?? 'Nothing was merged. The workers’ changes are safe.'}</p>
        <div class="mt-3">
          <Button size="sm" disabled={busy} onclick={() => act({ action: 'retry' })}>
            Try again
          </Button>
        </div>
      {/if}
      {#if problem}<p role="alert" class="mt-2 text-status-danger-label">{problem}</p>{/if}
      {#if note}<p role="status" class="mt-2 text-content-secondary">{note}</p>{/if}
    </section>
  {:else if note}
    <p role="status" class="border-b border-border-subtle px-4 py-2 text-small">{note}</p>
  {/if}
  <TeamDiff
    {task}
    details={shown}
    {docked}
    {version}
    focus={review ? focus : undefined}
    {sides}
    patch={review ? patch : undefined}
  />
</div>

{#if replacing}
  <Confirm
    title="Replace your edits to {replacing.file.path}?"
    confirm="Replace my edits"
    oncancel={() => (replacing = undefined)}
    onconfirm={() => replacing && choose(replacing.side, replacing.file)}
  >
    <p>You edited this file after the merge paused. This version will replace those edits.</p>
  </Confirm>
{/if}
