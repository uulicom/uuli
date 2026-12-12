<script lang="ts" module>
  /** Marks a row whose item comes due within a day. Home's rows (`OrderRow`) use it too. */
  export const DUE_SOON = 'Due soon';
</script>

<script lang="ts">
  import { dateWords, dayOf, dueDay, dueFrom, dueStart, dueWords } from '@uuli/contract';
  import { slide } from 'svelte/transition';
  import { LOOK } from '#lib/ui/Button.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import { ms } from '#lib/ui/motion.ts';
  import Tick from '#lib/ui/Tick.svelte';
  import Unavailable from '#lib/ui/Unavailable.svelte';
  import { platform } from '#lib/platform.svelte.ts';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import { fieldTime, fieldValue } from './custom-due.ts';
  import { holderOf } from './item-state.ts';
  import { itemSaves, LOOKS_DONE, saveItem, type ItemSave } from './nudge.ts';
  import type { ListPlaced } from './order-types.ts';
  import SlotAsks from '#lib/truth/SlotAsks.svelte';
  import CalendarDiffers from './CalendarDiffers.svelte';
  import SameAs from './SameAs.svelte';
  import Read from './Read.svelte';
  import Source from './Source.svelte';
  import { runSave, runUndo } from '#lib/ui/undo.ts';
  import TellUuli from './TellUuli.svelte';
  import {
    addToCalendar,
    undoCalendar,
    doubtOf,
    KIND_LABEL,
    planLine,
    sureness,
    unsure,
    type KeeperView
  } from './types.ts';

  /**
   * One thing Uuli is keeping: what it is, who and where it came from, when, and how sure Uuli
   * is. A date leads with a calendar leaf, so a list of them reads as an agenda. A plan only
   * heard once asks "Still on?" before it matters
   * (docs/decisions/2026-11-19_dates-uuli-keeps-stay-true.md). When Uuli has a question about it
   * (which day, or whether it is done), that question is asked instead, dated or not.
   */
  let {
    k,
    onchange,
    compact = false,
    soon = false,
    filled = true,
    moving = $bindable(false),
    placed
  }: {
    k: KeeperView;
    onchange?: () => void;
    compact?: boolean;
    /** Comes due within a day: the first line ends with `DUE_SOON`. */
    soon?: boolean;
    /**
     * Whether "Still on?"'s Yes is the filled button. A page that holds the one filled button in
     * view says; left out, it is filled.
     */
    filled?: boolean;
    /**
     * The new-date box under "Still on?" is open. A page that keeps one picker open at a time
     * binds it; left unbound, the row opens and closes it itself.
     */
    moving?: boolean;
    /** Where the order placed this item, passed on to Uuli's read for the cares it touches. */
    placed?: ListPlaced;
  } = $props();

  let open = $state(false);
  let newDate = $state('');
  let busy = $state(false);
  /** What Add to Calendar last said: kept under the row, so a press never looks like nothing. */
  let calendarSaid = $state<string | null>(null);
  /** The calendar change Add to Calendar made, for its Undo. */
  let calendarChange = $state<string | null>(null);

  const done = $derived(k.status === 'done' || k.status === 'dismissed' || k.status === 'past');
  const checkIn = $derived(k.ask_again && !done);
  const due = $derived(dueFrom(k.due, k.due_day));
  /** A question Uuli asks before it plans on it, which leads the check-in with or without a date. */
  const doubt = $derived(doubtOf(k));
  /** The calendar leaf is the date words stacked, "23 Nov" as the month over the date. */
  const leaf = $derived.by(() => {
    if (!due) return null;
    const [date, month] = dateWords(dueDay(due)).split(' ');
    return { month, date };
  });
  /** What Save would move it to; null while the field holds no time. */
  const movedTo = $derived(fieldTime(newDate));
  const lead = $derived(k.kind === 'plan' ? planLine(k) : '');

  /** Every change saves as Home's rows do, so its words and its Undo have one home. */
  async function save(change: ItemSave) {
    const view = { reload: () => onchange?.(), toast, busy: (on: boolean) => (busy = on) };
    if (await saveItem(change, view)) moving = false;
  }

  function startMove() {
    moving = true;
    newDate = fieldValue(due ? dueStart(due) : new Date());
  }
</script>

<article
  class="group card ease-out-soft flex flex-col gap-2.5 transition-[border-color,opacity] duration-(--motion-slow) {compact
    ? 'px-3 py-2.5'
    : 'px-4 py-3'} {done ? 'opacity-60' : ''} {checkIn ? 'border-accent-line' : ''}"
  aria-busy={busy}
>
  <!-- Below 640 px the actions wrap onto a line of their own, so the words keep the card's width. -->
  <div class="flex items-start gap-3 max-sm:flex-wrap">
    {#if k.kind === 'plan' && leaf}
      <!-- A calendar leaf: the month and the day. -->
      <span
        class="bg-surface-inset flex w-10 shrink-0 flex-col items-center rounded-8 py-1 leading-none"
        aria-hidden="true"
      >
        <span class="text-accent-label text-[0.625rem] font-bold tracking-wide uppercase">
          {leaf.month}
        </span>
        <span class="text-heading font-display mt-0.5 font-bold tabular-nums">
          {leaf.date}
        </span>
      </span>
    {:else if k.kind === 'scam'}
      <span
        class="bg-status-danger-surface text-status-danger-label flex size-7 shrink-0 items-center justify-center rounded-full"
        aria-hidden="true"
      >
        <Icon name="alert" size={15} />
      </span>
    {:else if k.kind === 'plan'}
      <span
        class="bg-surface-inset text-content-muted flex size-7 shrink-0 items-center justify-center rounded-full"
        aria-hidden="true"
      >
        <Icon name="calendar" size={15} />
      </span>
    {:else}
      <Tick
        checked={k.status === 'done'}
        class="mt-0.5"
        label={done ? `Reopen: ${k.title}` : `Done: ${k.title}`}
        onpick={() => save(done ? itemSaves.reopen(k.id) : itemSaves.done(k.id))}
      />
    {/if}

    <button
      type="button"
      class="min-w-0 flex-1 rounded-6 text-start"
      onclick={() => (open = !open)}
      aria-expanded={open}
    >
      <span class="text-body block font-semibold {k.status === 'done' ? 'line-through' : ''}">
        {k.title}{#if soon}<span class="ms-1.5 font-normal">{DUE_SOON}</span>{/if}
      </span>
      <span class="text-content-muted text-small mt-0.5 block">
        {#if k.kind === 'plan'}
          {lead}{lead ? ' · ' : ''}<span class={unsure(k) ? 'italic' : ''}>
            {unsure(k) ? 'not sure: ' : ''}{sureness(k)}
          </span>
          {#if !done}· Next step: {holderOf(k)}{/if}
        {:else}
          <span class={k.kind === 'scam' ? 'text-status-danger-label font-medium' : ''}>
            {KIND_LABEL[k.kind]}
          </span>
          {#if k.who}· {k.who}{/if}
          {#if k.app}· {k.app}{/if}
          {#if k.status === 'done'}· done{:else if due}· <span class="text-content-secondary">
              due {dueWords(due, new Date())}
            </span>{/if}
        {/if}
      </span>
    </button>

    {#if !compact && !done}
      <div
        class="ease-out-soft hide-until-hover flex shrink-0 items-center gap-1 transition-opacity duration-(--motion-fast) group-focus-within:opacity-100 group-hover:opacity-100 max-sm:basis-full max-sm:justify-end"
      >
        <!-- Linked to its event by id, it is on the calendar already, in any language. -->
        {#if k.kind === 'plan' && k.due && k.confidence !== 'on-calendar' && !k.event_ref}
          <button
            type="button"
            class="text-small pressable text-content-secondary enabled:hover:text-content-primary enabled:hover:bg-surface-card-hover border-border-control flex h-7 items-center gap-1.5 rounded-8 border px-2.5 font-medium disabled:opacity-45"
            onclick={async () => {
              const said = await runSave(
                () => addToCalendar(k.id),
                (line) => {
                  calendarSaid = line;
                  toast(line);
                }
              );
              if (said) {
                calendarSaid = said.value.said;
                calendarChange = said.value.change ?? null;
              }
            }}
            disabled={!platform.can('add-to-calendar') || !!calendarChange}
            title={platform.why('add-to-calendar') ?? 'Puts it on your calendar, with Undo'}
          >
            <Icon name="calendar" size={14} />
            {calendarChange ? 'On your calendar' : 'Add to Calendar'}
          </button>
          <Unavailable feature="add-to-calendar" />
        {/if}
        <button
          type="button"
          class="text-small pressable text-content-muted hover:text-content-primary hover:bg-surface-card-hover h-7 rounded-8 px-2 font-medium"
          onclick={() => save(itemSaves.dismiss(k.id))}
          title="Not something to keep"
        >
          Dismiss
        </button>
      </div>
    {/if}
  </div>

  {#if k.asks?.length}<SlotAsks asks={k.asks} {onchange} />{/if}
  {#if !done}<SameAs {k} {onchange} />{/if}
  {#if !done}<CalendarDiffers {k} {onchange} />{/if}

  {#if calendarSaid}
    <p class="text-small text-content-secondary {compact ? '' : 'ps-[3.25rem]'}" role="status">
      {calendarSaid}
      {#if calendarChange}
        {@const change = calendarChange}
        <button
          type="button"
          class="text-accent-label pressable ms-1 rounded-4 hover:underline"
          onclick={async () => {
            const why = await runUndo(() => undoCalendar(change), toast);
            if (!why) return;
            if (why.value) toast(why.value);
            else {
              calendarChange = null;
              calendarSaid = 'Taken off your calendar.';
            }
          }}
        >
          Undo
        </button>
      {/if}
    </p>
  {/if}

  {#if checkIn && (due || doubt)}
    <div
      class="bg-accent-surface flex flex-wrap items-center gap-x-3 gap-y-2 rounded-10 px-3 py-2"
      out:slide={{ duration: ms(200) }}
    >
      <span class="text-small min-w-0 flex-1 {compact ? '' : 'basis-40'}">
        {#if doubt?.kind === 'done'}
          <span class="font-semibold">{LOOKS_DONE.ask}</span>
          {#if !compact}{doubt.line}{/if}
        {:else if doubt}
          <span class="font-semibold">{doubt.line}</span>
        {:else if compact}
          <span class="font-semibold">Still on?</span>
        {:else if due}
          {k.status === 'maybe-changed' ? 'This may have changed.' : 'Uuli only heard this once.'}
          <span class="font-semibold">Still on for {dateWords(due)}?</span>
        {/if}
      </span>
      {#if moving}
        <input
          type="datetime-local"
          bind:value={newDate}
          class="field text-small h-7 px-2"
          aria-label="New date and time"
        />
        <button
          type="button"
          class="text-small pressable bg-action-primary text-action-primary-label h-7 rounded-8 px-2.5 font-semibold disabled:opacity-45"
          disabled={!movedTo}
          onclick={() => movedTo && save(itemSaves.move(k.id, movedTo.toISOString()))}
        >
          Save
        </button>
        <button
          type="button"
          class="pressable text-small text-content-secondary hover:text-content-primary h-7 px-1.5"
          onclick={() => (moving = false)}
        >
          Cancel
        </button>
      {:else}
        <div class="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            class="text-small pressable h-7 rounded-8 px-3 {LOOK[filled ? 'primary' : 'secondary']}"
            onclick={() =>
              save(doubt?.kind === 'done' ? itemSaves.done(k.id) : itemSaves.confirm(k.id))}
          >
            {doubt?.kind === 'done'
              ? LOOKS_DONE.yes
              : doubt && due
                ? `Yes, ${dateWords(dueDay(due))}`
                : doubt
                  ? 'Keep it'
                  : 'Yes'}
          </button>
          {#if doubt?.kind === 'done'}
            <button
              type="button"
              class="text-small pressable border-border-control hover:bg-surface-card-hover h-7 rounded-8 border px-2.5 font-medium"
              onclick={() => save(itemSaves.confirm(k.id))}
            >
              {LOOKS_DONE.no}
            </button>
          {:else}
            <button
              type="button"
              class="text-small pressable border-border-control hover:bg-surface-card-hover h-7 rounded-8 border px-2.5 font-medium"
              onclick={startMove}
            >
              {doubt ? (due ? 'Another day' : 'Set a date') : 'It moved'}
            </button>
          {/if}
          <button
            type="button"
            class="text-small pressable text-content-secondary hover:text-content-primary h-7 rounded-8 px-2 font-medium"
            onclick={() => save(itemSaves.forget(k.id))}
          >
            Forget it
          </button>
        </div>
      {/if}
    </div>
  {/if}

  {#if open}
    <div
      class="text-small text-content-secondary flex flex-col gap-2 {compact ? '' : 'ps-[3.25rem]'}"
      transition:slide={{ duration: ms(180) }}
    >
      {#if k.detail}
        <p class="copyable bg-surface-inset text-body w-fit rounded-12 rounded-ss-4 px-3 py-1.5">
          {k.detail}
        </p>
      {/if}
      <Source {k} />
      <Read {k} {placed} open />
      {#if k.history.length}
        <ul class="flex flex-col gap-0.5">
          {#each k.history as h, i (i)}
            <li class="text-content-muted text-caption">
              {dateWords(dayOf(new Date(h.at)))}: {h.change}
            </li>
          {/each}
        </ul>
      {/if}
      <TellUuli id={k.id} {onchange}>
        <button
          type="button"
          class="pressable text-content-muted hover:text-status-danger-label hover:bg-status-danger-surface h-7 rounded-8 px-2 font-medium"
          onclick={() => save(itemSaves.forget(k.id))}
        >
          Forget this
        </button>
      </TellUuli>
      <p class="text-content-muted text-caption">
        Noted {dateWords(dayOf(new Date(k.found)))}{k.sorter === 'ai'
          ? ', sorted by your AI'
          : k.sorter === 'you'
            ? ', by you'
            : ''}.
      </p>
    </div>
  {/if}
</article>
