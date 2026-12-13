<script lang="ts">
  import { dueBucket, dueFrom, dueWords } from '@uuli/contract';
  import MattersMore from '#lib/lessons/MattersMore.svelte';

  import { checkIn } from './list-board.ts';
  import Avatar from '#lib/ui/Avatar.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import Button from '#lib/ui/Button.svelte';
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

  import type { TaskFlags } from './list-board.ts';
  let {
    flags,
    update,
    k,
    placed,
    handoff,
    onchange
  }: {
    flags?: TaskFlags;
    update: (patch: Partial<TaskFlags>) => Promise<void>;
    k: KeeperView;
    handoff: () => void;
    /** Where the order placed this item: its due group, and the cares Uuli's read shows. */
    placed?: ListPlaced;
    onchange?: () => void;
  } = $props();

  let picking = $state(false);
  let busy = $state(false);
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

<article class="flex flex-col gap-3" aria-busy={busy}>
  <h2 class="text-title font-bold">{k.title}</h2>
  {#if closed}
    <div>
      <Button
        size="sm"
        variant="secondary"
        disabled={busy}
        onclick={() => save(itemSaves.reopen(k.id))}
      >
        <Icon name="undo" size={14} />Reopen
      </Button>
    </div>
  {:else}
    <div class="text-small text-content-secondary flex flex-wrap items-center gap-x-3 gap-y-1">
      {#if !theirs}<Button
          size="sm"
          variant="secondary"
          disabled={busy}
          onclick={async () => {
            busy = true;
            try {
              await update({ started: !flags?.started });
            } finally {
              busy = false;
            }
          }}
        >
          {flags?.started ? 'Pause' : 'Start'}
        </Button>{/if}
      <label class="inline-flex items-center gap-1">
        Priority
        <select
          class="rounded-6 bg-surface-inset text-content-primary py-1 px-1"
          disabled={busy}
          value={flags?.priority ?? 0}
          onchange={async (e) => {
            const priority = Number(e.currentTarget.value);
            busy = true;
            try {
              await update({ priority });
            } finally {
              busy = false;
            }
          }}
        >
          <option value={1}>High</option><option value={0}>Normal</option><option value={-1}>
            Low
          </option>
        </select>
      </label>
      <DuePicker
        item={k}
        bind:open={picking}
        {busy}
        onpick={(iso) => save(itemSaves.newDate(k.id, iso))}
        newDate={{ due }}
        triggerClass="flex items-center gap-1.5 py-1 hover:text-content-primary {late
          ? 'text-status-danger-label'
          : ''}"
      >
        <Icon name="calendar" size={14} />{due
          ? (late ? WAS_DUE : DUE) + ' · ' + dueWords(due, new Date())
          : 'Add a due date'}
      </DuePicker>
      <button
        type="button"
        class="hover:text-content-primary flex items-center gap-1.5 py-1"
        onclick={handoff}
      >
        <Icon name="clock" size={14} />{theirs
          ? 'Waiting on ' + (k.waiting_on || 'someone')
          : 'Waiting on someone'}
      </button>
      {#if theirs}
        {@const date = checkIn(k)}
        <button type="button" class="hover:text-content-primary py-1" onclick={handoff}>
          {date ? 'Check in · ' + dueInLine(date) : 'Set check-in'}
        </button>
      {/if}
    </div>
  {/if}
  {#if !closed}<LooksDone {k} {save} {busy} />{/if}
  {#if !closed}<SameAs {k} {onchange} />{/if}
  {#if !closed}<CalendarDiffers {k} {onchange} />{/if}

  <section class="border-border-subtle border-y py-3">
    <h3 class="text-small font-semibold">
      {added || k.kind === 'remember'
        ? 'You added this'
        : k.kind === 'promise'
          ? 'Your commitment'
          : 'How this started'}
      {#if added || k.kind === 'remember'}<span class="text-caption text-content-muted font-normal">
          · {ago(k.found)}{k.who ? ' · for ' + k.who : ''}
        </span>{/if}
    </h3>
    {#if added || k.kind === 'remember'}
      {#if their}<p class="text-small copyable mt-2 whitespace-pre-wrap">{their}</p>{/if}
      {#if !closed}<Read {k} {placed} />{/if}
    {:else}
      <div class="mt-3 flex flex-col gap-2">
        <div class="flex flex-col gap-2">
          {#if their}
            <div class="flex max-w-[92%] items-start gap-2">
              <Avatar name={k.who} size={22} />
              <div class="min-w-0">
                <p class="text-content-muted text-caption">
                  <span class="text-content-secondary font-semibold">{k.who ?? 'They'}</span>
                  {k.kind === 'support'
                    ? 'reported a problem'
                    : k.kind === 'plan'
                      ? 'suggested'
                      : 'asked'}{k.app ? ` · ${k.app}` : ''} · {ago(k.found)}
                </p>
                <p
                  class="copyable bg-surface-inset text-body mt-1 w-fit rounded-12 rounded-ss-4 px-3 py-1.5"
                >
                  {their}
                </p>
              </div>
            </div>
          {/if}
          {#if mine}
            <div class="ms-auto flex max-w-[92%] flex-col items-end">
              <p class="text-content-muted text-caption">
                <span class="text-accent-label font-semibold">{origin}</span>{k.kind ===
                  'promise' && k.who
                  ? ` · for ${k.who}`
                  : ''}{k.reply_at ? ` · ${ago(k.reply_at)}` : ''}
              </p>
              <p
                class="copyable bg-accent-surface text-body mt-1 w-fit rounded-12 rounded-se-4 px-3 py-1.5"
              >
                {mine}
              </p>
            </div>
          {:else}
            <p class="text-content-muted text-caption ms-auto">
              <span class="text-accent-label font-semibold">
                {itemState.answer === 'yes' && !mine ? 'You took this on' : origin}
              </span>
            </p>
          {/if}
        </div>

        <Source {k} showPlace={!their || !!k.channel} />

        {#if !closed}<Read {k} {placed} />{/if}
      </div>
    {/if}
  </section>
  {#if !closed}
    <div class="flex flex-wrap gap-2 items-center">
      <Button
        variant="secondary"
        size="sm"
        disabled={busy}
        onclick={() => save(itemSaves.done(k.id))}
      >
        <Icon name="check" size={14} />{theirs ? 'Resolved' : 'Mark done'}
      </Button>
      {#if theirs}<Button
          variant="secondary"
          size="sm"
          disabled={busy}
          onclick={() => save(itemSaves.mine(k.id))}
        >
          Resume task
        </Button>{/if}
      <Button
        variant="quiet"
        size="sm"
        disabled={busy}
        onclick={() => save(itemSaves.dismiss(k.id))}
      >
        Archive
      </Button>
      <details class="text-small text-content-secondary">
        <summary class="cursor-pointer">Correct this task</summary>
        <TellUuli id={k.id} {onchange}>
          <MattersMore id={k.id} {onchange} />
          {#if k.kind !== 'promise' && k.kind !== 'remember' && !theirs}
            <button
              type="button"
              class="text-content-muted hover:text-content-primary hover:bg-surface-card-hover pressable h-7 rounded-8 px-2 font-medium"
              title="Move back to Requests"
              onclick={() => save(itemSaves.uncommit(k.id))}
            >
              Back to Requests
            </button>
          {/if}
          {#if mine && itemState.answer === 'yes' && !added}
            <button
              type="button"
              class="text-content-muted hover:text-content-primary hover:bg-surface-card-hover pressable h-7 rounded-8 px-2 font-medium"
              onclick={() => save(itemSaves.unlink(k.id))}
              title="Move back to Requests. Uuli won't pair that reply with this again"
            >
              That wasn't about this
            </button>
          {/if}
        </TellUuli>
      </details>
    </div>
  {/if}
</article>
