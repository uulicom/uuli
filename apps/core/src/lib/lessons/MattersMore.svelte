<script lang="ts">
  import Icon from '#lib/ui/Icon.svelte';
  import { mattersMore } from './learned.ts';

  /**
   * "This matters more": one quiet mark on an item. It moves the item up, and Uuli says in one line
   * what it learned from that, with Undo.
   */
  let {
    id,
    onchange,
    class: className = ''
  }: { id: string; onchange?: () => void | Promise<void>; class?: string } = $props();

  let busy = $state(false);

  async function more() {
    if (busy) return;
    busy = true;
    await mattersMore(id, async () => void (await onchange?.()));
    busy = false;
  }
</script>

<button
  type="button"
  class="pressable text-content-muted hover:text-content-primary hover:bg-surface-card-hover grid size-7 shrink-0 place-items-center rounded-8 disabled:opacity-45 {className}"
  disabled={busy}
  aria-label="This matters more"
  title="This matters more. Uuli moves it up and learns from it."
  onclick={more}
>
  <Icon name="send" size={15} />
</button>
