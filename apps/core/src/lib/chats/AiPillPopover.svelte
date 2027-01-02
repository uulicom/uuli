<script lang="ts">
  import { Popover } from 'bits-ui';
  import type { Snippet } from 'svelte';
  import type { AgentDefinition } from '@uuli/contract';
  import Icon from '#lib/ui/Icon.svelte';
  import AgentFace from './AgentFace.svelte';
  import ProviderMark from './ProviderMark.svelte';
  import { activityName } from './progress.ts';
  import { prettyModelLabel, type ChatProfile, type ModelOption } from './models.ts';

  let {
    profile,
    agent,
    model,
    disabled,
    children
  }: {
    profile?: ChatProfile;
    agent?: Pick<AgentDefinition, 'id' | 'name' | 'icon'>;
    model?: ModelOption;
    disabled: boolean;
    children: Snippet;
  } = $props();

  const label = $derived(
    profile
      ? [
          agent?.name ?? activityName(profile.cli, profile.label),
          model && (model.label ?? prettyModelLabel(model.id))
        ]
          .filter(Boolean)
          .join(' · ')
      : 'Choose AI'
  );
</script>

<Popover.Root>
  <Popover.Trigger
    type="button"
    {disabled}
    aria-label={'AI settings · ' + label}
    title={disabled ? 'Applies on next turn' : label}
    class="pressable inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-full border border-border-control bg-surface-page px-2.5 h-7.5 text-small font-medium text-content-secondary hover:bg-surface-card-hover hover:text-content-primary data-[state=open]:bg-accent-surface data-[state=open]:text-accent-label disabled:opacity-60 @max-[470px]:px-1.5 @max-[470px]:text-caption"
  >
    {#if agent}
      <AgentFace {agent} size={18} />
    {:else if profile && profile.cli !== 'acp'}
      <span
        aria-hidden="true"
        class="mark size-4 shrink-0"
        class:claude={profile.cli === 'claude'}
        style:mask-image={'url(/' + profile.cli + '-mark.svg)'}
      ></span>
    {:else if profile?.mark}
      <ProviderMark id={profile.mark} />
    {:else}
      <Icon name={profile ? 'plug' : 'sparkle'} size={16} class="shrink-0" />
    {/if}
    <span class="truncate">{label}</span>
    <Icon name="chevron-down" size={14} class="shrink-0" />
  </Popover.Trigger>
  <Popover.Portal>
    <Popover.Content
      aria-label="AI settings"
      side="top"
      align="start"
      sideOffset={6}
      collisionPadding={10}
      class="z-50 grid gap-3 w-[min(20rem,calc(100vw-1.25rem))] max-h-[var(--bits-popover-content-available-height)] overflow-y-auto rounded-14 border border-border-subtle bg-surface-card p-3.5 text-small text-content-primary shadow-2"
    >
      {@render children()}
    </Popover.Content>
  </Popover.Portal>
</Popover.Root>

<style>
  .mark {
    background: currentColor;
    mask-position: center;
    mask-size: contain;
    mask-repeat: no-repeat;
  }
  .mark.claude {
    background: var(--color-provider-claude-mark);
  }
</style>
