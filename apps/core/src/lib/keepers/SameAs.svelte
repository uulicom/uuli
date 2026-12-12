<script lang="ts">
  import { slide } from 'svelte/transition';
  import { LOOK } from '#lib/ui/Button.svelte';
  import { ms } from '#lib/ui/motion.ts';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import { itemSaves, saveItem, type ItemSave } from './nudge.ts';
  import { kept } from './store.svelte.ts';
  import { sameOffered, type KeeperView } from './types.ts';

  /**
   * "Same as …? Join" on a list card: the watcher found an item it kept from a message may be the
   * same job as one already open (same person, near in meaning). Join makes them one with Undo;
   * Keep both leaves them apart and stops the question. Nothing joins without the tap
   * (docs/decisions/2026-12-09_your-list-item-has-one-state.md, part 9). Shows nothing when there
   * is no such question.
   */
  let { k, onchange }: { k: KeeperView; onchange?: () => void } = $props();

  let busy = $state(false);
  const other = $derived(sameOffered(k, kept.open));

  async function save(change: ItemSave) {
    const view = { reload: () => onchange?.(), toast, busy: (on: boolean) => (busy = on) };
    await saveItem(change, view);
  }
</script>

{#if other}
  <div
    class="bg-surface-sunken flex flex-wrap items-center gap-x-3 gap-y-2 rounded-10 px-3 py-2"
    role="group"
    aria-label="Same as {other.title}?"
    out:slide={{ duration: ms(200) }}
  >
    <p class="text-small min-w-0 flex-1 basis-40">
      <span class="font-semibold">Same as</span>
      <span class="copyable text-content-secondary">"{other.title}"?</span>
    </p>
    <div class="flex flex-wrap items-center gap-1.5">
      <button
        type="button"
        class="text-small pressable h-7 rounded-8 px-3 {LOOK.primary}"
        disabled={busy}
        onclick={() => save(itemSaves.join({ added: k.id, id: other.id, title: other.title }))}
      >
        Join
      </button>
      <button
        type="button"
        class="text-small pressable h-7 rounded-8 px-2.5 {LOOK.secondary}"
        disabled={busy}
        onclick={() => save(itemSaves.apart(k.id))}
      >
        Keep both
      </button>
    </div>
  </div>
{/if}
