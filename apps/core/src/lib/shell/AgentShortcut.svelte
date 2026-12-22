<script lang="ts">
  import { fade } from 'svelte/transition';
  import { ms } from '#lib/ui/motion.ts';
  import AgentFace from '#lib/chats/AgentFace.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import type { SidebarFace } from './chat-agents.ts';
  let { agents, active }: { agents: SidebarFace[]; active: boolean } = $props();
  let frame: HTMLSpanElement;
  let index = $state(0);
  const agent = $derived(agents[index] ?? agents[0]);
  $effect(() => {
    const count = agents.length;
    index = 0;
    const link = frame.closest('a');
    if (!link || count < 2) return;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    let timer: ReturnType<typeof setInterval> | undefined;
    function update() {
      clearInterval(timer);
      if (reduced.matches) index = 0;
      if (
        !reduced.matches &&
        document.visibilityState === 'visible' &&
        !link?.matches(':hover,:focus-within')
      )
        timer = setInterval(() => (index = (index + 1) % count), 4500);
    }
    const abort = new AbortController();
    const options = { signal: abort.signal };
    for (const event of ['mouseenter', 'mouseleave', 'focus', 'blur'])
      link.addEventListener(event, update, options);
    reduced.addEventListener('change', update, options);
    document.addEventListener('visibilitychange', update, options);
    update();
    return () => {
      abort.abort();
      clearInterval(timer);
    };
  });
</script>

<span
  bind:this={frame}
  aria-hidden="true"
  class="relative grid size-6 place-items-center rounded-full {active
    ? 'ring-2 ring-accent-label ring-offset-1 ring-offset-surface-window'
    : ''}"
>
  {#if agent}
    {#key agent.id}
      <span class="absolute grid" transition:fade={{ duration: ms(320) }}>
        <AgentFace {agent} size={24} />
      </span>
    {/key}
  {:else}
    <Icon name="people" size={19} />
  {/if}
</span>
