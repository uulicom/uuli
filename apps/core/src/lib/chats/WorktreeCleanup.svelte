<script lang="ts">
  import Confirm from '#lib/ui/Confirm.svelte';
  import { cleanup, cancelCleanup, confirmCleanup } from './cleanup.svelte.ts';
  import { chats } from './store.svelte.ts';
  const review = $derived(cleanup.review);
  const permanent = $derived(review?.trees.filter((t) => t.choice === 'permanent').length ?? 0);
  const trash = $derived(review?.trees.filter((t) => t.choice === 'trash').length ?? 0);
  const removing = $derived(trash + permanent > 0);
  const options = [
    ['keep', 'Keep'],
    ['trash', 'Move to Trash'],
    ['permanent', 'Delete permanently']
  ] as const;
</script>

{#if review}
  <Confirm
    title={review.action === 'Archive' ? 'Archive chats' : 'Delete chats'}
    confirm={permanent
      ? review.action === 'Archive'
        ? 'Archive and delete files'
        : 'Delete chats and files'
      : removing
        ? review.action + ' and trash files'
        : review.action + ' and keep files'}
    danger={permanent > 0 || review.action === 'Delete'}
    busy={cleanup.busy}
    oncancel={cancelCleanup}
    onconfirm={confirmCleanup}
  >
    <p>Choose what to do with the worktrees. Git keeps your branches and commits.</p>
    <div class="flex max-h-[45vh] flex-col gap-3 overflow-y-auto py-1">
      {#each review.trees as tree (tree.chat + ':' + tree.name)}
        <fieldset
          class="bg-surface-page border-border-subtle flex min-w-0 flex-col gap-2 rounded-12 border p-3"
          disabled={cleanup.busy}
          aria-label={tree.name}
        >
          <p class="text-content-primary truncate font-semibold">
            {chats.list.find((c) => c.id === tree.chat)?.title || 'New chat'}
          </p>
          <p class="text-small font-mono break-words">~/Uuli Worktrees/<wbr />{tree.name}</p>
          {#if 'reason' in tree}
            <p>Keeping this worktree. {tree.reason}</p>
          {:else}
            <p class:text-status-caution-label={tree.dirty}>
              {tree.dirty ? 'Uncommitted changes' : 'No pending Git changes'}{tree.active
                ? ' · Active session'
                : ''}
            </p>
            <div class="border-border-subtle flex gap-1 rounded-8 border p-1 max-[445px]:flex-col">
              {#each options as [value, label]}
                <button
                  type="button"
                  aria-pressed={tree.choice === value}
                  class="text-small flex-1 whitespace-nowrap rounded-6 px-2 py-1.5 font-medium {tree.choice ===
                  value
                    ? value === 'permanent'
                      ? 'bg-status-danger-surface text-status-danger-label ring-status-danger-label/40 ring-1 ring-inset'
                      : 'bg-accent-surface text-accent-label ring-accent/40 ring-1 ring-inset'
                    : 'hover:bg-surface-card'}"
                  onclick={() => (tree.choice = value)}
                >
                  {label}
                </button>
              {/each}
            </div>
          {/if}
        </fieldset>
      {/each}
    </div>
    {#if removing}
      <p class:text-status-danger-label={permanent > 0}>
        {trash && permanent
          ? trash + ' to Trash, ' + permanent + ' to delete permanently. '
          : ''}Cleanup includes ignored files and uncommitted edits. {permanent
          ? 'Permanent deletion can’t be undone.'
          : review.action === 'Archive'
            ? 'Undo Archive won’t restore files.'
            : ''}
      </p>
    {/if}
    {#if review.completed && cleanup.error}<p>
        Already cleaned up {review.completed}
        {review.completed === 1 ? 'worktree' : 'worktrees'}. Cancel keeps the remaining folders.
      </p>{/if}
    {#if cleanup.error}<p role="alert" class="text-status-danger-label">{cleanup.error}</p>{/if}
  </Confirm>
{/if}
