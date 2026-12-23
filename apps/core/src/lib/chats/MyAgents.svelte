<script lang="ts">
  import { watch } from '#lib/shell/watch.svelte.ts';
  import { tick, untrack, onMount } from 'svelte';
  import { DropdownMenu } from 'bits-ui';
  import type { AgentDefinition } from '@uuli/contract';
  import Button from '#lib/ui/Button.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import {
    agentsLink,
    missingAgents,
    participants,
    roleLabel,
    starterIds,
    suggestion,
    type TeamLibrary
  } from './team.ts';
  import AgentFace from './AgentFace.svelte';
  import AgentMessage from './AgentMessage.svelte';
  import RemoveAgent from './RemoveAgent.svelte';
  import { send } from '#lib/api.ts';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import AgentEditor from './AgentEditor.svelte';

  let {
    library,
    folder,
    initial,
    refresh
  }: { library: TeamLibrary; folder: string; initial?: string; refresh: () => Promise<void> } =
    $props();
  let removing = $state<AgentDefinition>();
  let rosterWidth = $state(0);
  let restoring = $state(false);
  async function changed() {
    window.dispatchEvent(new Event('uuli:agents-changed'));
    await refresh();
  }
  async function restore() {
    restoring = true;
    try {
      await send('/api/agents', 'POST', { action: 'restore-starters' });
      search = '';
      await changed();
      toast('Restored starter agents.');
    } catch {
      toast('Couldn’t restore starter agents.');
    } finally {
      restoring = false;
    }
  }
  let editing = $state<{ agent?: AgentDefinition; copy: boolean }>();
  let picked = $state(untrack(() => initial ?? ''));
  let composer = $state<HTMLDivElement>();
  onMount(() => {
    if (initial) composer?.scrollIntoView({ block: 'nearest' });
  });
  async function choose(id: string) {
    picked = id;
    await tick();
    composer?.scrollIntoView({ block: 'nearest' });
  }
  let search = $state('');
  const all = $derived([
    ...starterIds.flatMap((id) => library.agents.filter((a) => a.id === id)),
    ...library.agents.filter((a) => !starterIds.includes(a.id))
  ]);
  const matches = $derived(
    all.filter((a) =>
      (a.name + ' ' + roleLabel(a)).toLowerCase().includes(search.trim().toLowerCase())
    )
  );
  const selected = $derived(matches.find((a) => a.id === picked) ?? matches[0]);
  const starters = $derived(
    ['builtin-product-ship', 'builtin-pr-review'].flatMap((id) =>
      library.workflows.filter((w) => w.id === id)
    )
  );
  async function saved(id: string) {
    editing = undefined;
    await refresh();
    search = '';
    picked = id;
    await tick();
    document.getElementById('agent-' + id)?.scrollIntoView({ block: 'nearest' });
  }
</script>

<div class="mx-auto max-w-[59rem] px-5 py-10 sm:px-8 sm:pt-11">
  <div class="mb-6 flex flex-wrap items-center justify-between gap-3">
    <div>
      <h1 class="font-display text-display font-semibold">Start with an agent</h1>
      {#if library.profiles.length}<p class="mt-1.5 text-reading text-content-secondary">
          Choose who you want to talk to, then send a message.
        </p>{/if}
    </div>
    {#if library.profiles.length}<Button
        variant="secondary"
        onclick={() => (editing = { copy: false })}
      >
        <Icon name="plus" />New agent
      </Button>{/if}
  </div>
  {#if library.removed?.some((a) => a.builtin)}
    <div class="mb-4 flex justify-end">
      <Button variant="quiet" size="sm" busy={restoring} onclick={restore}>
        Restore starter agents
      </Button>
    </div>
  {/if}
  {#if !library.profiles.length}
    {#if watch.view?.chatSetup === 'private-mode'}
      <p>
        Agents are off in Private mode. To chat with Mira or another agent,
        <a class="text-accent-label underline" href="/settings#private-mode">review Private mode</a>
        and choose an AI provider.
      </p>
    {:else if watch.view?.chatSetup === 'connect'}
      <p>
        To start a chat with Mira or another agent, <a
          class="text-accent-label underline"
          href="/settings#primary"
        >
          choose an AI in Settings
        </a>.
      </p>
    {:else}
      <p>
        Connect <a class="text-accent-label underline" href="/settings#profiles">an AI profile</a> to
        get started.
      </p>
    {/if}
  {:else}
    {#if all.length > 8}<input
        type="search"
        aria-label="Find an agent"
        placeholder="Search by name or role"
        class="mb-4 w-full rounded-12 border border-border-control px-4 py-2"
        bind:value={search}
      />{/if}
    {@const compact = matches.length === 4 && rosterWidth >= 500 && rosterWidth < 682}
    <div
      bind:clientWidth={rosterWidth}
      class="roster grid gap-3.5"
      class:compact
      class:balanced={matches.length === 5 || matches.length === 6}
    >
      {#each matches as agent (agent.id)}
        {@const active = agent.id === selected?.id}
        <div class="relative flex min-w-0">
          <button
            id={'agent-' + agent.id}
            aria-pressed={active}
            class="flex w-full min-w-0 flex-col items-center rounded-16 border {compact
              ? 'px-1.5 py-3'
              : 'px-3 py-5'} transition-colors {active
              ? 'border-accent bg-accent-surface/50 ring-1 ring-accent'
              : 'border-border-subtle hover:bg-surface-card-hover hover:border-border-strong'}"
            onclick={() => void choose(agent.id)}
          >
            {#if active}<span
                class="absolute start-3 top-3 grid size-[18px] place-items-center rounded-full bg-action-primary text-action-primary-label"
              >
                <Icon name="check" size={12} />
              </span>{/if}
            <AgentFace {agent} size={compact ? 56 : 86} />
            <span class="mt-2.5 w-full truncate font-display text-level-3 font-semibold">
              {agent.name}
            </span>
            <span class="mt-1 w-full truncate text-small font-medium text-content-secondary">
              {roleLabel(agent)}
            </span>
            <span
              class="mt-2.5 line-clamp-2 max-w-52 text-small text-balance wrap-anywhere text-content-secondary"
            >
              {agent.builtin ? suggestion[agent.role]?.[0] : agent.instructions}
            </span>
          </button>
          <DropdownMenu.Root>
            <DropdownMenu.Trigger
              aria-label={'Options for ' + agent.name}
              class="absolute end-1.5 top-1.5 rounded-8 p-1.5 text-content-secondary hover:bg-surface-inset"
            >
              <Icon name="dots" />
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content
                align="end"
                sideOffset={4}
                class="z-50 rounded-12 border border-border-control bg-surface-card p-1 text-small shadow-2"
              >
                <DropdownMenu.Item
                  class="rounded-8 px-3 py-2 data-highlighted:bg-surface-inset"
                  onSelect={() => (editing = { agent, copy: false })}
                >
                  Edit agent
                </DropdownMenu.Item>
                <DropdownMenu.Item
                  class="rounded-8 px-3 py-2 data-highlighted:bg-surface-inset"
                  onSelect={() => (editing = { agent, copy: true })}
                >
                  {agent.builtin ? 'Customize a copy' : 'Duplicate agent'}
                </DropdownMenu.Item>
                <DropdownMenu.Item
                  class="rounded-8 px-3 py-2 text-status-danger-label data-highlighted:bg-surface-inset"
                  onSelect={() => (removing = agent)}
                >
                  Remove agent
                </DropdownMenu.Item>
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
        </div>
      {:else}<p class="text-content-secondary">
          {all.length ? 'No matching agents.' : 'Create an agent or restore the starters to begin.'}
        </p>{/each}
    </div>
    {#if selected}
      <div bind:this={composer} class="scroll-mb-5">
        {#key selected.id}<AgentMessage
            agent={selected}
            {folder}
            profiles={library.profiles}
          />{/key}
      </div>
    {/if}
    <div class="mt-8 border-t border-border-subtle pt-6">
      <div class="mb-3.5 flex flex-wrap items-center justify-between gap-2">
        <h2 class="font-display text-level-3 font-semibold">Work with a team</h2>
        <a
          class="flex items-center gap-2 text-body font-medium text-accent-label hover:underline"
          href={agentsLink(folder, 'workflows')}
        >
          All workflows <Icon name="arrow-right" size={16} />
        </a>
      </div>
      <div
        class="grid gap-3.5 [grid-template-columns:repeat(auto-fit,minmax(min(100%,19rem),1fr))]"
      >
        {#each starters as flow}
          {@const review = flow.slug === 'pr-review'}
          {@const missing = flow.stages.some((s) => missingAgents(s, all).length)}
          <a
            class="flex items-center gap-4 rounded-14 border border-border-subtle p-4 hover:border-accent-line hover:bg-surface-card-hover"
            href={agentsLink(folder, 'workflows', missing ? undefined : flow.id)}
          >
            <span class="flex -space-x-2">
              {#each participants(flow, all) as agent}<span
                  class="flex rounded-full ring-2 ring-surface-card"
                >
                  <AgentFace {agent} size={34} />
                </span>{/each}
            </span>
            <div class="me-auto">
              <h3 class="text-body font-semibold">
                {review ? 'Review a change' : flow.name}
              </h3>
              <p class="mt-0.5 text-small text-content-secondary">
                {#if missing}<span class="text-status-caution-label">
                    Needs an agent
                  </span>{:else}{review
                    ? 'Get a second opinion'
                    : 'Define the feature, then build it'}{/if}
              </p>
            </div>
            <Icon name="chevron-right" size={16} />
          </a>
        {/each}
      </div>
    </div>
  {/if}
</div>
{#if removing}<RemoveAgent
    agent={removing}
    agents={library.agents}
    close={() => (removing = undefined)}
    {changed}
  />{/if}
{#if editing}<AgentEditor
    agent={editing.agent}
    copy={editing.copy}
    {folder}
    profiles={library.profiles}
    close={() => (editing = undefined)}
    {saved}
  />{/if}

<style>
  .roster {
    grid-template-columns: repeat(auto-fit, minmax(min(100%, max(10rem, 22%)), 1fr));
  }
  .roster.compact {
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 0.5rem;
  }
  .roster.balanced {
    grid-template-columns: repeat(auto-fit, minmax(min(100%, max(10rem, 30%)), 1fr));
  }
</style>
