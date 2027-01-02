<script lang="ts">
  import { fromAction } from 'svelte/attachments';

  import Dropdown from '#lib/ui/Dropdown.svelte';
  import { dueBucket, dueFrom } from '@uuli/contract';
  import { send } from '#lib/api.ts';
  import { slide } from 'svelte/transition';
  import MattersMore from '#lib/lessons/MattersMore.svelte';

  import GetReady from '#lib/ready/GetReady.svelte';
  import { readyFor } from '#lib/ready/ready.svelte.ts';
  import ReadyFor from '#lib/ready/ReadyFor.svelte';
  import Avatar from '#lib/ui/Avatar.svelte';
  import Button, { LOOK } from '#lib/ui/Button.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import { ms, still } from '#lib/ui/motion.ts';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import DuePicker from './DuePicker.svelte';
  import CalendarDiffers from './CalendarDiffers.svelte';
  import LooksDone from './LooksDone.svelte';
  import { itemSaves, saveItem } from './nudge.ts';
  import type { ListPlaced } from './order-types.ts';
  import Read from './Read.svelte';
  import SameAs from './SameAs.svelte';
  import Source from './Source.svelte';
  import TellUuli from './TellUuli.svelte';
  import { answerOf } from './item-state.ts';
  import {
    ago,
    doubtOf,
    DUE,
    dueInLine,
    type KeeperView,
    WAS_DUE,
    type WaveOff,
    waveOffControls,
    workedOutDue,
    youAdded
  } from './types.ts';

  /**
   * Waiting on you: what someone asked of you, in their words, and a way to take it on without
   * answering in the app: often an ask is simply understood. One primary action, "I'll do it"; the
   * yes is saved at once, and the due choice comes after it, never before it. The when-box opens under the words rather than
   * swapping in, and once a time is picked the screen carries this card into You're on it (`send`
   * and `receive` in `lib/ui/motion.ts`).
   */
  let {
    k,
    why = '',
    brief = false,
    inList = false,
    handoff,
    filled,
    committing = $bindable(false),
    placed,
    onchange
  }: {
    k: KeeperView;
    /** Why it sits where it does on Home, in one line. Home gives it; Your list does not. */
    why?: string;
    /** On Home the card stays short: Uuli's read is left to Your list. */
    brief?: boolean;
    inList?: boolean;
    handoff?: () => void;
    /**
     * Whether "I'll do it" is the filled button. A page that holds the one filled button in view
     * says; left out, it is filled unless a draft is ready for this item.
     */
    filled?: boolean;
    /**
     * "When will you do it?" is open. A page that keeps one picker open at a time binds it;
     * left unbound, the card opens and closes it itself.
     */
    committing?: boolean;
    /** Where the order placed this item, passed on to Uuli's read for the cares it touches. */
    placed?: ListPlaced;
    onchange?: () => void;
  } = $props();

  let busy = $state(false);
  /** "Already done" was pressed: the button fills and ticks for a beat before the card goes. */
  let finishing = $state(false);
  /** "Not for me" was pressed: the reasons stand in its place until one is picked or Cancel. */
  let waving = $state(false);
  /** The reasons were closed by hand (Cancel or Escape), so focus goes back to "Not for me". */
  let backToOpener = $state(false);

  function closeReasons() {
    backToOpener = true;
    waving = false;
  }

  /** Focuses the button as it appears, when `yes`: keyboard users land where they were going. */
  function focusIf(node: HTMLElement, yes: boolean) {
    if (yes) node.focus();
  }

  /** I'll do it and Already done save as Home's rows do, so their words and Undo have one home. */
  const view = { reload: () => onchange?.(), toast, busy: (on: boolean) => (busy = on) };

  async function alreadyDone() {
    if (finishing) return;
    finishing = true;
    await new Promise((r) => setTimeout(r, still ? 0 : 300));
    await saveItem(itemSaves.done(k.id), view);
    finishing = false;
  }

  const their = $derived(k.detail?.trim() ?? '');
  // Uuli's to-do wording, when it differs from their words.
  const reworded = $derived(
    !!their && k.title.trim() !== their && !their.startsWith(k.title.trim().replace(/…$/, ''))
  );
  const due = $derived(dueFrom(k.due, k.due_day));
  /** Where the user stands with whoever asked, as the one reader reads it. */
  const answer = $derived(answerOf(k));
  const bucket = $derived(dueBucket(due, new Date()));
  const late = $derived(bucket === 'overdue');
  const soon = $derived(bucket === 'today');

  /** I'll do it: the yes is saved at once, so leaving before a date is picked still keeps it. */
  async function takeOn() {
    if (await saveItem(itemSaves.commit(k.id), { ...view, reload: () => {} })) committing = true;
  }

  async function commit(to: string | null) {
    if (await saveItem(itemSaves.commit(k.id, to), view)) committing = false;
  }

  /** Closing "When will you do it?" keeps the yes; the card moves to You're on it. */
  function keepAsIs() {
    committing = false;
    onchange?.();
  }

  /** Not for me, with the reason the user picked from `WAVE_OFF`. */
  const dismiss = (reason: WaveOff) => saveItem(itemSaves.dismiss(k.id, reason), view);

  /**
   * Uuli's question about the day, when it has one: the day the AI read disagrees with the item it
   * comes from, or a time was said on someone's own clock and Uuli does not know where they are
   * (`zone`: the answer is kept for that person).
   */
  const dayDoubt = $derived(doubtOf(k)?.kind === 'day' ? doubtOf(k) : null);
  const askWhere = $derived(dayDoubt ? !!k.history.findLast((h) => !h.worked)?.zone : false);
  /**
   * A due Uuli worked out in a chat and offered: shown with Set it, never set without the press
   * (docs/decisions/2026-12-09_a-due-uuli-works-out-is-offered.md).
   */
  const worked = $derived(workedOutDue(k));
  const workedIso = (d: NonNullable<typeof worked>['due']) =>
    'day' in d ? d.day : new Date(d.at).toISOString();
  /** The time zones to pick from, by city, and the one picked. */
  const zones = $derived(askWhere ? Intl.supportedValuesOf('timeZone') : []);
  let zone = $state('');
  /** Another day: the date picker is open. */
  let otherDay = $state(false);

  const where = (to: string) =>
    saveItem(
      {
        save: async () =>
          send<{ undo: string | null }>('/api/keepers/zone', 'POST', { id: k.id, zone: to }),
        line: `Kept: ${to.split('/').pop()?.replace(/_/g, ' ')}.`
      },
      view
    );
</script>

<article class="card flex gap-3 px-4 py-3.5" aria-busy={busy}>
  {#if !inList}<Avatar name={k.who} />{/if}
  <div class="flex min-w-0 flex-1 flex-col gap-2">
    {#if inList}<h2 class="text-title font-bold">{k.title}</h2>{/if}
    <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
      <p class="text-content-muted text-small min-w-0 flex-1">
        {#if youAdded(k)}
          <!-- The user put it on the list: never "<someone> asked". -->
          <span class="text-content-primary font-semibold">You added this</span>{k.who
            ? ` for ${k.who}`
            : ''}
        {:else}
          <span class="text-content-primary font-semibold">{k.who ?? 'Someone'}</span>
          {k.kind === 'support' ? 'reported a problem' : 'asked'}
        {/if}
        {#if k.app}· {k.app}{/if} · {ago(k.found)}
      </p>
      {#if due}
        <span
          class="text-caption shrink-0 rounded-full px-2 py-0.5 font-semibold {late
            ? 'bg-status-danger-surface text-status-danger-label'
            : soon
              ? 'bg-accent-surface text-accent-label'
              : 'bg-surface-inset text-content-secondary'}"
        >
          {late ? WAS_DUE : DUE}
          {dueInLine(due)}
        </span>
      {/if}
    </div>

    <div class="flex flex-col gap-1">
      {#if !inList && (reworded || !their)}
        <h3 class="text-body font-sans font-semibold">{k.title}</h3>
      {/if}
      {#if their}
        <blockquote
          class="copyable {reworded
            ? 'text-content-secondary text-body'
            : 'text-reading font-medium'}"
        >
          “{their}”
        </blockquote>
      {/if}
      {#if answer === 'no'}
        <!-- Said no on the card or in a chat: the ask stays until they are told. -->
        <p class="text-content-muted text-small">
          <span class="text-content-secondary font-semibold">You said no.</span>
          {k.who && !youAdded(k)
            ? `${k.who.split(/\s+/)[0]} still needs an answer.`
            : 'They still need an answer.'}
        </p>
      {:else if (answer === 'maybe' || answer === 'asked') && k.reply}
        <!-- A maybe ("I'll try"), or a reply that said no yes: it still waits on you. -->
        <p class="text-content-muted text-small">
          <span class="text-content-secondary font-semibold">
            {answer === 'maybe' ? 'You said' : 'You replied'}
          </span>
          <span class="copyable">“{k.reply}”</span>, not a yes yet.
        </p>
      {/if}
    </div>

    {#if inList}
      <div class="mt-1 flex gap-2">
        <Button
          size="sm"
          disabled={busy}
          onclick={() => saveItem({ ...itemSaves.commit(k.id), line: 'Moved to To Do.' }, view)}
        >
          Doing
        </Button>
        <Button
          size="sm"
          variant="secondary"
          disabled={busy}
          onclick={() => saveItem({ ...itemSaves.dismiss(k.id), line: 'Moved to Archive.' }, view)}
        >
          Not Doing
        </Button>
      </div>
      <p class="text-caption text-content-muted">
        Doing adds this to To Do. Not Doing archives it. Neither sends a reply.
      </p>
    {/if}
    <Source {k} showPlace={!inList || !!k.channel} />

    {#if dayDoubt}
      <div class="bg-surface-sunken flex flex-col gap-2 rounded-10 px-3 py-2.5">
        <p class="text-small font-semibold">{dayDoubt.line}</p>
        {#if askWhere}
          <div class="flex flex-wrap items-center gap-2">
            <Dropdown
              label="Their time zone"
              size="sm"
              bind:value={zone}
              options={[
                { value: '', label: 'Pick a city', disabled: true },
                ...zones.map((z) => ({ value: z, label: z.replace(/_/g, ' ') }))
              ]}
            />
            <button
              type="button"
              class="pressable text-small h-7.5 rounded-8 px-3 {LOOK.secondary}"
              disabled={busy || !zone}
              onclick={() => where(zone)}
            >
              Keep it
            </button>
          </div>
        {:else}
          <div class="flex flex-wrap gap-2">
            <button
              type="button"
              class="pressable text-small h-7.5 rounded-8 px-3 {LOOK.secondary}"
              disabled={busy}
              onclick={() => saveItem(itemSaves.confirm(k.id), view)}
            >
              That's right
            </button>
            <DuePicker
              item={k}
              bind:open={otherDay}
              required
              {busy}
              newDate={{ due }}
              label="Another day"
              triggerClass="text-content-secondary hover:text-content-primary hover:bg-surface-card-hover pressable text-small h-7.5 rounded-8 px-2.5 font-medium"
              onpick={async (to) => {
                if (to && (await saveItem(itemSaves.move(k.id, to), view))) otherDay = false;
              }}
            >
              Another day
            </DuePicker>
          </div>
        {/if}
      </div>
    {/if}

    {#if worked && !dayDoubt}
      {const w = $derived(worked)}
      <div
        class="bg-surface-sunken flex flex-wrap items-center gap-x-3 gap-y-2 rounded-10 px-3 py-2.5"
      >
        <p class="text-small min-w-0 flex-1">
          <span class="font-semibold">Uuli worked out: due {dueInLine(w.due)}.</span>
          {#if w.why}<span class="text-content-muted">{w.why}</span>{/if}
        </p>
        <button
          type="button"
          class="pressable text-small h-7.5 shrink-0 rounded-8 px-3 {LOOK.secondary}"
          disabled={busy}
          onclick={() => saveItem(itemSaves.move(k.id, workedIso(w.due)), view)}
        >
          Set it
        </button>
      </div>
    {/if}

    <LooksDone {k} save={(change) => saveItem(change, view)} {busy} />
    <SameAs {k} {onchange} />
    <CalendarDiffers {k} {onchange} />
    {#if why}<p class="text-content-muted text-small">{why}</p>{/if}
    {#if !brief}<Read {k} {placed} />{/if}
    {#if !inList}<ReadyFor {k} />{/if}

    {#if inList}
      <TellUuli id={k.id} {onchange} last>
        <Button size="sm" variant="quiet" disabled={busy} onclick={alreadyDone}>
          Already done
        </Button>
        <MattersMore id={k.id} {onchange} />
      </TellUuli>
    {:else if committing}
      <div
        class="bg-surface-sunken flex flex-col gap-2 rounded-10 px-3 py-2.5"
        in:slide={{ duration: ms(200) }}
      >
        <p class="text-small font-semibold">When will you do it?</p>
        <DuePicker item={k} {busy} onpick={commit} asked={due} worked={worked?.due ?? null} />
        <button
          type="button"
          class="text-content-muted hover:text-content-primary pressable text-small w-fit rounded-6"
          onkeydown={(e) => e.key === 'Escape' && keepAsIs()}
          onclick={keepAsIs}
        >
          Not now
        </button>
      </div>
    {:else}
      <TellUuli id={k.id} {onchange} last>
        <button
          type="button"
          class="pressable text-small me-0.5 h-7.5 rounded-8 px-3 {LOOK[
            (filled ?? !readyFor(k.id)) ? 'primary' : 'secondary'
          ]}"
          disabled={busy}
          onclick={takeOn}
        >
          I'll do it
        </button>
        <button
          type="button"
          class="pressable text-small me-0.5 flex h-7.5 items-center gap-1.5 rounded-8 border px-3 font-medium {finishing
            ? 'bg-accent border-accent text-content-inverted'
            : 'border-border-control hover:bg-surface-card-hover hover:border-border-strong'}"
          onclick={alreadyDone}
        >
          <span class="flex {finishing ? 'pop-in' : ''}">
            <Icon name="check" size={14} stroke={finishing ? 2.6 : 1.6} />
          </span>
          Already done
        </button>
        {#if !waving}
          <button
            type="button"
            class="text-content-secondary hover:text-content-primary hover:bg-surface-card-hover pressable text-small h-7.5 rounded-8 px-2.5 font-medium"
            title="You have done your part for now and wait on them"
            disabled={busy}
            onclick={() => (handoff ? handoff() : saveItem(itemSaves.wait(k.id), view))}
          >
            Waiting on {k.who && !youAdded(k) ? k.who.split(/\s+/)[0] : 'them'}
          </button>
        {/if}
        {#each waveOffControls(waving) as c, i (c.kind === 'reason' ? c.reason : c.kind)}
          <button
            type="button"
            class="text-content-secondary hover:text-content-primary hover:bg-surface-card-hover pressable text-small h-7.5 rounded-8 px-2.5 font-medium"
            aria-expanded={c.kind === 'open' ? false : undefined}
            {@attach fromAction(focusIf, () => (c.kind === 'open' ? backToOpener : i === 0))}
            onkeydown={(e) => waving && e.key === 'Escape' && closeReasons()}
            onclick={() => {
              if (c.kind === 'open') {
                backToOpener = false;
                waving = true;
              } else if (c.kind === 'cancel') closeReasons();
              else if (c.kind === 'no') {
                waving = false;
                void saveItem(itemSaves.no(k.id), view);
              } else {
                waving = false;
                void dismiss(c.reason);
              }
            }}
          >
            {c.label}
          </button>
        {/each}
        {#if !inList}<GetReady {k} />{/if}
        {#if !brief}<MattersMore id={k.id} {onchange} />{/if}
      </TellUuli>
    {/if}
  </div>
</article>
