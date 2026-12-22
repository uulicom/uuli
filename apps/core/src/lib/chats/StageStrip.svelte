<script lang="ts">
  import { layers, type SidebarRun } from './sidebar-runs.ts';
  import MissionControl from './MissionControl.svelte';
  let { run, id }: { run: SidebarRun; id: string } = $props();
  const runParent = $derived(run.parent);
  const runId = $derived(run.id);
</script>

<div class="max-h-[38vh] overflow-auto border-b border-border-subtle bg-surface-card text-small">
  <nav aria-label="Run stages" class="flex items-center gap-1 overflow-x-auto px-4 py-1.5 md:px-6">
    {#each layers(run) as stage, i}
      {@const selected = stage.children.includes(id)}
      {#snippet label()}
        {i + 1}. {stage.agent} <span aria-hidden="true" class={stage.tone}>{stage.mark}</span>
      {/snippet}
      {#if stage.children.length}
        <a
          href={'/chats/' + encodeURIComponent(selected ? id : stage.children[0])}
          aria-current={selected ? 'step' : undefined}
          aria-label={i + 1 + '. ' + stage.title}
          title={stage.title}
          class="shrink-0 rounded-8 px-2 py-1 {selected
            ? 'font-semibold text-accent-label bg-accent-surface'
            : 'hover:bg-surface-card-hover'}"
        >
          {@render label()}
        </a>
      {:else}
        <span class="shrink-0 px-2 py-1 text-content-muted" title={stage.title}>
          {@render label()}<span class="sr-only">{stage.title}</span>
        </span>
      {/if}
    {/each}
  </nav>
  {#if ['needs_user', 'waiting_gate', 'waiting_alignment', 'interrupted', 'paused_quota'].includes(run.runstate)}
    <div class="pb-2 px-4 md:px-6"><MissionControl parent={runParent} workerRun={runId} /></div>
  {/if}
</div>
