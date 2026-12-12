<script lang="ts">
  import Button from '#lib/ui/Button.svelte';
  import Tick from '#lib/ui/Tick.svelte';
  import { doneCare, laterCare, sayCare, type DueCare } from './cares.ts';

  /**
   * A nudge on Home: one thing that matters to the person is due again by the rhythm
   * they picked. The tick says they did it (Uuli nudges again after the rhythm, with Undo); Not
   * now rests it until tomorrow. Quiet: Home keeps its one filled button for Now.
   */
  let {
    c,
    more = 0,
    onchange
  }: {
    c: DueCare;
    /** How many more are due, said as a link to What matters. */
    more?: number;
    onchange: () => void | Promise<void>;
  } = $props();

  let busy = $state(false);
  let beat = $state(false);

  async function run(act: typeof doneCare) {
    if (busy) return;
    busy = true;
    await act(c, onchange);
    busy = false;
  }
</script>

<div class="row flex items-start gap-3 px-2.5 py-2" aria-busy={busy}>
  <Tick label="Done: {sayCare(c)}" bind:beat onpick={() => run(doneCare)} class="mt-0.5" />
  <div class="min-w-0 flex-1">
    <p class="text-body font-medium {beat ? 'text-content-muted line-through' : ''}">
      {sayCare(c)}
    </p>
    <p class="text-content-muted text-small mt-0.5">
      {c.line}
      {#if more}
        <a href="/matters" class="text-accent-label hover:underline">
          And {more} more.
        </a>
      {/if}
    </p>
  </div>
  <Button size="sm" variant="quiet" disabled={busy} onclick={() => run(laterCare)}>Not now</Button>
</div>
