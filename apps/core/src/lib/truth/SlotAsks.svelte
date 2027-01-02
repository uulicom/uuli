<script lang="ts">
  import { CORRECTION_NOT_SAVED } from '#lib/api.ts';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import { sayForget, saySlot, undoTruth, type SlotAsk } from './fix.ts';

  /**
   * The slots `settle` left open on one card, each said with both sides, and a question. A time or
   * a date offers each value it was given and Forget it. Whether it is on, going or done asks
   * Yes (the newer word is right), It moved (it still stands as it was) or Forget it. Each press
   * is the user's word, by the card's id, with Undo; `onchange` reads the card again.
   */
  let { asks, onchange }: { asks: SlotAsk[]; onchange?: () => void | Promise<void> } = $props();

  let busy = $state(false);

  async function tell(said: Promise<{ change: number | null } | null>) {
    busy = true;
    const got = await said;
    busy = false;
    if (!got) return toast(CORRECTION_NOT_SAVED);
    await onchange?.();
    const change = got.change;
    toast(
      'Uuli has your answer.',
      change
        ? async () => {
            if (await undoTruth(change)) await onchange?.();
            else toast('That did not undo.');
          }
        : undefined
    );
  }

  const button =
    'text-small pressable text-action-quiet-label hover:bg-surface-card-hover h-7 rounded-8 px-2 font-medium';
</script>

{#each asks as a (a.subject + a.slot)}
  {const [held, other] = $derived(a.sides)}
  <div
    class="bg-accent-surface flex flex-col gap-1 rounded-10 px-3 py-2"
    role="group"
    aria-label="Uuli has two answers"
  >
    <p class="text-small">
      {#each a.sides as s, i (i)}
        <span class="block">
          <span class="text-content-muted">{s.by}:</span>
          <span class="font-semibold">{s.label}</span>
        </span>
      {/each}
    </p>
    <p class="text-small text-content-secondary">
      {a.yesNo && other ? `Is it ${other.label} now?` : 'Which is right?'}
    </p>
    <div class="-ms-2 flex flex-wrap gap-1">
      {#if a.yesNo && held && other}
        <button
          type="button"
          class={button}
          disabled={busy}
          onclick={() => void tell(saySlot(a.subject, a.slot, other.value))}
        >
          Yes
        </button>
        <button
          type="button"
          class={button}
          disabled={busy}
          onclick={() => void tell(saySlot(a.subject, a.slot, held.value))}
        >
          It moved
        </button>
      {:else}
        {#each a.sides as s, i (i)}
          <button
            type="button"
            class={button}
            disabled={busy}
            onclick={() => void tell(saySlot(a.subject, a.slot, s.value))}
          >
            {s.label}
          </button>
        {/each}
      {/if}
      <button
        type="button"
        class={button}
        disabled={busy}
        onclick={() => void tell(sayForget(a.subject))}
      >
        Forget it
      </button>
    </div>
  </div>
{/each}
