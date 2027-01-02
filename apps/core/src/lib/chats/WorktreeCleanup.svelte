<script lang="ts">
  import { platform } from '#lib/platform.svelte.ts';
  import Confirm from '#lib/ui/Confirm.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import {
    cleanup,
    compactArchive,
    cancelCleanup,
    confirmCleanup,
    enablePermanent,
    refreshCleanup,
    setAllChoice,
    type Choice
  } from './cleanup.svelte.ts';
  import { chats } from './store.svelte.ts';
  const review = $derived(cleanup.review);
  const compact = $derived(review && compactArchive(review));
  const available = $derived(review?.trees.filter((t) => !('reason' in t)) ?? []);
  const permanent = $derived(available.filter((t) => t.choice === 'permanent').length);
  const trash = $derived(available.filter((t) => t.choice === 'trash').length);
  const rememberPermanent = $derived(
    !!review?.trees.length && review.trees.every((t) => t.choice === 'permanent')
  );
  const removing = $derived(trash + permanent > 0);
  const all = $derived(
    available.every((t) => t.choice === available[0]?.choice) ? available[0]?.choice : undefined
  );
  const options = $derived([
    ['keep', 'Keep'],
    ['trash', 'Move to ' + platform.words.trash],
    ['permanent', 'Delete permanently']
  ] as const);
  $effect(() => {
    if (
      review &&
      !review.stop &&
      !cleanup.busy &&
      !cleanup.error &&
      review.trees.some((t) => 'reason' in t && t.retry)
    ) {
      const timer = setTimeout(refreshCleanup, 2000);
      return () => clearTimeout(timer);
    }
  });
</script>

{#snippet choices(value: Choice | undefined, pick: (choice: Choice) => void)}
  <div
    class="bg-surface-window border-border-subtle grid grid-cols-[1fr_1.5fr_2.1fr] gap-1 rounded-10 border p-1 max-[360px]:grid-cols-1"
  >
    {#each options as [choice, label]}
      <button
        type="button"
        aria-pressed={choice === value}
        class="pressable text-small min-h-8 rounded-6 px-1 py-1 font-medium {value === choice
          ? choice === 'permanent'
            ? 'bg-status-danger-surface text-status-danger-label ring-status-danger-label/40 ring-1 ring-inset'
            : 'bg-accent-surface text-accent-label ring-accent/40 ring-1 ring-inset'
          : 'hover:bg-surface-card-hover text-content-secondary hover:text-content-primary'}"
        onclick={() => pick(choice)}
      >
        {label}
      </button>
    {/each}
  </div>
{/snippet}

{#if review?.warning}
  <Confirm
    title="Permanently delete worktree files without asking?"
    confirm="Enable permanent deletion"
    danger
    busy={cleanup.busy}
    oncancel={() => {
      review.warning = false;
      review.remember = false;
    }}
    onconfirm={enablePermanent}
  >
    <p>
      Uuli will archive {review.count === 1 ? 'this chat' : 'these chats'}, stop work and
      permanently delete the worktree files, including uncommitted changes and ignored files.
    </p>
    <p>
      Future archives {review.global ? 'in all folders and outside folders' : 'in this folder'} will do
      the same without asking again.
    </p>
    <p class="text-status-danger-label font-medium">
      This cannot be undone. Restoring a chat won’t restore its files.
    </p>
    <p>
      Turn this off in {review.global
        ? 'Settings → Manage worktrees'
        : 'Folder Settings → General'}.
    </p>
  </Confirm>
{:else if review && !review.automatic}
  <Confirm
    wide={review.trees.length > 0}
    contained={review.trees.length > 0}
    title={compact
      ? 'Archive this chat?'
      : review.stop
        ? review.action === 'Archive'
          ? 'Stop work before archiving?'
          : 'Stop work before deleting?'
        : review.action + (review.count === 1 ? ' this chat?' : ' ' + review.count + ' chats?')}
    confirm={review.remember && rememberPermanent
      ? 'Continue…'
      : compact
        ? review.stop && review.trees[0].choice === 'permanent'
          ? 'Stop work and review'
          : review.trees[0].choice === 'trash'
            ? 'Archive and trash files'
            : review.trees[0].choice === 'keep'
              ? 'Archive and keep files'
              : 'Archive and delete files'
        : review.stop
          ? 'Stop work and review'
          : !review.trees.length
            ? review.action
            : permanent
              ? review.action === 'Archive'
                ? 'Archive and delete files'
                : 'Delete chats and files'
              : removing
                ? review.action + ' and trash files'
                : review.action + ' and keep files'}
    danger={rememberPermanent || permanent > 0 || review.action === 'Delete'}
    busy={cleanup.busy}
    oncancel={cancelCleanup}
    onconfirm={() => confirmCleanup()}
  >
    {#if review.workers && !review.stop}
      <p>
        This will also {review.action.toLowerCase()}
        {review.workers} worker {review.workers === 1 ? 'chat' : 'chats'}.
        <span class="inline-block">Any active runs will stop.</span>
      </p>
    {/if}
    {#if compact}
      {const tree = $derived(review.trees[0])}
      {#if review.stop || tree.active}<p>
          Uuli will stop all work in this chat, including previews.
        </p>{/if}
      <fieldset
        disabled={cleanup.busy}
        class="bg-surface-page border-border-subtle my-1 flex min-w-0 flex-col gap-3 rounded-12 border p-3"
      >
        <div class="flex flex-wrap items-center justify-between gap-1">
          <span class="text-content-primary font-medium">1 worktree</span>
          <span class="text-small">Git keeps branches and commits.</span>
        </div>
        {#if 'dirty' in tree && tree.dirty}<p class="text-status-caution-label text-small">
            Uncommitted changes
          </p>{/if}
        {@render choices(tree.choice, (choice) => {
          tree.choice = choice;
          review.remember = false;
        })}
      </fieldset>
      {#if tree.choice === 'trash'}
        <p>
          You can restore the chat from Archive. Recover files, including ignored files and
          uncommitted edits, from {platform.words.trash} before you empty it.
        </p>
      {:else if tree.choice === 'permanent'}
        <p class="text-status-danger-label">
          {review.stop
            ? 'Review the files after work stops.'
            : 'Permanent deletion includes ignored files and uncommitted edits. It can’t be undone.'}
        </p>
      {:else}
        <p>
          Keep all files for now.{#if review.days}
            Clean, unused worktrees move to {platform.words.trash} after {review.days}
            {review.days === 1 ? 'day' : 'days'}.{/if}
        </p>
      {/if}
    {:else if review.stop}
      {#if review.activity?.length}<p class="font-medium">{review.activity.join(' · ')}</p>{/if}
      <p>
        {cleanup.busy
          ? 'Stopping work…'
          : 'This stops answers, team runs, sessions and previews in'}
        {#if !cleanup.busy}
          {review.count === 1 ? 'this chat' : review.count + ' selected chats'}{#if review.workers}
            and {review.workers} worker {review.workers === 1 ? 'chat' : 'chats'}{/if}. Nothing will
          be deleted yet.{/if} Next, review
        {review.trees.length}
        {review.trees.length === 1 ? 'worktree' : 'worktrees'} and choose which files to keep.
      </p>
    {:else if review.trees.length}
      <p>
        {review.trees.length === 1
          ? 'Review 1 worktree.'
          : 'Review ' + review.trees.length + ' worktrees.'}
        {#if !review.trees.some((t) => t.orphan)}Git keeps branches and commits.{/if}
        {#if review.trees.length > available.length}
          Uuli will keep {review.trees.length - available.length} locked
          {review.trees.length - available.length === 1 ? 'worktree' : 'worktrees'}.
          <button
            type="button"
            disabled={cleanup.busy}
            class="text-accent-label underline"
            onclick={refreshCleanup}
          >
            Check again
          </button>
        {/if}
      </p>
      {#if available.length >= 2}
        <div
          class="bg-accent-surface border-accent-line mt-1 shrink-0 rounded-12 border p-3 max-[430px]:p-2"
        >
          <fieldset class="min-w-0" disabled={cleanup.busy}>
            <legend class="mb-2 w-full">
              <span class="flex items-center gap-2">
                <Icon name="layers" size={18} class="text-accent-label" />
                <span class="text-accent-label font-semibold">Set all</span>
                <span class="text-content-secondary text-small ms-auto">
                  {available.length === review.trees.length
                    ? available.length + ' worktrees'
                    : available.length + ' of ' + review.trees.length + ' available'}
                </span>
              </span>
            </legend>
            {@render choices(all, setAllChoice)}
          </fieldset>
        </div>
      {/if}
      <div
        class="max-h-[min(56vh,34rem)] min-h-0 overflow-y-auto overscroll-contain border-b border-border-subtle divide-y divide-border-subtle"
      >
        {#each review.trees as tree (tree.name)}
          {const title = $derived(
            chats.list.find((c) => c.id === tree.chat)?.title ||
              (review.workers ? tree.name : 'New chat')
          )}
          <fieldset
            class="flex min-w-0 flex-col gap-1.5 py-3"
            disabled={cleanup.busy}
            aria-label={tree.name}
          >
            <div class="flex items-center gap-2">
              <Icon
                name={'reason' in tree ? 'lock' : 'branch'}
                size={16}
                class="text-content-muted shrink-0"
              />
              <span class="text-content-primary truncate font-semibold" {title}>{title}</span>
              {#if 'reason' in tree}
                <span class="ms-auto text-small text-content-muted">Keeping</span>
              {:else if tree.dirty}
                <span
                  class="ms-auto text-small text-status-caution-label shrink-0 font-medium max-[430px]:max-w-32 max-[430px]:text-end"
                >
                  {tree.orphan ? 'Project missing' : 'Uncommitted changes'}
                </span>
              {:else}
                <span class="ms-auto text-small text-content-secondary">Clean</span>
              {/if}
            </div>
            <p class="text-small text-content-muted font-mono wrap-anywhere">
              ~/Uuli Worktrees/<wbr />{tree.name}
            </p>
            {#if tree.chats.length > 1 || tree.active}
              <p class="text-small text-content-muted">
                {[
                  tree.chats.length > 1 ? 'Shared by ' + tree.chats.length + ' selected chats' : '',
                  tree.active ? 'Active session' : ''
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
            {/if}
            {#if 'reason' in tree}
              <p class="text-small">
                {#if tree.sharing}In use by {chats.list.find((c) => c.id === tree.sharing)?.title ||
                    'another chat'}. End that session or include the chat in cleanup.{:else}{tree.reason}{/if}
              </p>
            {:else}
              {#if tree.orphan}<p class="text-small">
                  The original repository is missing. These files may be your only copy.
                </p>{/if}
              {@render choices(tree.choice, (choice) => {
                tree.choice = choice;
                review.remember = false;
              })}
            {/if}
          </fieldset>
        {/each}
      </div>
      <div aria-live="polite" class="text-small shrink-0 min-h-10">
        {#if removing}
          <p class={{ 'text-status-danger-label': permanent > 0 }}>
            {[
              trash ? trash + ' to ' + platform.words.trash : '',
              permanent ? permanent + ' to delete permanently' : ''
            ]
              .filter(Boolean)
              .join(', ')}. Includes ignored files and uncommitted edits.
            {permanent
              ? 'Permanent deletion can’t be undone.'
              : review.action === 'Archive'
                ? 'Undo Archive won’t restore files.'
                : ''}
          </p>
        {:else}
          <p>Keep all files for now.</p>
        {/if}
        {#if review.days && trash + permanent < review.trees.length}
          <p>
            After {review.days}
            {review.days === 1 ? 'day' : 'days'}, clean, unused copies go to {platform.words.trash},
            including ignored files. Change this in Settings → Manage worktrees.
          </p>
        {/if}
      </div>
    {/if}
    {#if review.action === 'Archive' && !review.trees.length && !review.stop}
      <p>You can restore {review.count === 1 ? 'this chat' : 'these chats'} from Archive.</p>
    {/if}
    {#if review.archiveFolder && review.action === 'Archive' && !cleanup.error && !review.completed && (compact ? review.trees[0].choice !== 'keep' : !review.stop && (trash === review.trees.length || permanent === review.trees.length) && !review.trees.some((t) => t.orphan))}
      <label class="text-content-primary mt-2 flex items-start gap-2 font-medium">
        <input
          class="accent-accent mt-0.5 size-4 shrink-0"
          type="checkbox"
          disabled={cleanup.busy}
          checked={review.remember}
          onchange={(event) => {
            review.remember = event.currentTarget.checked;
            review.global = false;
          }}
        />
        Always stop work and {rememberPermanent ? 'permanently delete' : 'trash'} worktree files when
        I archive
      </label>
      {#if review.remember}
        {#if !review.trees.length}<p class="text-small">
            Future archives will move worktree files to {platform.words.trash}, including ignored
            files and uncommitted edits.
          </p>{/if}
        <fieldset
          disabled={cleanup.busy}
          aria-label="Where to skip archive review"
          class="bg-surface-window grid grid-cols-2 gap-1 rounded-10 p-1"
        >
          {#each ['This folder', 'Global'] as label, i}
            <button
              type="button"
              aria-pressed={review.global === (i === 1)}
              class="pressable text-small min-h-8 rounded-6 font-medium {review.global === (i === 1)
                ? 'bg-accent-surface text-accent-label ring-accent/40 ring-1 ring-inset'
                : 'text-content-secondary hover:bg-surface-card-hover'}"
              onclick={() => (review.global = i === 1)}
            >
              {label}
            </button>
          {/each}
        </fieldset>
        <p class="text-small">
          {review.global
            ? 'Skip review in all folders and for chats outside folders.'
            : 'Skip review only for chats directly in this folder.'}
        </p>
      {/if}
    {/if}
    {#if review.completed && cleanup.error}<p>
        Already cleaned up {review.completed}
        {review.completed === 1 ? 'worktree' : 'worktrees'}. Cancel keeps the remaining folders.
      </p>{/if}
    {#if cleanup.error}<p role="alert" class="text-status-danger-label">
        {cleanup.error}
        <button type="button" class="underline" disabled={cleanup.busy} onclick={refreshCleanup}>
          Check again
        </button>
      </p>{/if}
  </Confirm>
{/if}
