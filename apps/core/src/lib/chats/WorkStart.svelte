<script lang="ts">
  import { platform } from '#lib/platform.svelte.ts';
  import { send } from '../api.ts';
  import { compatibleCheckout } from './checkout.ts';
  import { faster } from './models.ts';
  import { onMount, untrack } from 'svelte';
  import ActionCard from './ActionCard.svelte';
  import Button from '#lib/ui/Button.svelte';
  import Dropdown from '#lib/ui/Dropdown.svelte';
  import type { WorkOffer } from './work.svelte.ts';

  let {
    compact = false,
    offer,
    busy,
    active,
    post,
    cancel
  }: {
    compact?: boolean;
    offer: WorkOffer;
    busy: boolean;
    active?: boolean;
    post: (body: Record<string, unknown>) => Promise<boolean>;
    cancel: () => void;
  } = $props();
  let checkout = $state<string>(
    untrack(() =>
      offer.isolated || offer.purpose
        ? offer.resume && compatibleCheckout(offer.purpose, 'resume')
          ? 'resume'
          : !offer.purpose && offer.preferredBranch === 'main' && offer.tips?.local
            ? 'local'
            : offer.base
        : 'current'
    )
  );
  let autoSave = $state(untrack(() => faster(offer.mode)));
  let commands = $state(
    untrack(() => platform.projectCommands && (offer.mode === 'approve' || offer.mode === 'auto'))
  );
  let downloads = $state(untrack(() => offer.mode === 'auto' && !!offer.downloads));
  let details = $state(false);
  let branches = $state<{ ref: string; sha: string }[]>([]);
  let selected = $state('');
  let loading = $state(false);
  onMount(() => {
    if (
      offer.isolated &&
      offer.preferredBranch &&
      !offer.purpose &&
      checkout !== 'resume' &&
      offer.preferredBranch !== 'main'
    )
      void pick('branch', offer.preferredBranch);
  });
  async function pick(value: string, preferred?: string) {
    checkout = value;
    if (value !== 'branch') return;
    selected = '';
    loading = true;
    try {
      const result = await send<{ branches: typeof branches }>(
        `/api/chats/${encodeURIComponent(offer.chat)}/work`,
        'POST',
        { branches: offer.path }
      );
      branches = result.branches;
      if (preferred && checkout === 'branch') {
        const branch =
          branches.find((b) => b.ref === 'refs/heads/' + preferred) ??
          branches.find((b) => b.ref === 'refs/remotes/origin/' + preferred);
        if (branch) selected = branch.ref + '@' + branch.sha;
      }
    } catch {
      branches = [];
    } finally {
      loading = false;
    }
  }
  const disabled = $derived(
    busy || (!!offer.purpose && !commands) || (checkout === 'branch' && !selected)
  );
  const deferred = $derived(!!offer.answerId && !offer.requestId);
  function start(resume: boolean) {
    void post({
      start: offer.path,
      requestId: offer.requestId,
      ...(deferred && resume ? { continue: true, answerId: offer.answerId } : {}),
      checkout,
      resumeBranch:
        checkout === 'resume' ? offer.resume : checkout === 'branch' ? selected : undefined,
      commands,
      mode: offer.mode,
      downloads: commands && downloads,
      fileSaving: autoSave ? 'auto' : 'default'
    });
  }
  const choices = $derived(
    [
      ...(offer.resume ? [{ value: 'resume', label: 'Resume · ' + offer.resume }] : []),
      { value: 'head', label: 'New worktree from current commit' },
      ...(offer.base === 'main' || offer.tips?.main
        ? [{ value: 'main', label: 'New worktree from origin/main' }]
        : []),
      ...(offer.base === 'local' || offer.tips?.local
        ? [{ value: 'local', label: 'New worktree from main' }]
        : []),
      { value: 'branch', label: 'New worktree from another branch' },
      { value: 'current', label: 'Work in this folder' }
    ].filter((option) => compatibleCheckout(offer.purpose, option.value))
  );
</script>

<ActionCard
  busy={active ?? busy}
  icon="briefcase"
  label="Work session · 8 hours, renewable"
  title={offer.shown}
  class="text-small mx-auto mb-2 w-full max-w-[44rem]"
>
  <div class="flex min-w-0 flex-col gap-2">
    {#if offer.purpose === 'dev-server'}
      <p class="text-content-secondary text-small">
        Development servers run in an isolated worktree.
      </p>
    {/if}
    {#if offer.purpose === 'checkout-pr'}
      <p class="text-content-secondary text-small">
        Uuli will check out the PR in a new worktree. Your current folder stays untouched.
      </p>
    {:else if choices.length === 1}
      <p class="font-medium">{choices[0].label}</p>
    {:else}
      <Dropdown
        label="Checkout"
        size={compact ? 'sm' : 'md'}
        value={checkout}
        disabled={busy}
        onchange={(v) => void pick(v)}
        options={choices}
      />
    {/if}
    {#if checkout === 'branch'}
      {#if !branches.length}<p class="text-caption text-content-secondary">
          {loading ? 'Reading local branches…' : 'No readable branches. Choose another checkout.'}
        </p>
      {:else}<Dropdown
          label="Starting branch"
          value={selected}
          disabled={busy || loading}
          onchange={(v) => (selected = v)}
          options={[
            { value: '', label: 'Choose a branch…' },
            ...branches.map(({ ref, sha }) => ({
              value: ref + '@' + sha,
              label: ref.replace(/^refs\/(heads|remotes)\//, '') + ' · ' + sha.slice(0, 10)
            }))
          ]}
        />
      {/if}
    {/if}
    {#if offer.tips?.main && offer.tips.local && offer.tips.main !== offer.tips.local}
      <p class="text-caption text-content-secondary">
        Local main ({offer.tips.local}) differs from the last fetched origin/main ({offer.tips
          .main}). New worktrees exclude uncommitted edits.
      </p>
    {/if}
    {#if checkout === 'current'}
      <p class="text-content-muted text-caption">
        Uuli can edit your uncommitted changes.{#if offer.previews}
          Choose a new worktree for {platform.os === 'darwin'
            ? 'PR checkout or development servers'
            : 'development servers'}.{/if}
      </p>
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
    {#if platform.projectCommands}
      <label class="flex items-center gap-2">
        <input
          type="checkbox"
          class="accent-(--color-accent) size-4 shrink-0"
          bind:checked={commands}
          disabled={busy}
        />
        {platform.os === 'darwin'
          ? 'Allow checks and commands that can edit files'
          : 'Allow offline checks and commands in a temporary copy. Changes to the copy are discarded.'}
      </label>
      {#if offer.purpose && !commands}
        <p class="text-caption text-content-muted ms-6">
          Required for {offer.purpose === 'checkout-pr' ? 'PR checkout' : 'development servers'}.
        </p>
      {/if}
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
    {:else}
      <p class="text-caption text-content-muted">
        Checks and shell commands are unavailable on {platform.words.system}.
      </p>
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
    {#if deferred}
      <Button variant="quiet" size="sm" {disabled} onclick={() => start(false)}>
        {checkout === 'resume' ? 'Resume only' : 'Start only'}
      </Button>
    {/if}
    <Button variant="primary" size="sm" {disabled} onclick={() => start(true)}>
      {offer.requestId || deferred
        ? checkout === 'resume'
          ? 'Resume & continue'
          : 'Start & continue'
        : 'Start session'}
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
