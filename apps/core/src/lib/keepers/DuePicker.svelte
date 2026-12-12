<script lang="ts">
  import type { Due } from '@uuli/contract';
  import Chip from '#lib/ui/Chip.svelte';
  import { choiceStands, customDue, customMin, customNote } from './custom-due.ts';
  import { dueChoices } from './types.ts';

  /**
   * Pick when something is due: the quick choices people use, or any day and minute on the
   * calendar control beside them. No words are read for a day
   * (docs/decisions/2026-12-09_the-list-reads-no-words-without-your-ai.md). Calls `onpick` with an
   * ISO time, a day (YYYY-MM-DD) for a due with no time, or null for no date. `asked` is the ask's
   * own due, which I'll do it offers first. `worked` is a due Uuli worked out in a chat, offered as
   * a choice. `newDate` is the item's due as it is now, which New date does not offer.
   */
  let {
    onpick,
    label = 'When?',
    asked = null,
    worked = null,
    newDate
  }: {
    onpick: (iso: string | null) => void;
    label?: string;
    asked?: Due | null;
    worked?: Due | null;
    newDate?: { due: Due | null };
  } = $props();

  /** The calendar control's value, as the control writes it ("2026-12-12T07:00"). */
  let custom = $state('');
  /**
   * When the person last opened or pressed the picker. Every check reads it, so a press refreshes
   * all of them, with no timer.
   */
  let now = $state(new Date());
  /** A quick choice had passed when it was pressed. Cleared by the next pick that stands. */
  let refused = $state(false);
  const choices = $derived(dueChoices(now, { asked, worked, newDate }));
  /** What Set would set: the control's date and time, when it is still ahead. */
  const due = $derived(customDue(custom, now));
  /** Why a press set nothing, or why Set is disabled. */
  const note = $derived(customNote(custom, now, refused));

  /** A quick choice is asked again as it is pressed: it was worked out when the picker opened. */
  function choose(iso: string | null) {
    now = new Date();
    refused = !choiceStands(iso, now);
    if (!refused) onpick(iso);
  }

  /** Set checks the time again as it is pressed: one picked ahead may have passed since. */
  function set() {
    now = new Date();
    const pick = customDue(custom, now);
    if (pick) {
      refused = false;
      onpick(pick);
    }
  }
</script>

<div class="flex flex-wrap items-center gap-1.5" role="group" aria-label={label}>
  {#each choices as c (c.label)}
    <Chip onclick={() => choose(c.iso)}>{c.label}</Chip>
  {/each}
  <span class="flex items-center gap-1.5">
    <!-- Any day and any minute, from the system's own date and time picker. -->
    <input
      type="datetime-local"
      min={customMin(now)}
      bind:value={custom}
      onfocus={() => (now = new Date())}
      oninput={() => {
        now = new Date();
        refused = false;
      }}
      onkeydown={(e) => {
        if (e.key === 'Enter' && !e.isComposing) {
          e.preventDefault();
          set();
        }
      }}
      aria-label="Pick a day and time"
      class="field text-small h-7 px-2"
    />
    {#if custom}
      <!-- The pop-in sits on a wrapper: its animation holds opacity, so on the button it would
           hide that Set is disabled. -->
      <span class="pop-in inline-flex">
        <button
          type="button"
          disabled={!due}
          class="bg-action-primary text-action-primary-label pressable text-small h-7 rounded-8 px-2.5 font-semibold disabled:opacity-45"
          onclick={set}
        >
          Set
        </button>
      </span>
    {/if}
  </span>
  {#if note}
    <p class="text-content-muted text-caption basis-full" role="status">{note}</p>
  {/if}
</div>
