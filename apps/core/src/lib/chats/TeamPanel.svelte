<script lang="ts">
  import { getContext, onMount, setContext, tick, untrack } from 'svelte';
  import { getPreviewTabs } from './preview-tabs.svelte.ts';
  import { teamDraftsKey, type TeamDraft } from './team-feed.ts';
  import { get } from '#lib/api.ts';
  import Icon from '#lib/ui/Icon.svelte';
  import ActivitySpinner from '#lib/ui/ActivitySpinner.svelte';
  import WorkerIdentity from './WorkerIdentity.svelte';
  import AgentFace from './AgentFace.svelte';
  import StopRun from './StopRun.svelte';
  import MissionControl from './MissionControl.svelte';
  import { runActivityLink, runBadge, runProgress, type SidebarRun } from './sidebar-runs.ts';
  import type { TeamLibrary } from './team.ts';

  let {
    parent,
    runs,
    close
  }: {
    parent: string;
    runs: SidebarRun[];
    close: () => void;
  } = $props();

  if (!getContext(teamDraftsKey)) setContext(teamDraftsKey, new Map<string, TeamDraft>());
  const previews = getPreviewTabs();
  const teams = $derived(runs.filter((run) => run.parent === parent));
  const running = $derived(teams.filter((run) => run.runstate === 'running'));
  // Choose only on open. Polls must never switch the conversation under a draft.
  let choice = $state(
    untrack(() => {
      const saved = previews?.dock.team;
      if (saved !== undefined) return teams.some((run) => run.id === saved) ? saved : '';
      return running.length === 1 ? running[0].id : '';
    })
  );
  onMount(() => {
    if (previews) previews.dock.team = choice;
  });
  const current = $derived(teams.find((run) => run.id === choice));
  const folder = $derived(current?.folder ?? '');
  let heading = $state<HTMLHeadingElement>();
  let list = $state<HTMLDivElement>();
  let library = $state<TeamLibrary>();
  const selected = $derived(!!current);
  $effect(() => {
    library = undefined;
    if (!selected) return;
    let stale = false;
    get<TeamLibrary>('/api/agents?library&folder=' + encodeURIComponent(folder))
      .then((value) => {
        if (!stale) library = value;
      })
      .catch(() => {}); // The run also carries identities when the roster is offline.
    return () => {
      stale = true;
    };
  });

  async function choose(id: string) {
    const previous = choice;
    choice = id;
    if (previews) previews.dock.team = id;
    await tick();
    const row = Array.from(list?.querySelectorAll<HTMLButtonElement>('[data-team]') ?? []).find(
      (el) => el.dataset.team === previous
    );
    (row ?? heading)?.focus();
  }
</script>

<div class="flex flex-col min-h-0 h-full min-w-0 bg-surface-page">
  <header class="flex items-center gap-2 border-b border-border-subtle py-2 px-3 shrink-0">
    {#if current}
      <button
        type="button"
        class="tool"
        aria-label="Back to team activity"
        title="Team activity"
        onclick={() => choose('')}
      >
        <Icon name="arrow-right" class="rotate-180" size={16} />
      </button>
    {:else}
      <Icon name="people" size={18} class="ms-1 text-content-secondary" />
    {/if}
    <h2
      bind:this={heading}
      tabindex="-1"
      class="flex-1 font-display font-semibold text-heading truncate"
      title={current?.title}
    >
      {current?.title ?? 'Team activity'}
    </h2>
    {#each current ? [current] : teams as run (run.id)}
      <StopRun {run} />
    {/each}
    {#if current}
      <a
        class="tool"
        aria-label="Open in Activity"
        title="Open in Activity"
        href={runActivityLink(current)}
      >
        <Icon name="external" size={16} />
      </a>
    {/if}
    {#if previews?.canMoveDock}
      <button
        class="tool"
        type="button"
        aria-label={previews.dockAction}
        title={previews.dockAction}
        onclick={() => previews.moveDock()}
      >
        <Icon name={previews.dock.side === 'right' ? 'dock-bottom' : 'dock-right'} size={16} />
      </button>
    {/if}
    <button class="tool" type="button" aria-label="Close teams" title="Close teams" onclick={close}>
      <Icon name="x" size={17} />
    </button>
  </header>
  {#if current}
    {#key current.id}
      <div class="min-h-0 flex-1 overflow-auto">
        <MissionControl {parent} {folder} workerRun={current.id} {library} docked />
      </div>
    {/key}
  {:else}
    <div class="flex-1 overflow-auto p-3" bind:this={list}>
      {#each teams as run (run.id)}
        {@const badge = runBadge(run)}
        {@const progress = runProgress(run)}
        {@const faces = [
          ...new Map(run.stages.map((stage) => [stage.agent, stage])).values()
        ].slice(0, 3)}
        {@const working = run.runstate === 'running' && badge.label === 'Running'}
        {@const owner = run.parentAgent?.name ?? 'Uuli'}
        <button
          type="button"
          data-team={run.id}
          aria-label={'Open team chat · ' + run.title}
          onclick={() => choose(run.id)}
          class="w-full flex gap-3 items-center rounded-10 px-3 py-3 text-start hover:bg-surface-card-hover"
        >
          <span class="flex -space-x-3">
            {#each faces as face}
              <span class="rounded-full ring-2 ring-surface-page">
                {#if face.spec}
                  <WorkerIdentity spec={face.spec} size={32} iconOnly />
                {:else}
                  <AgentFace
                    agent={{ id: run.id, name: face.agent, icon: face.icon ?? '' }}
                    size={32}
                  />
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
                {working && run.parentState === 'coordinating'
                  ? owner + ' is coordinating'
                  : badge.label}
              </span>
              {#if progress.total > 1}
                <span class="tabular-nums">{progress.done} of {progress.total} steps</span>
              {:else if faces[0]}
                <span>{faces[0].agent}</span>
              {/if}
            </span>
          </span>
          <Icon name="chevron-right" size={16} class="text-content-secondary" />
        </button>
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
