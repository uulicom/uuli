<script lang="ts">
  import NoAI from '#lib/chats/NoAI.svelte';
  import { slide } from 'svelte/transition';
  import type { KeeperView } from '#lib/keepers/types.ts';
  import { NO_AI } from '#lib/no-ai.ts';
  import LinkLine from '#lib/ui/LinkLine.svelte';
  import { ms } from '#lib/ui/motion.ts';
  import ReadyCard from './ReadyCard.svelte';
  import { answered, ready, readyFor } from './ready.svelte.ts';
  import { workingLine } from './lines.ts';

  /**
   * Where an item's reply shows, on its own card: nothing until the person asks for one, then
   * Uuli's AI at work (it can take a minute), then the reply ready for their yes, or one line
   * saying why there is none.
   */
  let { k, inList = false }: { k: KeeperView; inList?: boolean } = $props();

  // A draft still waiting for a yes is dropped once the user answered the ask themselves; one on
  // its way or gone still shows how it went.
  const r = $derived.by(() => {
    const x = readyFor(k.id);
    return x && x.status === 'ready' && x.shape === 'reply' && answered(k) ? undefined : x;
  });
</script>

{#if ready.working[k.id]}
  <p
    class="text-content-secondary text-small flex items-center gap-2"
    role="status"
    transition:slide={{ duration: ms(180) }}
  >
    <span class="flex gap-0.5" aria-hidden="true">
      {#each [0, 1, 2] as d (d)}
        <span class="think-dot bg-accent size-1 rounded-full" style:animation-delay="{d * 160}ms"
        ></span>
      {/each}
    </span>
    {workingLine(k, !!ready.asked[k.id])}
  </p>
{:else if r}
  {#key r.id}
    <ReadyCard {r} closes={k.title} {inList} />
  {/key}
{/if}
{#if !ready.working[k.id] && ready.said[k.id]}
  {const said = $derived(ready.said[k.id])}
  <p class="text-content-secondary text-small" role="alert">
    {#if said === NO_AI}<NoAI />{:else if typeof said === 'string'}{said}{:else}<LinkLine
        line={said}
      />{/if}
  </p>
{/if}
