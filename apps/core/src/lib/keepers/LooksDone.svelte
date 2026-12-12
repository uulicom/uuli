<script lang="ts">
  import { slide } from 'svelte/transition';
  import { LOOK } from '#lib/ui/Button.svelte';
  import { ms } from '#lib/ui/motion.ts';
  import { itemSaves, LOOKS_DONE, PASSED_WORDS, type ItemSave } from './nudge.ts';
  import { doubtOf, PASSED, type KeeperView } from './types.ts';

  /**
   * "Looks done. Clear it?": a later message suggests the item is done, but only the user settles
   * their side. Yes marks it done; Not yet keeps it and stops the question. When the item's date
   * has passed, Uuli asks that once instead ("Its date passed. Is it done?"). Shows nothing when
   * Uuli has no such question.
   */
  let {
    k,
    save,
    busy = false
  }: {
    k: KeeperView;
    save: (change: ItemSave) => unknown;
    busy?: boolean;
  } = $props();

  const doubt = $derived(doubtOf(k));
  /** Uuli's one question once the date has gone by, not a later message's. */
  const passed = $derived(!!doubt && PASSED.is(doubt.line));
</script>

{#if doubt?.kind === 'done'}
  <div
    class="bg-accent-surface flex flex-wrap items-center gap-x-3 gap-y-2 rounded-10 px-3 py-2"
    role="group"
    aria-label={passed ? doubt.line : LOOKS_DONE.ask}
    out:slide={{ duration: ms(200) }}
  >
    <p class="text-small min-w-0 flex-1 basis-40">
      {#if passed}
        <span class="font-semibold">{doubt.line}</span>
      {:else}
        <span class="font-semibold">{LOOKS_DONE.ask}</span>
        <span class="copyable text-content-secondary">{doubt.line}</span>
      {/if}
    </p>
    <div class="flex flex-wrap items-center gap-1.5">
      <button
        type="button"
        class="text-small pressable h-7 rounded-8 px-3 {LOOK.primary}"
        disabled={busy}
        onclick={() => save(itemSaves.done(k.id))}
      >
        {passed ? PASSED_WORDS.yes : LOOKS_DONE.yes}
      </button>
      <button
        type="button"
        class="text-small pressable h-7 rounded-8 px-2.5 {LOOK.secondary}"
        disabled={busy}
        onclick={() => save(itemSaves.confirm(k.id))}
      >
        {passed ? PASSED_WORDS.no : LOOKS_DONE.no}
      </button>
    </div>
  </div>
{/if}
