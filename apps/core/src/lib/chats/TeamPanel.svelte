<script lang="ts">
  import {
    getAbortSignal,
    getContext,
    onMount,
    setContext,
    tick,
    untrack,
    type Snippet
  } from 'svelte';
  import { getPreviewTabs } from './preview-tabs.svelte.ts';
  import type { TeamView } from './workbench.ts';
  import { teamViewKey, teamDraftsKey, type TeamDraft } from './team-feed.ts';
  import { get } from '#lib/api.ts';
  import Icon from '#lib/ui/Icon.svelte';
  import ActivitySpinner from '#lib/ui/ActivitySpinner.svelte';
  import WorkerIdentity from './WorkerIdentity.svelte';
  import AgentFace from './AgentFace.svelte';
  import ToolbarMenu from './ToolbarMenu.svelte';
  import StopRun from './StopRun.svelte';
  import MissionControl from './MissionControl.svelte';
  import { runActivityLink, runBadge, runProgress, type SidebarRun } from './sidebar-runs.ts';
  import type { TeamLibrary } from './team.ts';

  let {
    parent,
    secondary = false,
    runs,
    close
  }: {
    parent: string;
    secondary?: boolean;
    runs: SidebarRun[];
    close: () => void;
  } = $props();

  if (!getContext(teamDraftsKey)) setContext(teamDraftsKey, new Map<string, TeamDraft>());
  const previews = getPreviewTabs();
  const teamKey = $derived(secondary ? 'secondaryTeam' : 'team');
  const viewKey = $derived(secondary ? 'secondaryTeamView' : 'teamView');
  if (previews)
    setContext<{ view: TeamView }>(teamViewKey, {
      get view() {
        const r = previews.layout.right;
        return (
          r[viewKey] ??
          (secondary && r.tab === 'teams' && r.teamView !== 'Progress' ? 'Progress' : 'Chat')
        );
      },
      set view(value: TeamView) {
        previews.layout.right[viewKey] = value;
      }
    });
  const teams = $derived(runs.filter((run) => run.parent === parent));
  const running = $derived(teams.filter((run) => run.runstate === 'running'));
  // Choose only on open. Polls must never switch the conversation under a draft.
  let localChoice = $state(
    untrack(() => {
      const saved = previews?.layout.right[teamKey];
      if (teams.length === 1) return teams[0].id;
      if (saved === '' || (saved && teams.some((run) => run.id === saved))) return saved;
      const attention = teams.find((run) => runBadge(run).label === 'Needs input');
      return (attention ?? running[0] ?? teams[0])?.id ?? '';
    })
  );
  // Watch the work can select a different run in an already mounted pane.
  const choice = $derived(previews?.layout.right[teamKey] ?? localChoice);
  onMount(() => {
    if (previews) previews.layout.right[teamKey] = localChoice;
  });
  const current = $derived(teams.find((run) => run.id === choice));
  const folder = $derived(current?.folder ?? '');
  let picking = $state(false);
  let heading = $state<HTMLHeadingElement>();
  let list = $state<HTMLDivElement>();
  let library = $state<TeamLibrary>();
  const selected = $derived(!!current);
  $effect(() => {
    library = undefined;
    if (!selected) return;
    const signal = getAbortSignal();
    get<TeamLibrary>('/api/agents?library&folder=' + encodeURIComponent(folder), signal)
      .then((value) => {
        if (!signal.aborted) library = value;
      })
      .catch(() => {}); // The run also carries identities when the roster is offline.
  });

  async function choose(id: string) {
    picking = false;
    const previous = choice;
    localChoice = id;
    if (previews) previews.layout.right[teamKey] = id;
    await tick();
    const row = Array.from(list?.querySelectorAll<HTMLButtonElement>('[data-team]') ?? []).find(
      (el) => el.dataset.team === previous
    );
    (row ?? heading)?.focus();
  }
</script>

{#snippet teamOption(run: SidebarRun)}
  {const badge = $derived(runBadge(run))}
  {const progress = $derived(runProgress(run))}
  {const faces = $derived(
    [...new Map(run.stages.map((stage) => [stage.agent, stage])).values()].slice(0, 3)
  )}
  {const working = $derived(run.runstate === 'running' && badge.label === 'Running')}
  {const owner = $derived(run.parentAgent?.name ?? 'Uuli')}
  <button
    type="button"
    data-team={run.id}
    aria-label={'Open team chat · ' + run.title}
    onclick={() => choose(run.id)}
    aria-pressed={run.id === choice}
    class="aria-pressed:bg-accent-surface w-full flex gap-3 items-center rounded-10 px-3 py-3 text-start hover:bg-surface-card-hover"
  >
    <span class="flex -space-x-3">
      {#each faces as face}
        <span class="rounded-full ring-2 ring-surface-page">
          {#if face.spec}
            <WorkerIdentity spec={face.spec} size={32} iconOnly />
          {:else}
            <AgentFace agent={{ id: run.id, name: face.agent, icon: face.icon ?? '' }} size={32} />
          {/if}
        </span>
      {/each}
    </span>
    <span class="min-w-0 flex-1">
      <span class="text-body font-semibold line-clamp-2 wrap-anywhere">
        {run.title}
      </span>
      <span
        class="flex items-center gap-x-2 gap-y-1 flex-wrap mt-1 text-caption text-content-secondary"
      >
        <span class="inline-flex items-center gap-1.5 font-medium {badge.tone}">
          {#if working}<ActivitySpinner />{/if}
          {working && run.parentState === 'coordinating' ? owner + ' is coordinating' : badge.label}
        </span>
        {#if progress.total > 1}
          <span class="tabular-nums">{progress.done} of {progress.total} steps</span>
        {:else if faces[0]}
          <span>{faces[0].agent}</span>
        {/if}
      </span>
    </span>
    <Icon
      name={run.id === choice ? 'check' : 'chevron-right'}
      size={16}
      class="text-content-secondary"
    />
  </button>
{/snippet}

{#snippet teamHeader(usage?: Snippet)}
  <header class="flex flex-wrap items-center gap-1 py-1.5 px-2 shrink-0">
    {#if current}
      <h2
        bind:this={heading}
        tabindex="-1"
        class="min-w-0 flex-1 basis-24 text-small font-semibold"
        title={current.title}
      >
        {#if teams.length > 1}
          <ToolbarMenu
            label={'Select team · ' + current.title}
            bind:open={picking}
            align="start"
            width="w-80"
            class="min-w-0 max-w-full h-8 px-1.5 gap-1.5 rounded-8"
          >
            {#snippet trigger()}
              <Icon name="people" size={16} class="shrink-0 text-content-secondary" />
              <span class="truncate">{current.title}</span>
              <Icon name="chevron-down" size={14} class="shrink-0 text-content-secondary" />
              {#if teams.some((run) => run.id !== choice && runBadge(run).label === 'Needs input')}
                <span
                  class="size-2 shrink-0 rounded-full bg-status-caution"
                  title="Another team needs input"
                ></span>
                <span class="sr-only">Another team needs input</span>
              {/if}
            {/snippet}
            {#each teams as run (run.id)}
              {@render teamOption(run)}
            {/each}
            <button
              type="button"
              class="w-full rounded-8 text-start px-3 py-2 text-content-secondary hover:bg-surface-inset"
              onclick={() => choose('')}
            >
              Team activity
            </button>
          </ToolbarMenu>
        {:else}
          <span class="block ps-1 truncate">{current.title}</span>
        {/if}
      </h2>
      {@render usage?.()}
      {const run = $derived(current)}
      <StopRun {run} team />
      <ToolbarMenu
        label="Team options"
        class="size-8 shrink-0 rounded-8 text-content-secondary"
        width="w-48"
      >
        {#snippet trigger()}<Icon name="dots" size={16} />{/snippet}
        <a
          class="flex items-center gap-2 rounded-8 p-2 hover:bg-surface-inset"
          href={runActivityLink(run)}
        >
          <Icon name="external" size={16} />Open in Activity
        </a>
      </ToolbarMenu>
    {:else}
      <Icon name="people" size={18} class="ms-1 text-content-secondary" />
      <h2
        bind:this={heading}
        tabindex="-1"
        class="flex-1 ps-1 font-display font-semibold text-heading truncate"
      >
        Team activity
      </h2>
    {/if}
    <button class="tool" type="button" aria-label="Close teams" title="Close teams" onclick={close}>
      <Icon name="x" size={17} />
    </button>
  </header>
{/snippet}

<div class="flex flex-col min-h-0 h-full min-w-0 bg-surface-page">
  {#if current}
    {#key current.id}
      <div class="min-h-0 flex-1 overflow-auto">
        <MissionControl {parent} {folder} workerRun={current.id} {library} docked {teamHeader} />
      </div>
    {/key}
  {:else}
    {@render teamHeader()}
    <div class="flex-1 overflow-auto p-3" bind:this={list}>
      {#each teams as run (run.id)}
        <div class="flex items-center">
          {@render teamOption(run)}
          <StopRun {run} team />
        </div>
      {:else}
        <p class="p-3 text-small text-content-secondary">No teams in this chat.</p>
      {/each}
    </div>
  {/if}
</div>

<style>
  .tool {
    display: grid;
    place-items: center;
    inline-size: 2rem;
    block-size: 2rem;
    flex-shrink: 0;
    border-radius: 0.5rem;
    color: var(--color-content-secondary);
  }
  .tool:hover {
    background: var(--color-surface-card-hover);
    color: var(--color-content-primary);
  }
</style>
