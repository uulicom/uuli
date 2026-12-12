<script lang="ts">
  import Button from '#lib/ui/Button.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import {
    answerCare,
    doneCare,
    removeCare,
    rewordCare,
    RHYTHMS,
    sayCare,
    setRhythm,
    type LeveledCare
  } from './cares.ts';
  import SayIt from './SayIt.svelte';
  import { careOrigin } from './told-words.ts';

  /**
   * One thing that matters to the person, on What matters: the care in their terms, what Uuli
   * saw that says so, and how sure Uuli is, said calmly. One Uuli is still checking carries its
   * question and a one-tap answer. One it is sure of can be put in the person's own words
   * ("Not quite…") or removed; both show on hover and on focus, and both can be undone.
   */
  let {
    c,
    fresh = false,
    onchange
  }: {
    c: LeveledCare;
    /** Just added or just answered: it wears the accent ring once. */
    fresh?: boolean;
    onchange: () => void | Promise<void>;
  } = $props();

  let editing = $state(false);
  let busy = $state(false);

  const asking = $derived(c.level === 'asking');
  const origin = $derived(careOrigin(c));
  // A line formed from their answers says so at its end already; its evidence would say it twice.
  const why = $derived(c.by === 'questions' ? '' : c.evidence.join(' '));
  // A rhythm: on a care they said yes to that Uuli suggested one for, or one they added
  // themselves, which may be something they do again and again. A limit or a standard is a way
  // to be, never a thing to be nudged about.
  const yours = $derived(c.status === 'confirmed' || c.status === 'adjusted');
  const rhythmic = $derived(
    yours &&
      (c.every_days != null || (c.by === 'you' && c.area !== 'limits' && c.area !== 'standards'))
  );

  async function rhythm(every: number) {
    if (busy) return;
    busy = true;
    await setRhythm(c, every, onchange);
    busy = false;
  }

  async function done() {
    if (busy) return;
    busy = true;
    await doneCare(c, onchange);
    busy = false;
  }

  async function answer(a: 'yes' | 'no') {
    if (busy) return;
    busy = true;
    await answerCare(c, a, onchange);
    busy = false;
  }

  async function remove() {
    if (busy) return;
    busy = true;
    await removeCare(c, onchange);
    busy = false;
  }

  async function reword(text: string) {
    const line = await rewordCare(c, text, onchange);
    if (!line) editing = false;
    return line;
  }
</script>

<div class="row group flex flex-col gap-2 px-2.5 py-2 {fresh ? 'arrive' : ''}" aria-busy={busy}>
  <div class="flex items-start gap-3">
    <div class="min-w-0 flex-1">
      <p class="copyable text-body font-medium">{sayCare(c)}</p>
      {#if why}<p class="text-content-muted text-small mt-0.5">{why}</p>{/if}
      {#if rhythmic}
        <div
          class="text-content-secondary text-small mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1"
        >
          <label class="flex items-center gap-1.5">
            Nudge me
            <select
              class="field text-small h-7 px-2 disabled:opacity-45"
              value={c.every_days ?? 0}
              disabled={busy}
              onchange={(e) => void rhythm(Number(e.currentTarget.value))}
            >
              {#each RHYTHMS as r (r.every)}
                <option value={r.every}>{r.name.toLowerCase()}</option>
              {/each}
            </select>
          </label>
          {#if c.when}<span>{c.when}</span>{/if}
          {#if c.every_days}
            <Button size="sm" variant="quiet" disabled={busy} onclick={done}>I just did</Button>
          {/if}
        </div>
      {/if}
    </div>

    <div class="flex shrink-0 items-center gap-2">
      {#if !asking && !editing}
        <span
          class="ease-out-soft hide-until-hover flex items-center transition-opacity duration-(--motion-fast) group-focus-within:opacity-100 group-hover:opacity-100"
        >
          <Button
            size="sm"
            variant="quiet"
            disabled={busy}
            title="Say it in your own words"
            onclick={() => (editing = true)}
          >
            Not quite…
          </Button>
          <button
            type="button"
            class="pressable text-content-secondary hover:text-content-primary hover:bg-surface-inset grid size-7 place-items-center rounded-8 disabled:opacity-45"
            disabled={busy}
            aria-label="Remove: {sayCare(c)}"
            title="This isn't right. Remove it."
            onclick={remove}
          >
            <Icon name="x" size={15} />
          </button>
        </span>
      {/if}

      <!-- How sure Uuli is. Words carry it; the bar only shows how far along a guess is. -->
      <span class="text-content-secondary text-caption flex h-7 items-center gap-1.5">
        {#if origin}
          <Icon name="check" size={13} stroke={2} /> {origin}
        {:else}
          <span
            class="bg-surface-inset block h-1 w-9 overflow-hidden rounded-full"
            role="meter"
            aria-label="How sure Uuli is"
            aria-valuemin="0"
            aria-valuemax="100"
            aria-valuenow={c.score}
            title="Uuli is {c.score} out of 100 sure, from what it has seen"
          >
            <span
              class="block h-full rounded-full {asking ? 'bg-accent' : 'bg-content-secondary'}"
              style:inline-size="{c.score}%"
            ></span>
          </span>
          {asking ? 'Checking' : 'Sure'}
        {/if}
      </span>
    </div>
  </div>

  {#if editing}
    <SayIt
      value={sayCare(c)}
      label="Say it in your own words"
      placeholder="Say it in your own words"
      focus
      onsave={reword}
      oncancel={() => (editing = false)}
    />
  {:else if asking}
    <div class="flex flex-wrap items-center gap-x-2 gap-y-1.5">
      {#if c.question}
        <p class="text-content-secondary text-small min-w-0 flex-1 basis-64">{c.question}</p>
      {/if}
      <span class="flex items-center gap-1.5">
        <Button size="sm" variant="secondary" disabled={busy} onclick={() => answer('yes')}>
          Yes
        </Button>
        <Button size="sm" variant="secondary" disabled={busy} onclick={() => answer('no')}>
          No
        </Button>
        <Button
          size="sm"
          variant="quiet"
          disabled={busy}
          title="Say it in your own words"
          onclick={() => (editing = true)}
        >
          Not quite…
        </Button>
      </span>
    </div>
  {/if}
</div>
