<script lang="ts">
  import { slide } from 'svelte/transition';
  import { dueBucket, dueFrom } from '@uuli/contract';
  import MattersMore from '#lib/lessons/MattersMore.svelte';
  import GetReady from '#lib/ready/GetReady.svelte';
  import ReadyFor from '#lib/ready/ReadyFor.svelte';
  import Avatar from '#lib/ui/Avatar.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import { ms } from '#lib/ui/motion.ts';
  import Tick from '#lib/ui/Tick.svelte';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import DuePicker from './DuePicker.svelte';
  import CalendarDiffers from './CalendarDiffers.svelte';
  import LooksDone from './LooksDone.svelte';
  import Read from './Read.svelte';
  import SameAs from './SameAs.svelte';
  import Source from './Source.svelte';
  import TellUuli from './TellUuli.svelte';
  import { labelOf, stateOf } from './item-state.ts';
  import { itemSaves, saveItem, type ItemSave } from './nudge.ts';
  import type { ListPlaced } from './order-types.ts';
  import {
    ago,
    DUE,
    dueInLine,
    isTheirs,
    yourWords,
    youAdded,
    type KeeperView,
    WAS_DUE
  } from './types.ts';

  /**
   * You're on it: one thing you took on, with both sides plainly. It reads as the short exchange it
   * was: what they asked sits at the start in their words, and what you said sits at the end in
   * yours, on the accent, so the two can never be mistaken. Done is a beat: the tick fills and
   * draws, the title lets go, then the card leaves. A new due date marks the chip once, and the
   * screen carries the card to its day. It shows no Slipping mark and no nudge: Your list's place
   * for it carries neither.
   */
  let {
    k,
    placed,
    onchange
  }: {
    k: KeeperView;
    /** Where the order placed this item: its due group, and the cares Uuli's read shows. */
    placed?: ListPlaced;
    onchange?: () => void;
  } = $props();

  let picking = $state(false);
  let busy = $state(false);
  /** Ticked a moment before it leaves, so the tick is seen. */
  let ticked = $state(false);
  /** Counts due changes after the card first drew, so the chip can mark each one once. */
  let dueWas: string | null | undefined;
  let moved = $state(0);
  $effect(() => {
    const dueIs = k.due ?? k.due_day;
    if (dueWas !== undefined && dueIs !== dueWas) moved++;
    dueWas = dueIs;
  });

  // A promise's `detail` is only the line before it, which may be about something else: the card
  // shows the user's own words, and Show conversation has the lines around them.
  const their = $derived(k.kind === 'promise' ? null : k.detail?.trim() || null);
  const mine = $derived(yourWords(k));
  const due = $derived(dueFrom(k.due, k.due_day));
  // What's done is not in the order, so a card there has no place and works its group out itself.
  const bucket = $derived(placed?.group ?? dueBucket(due, new Date()));
  const late = $derived(bucket === 'overdue');
  const done = $derived(k.status === 'done');
  /** The user put it on the list: it says so, never that someone asked. */
  const added = $derived(youAdded(k));
  /** Waiting on them: someone else holds it for now. */
  const theirs = $derived(isTheirs(k));
  /** What happened to it, for a card under What's done: passed is not done. */
  const passed = $derived(k.status === 'past');
  /**
   * Closed, done or not: only the tick acts on it (Done, or Not done to open it again). The
   * buttons that change who has it, its answer or its date show only on an open card, since the
   * list's writer changes a closed item only when the change opens it.
   */
  const closed = $derived(done || passed || k.status === 'dismissed');
  /** Where the user stands with it, as the one reader reads it: who has it and their answer. */
  const itemState = $derived(stateOf(k));
  /** One label for the state (`labelOf`): who asked, who has it, and a yes only when there was one. */
  const origin = $derived(
    labelOf({ ...itemState, asker: added || k.kind === 'remember' ? null : (k.who ?? null) })
  );

  /** Every change saves as Home's rows do, so its words and its Undo have one home. */
  async function save(change: ItemSave) {
    const view = { reload: () => onchange?.(), toast, busy: (on: boolean) => (busy = on) };
    if (await saveItem(change, view)) picking = false;
  }
</script>

<article
  class="card ease-out-soft flex gap-3 px-4 py-3.5 transition-opacity duration-(--motion-base) {done
    ? 'opacity-60'
    : ''}"
  aria-busy={busy}
>
  <Tick
    checked={done}
    bind:beat={ticked}
    class="mt-0.5"
    label={done ? `Not done: ${k.title}` : `Done: ${k.title}`}
    onpick={() => save(done ? itemSaves.reopen(k.id) : itemSaves.done(k.id))}
  />

  <div class="flex min-w-0 flex-1 flex-col gap-2.5">
    <div class="flex flex-wrap items-start gap-x-3 gap-y-1.5">
      <h3
        class="text-body ease-out-soft min-w-0 flex-1 font-sans font-semibold transition-colors duration-(--motion-base) {done ||
        ticked
          ? 'text-content-muted line-through'
          : ''}"
      >
        {k.title}
      </h3>
      {#if !closed}
        {#key moved}
          <button
            type="button"
            class="text-caption pressable flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 font-semibold {moved
              ? 'arrive'
              : ''} {late
              ? 'bg-status-danger-surface text-status-danger-label'
              : bucket === 'today'
                ? 'bg-accent-surface text-accent-label'
                : due
                  ? 'bg-surface-inset text-content-secondary hover:text-content-primary'
                  : 'border-border-control text-content-muted hover:text-content-primary border border-dashed'}"
            onclick={() => (picking = !picking)}
            aria-expanded={picking}
            title="Change when it is due"
          >
            <Icon name="clock" size={12} stroke={2} />
            {due ? `${late ? WAS_DUE : DUE} ${dueInLine(due)}` : 'Add a due date'}
          </button>
        {/key}
      {/if}
    </div>

    {#if theirs}
      <p class="text-small text-content-secondary flex items-center gap-1.5">
        <Icon name="clock" size={13} />
        Waiting on {k.waiting_on || 'them'}
      </p>
    {:else if passed}
      <p class="text-small text-content-muted">Its date passed and it was not marked done.</p>
    {/if}

    {#if picking}
      <div
        class="bg-surface-sunken rounded-10 px-3 py-2.5"
        transition:slide={{ duration: ms(180) }}
      >
        <DuePicker onpick={(iso) => save(itemSaves.newDate(k.id, iso))} newDate={{ due }} />
      </div>
    {/if}

    {#if !closed}<LooksDone {k} {save} {busy} />{/if}
    {#if !closed}<SameAs {k} {onchange} />{/if}
    {#if !closed}<CalendarDiffers {k} {onchange} />{/if}

    <!-- The exchange: theirs at the start, yours at the end. -->
    <div class="flex flex-col gap-2">
      {#if their && k.kind !== 'remember' && !added}
        <div class="flex max-w-[92%] items-start gap-2">
          <Avatar name={k.who} size={22} />
          <div class="min-w-0">
            <p class="text-content-muted text-caption">
              <span class="text-content-secondary font-semibold">{k.who ?? 'They'}</span>
              {k.kind === 'promise' ? 'said' : 'asked'}{k.app ? ` · ${k.app}` : ''} · {ago(k.found)}
            </p>
            <p
              class="copyable bg-surface-inset text-body mt-1 w-fit rounded-12 rounded-ss-4 px-3 py-1.5"
            >
              {their}
            </p>
          </div>
        </div>
      {/if}
      {#if mine || ((k.kind === 'remember' || added) && their)}
        <div class="ms-auto flex max-w-[92%] flex-col items-end">
          <p class="text-content-muted text-caption">
            <span class="text-accent-label font-semibold">{origin}</span>{added && k.who
              ? ` · for ${k.who}`
              : ''}{k.reply_at ? ` · ${ago(k.reply_at)}` : ''}
          </p>
          <p
            class="copyable bg-accent-surface text-body mt-1 w-fit rounded-12 rounded-se-4 px-3 py-1.5"
          >
            {mine ?? their}
          </p>
        </div>
      {:else}
        <p class="text-content-muted text-caption ms-auto">
          <span class="text-accent-label font-semibold">{origin}</span>
        </p>
      {/if}
    </div>

    <Source {k} />

    {#if !closed}
      <Read {k} {placed} />
      <ReadyFor {k} />
      <TellUuli id={k.id} {onchange}>
        <GetReady {k} />
        <MattersMore id={k.id} {onchange} />
        {#if theirs}
          <button
            type="button"
            class="text-content-muted hover:text-content-primary hover:bg-surface-card-hover pressable h-7 rounded-8 px-2 font-medium"
            title="Puts it back with what you are on"
            onclick={() => save(itemSaves.mine(k.id))}
          >
            Mine again
          </button>
        {:else}
          <button
            type="button"
            class="text-content-muted hover:text-content-primary hover:bg-surface-card-hover pressable h-7 rounded-8 px-2 font-medium"
            title="You have done your part for now and wait on someone else"
            onclick={() => save(itemSaves.wait(k.id))}
          >
            Waiting on them
          </button>
        {/if}
        {#if k.kind !== 'promise' && k.kind !== 'remember' && !theirs}
          <button
            type="button"
            class="text-content-muted hover:text-content-primary hover:bg-surface-card-hover pressable h-7 rounded-8 px-2 font-medium"
            title="Puts it back in Waiting on you"
            onclick={() => save(itemSaves.uncommit(k.id))}
          >
            Not on it
          </button>
        {/if}
        {#if mine && itemState.answer === 'yes' && !added}
          <button
            type="button"
            class="text-content-muted hover:text-content-primary hover:bg-surface-card-hover pressable h-7 rounded-8 px-2 font-medium"
            onclick={() => save(itemSaves.unlink(k.id))}
            title="Puts it back in Waiting on you; Uuli won't pair that reply with this again"
          >
            That wasn't about this
          </button>
        {/if}
        <button
          type="button"
          class="text-content-muted hover:text-status-danger-label hover:bg-status-danger-surface pressable ms-auto h-7 rounded-8 px-2 font-medium"
          onclick={() => save(itemSaves.dismiss(k.id))}
        >
          Remove
        </button>
      </TellUuli>
    {/if}
  </div>
</article>
