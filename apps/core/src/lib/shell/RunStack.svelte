<script lang="ts">
  import AgentFace from '#lib/chats/AgentFace.svelte';
  import WorkerIdentity from '#lib/chats/WorkerIdentity.svelte';
  import { goto } from '$app/navigation';
  import { agentsLink } from '#lib/chats/team.ts';
  import { elapsed } from '#lib/chats/activity.ts';
  import { layers, runBadge, runLink, type SidebarRun } from '#lib/chats/sidebar-runs.ts';
  import WaitInfo from '#lib/chats/WaitInfo.svelte';

  let {
    run,
    title,
    oncontextmenu,
    selected,
    pending,
    now
  }: {
    run: SidebarRun;
    title: string;
    oncontextmenu?: (e: MouseEvent) => void;
    selected: boolean;
    pending: boolean;
    now: number;
  } = $props();
  const badge = $derived(runBadge(run, pending));
  const stages = $derived(layers(run, badge));
  const duration = $derived(elapsed((run.finished ?? now) - run.started));
  const agent = $derived(stages[run.idx].agent);
  const icon = $derived(stages[run.idx]?.icon);
  const spec = $derived(stages[run.idx]?.spec);
</script>

<div
  class="flex items-center rounded-8 text-caption {selected
    ? 'bg-accent-surface'
    : 'hover:bg-surface-card'}"
>
  <a
    class="grid grid-cols-1 min-w-0 flex-1 gap-0.5 px-1.5 py-1.5 rounded-8"
    href={runLink(run)}
    {oncontextmenu}
    aria-current={selected ? 'page' : undefined}
    title={[title, agent, badge.label, duration].join(' · ')}
  >
    <span class="flex items-center gap-1.5">
      {#if spec}<WorkerIdentity {spec} iconOnly size={22} />{:else if icon}<AgentFace
          agent={{ id: run.id, name: agent, icon }}
          size={22}
        />{/if}
      <span class="flex-1 truncate text-small font-medium">{title}</span>
      <span class="truncate max-w-[65%] font-medium {badge.tone}">
        <span aria-hidden="true">{badge.mark}</span>
        {#if badge.label === 'Running'}<span class="sr-only">
            Running ·
          </span>{agent}{:else}{badge.label}{/if}
      </span>
    </span>
    <span class="flex items-center gap-1" class:ms-7={!!spec || !!icon}>
      {#if spec && stages.length === 1}<span class="truncate text-content-secondary">
          {[spec.model, spec.reasoning, spec.mode].filter(Boolean).join(' · ')}
        </span>{:else}
        {#each stages.length === 1 && badge.label === 'Running' ? [] : stages as stage}
          <span title={stage.title} class="min-w-0 flex items-center gap-0.5 {stage.tone}">
            <span class="sr-only">{stage.title}</span>
            <span aria-hidden="true">{stage.mark}</span>
            <span aria-hidden="true" class="truncate">{stage.agent}</span>
          </span>
        {/each}
      {/if}
      <span class="ms-auto shrink-0 tabular-nums text-content-secondary">{duration}</span>
    </span>
  </a>
  <WaitInfo
    ticket={run}
    onSwitch={() =>
      void goto(
        agentsLink(run.folder ?? '', 'activity') +
          '&run=' +
          encodeURIComponent(run.id) +
          '&switch=1'
      )}
  />
</div>
