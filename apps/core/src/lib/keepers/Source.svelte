<script lang="ts">
  import { slide } from 'svelte/transition';
  import { READ_FAILED } from '#lib/api.ts';
  import Icon from '#lib/ui/Icon.svelte';
  import { ms } from '#lib/ui/motion.ts';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import {
    hasSource,
    openSource,
    readSource,
    shownQuote,
    sourcePlace,
    type ItemSource
  } from './source.ts';
  import { ago, type KeeperView } from './types.ts';

  /**
   * Where an item came from: the app and place, the words the job rests on, the conversation
   * around its message on a press, and "Open in <app>" on the user's click. Shows nothing for an
   * item the user added themselves.
   */
  let { k, showPlace = true }: { k: KeeperView; showPlace?: boolean } = $props();

  let open = $state(false);
  let source = $state<ItemSource | null>(null);
  let failed = $state(false);
  let opening = $state(false);

  const quote = $derived(shownQuote(k));

  async function toggle() {
    open = !open;
    // Read on every opening, so a later message the item now rests on shows.
    if (!open) return;
    failed = false;
    try {
      source = await readSource(k.id);
    } catch {
      failed = true;
    }
  }

  async function openApp() {
    if (!k.app) return;
    opening = true;
    toast(await openSource(k.id, k.app));
    opening = false;
  }
</script>

{#if hasSource(k)}
  <div class="flex flex-col gap-1.5">
    {#if quote}
      <p class="text-content-secondary text-small">
        <span class="text-content-muted">Rests on:</span>
        <span class="copyable">“{quote}”</span>
      </p>
    {/if}
    <div class="text-caption text-content-muted flex flex-wrap items-center gap-x-1 gap-y-1">
      {#if showPlace}<span class="min-w-0 truncate">
          From {sourcePlace(k)} · {ago(k.found)}
        </span>{/if}
      <button
        type="button"
        class="pressable hover:text-content-primary hover:bg-surface-card-hover flex h-6 items-center gap-1 rounded-8 px-1.5 font-medium"
        aria-expanded={open}
        onclick={toggle}
      >
        <Icon
          name="chevron-right"
          size={12}
          class="ease-out-soft transition-[rotate] duration-(--motion-fast) {open
            ? 'rotate-90'
            : 'rtl:rotate-180'}"
        />
        {open ? 'Hide conversation' : 'Show conversation'}
      </button>
      <button
        type="button"
        class="pressable hover:text-content-primary hover:bg-surface-card-hover h-6 rounded-8 px-1.5 font-medium"
        disabled={opening}
        onclick={openApp}
      >
        Open in {k.app}
      </button>
    </div>
    {#if open}
      <div
        class="bg-surface-sunken flex flex-col gap-2 rounded-10 px-3 py-2.5"
        transition:slide={{ duration: ms(180) }}
      >
        {#if failed}
          <p class="text-small text-content-muted">{READ_FAILED}</p>
        {:else if !source}
          <p class="text-small text-content-muted">Reading…</p>
        {:else if !source.lines.length}
          <p class="text-small text-content-muted">
            Uuli no longer keeps the lines around this message. Open it in {k.app} to see them.
          </p>
        {:else}
          {#each source.lines as line (line.id)}
            <div class="flex flex-col {line.mine ? 'items-end' : 'items-start'}">
              <p class="text-caption text-content-muted">
                <span class="text-content-secondary font-semibold">
                  {line.mine ? 'You' : (line.who ?? 'They')}
                </span>
                · {ago(line.at)}{line.evidence ? ' · this item' : ''}
              </p>
              <p
                class="copyable text-small mt-0.5 w-fit max-w-[92%] rounded-12 px-3 py-1.5 whitespace-pre-wrap {line.mine
                  ? 'bg-accent-surface rounded-se-4'
                  : 'bg-surface-inset rounded-ss-4'} {line.evidence
                  ? 'outline-accent-label outline outline-1'
                  : ''}"
              >
                {line.text}
              </p>
            </div>
          {/each}
        {/if}
      </div>
    {/if}
  </div>
{/if}
