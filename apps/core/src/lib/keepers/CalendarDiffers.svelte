<script lang="ts">
  import { dateWords, dayOf, isDay } from '@uuli/contract';
  import { slide } from 'svelte/transition';
  import { LOOK } from '#lib/ui/Button.svelte';
  import { ms } from '#lib/ui/motion.ts';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import { runSave, runUndo } from '#lib/ui/undo.ts';
  import { itemSaves, saveItem } from './nudge.ts';
  import { clock, fixCalendar, undoCalendar, type KeeperView } from './types.ts';

  /**
   * An item and its calendar event disagree: says where the calendar's own entry has it, and who
   * moved it when a message or the user's word did, and offers a Fix for each side, so the user
   * picks which one changes. The calendar moves only under the calendar switch's rules; otherwise
   * the row says how to let it.
   * docs/decisions/2026-12-08_your-list-says-what-state-each-thing-is-in.md,
   * docs/decisions/2026-12-08_the-list-and-the-calendar-read-one-time.md
   */
  let { k, onchange }: { k: KeeperView; onchange?: () => void } = $props();

  let busy = $state(false);
  /** What the calendar Fix said, and its change for Undo. */
  let said = $state<string | null>(null);
  let change = $state<string | null>(null);

  const differs = $derived(k.calendar_differs ?? null);
  const when = $derived.by(() => {
    if (!differs) return '';
    if (differs.allDay && isDay(differs.at)) return dateWords({ day: differs.at });
    const at = new Date(differs.at);
    return `${dateWords(dayOf(at))}, ${clock(differs.at)}`;
  });

  async function moveCalendar() {
    busy = true;
    const done = await runSave(
      () => fixCalendar(k.id),
      (line) => toast(line)
    ).finally(() => (busy = false));
    if (!done) return;
    said = done.value.said;
    change = done.value.change ?? null;
    if (change) onchange?.();
  }

  async function undo() {
    if (!change) return;
    const back = change;
    const r = await runUndo(() => undoCalendar(back), toast);
    if (!r) return;
    if (r.value) toast(r.value);
    else {
      change = null;
      said = 'Your calendar is back as it was.';
      onchange?.();
    }
  }

  const view = { reload: () => onchange?.(), toast, busy: (on: boolean) => (busy = on) };
</script>

{#if differs || said}
  <div
    class="bg-surface-sunken flex flex-wrap items-center gap-x-3 gap-y-2 rounded-10 px-3 py-2"
    role="group"
    aria-label="Your calendar says another time"
    out:slide={{ duration: ms(200) }}
  >
    {#if said}
      <p class="text-small min-w-0 flex-1" role="status">
        {said}
        {#if change}
          <button
            type="button"
            class="text-accent-label pressable ms-1 rounded-4 hover:underline"
            onclick={undo}
          >
            Undo
          </button>
        {/if}
      </p>
    {:else if differs}
      <p class="text-small min-w-0 flex-1 basis-40">
        <span class="font-semibold">Your calendar still says {when}.</span>
        {#if differs.movedBy}
          <span class="text-content-secondary">{differs.movedBy}</span>
        {/if}
        {#if !differs.canMove}
          <span class="text-content-muted">
            Turn on "Change your calendar when you ask" in Settings to fix it from here.
          </span>
        {/if}
      </p>
      <div class="flex flex-wrap items-center gap-1.5">
        {#if differs.canMove}
          <button
            type="button"
            class="text-small pressable h-7 rounded-8 px-3 {LOOK.secondary}"
            disabled={busy}
            onclick={moveCalendar}
          >
            Fix the calendar
          </button>
        {/if}
        <button
          type="button"
          class="text-small pressable h-7 rounded-8 px-2.5 {LOOK.secondary}"
          disabled={busy}
          onclick={() => saveItem(itemSaves.move(k.id, differs.at), view)}
        >
          Use {when}
        </button>
      </div>
    {/if}
  </div>
{/if}
