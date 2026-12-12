<script lang="ts">
  import Avatar from '#lib/ui/Avatar.svelte';
  import { LOOK } from '#lib/ui/Button.svelte';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import { itemSaves, saveItem, type ItemSave } from './nudge.ts';
  import Source from './Source.svelte';
  import type { KeeperView } from './types.ts';

  /**
   * Not sure these are yours: one thing Uuli read as a job but could not tell is the user's, or
   * could not point to the words for. It shows the job, the line it came from and two answers:
   * "Yes, it's mine" puts it on the list where it belongs; "Not for me" takes it off.
   * docs/decisions/2026-12-11_an-item-uuli-is-not-sure-of-waits-apart.md
   */
  let { k, onchange }: { k: KeeperView; onchange?: () => void } = $props();

  let busy = $state(false);

  async function save(change: ItemSave) {
    const view = { reload: () => onchange?.(), toast, busy: (on: boolean) => (busy = on) };
    await saveItem(change, view);
  }
</script>

<article class="card flex gap-3 border-dashed px-4 py-3" aria-busy={busy}>
  <Avatar name={k.who} size={22} />
  <div class="flex min-w-0 flex-1 flex-col gap-2">
    <h3 class="text-body font-sans font-semibold">{k.title}</h3>
    {#if k.detail && k.kind !== 'promise'}
      <blockquote class="copyable text-content-secondary text-small line-clamp-3">
        “{k.detail}”
      </blockquote>
    {:else if k.reply}
      <blockquote class="copyable text-content-secondary text-small line-clamp-3">
        You said: “{k.reply}”
      </blockquote>
    {/if}
    <Source {k} />
    <div class="flex flex-wrap items-center gap-1.5">
      <button
        type="button"
        class="text-small pressable h-7 rounded-8 px-3 {LOOK.secondary}"
        disabled={busy}
        onclick={() => save(itemSaves.yours(k.id))}
      >
        Yes, it's mine
      </button>
      <button
        type="button"
        class="text-small pressable h-7 rounded-8 px-2.5 {LOOK.secondary}"
        disabled={busy}
        onclick={() => save(itemSaves.dismiss(k.id, 'not-mine'))}
      >
        Not for me
      </button>
    </div>
  </div>
</article>
