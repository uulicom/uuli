<script lang="ts">
  import GuestSharing from './GuestSharing.svelte';
  import { Select, Popover } from 'bits-ui';
  import type { AgentCli, AgentDefinition } from '@uuli/contract';
  import Icon from '#lib/ui/Icon.svelte';
  import AgentFace from './AgentFace.svelte';
  import { AI_NAME } from './progress.ts';
  import { roleLabel } from './team.ts';

  let {
    agents,
    hostCli,
    selected,
    select,
    recent = $bindable(true),
    restricted = false,
    disabled = false
  }: {
    agents: AgentDefinition[];
    hostCli?: AgentCli | null;
    selected: string;
    select: (agent: AgentDefinition) => void;
    recent?: boolean;
    restricted?: boolean;
    disabled?: boolean;
  } = $props();

  const current = $derived(agents.find((a) => a.id === selected));
  const items = $derived(agents.map((a) => ({ value: a.id, label: a.name })));

  function provider(agent: AgentDefinition) {
    return AI_NAME[agent.id === agents[0]?.id && hostCli ? hostCli : agent.target.cli];
  }

  function choose(id: string) {
    const agent = agents.find((a) => a.id === id);
    if (agent && !disabled && id !== selected) select(agent);
  }
</script>

{#if agents.length > 1}
  <Select.Root type="single" {items} {disabled} bind:value={() => selected, choose}>
    <Select.Trigger
      data-no-carry
      aria-label={current
        ? 'Message ' + current.name + ' using ' + provider(current)
        : 'Choose a recipient'}
      title={current ? current.name + ' · ' + provider(current) : 'Choose a recipient'}
      class="inline-flex h-8 min-w-0 max-w-[min(12rem,100%)] items-center gap-1.5 rounded-10 border border-border-control bg-surface-card ps-1 pe-2 text-small font-medium text-content-primary hover:bg-surface-card-hover data-[state=open]:border-accent-line disabled:opacity-45"
    >
      {#if current}<AgentFace agent={current} size={23} />{/if}
      <span class="truncate">{current?.name ?? 'Recipient'}</span>
      <Icon name="chevron-down" size={14} class="shrink-0 text-content-muted" />
    </Select.Trigger>
    <Select.Portal>
      <Select.Content
        aria-label="Choose a recipient"
        align="start"
        sideOffset={6}
        collisionPadding={10}
        class="z-[70] w-64 max-w-[calc(100vw-1.25rem)] overflow-hidden rounded-12 border border-border-subtle bg-surface-card p-1.5 text-content-primary shadow-xl"
        style="max-block-size: min(19rem, var(--bits-select-content-available-height))"
      >
        <Select.Viewport class="min-h-0 overflow-y-auto overscroll-contain">
          {#each agents as agent (agent.id)}
            <Select.Item
              value={agent.id}
              label={agent.name}
              class="flex cursor-default items-center gap-2.5 rounded-8 px-2 py-1.5 data-highlighted:bg-surface-inset data-selected:text-accent-label"
            >
              {#snippet children({ selected: checked })}
                <AgentFace {agent} size={30} />
                <div class="min-w-0 flex-1 wrap-anywhere">
                  <strong class="text-body font-medium">{agent.name}</strong>
                  <div class="text-caption text-content-secondary">
                    {roleLabel(agent)} · {provider(agent)}
                  </div>
                </div>
                {#if checked}<Icon name="check" size={15} class="shrink-0" />{/if}
              {/snippet}
            </Select.Item>
          {/each}
        </Select.Viewport>
      </Select.Content>
    </Select.Portal>
  </Select.Root>
  {#if current && current !== agents[0] && !restricted}
    <Popover.Root>
      <Popover.Trigger
        type="button"
        class="pressable inline-flex items-center gap-1 rounded-full bg-accent-surface text-accent-label px-2 py-1 text-small"
        {disabled}
      >
        Sharing<Icon name="chevron-down" size={14} />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          side="top"
          sideOffset={6}
          collisionPadding={10}
          aria-label="Guest sharing"
          class="z-50 w-[min(16rem,calc(100vw-1.25rem))] rounded-12 border border-border-subtle bg-surface-card p-3 shadow-2"
        >
          <GuestSharing bind:recent {disabled} />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  {/if}
{/if}
