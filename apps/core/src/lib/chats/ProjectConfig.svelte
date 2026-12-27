<script lang="ts">
  import type { Snippet } from 'svelte';
  import { Refused, send } from '../api.ts';
  import Icon from '../ui/Icon.svelte';
  import Button from '../ui/Button.svelte';
  import { toast } from '../ui/toast.svelte.ts';
  import {
    repoRows,
    repoDiff,
    projectActions,
    type ApprovedAction,
    type RepoReview
  } from './repo-config.ts';

  let {
    path,
    name,
    ondone,
    showActions = false,
    actionList
  }: {
    path: string;
    name: string;
    ondone?: () => void;
    showActions?: boolean;
    actionList?: Snippet<[ApprovedAction[]]>;
  } = $props();
  let review = $state<RepoReview>();
  let open = $state(false);
  let busy = $state(false);
  let message = $state('');
  let serial = 0;
  const changed = $derived(!!review?.previous && !!review?.config);
  const t3 = $derived(review?.source === 't3.json');
  const applied = $derived(review?.state === 'applied');
  const blocked = $derived(review?.state === 'blocked');
  const rows = $derived(repoRows(review?.config));
  const diff = $derived(repoDiff(review?.config, review?.previous));
  const tasks = $derived(
    applied && !review?.problem && review?.config && review.revision
      ? projectActions(review.config, review.revision)
      : []
  );
  const example = JSON.stringify(
    {
      actions: [
        {
          id: 'version',
          name: 'Node version',
          command: 'node --version',
          runIn: 'terminal',
          confirm: true
        }
      ]
    },
    null,
    2
  );

  async function refresh(
    current: string,
    action: 'inspect' | 'defer' | 'apply' | 'forget' = 'inspect',
    revision?: string
  ) {
    const request = ++serial;
    if (action !== 'inspect') busy = true;
    try {
      const result = await send<RepoReview>('/api/projects/config', 'POST', {
        path: current,
        action,
        revision
      });
      if (request !== serial || current !== path) return;
      message = '';
      if (
        action !== 'inspect' ||
        result.state !== review?.state ||
        result.revision !== review?.revision ||
        result.source !== review?.source
      )
        open = result.state === 'pending' || result.state === 'blocked';
      review = result;
      if (action !== 'inspect') {
        if (action === 'apply' && result.state === 'applied')
          toast('Saved repository settings for ' + name + '.');
        if (action === 'forget') toast('Removed saved repository settings.');
        ondone?.();
      }
    } catch (e) {
      if (request === serial)
        message =
          e instanceof Refused && e.status === 404
            ? 'Open the original folder in Projects to review its settings.'
            : 'Couldn’t check repository settings.';
    } finally {
      if (request === serial) busy = false;
    }
  }
  $effect(() => {
    const current = path;
    review = undefined;
    message = '';
    busy = false;
    void refresh(current);
    const recheck = () => {
      if (!busy && document.visibilityState === 'visible') void refresh(current);
    };
    window.addEventListener('focus', recheck);
    const timer = setInterval(recheck, 30000);
    return () => {
      serial++;
      window.removeEventListener('focus', recheck);
      clearInterval(timer);
    };
  });
  async function copy(command: string) {
    try {
      await navigator.clipboard.writeText(command);
      toast('Copied command.');
    } catch {
      toast('Select the command to copy it.');
    }
  }
</script>

{#snippet settings(items: (ReturnType<typeof repoRows>[number] & { before?: string })[])}
  <dl class="divide-y divide-border-subtle rounded-12 border border-border-subtle bg-surface-card">
    {#each items as row (row.key)}
      <div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-3 py-2 text-small">
        <dt class="flex min-w-0 items-center gap-2 font-semibold">
          <Icon name={row.icon} size={15} /><span class="[overflow-wrap:anywhere]">
            {row.label}
          </span>
        </dt>
        <dd class="flex min-w-0 flex-wrap items-center gap-2 [overflow-wrap:anywhere]">
          {#if row.before}<s class="text-content-secondary font-mono">{row.before}</s>{/if}
          <code class={row.before ? 'text-accent-label font-semibold' : ''}>{row.value}</code>
          {#if row.command}<Button
              variant="quiet"
              size="sm"
              title={'Copy ' + row.label + ' command'}
              aria-label={'Copy ' + row.label + ' command'}
              onclick={() => copy(row.command!)}
            >
              <Icon name="copy" size={13} />
            </Button>{/if}
        </dd>
      </div>
    {/each}
  </dl>
{/snippet}

{#if showActions && !message}
  {#if !review}
    <p role="status" class="text-small text-content-secondary">Checking repository settings…</p>
  {:else if review.state === 'none' && review.problem}
    <p role="status" class="text-small">{review.problem}</p>
  {:else if tasks.length}
    {@render actionList?.(tasks)}
  {:else if review.state === 'none' || (applied && !review.problem)}
    <p class="text-small text-content-secondary">
      No project actions yet. Add an <code>actions</code> list to
      <code class="wrap-anywhere">{path}/{review.source ?? 'uuli.json'}</code>.
    </p>
  {/if}
  {#if review && !tasks.length && (blocked || (!review.problem && !review.config?.actions?.length && !review.config?.checks.length))}
    <details class="text-small">
      <summary class="font-semibold text-accent-label">View a valid example</summary>
      <pre
        class="mt-2 rounded-10 bg-surface-inset p-3 whitespace-pre-wrap wrap-anywhere">{example}</pre>
    </details>
  {/if}
{/if}
{#if message}
  <div class="flex items-center gap-2 text-small" role="alert">
    {message}<Button variant="quiet" size="sm" onclick={() => refresh(path)}>Try again</Button>
  </div>
{:else if review && review.state !== 'none'}
  {#if !open}
    <div
      class="flex flex-wrap items-center justify-between gap-2 rounded-10 bg-surface-inset px-3 py-2 text-small"
    >
      <span class="flex items-center gap-2">
        <Icon name="code" size={15} />{review.source} · {blocked
          ? 'Can’t apply'
          : applied
            ? 'Settings saved'
            : 'Setup available'}
      </span>
      <Button variant="quiet" size="sm" onclick={() => (open = true)}>
        {applied ? 'View settings' : 'Review ' + review.source}
      </Button>
    </div>
  {:else}
    <section
      class="grid min-w-0 gap-3 rounded-14 border border-border-control bg-surface-inset p-4"
      aria-label="Repository settings"
    >
      <div class="flex items-center gap-3">
        <span
          class="grid size-9 shrink-0 place-items-center rounded-10 bg-accent-surface text-accent-label"
        >
          <Icon name="layers" size={20} />
        </span>
        <div>
          <p class="text-small font-semibold text-accent-label">
            {t3 ? 'Import from T3' : changed ? 'Repository changed' : 'Repository setup'} · {review.source}
          </p>
          <h3 class="font-heading text-reading font-semibold">
            {blocked
              ? 'Check ' + review.source
              : applied
                ? 'Saved repository settings'
                : 'Review ' + review.source}
          </h3>
        </div>
      </div>
      <p class="text-small font-mono text-content-secondary [overflow-wrap:anywhere]">
        {path}/{review.source}
      </p>
      {#if review.problem}<p class="text-small" role="status">{review.problem}</p>{/if}
      {#if review.config}
        {#if changed && diff.length}
          <p class="text-small text-content-secondary">
            Your previous settings stay in place until you apply these changes.
          </p>
          {@render settings(diff)}
          <details>
            <summary class="text-small font-semibold text-accent-label">
              All proposed settings
            </summary>{@render settings(rows)}
          </details>
        {:else}
          {#if changed}<p class="text-small text-content-secondary">
              The file changed. The supported settings are the same.
            </p>{/if}
          {@render settings(rows)}
        {/if}
        {#if t3}
          <details class="text-small">
            <summary class="font-semibold text-accent-label">How T3 settings map to Uuli</summary>
            <p class="mt-2">
              Uuli imports setup, dev services, scripts as checks, actions and worktree preferences.
              The original t3.json stays untouched.
            </p>
          </details>
        {:else}
          <details class="text-small">
            <summary class="font-semibold text-accent-label">View parsed settings</summary>
            <pre class="mt-2 whitespace-pre-wrap [overflow-wrap:anywhere]">{JSON.stringify(
                review.config,
                null,
                2
              )}</pre>
          </details>
        {/if}
        {#if review.config.actions?.length || review.config.checks.length}
          <p class="text-small text-content-secondary">
            Running a project action uses your terminal account. Scripts can access your files and
            network. Review the code before you run it.
          </p>
        {/if}
        {#if review.config.worktree?.copyFiles.length}
          <p class="text-small text-content-secondary">
            <strong class="text-content-primary">These files may contain secrets.</strong> New worktrees
            from your local project get a separate copy of each ignored file when setup is enabled. PR
            and other branch checkouts skip copies. Anyone running code there can read it.
          </p>
        {/if}
        <div class="flex items-start gap-2 text-small text-content-secondary">
          <Icon name="shield" size={16} />
          <div>
            <b class="text-content-primary">
              {applied ? 'Folder Settings' : 'Save to Folder Settings'} · {name}
            </b>
            <p>
              {applied
                ? 'These settings apply to this project.'
                : 'Applying saves settings only. Nothing runs, no files are copied and permissions stay the same.'}
              Existing local launches take priority.
            </p>
          </div>
        </div>
      {/if}
      {#if blocked && review.previous}
        <details class="text-small">
          <summary>Last approved settings</summary>{@render settings(repoRows(review.previous))}
        </details>
      {/if}
      <div class="flex flex-wrap justify-end gap-2">
        {#if applied || review.previousRevision}<Button
            variant="quiet"
            disabled={busy}
            onclick={() =>
              refresh(path, 'forget', applied ? review?.revision : review?.previousRevision)}
          >
            Forget settings
          </Button>{/if}
        {#if blocked || applied}
          <Button variant="secondary" disabled={busy} onclick={() => (open = false)}>Done</Button>
        {:else}
          <Button
            variant="quiet"
            disabled={busy}
            onclick={() => refresh(path, 'defer', review?.revision)}
          >
            {changed ? 'Keep current settings' : 'Not now'}
          </Button>
          <Button {busy} onclick={() => refresh(path, 'apply', review?.revision)}>
            {changed ? 'Apply changes' : t3 ? 'Import settings' : 'Apply settings'}
          </Button>
        {/if}
      </div>
    </section>
  {/if}
{/if}
