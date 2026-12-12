<script lang="ts">
  import Button from '#lib/ui/Button.svelte';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import { CORRECTION_NOT_SAVED } from '#lib/api.ts';
  import StillRightChip from './StillRightChip.svelte';
  import {
    sayNotRight,
    targetOf,
    undoTruth,
    type NotRightDone,
    type StillRight,
    type Target,
    type TargetQuery
  } from './fix.ts';

  /**
   * "Not right?" on one thing Uuli holds, bound to it by id. The claim shows split into its
   * sentences, each with a tick ("Which part is wrong?"), and "What's right?" is optional. What
   * was not ticked is kept as Uuli said it; the user's words show under it as "You corrected", as
   * they typed them. With an AI picked, Uuli writes its belief again from them in its own words
   * (`rewriting`). Undo takes the whole correction back. After it, "Still right?" asks about what
   * the correction bears on: Uuli's other lines about the same people and the same line kept twice.
   * With nothing of Uuli's behind the card (a name), `fallback` takes the words instead.
   */
  let {
    query,
    label = 'Not right?',
    about = 'this',
    fallback,
    onsaved,
    onundone
  }: {
    query: TargetQuery;
    label?: string;
    /** What the card is, for the screen reader: "the line about the choir". */
    about?: string;
    fallback?: (words: string) => void;
    onsaved?: () => void;
    onundone?: () => void;
  } = $props();

  let phase = $state<'closed' | 'loading' | 'open' | 'done'>('closed');
  let target = $state<Target | null>(null);
  let ticked = $state<number[]>([]);
  let words = $state('');
  let busy = $state(false);
  let done = $state<NotRightDone | null>(null);
  let still = $state<StillRight[]>([]);

  async function openIt() {
    phase = 'loading';
    target = await targetOf(query);
    ticked = [];
    words = '';
    if (!target && !fallback) {
      phase = 'closed';
      return toast('Uuli has nothing here to correct yet.');
    }
    phase = 'open';
  }

  async function save(e: SubmitEvent) {
    e.preventDefault();
    if (!target) {
      if (words.trim() && fallback) fallback(words.trim());
      phase = 'closed';
      return;
    }
    busy = true;
    const got = await sayNotRight(target, ticked, words);
    busy = false;
    if (!got) return toast(CORRECTION_NOT_SAVED);
    done = got;
    still = got.stillRight;
    phase = 'done';
    onsaved?.();
  }

  async function undo() {
    if (!done?.change) return;
    busy = true;
    const ok = await undoTruth(done.change);
    busy = false;
    if (!ok) return toast('That did not undo.');
    done = null;
    still = [];
    phase = 'closed';
    onundone?.();
  }
</script>

<div class="flex flex-col gap-2">
  {#if phase === 'done' && done}
    <div class="bg-accent-surface rounded-12 flex flex-col gap-1 px-3 py-2">
      {#if done.kept.length}
        <p class="text-content-secondary text-small">{done.kept.join(' ')}</p>
      {/if}
      <p class="text-caption text-content-muted">
        {done.told ? 'You corrected this' : 'You said this is not right'}
      </p>
      {#if done.told}<p class="text-body text-content-primary">{done.told}</p>{/if}
      {#if done.rewriting}
        <p class="text-caption text-content-muted">Uuli will say this again in its own words.</p>
      {/if}
      {#if done.refused}
        <p class="text-caption text-content-muted">Your own rules kept your words out.</p>
      {/if}
    </div>
    <Button variant="quiet" size="sm" class="-ms-2.5 self-start" {busy} onclick={undo}>Undo</Button>
    {#each still as s (s.claim)}
      <!-- Answered, the chip stays as a line saying what the answer did, with its own Undo. -->
      <StillRightChip still={s} />
    {/each}
  {:else if phase === 'open'}
    <form class="flex flex-col gap-2" onsubmit={save}>
      {#if target && target.sentences.length > 1}
        <fieldset class="flex flex-col gap-1.5">
          <legend class="text-small text-content-secondary mb-1">
            Which part is wrong? Leave all unticked if all of it is.
          </legend>
          {#each target.sentences as s, i (i)}
            <label class="flex items-start gap-2">
              <input
                type="checkbox"
                bind:group={ticked}
                value={i}
                class="accent-(--color-accent) mt-1 size-3.5 shrink-0"
              />
              <span class="text-body text-content-primary">{s}</span>
            </label>
          {/each}
        </fieldset>
      {/if}
      <div class="flex flex-wrap items-center gap-2">
        <!-- svelte-ignore a11y_autofocus -- the field opens because the user asked to type into it -->
        <input
          class="field text-body h-8 min-w-0 flex-1 basis-56 px-3"
          bind:value={words}
          autofocus
          disabled={busy}
          placeholder={target ? "What's right? (optional)" : 'What is off about it?'}
          aria-label={target
            ? `What's right about ${about}? (optional)`
            : `What is off about ${about}?`}
          onkeydown={(e) => {
            if (e.key === 'Escape') {
              e.stopPropagation();
              phase = 'closed';
            }
          }}
        />
        <Button
          type="submit"
          size="sm"
          variant="secondary"
          {busy}
          disabled={!target && !words.trim()}
        >
          {target ? 'Save' : 'Tell Uuli'}
        </Button>
        <Button variant="quiet" size="sm" onclick={() => (phase = 'closed')}>Cancel</Button>
      </div>
    </form>
  {:else}
    <Button
      variant="quiet"
      size="sm"
      class="-ms-2.5 self-start"
      busy={phase === 'loading'}
      onclick={() => void openIt()}
    >
      {label}
    </Button>
  {/if}
</div>
