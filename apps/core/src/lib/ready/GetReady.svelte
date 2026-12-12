<script lang="ts">
  import type { KeeperView } from '#lib/keepers/types.ts';
  import Icon from '#lib/ui/Icon.svelte';
  import { canReady, getReady, ready, readyFor } from './ready.svelte.ts';

  /**
   * "Get it ready": asks Uuli's AI to write the reply this item needs, in the person's voice.
   * Quiet, and gone once a reply is there or on its way. `ReadyFor` shows what comes back.
   */
  let { k }: { k: KeeperView } = $props();
</script>

{#if canReady(k) && !readyFor(k.id) && !ready.working[k.id]}
  <button
    type="button"
    class="text-content-secondary hover:text-content-primary hover:bg-surface-card-hover pressable text-small flex h-7 shrink-0 items-center gap-1.5 rounded-8 px-2 font-medium"
    title="Uuli's AI writes the reply in your voice. Nothing is sent until you say so."
    onclick={() => getReady(k.id)}
  >
    <Icon name="sparkle" size={14} /> Get it ready
  </button>
{/if}
