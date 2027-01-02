<script lang="ts">
  import type { StageDefinition, AgentDefinition } from '@uuli/contract';
  import { pathLabel, pathLayers, stepNumber, pathOptions } from './workflow-paths.ts';
  import { statusLabel } from './workflow-activity.ts';
  import Icon from '#lib/ui/Icon.svelte';
  import AgentFace from './AgentFace.svelte';
  let {
    stages,
    agents,
    select,
    selected,
    progress
  }: {
    stages: StageDefinition[];
    agents: AgentDefinition[];
    select?: (id: string) => void;
    selected?: string;
    progress?: { stage: string; status?: string; child?: string }[];
  } = $props();
</script>

<div
  class="flex items-center gap-2 overflow-x-auto py-2 text-small"
  role="group"
  aria-label="Workflow paths"
>
  {#each pathLayers(stages) as layer, index}
    {#if index}<Icon name="arrow-right" class="shrink-0 text-content-muted" size={16} />{/if}
    <div class="grid gap-2 flex-1 min-w-36">
      {#if layer.length > 1}<strong class="text-caption text-accent-label">
          Parallel paths
        </strong>{/if}
      {#each layer as step (step.id)}
        {const agent = $derived(agents.find((a) => a.id === step.agentId))}
        {const task = $derived(progress?.findLast((t) => t.stage === step.id))}
        {const style = $derived(
          'grid gap-1 text-start rounded-10 border p-2.5 wrap-anywhere ' +
            (selected === step.id || task?.status === 'running'
              ? 'border-accent-line bg-accent-surface'
              : 'border-border-subtle bg-surface-card')
        )}
        {#snippet node()}
          <span class="flex gap-1.5 items-center text-caption text-content-secondary">
            {#if agent}<AgentFace {agent} size={24} />{agent.name}{:else}{step.targetOverride
                ?.cli ?? 'Choose an agent'}{/if}
          </span>
          <strong>
            {stepNumber(stages, stages.indexOf(step))}. {step.name || 'Untitled step'}
          </strong>
          <span class="text-caption text-content-secondary">{pathLabel(stages, step)}</span>
          {#if pathOptions(step)}<span class="text-caption text-content-secondary">
              {pathOptions(step)}
            </span>{/if}
          {#if progress}
            <span
              class="text-caption font-medium {task?.status === 'completed'
                ? 'text-status-success-label'
                : 'text-accent-label'}"
            >
              {task?.status ? statusLabel(task.status) : 'Waiting for inputs'}
            </span>
          {/if}
        {/snippet}
        {#if select}
          <button
            class={style}
            aria-pressed={selected === step.id}
            onclick={() => select?.(step.id)}
          >
            {@render node()}
          </button>
        {:else if task?.child}
          <a class={style} href={'/chats/' + encodeURIComponent(task.child)}>{@render node()}</a>
        {:else}
          <div class={style}>{@render node()}</div>
        {/if}
      {/each}
    </div>
  {/each}
</div>
