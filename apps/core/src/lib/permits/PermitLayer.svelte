<script lang="ts">
  import { fly } from 'svelte/transition';
  import { ms } from '#lib/ui/motion.ts';
  import PermitCard from './PermitCard.svelte';
  import { followPermits, permits } from './permits.svelte.ts';

  /**
   * The tools waiting for the user's yes, over whatever screen is open: Make something's, a
   * Change's, and a chat's when that chat is not the one on screen (it shows its own in the chat).
   */
  $effect(() => followPermits());

  const here = $derived(permits.asks.filter((a) => !a.chat || a.chat !== permits.shownIn));
</script>

{#if here.length}
  <div
    class="fixed end-5 inset-be-20 z-50 flex max-h-[70vh] w-[26rem] max-w-[calc(100vw-2.5rem)] flex-col gap-2 overflow-auto"
    aria-live="polite"
  >
    {#each here as ask (ask.id)}
      <div class="shadow-3 rounded-12" transition:fly={{ y: 12, duration: ms(200) }}>
        <PermitCard {ask} where />
      </div>
    {/each}
  </div>
{/if}
