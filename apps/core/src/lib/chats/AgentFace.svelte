<script lang="ts">
  import type { AgentDefinition } from '@uuli/contract';
  let {
    agent,
    size = 36
  }: { agent: Pick<AgentDefinition, 'id' | 'name' | 'icon'>; size?: number } = $props();
  const icons: Record<string, string> = {
    'portrait:pm': 'pm',
    'portrait:builder': 'builder',
    'portrait:reviewer': 'reviewer',
    'portrait:architect': 'architect'
  };
  const custom = $derived(/^avatar:[0-9a-f]{64}$/.test(agent.icon));
  const portrait = $derived(Object.hasOwn(icons, agent.icon) ? icons[agent.icon] : undefined);
  const letters = $derived(
    agent.name
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((w) => Array.from(w)[0])
      .join('')
      .toUpperCase()
  );
  let broken = $state('');
</script>

<span
  aria-hidden="true"
  class="inline-grid shrink-0 place-items-center rounded-full bg-accent-surface text-accent-label overflow-hidden font-semibold select-none {portrait
    ? 'portrait ' + portrait
    : ''}"
  style:inline-size={size + 'px'}
  style:block-size={size + 'px'}
  style:font-size={Math.max(12, size * 0.34) + 'px'}
>
  {#if custom && broken !== agent.icon}
    {#key agent.icon}<img
        class="size-full object-cover"
        src={'/api/agents/identity?avatar=' + agent.icon.slice(7)}
        alt=""
        onerror={() => (broken = agent.icon)}
      />{/key}
  {:else if !portrait}{letters || '?'}{/if}
</span>

<style>
  .portrait {
    background-image: url('/agent-portraits.png');
    background-size: 200% 200%;
  }
  .builder {
    background-position: 100% 0;
  }
  .reviewer {
    background-position: 0 100%;
  }
  .architect {
    background-position: 100% 100%;
  }
</style>
