<script lang="ts">
  import Button from '#lib/ui/Button.svelte';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import { CORRECTION_NOT_SAVED } from '#lib/api.ts';
  import {
    sayNotRight,
    sayStillRight,
    targetOf,
    undoTruth,
    type StillRight,
    type Target
  } from './fix.ts';

  /**
   * "Still right?" about one of Uuli's own claims, after a correction reached something it shares
   * an id with and is near in meaning to. It says what it asks and what each answer does: Yes keeps
   * the claim as the user's answer; No marks it not right, and when the claim says several things
   * it first asks which part is wrong, with the same ticks as "Not right?", so one wrong sentence
   * never takes the rest with it. Each answer is one press on `/api/truth`. After
   * it, the chip stays as one line saying what the answer did, with Undo, so the answer is seen
   * (docs/decisions/2026-12-08_a-picker-says-what-it-is-for.md). The same chip shows on a card
   * after "Not right?" and under a chat's Noted line. It is for the user's screen only: no prompt
   * ever carries it.
   */
  let {
    still,
    onanswered,
    onundone,
    class: className = ''
  }: {
    still: StillRight;
    /** The answer was kept. */
    onanswered?: () => void;
    /** Its Undo went back: the chip asks again. */
    onundone?: () => void;
    class?: string;
  } = $props();

  let busy = $state(false);
  /** What the answer did, once kept, and its change for Undo. */
  let answered = $state<{ right: boolean; change: number | null; text: string } | null>(null);
  /** "No" on a claim of several sentences: which part is wrong. */
  let parts = $state<Target | null>(null);
  let ticked = $state<number[]>([]);
  /** An open list item near the correction (eval 13), asked about by its ref, not a claim. */
  const onList = $derived(still.claim.startsWith('item:'));
  /** The line that says otherwise than a note the user just told (`[doubts n]`, eval 13). */
  const doubt = $derived(still.claim.startsWith('doubt:'));

  async function answer(right: boolean) {
    busy = true;
    if (!right && !parts && !onList && !doubt) {
      const t = await targetOf({ claim: still.claim });
      if (t && t.sentences.length > 1) {
        busy = false;
        parts = t;
        ticked = [];
        return;
      }
    }
    const got =
      !right && parts
        ? await sayNotRight(parts, ticked, '')
        : await sayStillRight(still.claim, right);
    busy = false;
    if (!got) return toast(CORRECTION_NOT_SAVED);
    // The line says what was marked: the ticked parts, or the whole claim.
    const marked =
      parts && ticked.length
        ? [...ticked]
            .sort((a, b) => a - b)
            .map((i) => parts!.sentences[i])
            .join(' ')
        : null;
    answered = { right, change: got.change, text: marked ?? still.text };
    parts = null;
    onanswered?.();
  }

  async function undo() {
    const change = answered?.change;
    if (!change) return;
    busy = true;
    const back = await undoTruth(change);
    busy = false;
    if (!back) return toast('That did not undo.');
    answered = null;
    onundone?.();
  }
</script>

{#if answered}
  <p
    class="text-caption text-content-muted flex flex-wrap items-center gap-1.5 {className}"
    role="status"
  >
    <span>
      {onList
        ? answered.right
          ? 'Kept on your list:'
          : 'Taken off your list:'
        : doubt
          ? answered.right
            ? 'Your note is set aside. Uuli keeps:'
            : 'Your word stands. Marked not right:'
          : answered.right
            ? 'Kept as Uuli had it:'
            : 'Marked not right:'}
    </span>
    <span class="text-content-secondary min-w-0 text-start">{answered.text}</span>
    {#if answered.change}
      <button
        type="button"
        class="text-accent-label pressable rounded-4 hover:underline"
        disabled={busy}
        onclick={() => void undo()}
      >
        Undo
      </button>
    {/if}
  </p>
{:else}
  <div
    class="border-border-subtle flex flex-col gap-1.5 rounded-12 border px-3 py-2 {className}"
    role="group"
    aria-label="Still right after what you said?"
  >
    <span class="text-caption text-content-muted text-start">
      {onList
        ? 'Still right after what you said? Your list still has this:'
        : doubt
          ? 'Still right? Uuli has this, which says otherwise:'
          : 'Still right after what you said? Uuli also thinks this:'}
    </span>
    {#if parts}
      <fieldset class="flex flex-col gap-1.5">
        <legend class="text-small text-content-secondary mb-1">
          Which part is wrong? Leave all unticked if all of it is.
        </legend>
        {#each parts.sentences as s, i (i)}
          <label class="flex items-start gap-2">
            <input
              type="checkbox"
              bind:group={ticked}
              value={i}
              class="accent-(--color-accent) mt-1 size-3.5 shrink-0"
            />
            <span class="text-small text-content-primary">{s}</span>
          </label>
        {/each}
      </fieldset>
      <div class="flex flex-wrap items-center gap-2">
        <Button variant="secondary" size="sm" {busy} onclick={() => void answer(false)}>
          Mark not right
        </Button>
        <Button variant="quiet" size="sm" disabled={busy} onclick={() => (parts = null)}>
          Cancel
        </Button>
      </div>
    {:else}
      <div class="flex flex-wrap items-center gap-2">
        <span class="text-small text-content-primary min-w-0 flex-1 text-start">{still.text}</span>
        <Button variant="quiet" size="sm" disabled={busy} onclick={() => void answer(true)}>
          Yes, keep it
        </Button>
        <Button variant="quiet" size="sm" disabled={busy} onclick={() => void answer(false)}>
          {onList ? 'No, take it off' : 'No, not right'}
        </Button>
      </div>
    {/if}
  </div>
{/if}
