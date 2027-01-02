<script lang="ts">
  import { onMount } from 'svelte';
  import StarInvite from '#lib/shell/StarInvite.svelte';
  import PermitCard from '#lib/permits/PermitCard.svelte';
  import { permits } from '#lib/permits/permits.svelte.ts';
  import { toasts, toast } from '#lib/ui/toast.svelte.ts';
  import Icon from '#lib/ui/Icon.svelte';
  import { HUD_CHANNEL, activityTarget, remainingReviews, type HudChat } from '#lib/chats/hud.ts';
  import MissionControl from '#lib/chats/MissionControl.svelte';
  import HudReviews from './HudReviews.svelte';
  import { shell, inShell } from './shell.ts';
  import { hudEvent } from './notify.ts';

  let {
    rows,
    close,
    openTarget
  }: {
    rows: HudChat[];
    close: () => void;
    openTarget?: (chat: string, target: string) => Promise<boolean>;
  } = $props();
  const blockers = $derived(
    rows.filter(
      (row) => row.blocker && !row.reviews && !permits.asks.some((ask) => ask.chat === row.id)
    )
  );
  function dismiss(key: string) {
    const channel = new BroadcastChannel(HUD_CHANNEL);
    channel.postMessage({ dismiss: key });
    channel.close();
  }
  const workflows = $derived(rows.filter((r) => r.workflow));
  const reviewing = $derived(
    rows.filter((r) => remainingReviews(r, permits.asks) > Number(!!r.workflow))
  );
  onMount(() => hudEvent('shown'));

  async function open(id: string, target: string) {
    if (!openTarget && !inShell()) {
      window.open(
        activityTarget(target) ?? '/chats/' + encodeURIComponent(id),
        '_blank',
        'noopener'
      );
      close();
      return;
    }
    const shown = openTarget
      ? await openTarget(id, target)
      : await shell<boolean>('pill_chat', { id, target });
    hudEvent(shown ? 'opened' : 'failed');
    if (shown) close();
    else toast('Couldn’t open the chat. Try again.');
  }
</script>

{#snippet source(title: string, chat: string | null, target: string)}
  <div class="bg-surface-inset text-small sticky inset-bs-0 z-10 flex items-center gap-2 px-3 py-2">
    <Icon name="chat" size={15} class="shrink-0 text-content-secondary" />
    <bdi class="min-w-0 flex-1 line-clamp-2 font-semibold wrap-anywhere" {title}>{title}</bdi>
    {#if chat}
      <button
        type="button"
        class="pressable text-accent-label hover:bg-accent-surface flex shrink-0 items-center gap-1 rounded-6 px-1.5 py-1 font-semibold text-caption"
        onclick={() => void open(chat, target)}
        aria-label={'Open chat · ' + title}
      >
        Open chat <Icon name="arrow-right" size={14} />
      </button>
    {/if}
  </div>
{/snippet}

<section
  aria-label="Notifications"
  class="drawer bg-surface-page text-small overflow-y-auto overscroll-contain"
>
  {#each permits.asks as ask (ask.id)}
    <div class="decision">
      {@render source(
        ask.chat
          ? rows.find((r) => r.id === ask.chat)?.title ||
              ask.local?.workflowInput?.workerName ||
              'Requesting chat'
          : ask.where,
        ask.chat,
        'permit-' + ask.id
      )}
      {#if ask.recovered}
        <p class="bg-surface-card px-3 py-2 text-content-secondary">
          Open the chat to answer a saved question.
        </p>
      {:else}
        <PermitCard {ask} />
      {/if}
    </div>
  {/each}
  {#if workflows.length}
    <div class="decision">
      {#if workflows.length === 1}{@render source(
          workflows[0].title,
          workflows[0].id,
          'review'
        )}{/if}
      <MissionControl hudParents={workflows} openChat={open}>
        {#snippet hudSource(id: string)}
          {#if workflows.length > 1}{@render source(
              workflows.find((r) => r.id === id)?.title || 'Requesting chat',
              id,
              'review'
            )}{/if}
        {/snippet}
      </MissionControl>
    </div>
  {/if}
  {#each reviewing as row (row.id)}
    <div class="decision">
      {@render source(row.title || 'Requesting chat', row.id, 'review')}
      <HudReviews {row} />
    </div>
  {/each}
  {#each blockers as row (row.id)}
    {const issue = $derived(row.blocker)}
    {#if issue}
      <div class="decision">
        {@render source(row.title || 'Requesting chat', row.id, 'review')}
        <div class="flex items-start gap-2 p-3">
          <Icon name="alert" size={16} class="shrink-0 text-status-caution-label" />
          <div class="min-w-0 flex-1">
            <strong>{issue.title}</strong>
            <p class="text-content-secondary mt-1">{issue.help}</p>
          </div>
          <button
            class="text-caption text-content-secondary hover:text-content-primary"
            aria-label={'Dismiss alert · ' + row.title}
            onclick={() => dismiss(issue.key)}
          >
            Dismiss
          </button>
        </div>
      </div>
    {/if}
  {/each}
  {#if !blockers.length && !workflows.length && !reviewing.length && !permits.asks.length}
    <p class="text-content-secondary flex items-center justify-center gap-2 py-6" role="status">
      <Icon name="check" class="text-status-success-label" size={17} /> Nothing needs your attention
    </p>
    {#if !rows.length && !toasts.list.length}
      <StarInvite place="hud" />
    {/if}
  {/if}
  {#each toasts.list as t (t.id)}
    <p class="sticky inset-be-0 bg-surface-inset text-content-primary px-3 py-2" role="status">
      {t.text}
    </p>
  {/each}
</section>

<style>
  .drawer {
    max-block-size: min(31rem, 72vh);
  }
  .decision {
    background: var(--color-surface-card);
    overflow-wrap: anywhere;
  }
  .decision + .decision {
    border-block-start: 1px solid var(--color-border-control);
  }
  .decision :global(.chat-action) {
    max-inline-size: 100%;
    padding: 0.75rem;
    border: 0;
    border-radius: 0;
    margin: 0;
    gap: 0.5rem;
  }
  .decision :global(.chat-action + .chat-action) {
    border-block-start: 1px solid var(--color-border-subtle);
  }
  .decision :global(.chat-action .tile) {
    display: none;
  }
  .decision :global(.chat-action h3) {
    font: 600 var(--text-body)/1.4 var(--font-sans);
  }
  .decision :global(.chat-action .action-detail) {
    padding: 0.5rem;
  }
  .decision :global(.chat-action .action-footer) {
    gap: 0.375rem;
  }
  .decision :global(.chat-action .action-footer > button:where(:not([role='switch']))) {
    min-block-size: 1.875rem;
    padding-inline: 0.625rem;
  }
</style>
