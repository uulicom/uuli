<script lang="ts">
  import { fly } from 'svelte/transition';
  import { ms } from '#lib/ui/motion.ts';
  import { chats } from '#lib/chats/store.svelte.ts';
  import Icon from '#lib/ui/Icon.svelte';
  import PermitCard from './PermitCard.svelte';
  import { followPermits, permits, inlineRuns } from './permits.svelte.ts';

  /**
   * The tools waiting for the user's yes, over whatever screen is open: Make something's, a
   * Change's, and a chat's when that chat is not the one on screen (it shows its own in the chat).
   */
  $effect(() => followPermits());

  const here = $derived(
    permits.asks.filter(
      (a) =>
        !a.recovered &&
        (!a.chat || a.chat !== permits.shownIn) &&
        !(a.local?.workflowInput && inlineRuns.has(a.local.workflowInput.runId))
    )
  );
</script>

{#if here.length}
  <div
    class="fixed end-5 inset-be-20 z-50 flex max-h-[70vh] w-[26rem] max-w-[calc(100vw-2.5rem)] flex-col gap-2 overflow-auto"
    aria-live="polite"
  >
    {#each here as ask (ask.id)}
      <div
        class="shadow-3 rounded-16 shrink-0"
        class:fromChat={!!ask.chat}
        transition:fly={{ y: 12, duration: ms(200) }}
      >
        {#if ask.chat}
          <!-- Use the privacy-filtered sidebar identity, never a title supplied by a tool. -->
          {@const row = chats.list.find((c) => c.id === ask.chat)}
          <a
            class="sticky inset-bs-0 z-10 flex items-center gap-2 rounded-ss-16 rounded-se-16 border border-border-control bg-surface-inset px-4 py-2 text-small hover:bg-surface-card-hover"
            href={'/chats/' + encodeURIComponent(ask.chat)}
          >
            <Icon name="chat" size={16} class="text-content-secondary shrink-0" />
            <bdi class="min-w-0 flex-1 font-semibold wrap-anywhere line-clamp-2" title={row?.title}>
              {row?.title || ask.local?.workflowInput?.workerName || 'Requesting chat'}
            </bdi>
            <span
              class="text-accent-label text-caption flex shrink-0 items-center gap-1 font-semibold"
            >
              Open chat <Icon name="arrow-right" size={14} />
            </span>
          </a>
        {/if}
        <PermitCard {ask} where={!ask.chat} />
      </div>
    {/each}
  </div>
{/if}

<style>
  .fromChat :global(.chat-action) {
    border-start-start-radius: 0;
    border-start-end-radius: 0;
    border-block-start: 0;
  }
</style>
