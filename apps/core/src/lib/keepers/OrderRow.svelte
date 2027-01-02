<script lang="ts">
  import { dueFrom, dueWords, type Due } from '@uuli/contract';
  import { slide } from 'svelte/transition';
  import MattersMore from '#lib/lessons/MattersMore.svelte';
  import SlotAsks from '#lib/truth/SlotAsks.svelte';
  import GetReady from '#lib/ready/GetReady.svelte';
  import ReadyFor from '#lib/ready/ReadyFor.svelte';
  import Button, { LOOK } from '#lib/ui/Button.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import { ms, still } from '#lib/ui/motion.ts';
  import Tick from '#lib/ui/Tick.svelte';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import DuePicker from './DuePicker.svelte';
  import LooksDone from './LooksDone.svelte';
  import type { PickerKind } from './filled.ts';
  import { DUE_SOON } from './KeeperRow.svelte';
  import { itemSaves, NUDGE, saveItem, SLIPPING, type ItemSave } from './nudge.ts';
  import type { Placed } from './order-types.ts';
  import { doubtOf, dueInLine, isWaiting, type KeeperView, WAS_DUE } from './types.ts';

  /**
   * One thing on Home, in the order of what matters: what it is, and under it the one line that
   * says why it sits here ("Marco · Halden launch · due 5 PM, firm"), its mark and whether it
   * offers New date, all from where the order placed it (`placed`). The tick says it is done. An
   * ask not yet taken on also offers "I'll do it", which asks when, as its card on Your list does.
   * A date leads with a calendar mark and has no tick. `lead` is the one thing to do next: its
   * title is larger, the person in its why line wears the accent, and holds Done, filled when
   * Home's rule gives it the page's one filled button (`filled`). A promise the slipping check
   * noted also offers New date and Ask me tomorrow: beside Done on the lead row, with the row's
   * other actions elsewhere. Which of its pickers is open (`open`) is Home's to hold, so opening
   * one closes any other on the page. A row owed to a person offers Get it ready (on hover below the
   * lead), and the reply shows under its row.
   */
  let {
    k,
    placed,
    lead = false,
    filled = false,
    open = $bindable(null),
    onchange
  }: {
    k: KeeperView;
    placed: Placed;
    lead?: boolean;
    /** Whether the lead's Done is the page's one filled button. */
    filled?: boolean;
    /** Which of this row's pickers is open: "When will you do it?" or New date. */
    open?: PickerKind | null;
    /** Reloads the list and its order, so the marks follow what a save changed. */
    onchange: () => void | Promise<void>;
  } = $props();

  let beat = $state(false);
  const committing = $derived(open === 'when');
  const picking = $derived(open === 'new-date');
  const why = $derived(placed.why);
  const mark = $derived(placed.mark);
  const nudged = $derived(placed.nudge);
  /** A later message suggests it is done: the row asks under it, in place of Slipping. */
  const looksDone = $derived(doubtOf(k)?.kind === 'done');
  /** A save is waiting for the core: the buttons that change the item wait for it. */
  let busy = $state(false);
  const view = { reload: () => onchange(), toast, busy: (on: boolean) => (busy = on) };

  const plan = $derived(k.kind === 'plan');
  const ask = $derived(isWaiting(k));
  const bucket = $derived(placed.group);
  const due = $derived(dueFrom(k.due, k.due_day));
  const href = $derived(plan ? '/list#dates' : ask ? '/list#waiting' : '/list#on-it');

  /** The why line, with its person apart when it opens with them. */
  const first = $derived(k.who?.trim().split(/\s+/)[0] ?? '');
  /** The row shows an overdue item's pill (`WAS_DUE`), so its why line does not say "overdue" too. */
  const overduePill = $derived(!!due && bucket === 'overdue');
  const parts = $derived(why.split(' · ').filter((p) => p && !(overduePill && p === 'overdue')));
  const led = $derived(!!first && parts[0] === first);
  const fallback = $derived(
    k.who && k.kind !== 'remember'
      ? `${k.kind === 'promise' ? 'You told' : plan ? 'With' : 'For'} ${k.who}${k.app ? ` · ${k.app}` : ''}`
      : ''
  );

  /** The filled Done: the tick fills for a beat first, as it does when pressed itself. */
  async function done() {
    if (beat) return;
    beat = true;
    await new Promise((r) => setTimeout(r, still ? 0 : 320));
    try {
      await finish();
    } finally {
      beat = false;
    }
  }

  async function finish() {
    if (!busy) await saveItem(itemSaves.done(k.id), view);
  }

  /** Saves a change made in a picker, which closes only once the core saved it. */
  async function fromPicker(change: ItemSave, close: () => void) {
    if (await saveItem(change, view)) close();
  }

  /**
   * I'll do it: the yes is saved at once, so leaving before a date is picked still keeps it; then
   * "When will you do it?" opens. Pressed again, the picker closes and the row moves on.
   */
  async function takeOn() {
    if (committing) {
      open = null;
      await onchange();
    } else if (await saveItem(itemSaves.commit(k.id), { ...view, reload: () => {} })) open = 'when';
  }
</script>

{#snippet nudge()}
  {#if nudged}
    <Button
      size="sm"
      variant="quiet"
      disabled={busy}
      aria-expanded={picking}
      onclick={() => (open = picking ? null : 'new-date')}
    >
      {NUDGE.newDate}
    </Button>
    <Button
      size="sm"
      variant="quiet"
      disabled={busy}
      onclick={() => saveItem(itemSaves.tomorrow(k.id), view)}
    >
      {NUDGE.tomorrow}
    </Button>
  {/if}
{/snippet}

{#snippet picker(p: {
  onpick: (iso: string | null) => void;
  label?: string;
  asked?: Due | null;
  newDate?: { due: Due | null };
})}
  <!-- While it saves, the picker stays in view, dimmed, and takes no second press. -->
  <fieldset disabled={busy} class={['min-w-0 transition-opacity', { 'opacity-45': busy }]}>
    <DuePicker item={k} {busy} {...p} />
  </fieldset>
{/snippet}

{#snippet take()}
  <button
    type="button"
    class="pressable text-small border-border-control hover:bg-surface-card-hover hover:border-border-strong h-7 shrink-0 rounded-8 border px-2.5 font-medium disabled:opacity-45"
    disabled={busy}
    aria-expanded={committing}
    onclick={takeOn}
  >
    I'll do it
  </button>
{/snippet}

<div class="row group/row flex flex-col gap-2 px-2.5 py-2">
  <div class="flex items-center gap-3">
    {#if plan}
      <span
        class="bg-surface-inset text-content-muted flex size-5 shrink-0 items-center justify-center rounded-full"
        aria-hidden="true"
      >
        <Icon name="calendar" size={12} />
      </span>
    {:else}
      <Tick label="Done: {k.title}" bind:beat onpick={finish} />
    {/if}

    <!-- The lead row wraps its actions under the title. Other rows keep one line with actions on
    hover; below 640 px their title takes a whole line and the mark and date wrap under it. -->
    <div
      class="flex min-w-0 flex-1 items-center gap-x-3 gap-y-2 {lead
        ? 'flex-wrap'
        : 'relative max-sm:flex-wrap'}"
    >
      <a
        {href}
        class="min-w-0 flex-1 rounded-6 {lead
          ? 'basis-40'
          : 'max-sm:flex max-sm:basis-full max-sm:flex-wrap max-sm:items-baseline max-sm:gap-x-2'}"
      >
        <!-- The mark sits outside the title's truncation, so a long title keeps it. -->
        <span
          class="{lead
            ? 'text-reading'
            : 'text-body max-sm:contents'} flex min-w-0 items-baseline gap-1.5"
        >
          <span
            class="ease-out-soft min-w-0 transition-colors duration-(--motion-base) {lead
              ? 'font-semibold'
              : 'truncate font-medium max-sm:basis-full'} {beat
              ? 'text-content-muted line-through'
              : ''}"
          >
            {k.title}
          </span>
          {#if mark === 'slipping' && !looksDone}
            <span class="text-accent-label shrink-0 font-semibold">{SLIPPING}</span>
          {:else if mark === 'due-soon'}
            <span class="text-body shrink-0">{DUE_SOON}</span>
          {/if}
        </span>
        {#if parts.length}
          <span class="text-content-muted text-small mt-0.5 block min-w-0 truncate max-sm:flex-1">
            {#if led}<span
                class="font-medium {lead ? 'text-accent-label' : 'text-content-secondary'}"
              >
                {first}
              </span>{parts.length > 1 ? ' · ' : ''}{parts.slice(1).join(' · ')}{:else}{parts.join(
                ' · '
              )}{/if}
          </span>
        {:else if fallback}
          <span class="text-content-muted text-small mt-0.5 block min-w-0 truncate max-sm:flex-1">
            {fallback}
          </span>
        {/if}
      </a>

      {#if due && (overduePill || (bucket === 'today' && !/\bdue\b/.test(why)))}
        <span
          class="text-caption shrink-0 rounded-full px-2 py-0.5 font-semibold {bucket === 'overdue'
            ? 'bg-status-danger-surface text-status-danger-label'
            : 'bg-accent-surface text-accent-label'}"
        >
          {bucket === 'overdue' ? `${WAS_DUE} ${dueInLine(due)}` : dueWords(due, new Date())}
        </span>
      {/if}
      <div class={lead ? 'flex flex-wrap items-center gap-x-3 gap-y-2' : 'contents'}>
        {#if lead}
          <!-- The one thing to do next may also be got ready: a reply written, never sent unasked. -->
          <GetReady {k} />
        {:else if !plan}
          <!-- Shown on hover, the actions lie over the title's end so nothing moves. -->
          <span
            class="row-actions ease-out-soft hide-until-hover absolute inset-y-0 end-0 flex max-w-full items-center ps-8 transition-opacity duration-(--motion-fast) group-focus-within/row:opacity-100 group-hover/row:opacity-100"
          >
            <!-- A reply got ready here, so answering someone never needs Your list. -->
            <GetReady {k} />
            {@render nudge()}
            <MattersMore id={k.id} {onchange} />
          </span>
        {/if}
        {#if lead && !ask && !plan}
          {@render nudge()}
          <button
            type="button"
            class="pressable text-small h-7.5 shrink-0 rounded-8 px-3 disabled:opacity-45 {LOOK[
              filled ? 'primary' : 'secondary'
            ]}"
            disabled={beat || busy}
            onclick={done}
          >
            Done
          </button>
        {/if}
        {#if ask && lead}{@render take()}{/if}
      </div>
    </div>
    {#if ask && !lead}{@render take()}{/if}
  </div>

  {#if committing}
    <div
      class="bg-surface-sunken flex flex-col gap-2 rounded-10 px-3 py-2.5"
      transition:slide={{ duration: ms(180) }}
    >
      <p class="text-small font-semibold">When will you do it?</p>
      {@render picker({
        onpick: (to) => fromPicker(itemSaves.commit(k.id, to), () => (open = null)),
        asked: due
      })}
    </div>
  {/if}
  {#if picking && nudged}
    <div transition:slide={{ duration: ms(180) }}>
      {@render picker({
        onpick: (to) => fromPicker(itemSaves.newDate(k.id, to), () => (open = null)),
        label: NUDGE.newDate,
        newDate: { due }
      })}
    </div>
  {/if}
  {#if looksDone}<LooksDone {k} save={(change) => saveItem(change, view)} {busy} />{/if}
  {#if k.asks?.length}<SlotAsks asks={k.asks} {onchange} />{/if}
  <ReadyFor {k} />
</div>
