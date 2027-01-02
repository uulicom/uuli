<script lang="ts">
  import Icon from '#lib/ui/Icon.svelte';
  import ActivitySpinner from '#lib/ui/ActivitySpinner.svelte';
  import { pullTone, pullIcon, type PullSummary } from '../chats/pull-summary.ts';
  import { reviewURL, kindOf } from '../chats/forge.ts';
  let { summary, compact = false }: { summary: PullSummary; compact?: boolean } = $props();
  const { failed, inProgress, merged, total, rows } = $derived(summary);
</script>

{#if compact}
  <span class="flex items-center gap-2 text-caption tabular-nums whitespace-nowrap">
    {#if failed}<span
        role="img"
        aria-label="{failed} failed"
        title="{failed} failed"
        class="flex items-center gap-1 text-status-danger-label"
      >
        <Icon name="alert" size={14} />{failed}
      </span>{/if}
    {#if inProgress}
      <span
        role="img"
        aria-label="{inProgress} in progress"
        title="{inProgress} in progress"
        class="flex items-center gap-1 text-content-secondary"
      >
        <ActivitySpinner />{inProgress}
      </span>
    {/if}
    <span
      role="img"
      aria-label="{merged} of {total} merged"
      title="{merged} of {total} merged"
      class="flex items-center gap-1 text-accent-label"
    >
      <Icon name="merge" size={14} />{merged}/{total}
    </span>
  </span>
{:else}
  <section class="@container text-small text-content-primary" aria-label="Pull requests">
    <div
      class="mx-1.5 mt-2 flex items-center gap-1.5 border-t border-border-subtle pt-3 pb-1.5 text-caption font-medium text-content-secondary"
    >
      <Icon name="pull" size={14} /> Pull requests
      <span class="ms-auto">{merged} of {total} merged</span>
    </div>
    {#each rows as { title, state, link, label }}
      {const tone = $derived(pullTone(state))}
      <div class="flex items-center gap-1.5 px-1.5 py-1.5 rounded-6 hover:bg-surface-card">
        {#if state === 'building'}<ActivitySpinner />{:else}<Icon
            name={pullIcon(state)}
            size={14}
            class={tone + ' shrink-0'}
          />{/if}
        <span {title} class="min-w-0 flex-1 truncate">{title}</span>
        <span
          class="ms-auto text-caption {tone} flex shrink-0 flex-col items-end whitespace-nowrap @[265px]:flex-row @[265px]:gap-1"
        >
          {#if link}<a
              class="text-content-secondary hover:underline"
              href={reviewURL(link.repo, link.number)}
              target="_blank"
              rel="noreferrer"
              title={link.repo + ' · ' + title}
            >
              {kindOf(link.repo) === 'gitlab' ? '!' : '#'}{link.number}
            </a>{/if}
          <span title={label} class="max-w-24 truncate">{label}</span>
        </span>
      </div>
    {/each}
  </section>
{/if}
