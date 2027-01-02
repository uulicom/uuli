<script lang="ts">
  import { grid, dragChat, openInSlot } from '#lib/chats/multi.svelte.ts';
  import ActivitySpinner from '#lib/ui/ActivitySpinner.svelte';
  import MarkCircle from '#lib/brand/MarkCircle.svelte';
  import AgentFace from '#lib/chats/AgentFace.svelte';
  import WorkerIdentity from '#lib/chats/WorkerIdentity.svelte';
  import { goto } from '$app/navigation';
  import { agentsLink } from '#lib/chats/team.ts';
  import { elapsed } from '#lib/chats/activity.ts';
  import {
    layers,
    runBadge,
    runLink,
    runActivityLink,
    runProgress,
    type SidebarRun
  } from '#lib/chats/sidebar-runs.ts';
  import WaitInfo from '#lib/chats/WaitInfo.svelte';

  let {
    run,
    fromFocus = false,
    title,
    oncontextmenu,
    selected,
    pending,
    now
  }: {
    run: SidebarRun;
    fromFocus?: boolean;
    title: string;
    oncontextmenu?: (e: MouseEvent) => void;
    selected: boolean;
    pending: boolean;
    now: number;
  } = $props();
  const badge = $derived(runBadge(run, pending));
  const current = $derived(run.stages[run.idx]);
  const counts = $derived(runProgress(run));
  const handoff = $derived(
    run.orchestrated && run.runstate === 'running' && counts.done === counts.total
  );
  const focusId = $derived(handoff ? run.parent : run.child || run.parent);
  const progress = $derived(!handoff && counts.total > 1 ? counts : undefined);
  const lead = $derived(run.parentAgent?.name ?? 'Uuli');
  const duration = $derived(elapsed((run.finished ?? now) - run.started));
  const agent = $derived(current.agent);
  const icon = $derived(current.icon);
  const spec = $derived(current.spec);
</script>

{#snippet status(narrow = false)}
  <span class="truncate {narrow ? '' : 'max-w-[65%]'} font-medium {badge.tone}">
    <span aria-hidden="true">{badge.mark}</span>
    {#if badge.label === 'Running'}<span class="sr-only">
        Running ·
      </span>{agent}{:else}{badge.label}{/if}
  </span>
{/snippet}

<div
  class="flex items-center rounded-8 text-caption {selected
    ? 'bg-accent-surface'
    : 'hover:bg-surface-card'}"
>
  <a
    class="@container grid grid-cols-1 min-w-0 flex-1 gap-0.5 px-1.5 py-1.5 rounded-8"
    draggable={grid.active ? true : undefined}
    ondragstart={(e) => dragChat(e, run.child || run.parent, title)}
    href={fromFocus
      ? '/chats/' + encodeURIComponent(focusId)
      : handoff
        ? runActivityLink(run)
        : runLink(run)}
    onclick={(e) => {
      if (fromFocus) openInSlot(e, focusId, true);
      else if (!handoff && run.child) openInSlot(e, run.child);
    }}
    {oncontextmenu}
    aria-current={selected ? 'page' : undefined}
    title={[title, handoff ? lead : agent, badge.label, duration].join(' · ')}
  >
    <span class="flex items-center gap-1.5">
      {#if handoff}
        {#if run.parentAgent}<AgentFace agent={run.parentAgent} size={22} />{:else}<MarkCircle
            size={22}
            label=""
          />{/if}
      {:else if spec}<WorkerIdentity {spec} iconOnly size={22} />{:else if icon}<AgentFace
          agent={{ id: run.id, name: agent, icon }}
          size={22}
        />{/if}
      <span class="flex-1 truncate text-small font-medium">{title}</span>
      {#if !handoff}<span class={progress ? '@max-[11rem]:hidden contents' : 'contents'}>
          {@render status()}
        </span>{/if}
    </span>
    {#if handoff}
      <span class="ms-7 flex items-center gap-1.5 text-content-secondary">
        {#if !pending && run.parentState && run.parentState !== 'idle'}<ActivitySpinner />{/if}
        <span class="truncate">
          {pending
            ? 'Needs input'
            : run.parentState === 'coordinating'
              ? lead + ' is coordinating'
              : run.parentState === 'busy'
                ? lead + ' is working'
                : 'Waiting for ' + lead}
        </span>
        <span class="ms-auto tabular-nums">{duration}</span>
      </span>
    {:else if progress}
      {const { done, total } = $derived(progress)}
      <span
        class="grid grid-cols-[minmax(0,1fr)_auto] gap-x-1 tabular-nums text-content-secondary @min-[11rem]:gap-y-1 @min-[11rem]:pt-1 {spec ||
        icon
          ? '@min-[11rem]:ms-7'
          : ''}"
      >
        <span class="col-span-2 flex items-center gap-2 @min-[11rem]:contents">
          <span
            role="progressbar"
            aria-label="Workflow steps"
            aria-valuemin="0"
            aria-valuemax={total}
            aria-valuenow={done}
            aria-valuetext="{done} of {total} done"
            class="col-span-2 flex-1 h-1 rounded-full bg-border-control"
          >
            <span
              class="block h-full rounded-full bg-current {badge.tone}"
              style:inline-size="{(done / total) * 100}%"
            ></span>
          </span>
          <span aria-hidden="true">{done} of {total} done</span>
        </span>
        <span class="contents @min-[11rem]:hidden">{@render status(true)}</span>
        <span>{duration}</span>
      </span>
    {:else}
      <span class={['flex items-center gap-1', { 'ms-7': !!spec || !!icon }]}>
        {#if spec}
          <span class="truncate text-content-secondary">
            {[spec.model, spec.reasoning, spec.mode].filter(Boolean).join(' · ')}
          </span>
        {:else if badge.label !== 'Running'}
          {const stage = $derived(layers(run, badge)[0])}
          <span title={stage.title} class="min-w-0 flex items-center gap-0.5 {stage.tone}">
            <span class="sr-only">{stage.title}</span>
            <span aria-hidden="true">{stage.mark}</span>
            <span aria-hidden="true" class="truncate">{stage.agent}</span>
          </span>
        {/if}
        <span class="ms-auto shrink-0 tabular-nums text-content-secondary">{duration}</span>
      </span>
    {/if}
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
