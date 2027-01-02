<script lang="ts">
  import { onMount } from 'svelte';
  import { Portal } from 'bits-ui';
  import { fly } from 'svelte/transition';
  import { page } from '$app/state';
  import { afterNavigate } from '$app/navigation';
  import { ms } from '#lib/ui/motion.ts';
  import { chats } from '#lib/chats/store.svelte.ts';
  import Icon from '#lib/ui/Icon.svelte';
  import PermitCard from './PermitCard.svelte';
  import { homeRequests, followPermits, permits, inlineRuns } from './permits.svelte.ts';

  /**
   * The tools waiting for the user's yes, over whatever screen is open: Make something's, a
   * Change's, and a chat's when that chat is not the one on screen (it shows its own in the chat).
   */
  onMount(followPermits);

  const here = $derived(
    permits.asks.filter(
      (a) =>
        !a.recovered &&
        (!a.chat || a.chat !== permits.shownIn) &&
        !(a.local?.workflowInput && inlineRuns.has(a.local.workflowInput.runId)) &&
        !(a.local?.fileReview && inlineRuns.has(a.local.fileReview.runId))
    )
  );
  const listId = $props.id();
  const chat = $derived(
    page.url.pathname.startsWith('/chats/') ? (chats.open ?? page.params.id) : undefined
  );
  const compact = $derived(
    !!chat || page.url.pathname === '/home' || page.url.pathname === '/artifacts'
  );
  // Other chats mustn't cover Home, a native page or an inline review. Keep
  // cards mounted so a typed answer or a revised brief survives collapsing.
  const deferred = $derived(
    new Set(here.filter((ask) => compact && ask.chat && ask.chat !== chat).map((ask) => ask.id))
  );
  const slot = $derived(page.url.pathname === '/home' && homeRequests.slot);
  const pending = $derived(here.find((a) => deferred.has(a.id)));
  let expanded = $state(false);
  afterNavigate(() => (expanded = false));
  $effect(() => {
    if (!deferred.size) expanded = false;
  });
</script>

{#if slot && pending}
  {const title = $derived(chats.list.find((c) => c.id === pending?.chat)?.title)}
  <Portal to={slot}>
    <button
      type="button"
      class="pressable flex w-full items-center gap-3 rounded-12 bg-accent-surface px-4 py-3 text-small text-accent-label text-start"
      aria-expanded={expanded}
      aria-controls={listId}
      onclick={() => (expanded = !expanded)}
    >
      <Icon name="chat" size={18} />
      <span class="min-w-0 flex-1 truncate font-medium">
        <bdi>{title || 'A chat'}</bdi> needs your input
      </span>
      <span>
        {expanded ? 'Close' : 'Review'}
        {deferred.size}
        {deferred.size === 1 ? 'request' : 'requests'}
      </span>
      <Icon name="arrow-right" size={15} />
    </button>
  </Portal>
{/if}
{#if here.length}
  <div
    class="fixed end-5 z-50 pointer-events-none flex max-h-[70vh] w-[26rem] max-w-[calc(100vw-2.5rem)] flex-col-reverse items-end gap-2 {deferred.size
      ? 'inset-be-3'
      : 'inset-be-20'}"
    aria-live="polite"
  >
    {#if deferred.size && (!slot || expanded)}
      <button
        class="pointer-events-auto pressable text-small text-content-primary bg-surface-card hover:bg-surface-card-hover border-border-control shadow-2 inline-flex shrink-0 items-center gap-2 rounded-full border py-2 ps-2 pe-3 font-medium"
        type="button"
        aria-controls={listId}
        aria-expanded={expanded}
        onclick={() => (expanded = !expanded)}
      >
        <span
          class="bg-accent-surface text-accent-label text-caption rounded-full px-2 py-0.5 font-semibold"
        >
          {deferred.size}
        </span>
        {chat
          ? deferred.size === 1
            ? 'other request'
            : 'other requests'
          : deferred.size === 1
            ? 'request waiting'
            : 'requests waiting'}
        <span class={{ 'rotate-180': !expanded }}><Icon name="chevron-down" size={16} /></span>
      </button>
    {/if}
    <div
      id={listId}
      class="permit-scroll pointer-events-auto flex min-h-0 w-full flex-col gap-2 overflow-auto"
    >
      {#each here as ask (ask.id)}
        <div
          class={['shadow-3 rounded-16 shrink-0', { fromChat: !!ask.chat }]}
          hidden={!expanded && deferred.has(ask.id)}
          transition:fly={{ y: 12, duration: ms(200) }}
        >
          {#if ask.chat}
            <!-- Use the privacy-filtered sidebar identity, never a title supplied by a tool. -->
            {const row = $derived(chats.list.find((c) => c.id === ask.chat))}
            <a
              class="sticky inset-bs-0 z-10 flex items-center gap-2 rounded-ss-16 rounded-se-16 border border-border-control bg-surface-inset px-4 py-2 text-small hover:bg-surface-card-hover"
              href={'/chats/' + encodeURIComponent(ask.chat)}
            >
              <Icon name="chat" size={16} class="text-content-secondary shrink-0" />
              <bdi
                class="min-w-0 flex-1 font-semibold wrap-anywhere line-clamp-2"
                title={row?.title}
              >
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
  </div>
{/if}

<style>
  .fromChat :global(.chat-action) {
    border-start-start-radius: 0;
    border-start-end-radius: 0;
    border-block-start: 0;
  }
</style>
