<script lang="ts">
  import { faster } from './models.ts';
  import { untrack } from 'svelte';
  import ActionCard from './ActionCard.svelte';
  import Button from '#lib/ui/Button.svelte';
  import Dropdown from '#lib/ui/Dropdown.svelte';
  import type { WorkOffer } from './work.svelte.ts';

  let {
    compact = false,
    offer,
    busy,
    post,
    cancel
  }: {
    compact?: boolean;
    offer: WorkOffer;
    busy: boolean;
    post: (body: Record<string, unknown>) => Promise<boolean>;
    cancel: () => void;
  } = $props();
  let checkout = $state<string>(
    untrack(() => (offer.isolated ? (offer.resume ? 'resume' : offer.base) : 'current'))
  );
  let autoSave = $state(untrack(() => faster(offer.mode)));
  let commands = $state(untrack(() => offer.mode === 'approve' || offer.mode === 'auto'));
  let downloads = $state(untrack(() => offer.mode === 'auto' && !!offer.downloads));
  let details = $state(false);
  const choices = $derived([
    ...(offer.resume ? [{ value: 'resume', label: 'Resume · ' + offer.resume }] : []),
    { value: 'head', label: 'New worktree from current commit' },
    ...(offer.base === 'main' ? [{ value: 'main', label: 'New worktree from origin/main' }] : []),
    ...(offer.base === 'local' ? [{ value: 'local', label: 'New worktree from main' }] : []),
    { value: 'current', label: 'Work in this folder' }
  ]);
</script>

<ActionCard
  icon="briefcase"
  label="Work session · Up to 8 hours"
  title={offer.shown}
  class="text-small mx-auto mb-2 w-full max-w-[44rem]"
>
  <div class="flex min-w-0 flex-col gap-2">
    {#if compact}
      <!-- Keep the checkout menu inside the native pill's visible bounds. -->
      <select
        class="field text-small h-8 min-w-0"
        aria-label="Checkout"
        bind:value={checkout}
        disabled={busy}
      >
        {#each choices as choice (choice.value)}
          <option value={choice.value}>{choice.label}</option>
        {/each}
      </select>
    {:else}
      <Dropdown
        label="Checkout"
        value={checkout}
        disabled={busy}
        onchange={(v) => (checkout = v)}
        options={choices}
      />
    {/if}
    {#if checkout === 'current'}
      <p class="text-content-muted text-caption">Uuli can edit your uncommitted changes.</p>
    {/if}
    <label class="flex items-center gap-2">
      <input
        type="checkbox"
        class="accent-(--color-accent) size-4 shrink-0"
        bind:checked={autoSave}
        disabled={busy}
      />
      Auto-save new files and edits for this session
    </label>
    {#if autoSave}
      <p class="text-caption text-content-muted ms-6">
        Includes large changes and edits after reading other sources. Sensitive files, moves and
        deletions still need approval.
      </p>
    {/if}
    <label class="flex items-center gap-2">
      <input
        type="checkbox"
        class="accent-(--color-accent) size-4 shrink-0"
        bind:checked={commands}
        disabled={busy}
      />
      Allow checks and commands that can edit files
    </label>
    {#if commands && offer.downloads && (offer.mode === 'approve' || offer.mode === 'auto')}
      <label class="flex items-center gap-2">
        <input
          type="checkbox"
          class="accent-(--color-accent) size-4 shrink-0"
          bind:checked={downloads}
          disabled={busy}
        />Allow package and Git downloads for this session
      </label>
    {/if}
  </div>
  <div class="action-footer">
    <button
      type="button"
      class="text-content-muted hover:text-content text-caption me-auto cursor-pointer underline-offset-2 hover:underline"
      aria-expanded={details}
      onclick={() => (details = !details)}
    >
      {details ? 'Hide details' : 'Details'}
    </button>
    <Button variant="quiet" size="sm" disabled={busy} onclick={cancel}>Not now</Button>
    <Button
      variant="primary"
      size="sm"
      disabled={busy}
      onclick={() =>
        void post({
          start: offer.path,
          requestId: offer.requestId,
          checkout,
          commands,
          mode: offer.mode,
          downloads: commands && downloads,
          fileSaving: autoSave ? 'auto' : 'default'
        })}
    >
      {busy ? 'Starting…' : offer.requestId ? 'Start and continue' : 'Start session'}
    </Button>
  </div>
  {#if details}
    <div class="action-detail text-content-secondary text-caption">
      {#if checkout === 'resume'}
        Uuli reopens this chat’s worktree with your changes intact.
      {:else if checkout === 'current'}
        Uuli works directly in this folder on the current branch.
      {:else}
        Uuli creates a branch in <code>~/Uuli Worktrees</code> using local Git history. Uncommitted changes
        stay in the original folder.
      {/if}
      {#if !autoSave}Your file review settings apply.{/if} Commit approvals stay separate.
    </div>
  {/if}
</ActionCard>
