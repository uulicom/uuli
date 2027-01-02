<script lang="ts">
  import type { AgentCli, AgentDefinition } from '@uuli/contract';
  import Icon from '#lib/ui/Icon.svelte';
  import AgentFace from './AgentFace.svelte';
  import ToolbarMenu from './ToolbarMenu.svelte';
  import { AI_NAME } from './progress.ts';
  import { roleLabel } from './team.ts';

  let {
    agents,
    hostCli,
    edit,
    invite,
    grants = [],
    revoke,
    disabled = false
  }: {
    agents: AgentDefinition[];
    hostCli?: AgentCli | null;
    edit?: (agent: AgentDefinition) => void;
    invite?: () => void;
    grants?: { from: string; to: string }[];
    revoke?: (from: string, to: string) => void;
    disabled?: boolean;
  } = $props();

  let open = $state(false);
  const names = $derived(agents.map((a) => a.name).join(' & '));
  const label = $derived(agents.length <= 2 ? names : agents[0].name + ' +' + (agents.length - 1));
  const roles = $derived(
    agents.length <= 2 ? agents.map(roleLabel).join(' · ') : agents.length + ' agents'
  );
</script>

{#if agents.length}
  <span class="participants flex min-w-0 border-e border-border-subtle pe-2 font-sans font-normal">
    <ToolbarMenu
      bind:open
      align="start"
      width="w-80"
      label={'In this chat: ' + names}
      class="min-w-0 max-w-full gap-2 rounded-10 px-1 py-0.5 text-start text-content-primary"
    >
      {#snippet trigger()}
        <span class="flex shrink-0 -space-x-3">
          {#each agents.slice(0, 2) as agent (agent.id)}
            <span class="flex rounded-full ring-2 ring-surface-page">
              <AgentFace {agent} size={28} />
            </span>
          {/each}
        </span>
        <span class="participant-name min-w-0">
          <span class="flex items-center gap-1 text-reading font-semibold">
            <span class="truncate">{label}</span>
            <Icon name="chevron-down" size={14} class="shrink-0 text-content-muted" />
          </span>
          <span class="roles block truncate text-caption text-content-muted">{roles}</span>
        </span>
      {/snippet}
      <p class="px-2.5 py-1.5 text-caption font-medium text-content-muted">In this chat</p>
      {#each agents as agent, index (agent.id)}
        <div class="px-2.5 py-2">
          <div class="flex items-center gap-2.5">
            <AgentFace {agent} size={38} />
            <div class="min-w-0 flex-1 wrap-anywhere">
              <strong class="text-body font-semibold">{agent.name}</strong>
              <div class="text-content-secondary">
                {roleLabel(agent)} · {AI_NAME[index === 0 && hostCli ? hostCli : agent.target.cli]}
              </div>
            </div>
            {#if edit}
              <button
                type="button"
                class="shrink-0 rounded-8 p-2 text-content-secondary hover:bg-surface-inset hover:text-accent-label disabled:opacity-45"
                aria-label={'Edit ' + agent.name}
                title={'Edit ' + agent.name}
                {disabled}
                onclick={() => {
                  open = false;
                  edit?.(agent);
                }}
              >
                <Icon name="pencil" size={16} />
              </button>
            {/if}
          </div>
          {#if agent.personality}
            <p class="mt-2 whitespace-pre-wrap wrap-anywhere text-content-secondary">
              {agent.personality}
            </p>
          {/if}
          {#if agent.instructions}
            <details class="mt-2 text-content-secondary">
              <summary class="w-fit cursor-pointer rounded-6 font-medium hover:text-accent-label">
                Responsibilities
              </summary>
              <p class="mt-1 whitespace-pre-wrap wrap-anywhere">{agent.instructions}</p>
            </details>
          {/if}
        </div>
      {/each}
      {#if invite || (revoke && grants.length)}
        <div class="mt-1 border-t border-border-subtle pt-1">
          {#if invite}
            <button
              type="button"
              class="flex w-full items-center gap-2.5 rounded-8 px-2.5 py-2 text-body font-medium hover:bg-surface-inset disabled:opacity-45"
              {disabled}
              onclick={() => {
                open = false;
                invite?.();
              }}
            >
              <Icon name="people" />Bring in an agent
            </button>
          {/if}
          {#if revoke}
            {#each grants as grant}
              {const from = $derived(agents.find((a) => a.id === grant.from))}
              {const to = $derived(agents.find((a) => a.id === grant.to))}
              {#if from && to}
                <button
                  type="button"
                  class="flex w-full items-center gap-2.5 rounded-8 px-2.5 py-2 text-start text-content-secondary hover:bg-surface-inset disabled:opacity-45"
                  {disabled}
                  onclick={() => revoke?.(grant.from, grant.to)}
                >
                  <Icon name="undo" size={16} class="shrink-0" />
                  <span class="wrap-anywhere">Ask before {from.name} invites {to.name} again</span>
                </button>
              {/if}
            {/each}
          {/if}
        </div>
      {/if}
    </ToolbarMenu>
  </span>
{/if}

<style>
  @container chat-header (max-width: 48rem) {
    .participant-name {
      display: none;
    }
  }
  .participants {
    max-inline-size: min(18rem, 62%);
    flex-shrink: 0;
  }
  @container chat-header (max-width: 40rem) {
    .roles {
      display: none;
    }
    .participants {
      padding-inline-end: 0.25rem;
    }
  }
</style>
