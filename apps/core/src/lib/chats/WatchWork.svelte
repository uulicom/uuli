<script lang="ts">
  import Icon from '#lib/ui/Icon.svelte';
  import { runActivityLink, runBadge, type SidebarRun } from './sidebar-runs.ts';

  let { runs }: { runs: SidebarRun[] } = $props();
  const active = $derived(
    runs
      .filter((run) => !['completed', 'cancelled', 'failed'].includes(run.runstate))
      .sort((a, b) => b.started - a.started)
  );
</script>

{#if active.length}
  <nav
    aria-label="Active workflows"
    class="mb-1.5 max-h-24 overflow-y-auto rounded-12 border border-border-subtle bg-surface-card divide-y divide-border-subtle"
  >
    {#each active as run (run.id)}
      {@const badge = runBadge(run)}
      <a
        href={runActivityLink(run)}
        class="flex items-center gap-2.5 px-3 py-2 hover:bg-surface-card-hover focus-visible:-outline-offset-2"
        title={run.title}
      >
        <Icon name="activity" size={18} class="shrink-0 {badge.tone}" />
        <span class="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2">
          <span class="truncate font-semibold">{run.title}</span>
          <span class="text-caption {badge.tone}">{badge.label}</span>
        </span>
        <span class="inline-flex shrink-0 items-center gap-1 font-semibold text-accent-label">
          Watch the work <Icon name="arrow-right" size={15} />
        </span>
      </a>
    {/each}
  </nav>
{/if}
