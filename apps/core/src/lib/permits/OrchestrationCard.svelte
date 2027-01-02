<script lang="ts">
  import ActionCard from '../chats/ActionCard.svelte';
  import { modes } from '../chats/models.ts';
  import Button from '../ui/Button.svelte';
  import type { OrchestrationReview } from './types.ts';
  let {
    review,
    title,
    detail,
    source,
    busy,
    reply
  }: {
    review: OrchestrationReview;
    title: string;
    detail: string;
    source?: string;
    busy: boolean;
    reply: (allow: boolean) => Promise<void>;
  } = $props();
  const eligible = $derived(review.runs.filter((r) => !r.skip));
  const skipped = $derived(review.runs.filter((r) => r.skip));
  const grants = $derived(review.permissions);
  const mode = $derived(
    review.mode === 'auto'
      ? 'Auto'
      : (modes.find((m) => m.value === review.mode)?.label ?? review.mode)
  );
  const verb = $derived(
    {
      grant_permissions: 'Allow',
      set_mode: 'Switch to ' + mode,
      advance_gate: 'Advance',
      swap_worker: 'Replace and retry',
      retry: 'Retry',
      broadcast: 'Send guidance',
      stop: 'Stop'
    }[review.action]
  );
</script>

<ActionCard
  {busy}
  approval
  icon="key"
  label="Worker request"
  title={review.action === 'set_mode' ? `Switch workers to ${mode}?` : title}
  meta={source}
  tone={review.action === 'stop' ? 'danger' : 'review'}
>
  {#if review.reason}<p class="text-small text-content-secondary">{review.reason}</p>{/if}
  {#if grants}
    <ul class="grid gap-2 text-small">
      {#if grants.autoSave}<li>Save file changes in isolated worktrees</li>{/if}
      {#if grants.commands}
        <li>
          Run {grants.commandPrefixes?.length
            ? 'sandboxed checks starting with'
            : 'all supported sandboxed checks'}
          {#if grants.commandPrefixes?.length}
            <div class="mt-1.5 flex flex-wrap gap-1.5">
              {#each grants.commandPrefixes as prefix}
                <code
                  class="rounded-6 bg-surface-inset px-2 py-1 whitespace-pre-wrap wrap-anywhere"
                  dir="ltr"
                >
                  {prefix}
                </code>
              {/each}
            </div>
          {/if}
        </li>
      {/if}
    </ul>
  {/if}
  {#if review.target}<p class="text-small font-semibold">{review.target}</p>{/if}
  {#if review.guidance}<blockquote class="action-detail text-small whitespace-pre-wrap">
      {review.guidance}
    </blockquote>{/if}
  {#each [eligible, skipped] as runs, index}
    {#if runs.length}
      <div class="grid gap-1.5">
        <h4 class="text-caption font-semibold text-content-secondary">
          {runs.length}
          {runs.length === 1 ? 'run' : 'runs'}
          {index ? 'unchanged' : 'selected'}{!index && review.stageRole === 'build'
            ? ' · Build stages only'
            : ''}
        </h4>
        <ul
          class={[
            'rounded-12 border border-border-subtle divide-y divide-border-subtle max-h-56 overflow-y-auto',
            { 'bg-surface-page': !index }
          ]}
        >
          {#each runs as run}
            <li class="grid gap-0.5 px-3 py-2 text-small">
              <div class="flex flex-wrap items-baseline justify-between gap-x-3">
                <span class="font-medium" title={run.id}>{run.title || run.id}</span>
                <span class="text-caption text-content-secondary">{run.workers.join(' · ')}</span>
              </div>
              {#if run.folder}<p class="text-caption text-content-secondary">
                  Folder · {run.folder}
                </p>{/if}
              {#if run.skip}<p class="text-caption text-content-secondary">{run.skip}</p>{/if}
            </li>
          {/each}
        </ul>
      </div>
    {/if}
  {/each}
  {#if review.restart}<p class="text-small font-medium">Active workers will restart.</p>{/if}
  <p class="text-small text-content-secondary">{detail}</p>
  <div class="flex flex-wrap items-center gap-2">
    <Button size="sm" disabled={busy || !eligible.length} onclick={() => void reply(true)}>
      {verb}
    </Button>
    <Button variant="quiet" size="sm" disabled={busy} onclick={() => void reply(false)}>
      Not now
    </Button>
  </div>
</ActionCard>
