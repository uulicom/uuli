<script lang="ts">
  import Icon from '#lib/ui/Icon.svelte';
  import { CORRECTION_NOT_SAVED } from '#lib/api.ts';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import { sayNotGoing, saySorted, undoTruth } from '#lib/truth/fix.ts';
  import SlotAsks from '#lib/truth/SlotAsks.svelte';
  import type { ClashSide, ClashView } from './clashes.ts';

  /**
   * A clash on Home: two timed things that overlap on one day, said in one line, with where each
   * came from. "I'm not going" on one side, or "Sorted", tells Uuli by the side's id, with Undo:
   * the truth layer then holds it, so the clash leaves Home on every screen and comes back on Undo
   * (`onchange` reads the clashes again). A side with two times given shows both and asks. Quiet:
   * Home keeps its one filled button for Now.
   */
  let { c, onchange }: { c: ClashView; onchange: () => void | Promise<void> } = $props();

  let busy = $state(false);
  const short = (t: string) => (t.length > 28 ? `${t.slice(0, 27)}…` : t);

  /** Saves the user's word, reads the clashes again, and offers Undo through the truth layer. */
  async function tell(said: Promise<{ change: number | null } | null>, line: string) {
    busy = true;
    const got = await said;
    busy = false;
    if (!got) return toast(CORRECTION_NOT_SAVED);
    await onchange();
    const change = got.change;
    toast(
      line,
      change
        ? async () => {
            if (await undoTruth(change)) await onchange();
            else toast('That did not undo.');
          }
        : undefined
    );
  }

  const notGoing = (s: ClashSide) =>
    tell(sayNotGoing(s.ref), `Uuli has it that you are not going to ${short(s.title)}.`);
  const sorted = () => tell(saySorted(c.a.ref, c.b.ref), 'Uuli has it that this is sorted.');

  const where = $derived(
    c.a.source === c.b.source
      ? `Both are on your ${c.a.source === 'calendar' ? 'calendar' : 'list'}.`
      : 'One is on your calendar, one on your list.'
  );
</script>

<article class="card flex items-start gap-3 px-4 py-3">
  <span
    class="bg-status-caution-surface text-status-caution-label flex size-7 shrink-0 items-center justify-center rounded-full"
    aria-hidden="true"
  >
    <Icon name="clock" size={15} />
  </span>
  <div class="min-w-0 flex-1">
    <p class="text-body font-semibold">{c.line}</p>
    <p class="text-content-muted text-small mt-0.5">{where}</p>
    <div class="-ms-2 mt-1.5 flex flex-wrap gap-1">
      {#each [c.a, c.b] as side (side.ref)}
        <button
          type="button"
          class="text-small pressable text-action-quiet-label hover:bg-surface-card-hover h-7 rounded-8 px-2 font-medium"
          disabled={busy}
          onclick={() => void notGoing(side)}
        >
          I'm not going to {short(side.title)}
        </button>
      {/each}
      <button
        type="button"
        class="text-small pressable text-action-quiet-label hover:bg-surface-card-hover h-7 rounded-8 px-2 font-medium"
        disabled={busy}
        onclick={() => void sorted()}
      >
        Sorted
      </button>
    </div>
    {#each [c.a, c.b] as side (side.ref)}
      {#if side.asks?.length}<div class="mt-2"><SlotAsks asks={side.asks} {onchange} /></div>{/if}
    {/each}
  </div>
</article>
