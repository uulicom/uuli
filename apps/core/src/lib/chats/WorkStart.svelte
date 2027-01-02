<script lang="ts">
  import { platform } from '#lib/platform.svelte.ts';
  import { send } from '../api.ts';
  import { compatibleCheckout, type CheckoutReview } from './checkout.ts';
  import { faster } from './models.ts';
  import { onMount, untrack } from 'svelte';
  import ActionCard from './ActionCard.svelte';
  import Button from '#lib/ui/Button.svelte';
  import Dropdown from '#lib/ui/Dropdown.svelte';
  import type { WorkOffer } from './work.svelte.ts';

  let {
    compact = false,
    canContinue = false,
    continuing = false,
    offer,
    busy,
    active,
    post,
    cancel
  }: {
    compact?: boolean;
    canContinue?: boolean;
    continuing?: boolean;
    offer: WorkOffer;
    busy: boolean;
    active?: boolean;
    post: (body: Record<string, unknown>) => Promise<boolean>;
    cancel: () => void;
  } = $props();
  let checkout = $state<string>(
    untrack(() =>
      offer.resumeSettled
        ? offer.preferredBranch === 'main' && offer.tips?.local
          ? 'local'
          : offer.base
        : continuing && offer.purpose !== 'checkout-pr'
          ? offer.resume
            ? 'resume'
            : 'head'
          : offer.isolated || offer.purpose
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
  let review = $state.raw<CheckoutReview>();
  let bringing = $state<string[]>([]);
  let checking = $state(false);
  let guidance = $state('');
  let choosing = $state(false);
  const reviewing = $derived(
    offer.purpose !== 'checkout-pr' && (checkout === 'resume' || checkout === 'head')
  );
  let inspection = 0;
  async function refresh() {
    const seq = ++inspection;
    review = undefined;
    guidance = '';
    bringing = [];
    choosing = false;
    checking = reviewing;
    if (!reviewing) return;
    try {
      const result = await send<{ review?: CheckoutReview; message?: string }>(
        `/api/chats/${encodeURIComponent(offer.chat)}/work`,
        'POST',
        {
          reviewChanges: offer.path,
          resumeBranch: checkout === 'resume' ? offer.resume : undefined
        }
      );
      if (seq === inspection) {
        review = result.review;
        guidance = result.message ?? '';
      }
    } catch {
      // Leave the card open so the user can refresh or choose a different base.
    } finally {
      if (seq === inspection) checking = false;
    }
  }
  onMount(() => {
    if (
      !continuing &&
      !offer.resumeSettled &&
      offer.isolated &&
      offer.preferredBranch &&
      !offer.purpose &&
      checkout !== 'resume' &&
      offer.preferredBranch !== 'main'
    )
      void pick('branch', offer.preferredBranch);
    else void refresh();
    return () => {
      inspection++;
    };
  });
  async function pick(value: string, preferred?: string) {
    checkout = value;
    void refresh();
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
    busy ||
      (reviewing && !review) ||
      (!!offer.purpose && !commands) ||
      (checkout === 'branch' && !selected)
  );
  const deferred = $derived(canContinue && !!offer.answerId && !offer.requestId);
  async function start(resume: boolean) {
    if (disabled) return;
    const ok = await post({
      start: offer.path,
      requestId: offer.requestId,
      ...(deferred && resume ? { continue: true, answerId: offer.answerId } : {}),
      checkout,
      ...(reviewing && review ? { continuation: { token: review.token, files: bringing } } : {}),
      resumeBranch:
        checkout === 'resume' ? offer.resume : checkout === 'branch' ? selected : undefined,
      commands,
      mode: offer.mode,
      downloads: commands && downloads,
      fileSaving: autoSave ? 'auto' : 'default'
    });
    if (!ok && reviewing) void refresh();
  }
  const choices = $derived(
    [
      ...(offer.resume ? [{ value: 'resume', label: 'Resume · ' + offer.resume }] : []),
      {
        value: 'head',
        label:
          checkout === 'head' && review
            ? `New copy from ${review.branch || 'this commit'} · ${review.sha.slice(0, 10)}`
            : 'New copy from the current commit'
      },
      ...(offer.base === 'main' || offer.tips?.main
        ? [{ value: 'main', label: 'New copy from origin/main' }]
        : []),
      ...(offer.base === 'local' || offer.tips?.local
        ? [{ value: 'local', label: 'New copy from main' }]
        : []),
      { value: 'branch', label: 'New copy from another branch' },
      { value: 'current', label: 'Edit the original folder' }
    ].filter((option) => compatibleCheckout(offer.purpose, option.value))
  );
</script>

<ActionCard
  busy={active ?? busy}
  icon="briefcase"
  label="Work session · 8 hours, renewable"
  title={checkout === 'resume'
    ? 'Resume this working copy?'
    : checkout === 'current'
      ? 'Work in the original folder?'
      : 'Start in a separate copy?'}
  meta={offer.shown}
  class="text-small mx-auto mb-2 w-full max-w-[44rem]"
>
  {#snippet headerEnd()}
    {#if reviewing}
      <button
        type="button"
        class="text-caption text-accent-label ms-auto shrink-0 cursor-pointer font-medium hover:underline disabled:opacity-50"
        disabled={busy || checking}
        onclick={() => void refresh()}
      >
        {checking ? 'Checking…' : 'Refresh'}
      </button>
    {/if}
  {/snippet}
  <div class="grid min-w-0 gap-3 max-h-[30vh] overflow-y-auto">
    <div class="flex min-w-0 flex-col gap-2">
      {#if continuing && offer.resumeUnavailable && checkout !== 'current'}
        <p role="status" class="text-small text-content-secondary">
          Uuli couldn’t reopen the last working copy. Check that it’s still in Uuli Worktrees, or
          choose a new starting point. Edits made in the old copy won’t come along.
        </p>
      {/if}
      {#if offer.purpose === 'dev-server'}
        <p class="text-content-secondary text-small">The preview will run in the working copy.</p>
      {/if}
      {#if offer.purpose === 'checkout-pr'}
        <p class="text-content-secondary text-small">
          Uuli will check out the PR in a new worktree. Your current folder stays untouched.
        </p>
      {:else if choices.length === 1}
        <p class="font-medium">{choices[0].label}</p>
      {:else}
        <Dropdown
          label="Where to work"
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
      {#if (checkout === 'local' || checkout === 'main') && offer.tips?.main && offer.tips.local && offer.tips.main !== offer.tips.local}
        <p class="text-caption text-content-secondary">
          Local main ({offer.tips.local}) differs from the last fetched origin/main ({offer.tips
            .main}).
        </p>
      {/if}
      {#if reviewing}
        {#if !checking && !review}
          <p role="alert" class="text-caption text-content-secondary">
            {guidance ||
              'Uuli couldn’t verify this checkout. Check the project folder and refresh.'}
          </p>
        {:else if review && checkout === 'resume'}
          <p class="text-caption text-content-secondary">
            Pick up at <code>{review.sha.slice(0, 10)}</code> with this copy’s edits intact.
          </p>
        {/if}
        {#if review && checkout === 'head'}
          {#if review.files.length}
            {const available = $derived(review.files)}
            <details bind:open={choosing} class="rounded-12 border border-border-control px-3 py-2">
              <summary class="text-accent-label cursor-pointer font-medium">
                {bringing.length
                  ? `${bringing.length} of ${available.length} edits selected`
                  : `Choose from ${available.length} uncommitted ${available.length === 1 ? 'file' : 'files'}`}
              </summary>
              <div class="mt-1 flex flex-wrap items-center gap-2">
                <p class="text-caption text-content-secondary min-w-0 flex-1">
                  {bringing.length
                    ? 'Copies saved edits unstaged. Skips setup and ignored files.'
                    : 'Choose saved edits to copy. Your original stays untouched.'}
                </p>
                <button
                  type="button"
                  disabled={busy}
                  class="text-caption text-accent-label cursor-pointer font-medium hover:underline"
                  onclick={() =>
                    (bringing =
                      bringing.length === available.length ? [] : available.map((f) => f.name))}
                >
                  {bringing.length === available.length ? 'Clear all' : 'Select all'}
                </button>
              </div>
              <div class="mt-1 max-h-36 overflow-y-auto">
                {#each available as file (file.name)}
                  <label
                    class="hover:bg-accent-surface rounded-6 flex cursor-pointer items-center gap-2 px-1 py-1.5"
                  >
                    <input
                      type="checkbox"
                      class="accent-(--color-accent) size-4 shrink-0"
                      value={file.name}
                      bind:group={bringing}
                      disabled={busy}
                    />
                    <span class="min-w-0 flex-1 wrap-anywhere">{file.name}</span>
                    <span class="text-caption text-content-muted">
                      {file.added ? 'New' : 'Edited'}
                    </span>
                  </label>
                {/each}
              </div>
            </details>
          {/if}
          {#if review.skipped}
            <p class="text-caption text-content-secondary">
              {review.skipped}
              {review.skipped === 1 ? 'change stays' : 'changes stay'} behind. Uuli skips sensitive, linked,
              deleted, executable, binary and large files.
            </p>
          {:else if review.unavailable}
            <p class="text-caption text-content-secondary">
              Uuli couldn’t check local edits. Only committed files will come along.
            </p>
          {/if}
          {#if !choosing && bringing.length}
            <p class="text-caption text-content-secondary">
              The selected files will be unstaged. Uuli will skip saved setup steps and ignored
              files.
            </p>
          {:else if !choosing && !review.unavailable}
            <p class="text-caption text-content-secondary">
              Your original stays untouched. Only committed changes will come along.
            </p>
          {/if}
        {/if}
      {:else if checkout === 'current'}
        <p class="text-content-muted text-caption">
          Edits affect the original files, including uncommitted changes.{#if offer.previews}
            Choose a new copy for {platform.os === 'darwin'
              ? 'PR checkout or development servers'
              : 'development servers'}.{/if}
        </p>
      {:else if offer.purpose !== 'checkout-pr'}
        <p class="text-content-secondary text-small">
          Your original folder stays as it is. Only committed changes come along.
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
    {#if details}
      <div class="action-detail text-content-secondary text-caption">
        {#if checkout === 'resume'}
          Uuli reopens this chat’s worktree with your changes intact.
        {:else if checkout === 'current'}
          Uuli works directly in this folder on the current branch.
        {:else}
          Uuli creates a branch in <code>~/Uuli Worktrees</code> using local Git history. Any edits you
          bring are copied, never moved.
        {/if}
        {#if !autoSave}Your file review settings apply.{/if} Commit approvals stay separate.
      </div>
    {/if}
  </div>
  <div class="action-footer sticky inset-be-0 bg-surface-card">
    <button
      type="button"
      class="text-content-muted hover:text-content text-caption me-auto cursor-pointer underline-offset-2 hover:underline"
      aria-expanded={details}
      onclick={() => (details = !details)}
    >
      {details ? 'Hide details' : 'Details'}
    </button>

    <Button variant="primary" size="sm" {disabled} onclick={() => start(true)}>
      {offer.requestId || deferred
        ? checkout === 'resume'
          ? 'Resume & continue'
          : 'Start & continue'
        : checkout === 'resume'
          ? 'Resume session'
          : bringing.length
            ? 'Start with edits'
            : checkout === 'current'
              ? 'Work in original'
              : continuing
                ? 'Start new copy'
                : 'Start session'}
    </Button>
    {#if deferred}
      <Button variant="secondary" size="sm" {disabled} onclick={() => start(false)}>
        {checkout === 'resume' ? 'Resume only' : 'Start only'}
      </Button>
    {/if}
    <Button variant="quiet" size="sm" disabled={busy} onclick={cancel}>Not now</Button>
  </div>
</ActionCard>
