<script lang="ts">
  import { fromAction } from 'svelte/attachments';

  import { fly } from 'svelte/transition';
  import Button from '#lib/ui/Button.svelte';
  import { ms, send, smoothHeight } from '#lib/ui/motion.ts';
  import { answerCare, rewordCare, type Care } from './cares.ts';
  import SayIt from './SayIt.svelte';

  /**
   * Uuli's quick questions, one at a time: something it thinks matters to the person but is not
   * sure of, why it asks, and a one-tap answer. Yes is the one filled button. "Not quite…" takes
   * their own words; Skip waits a day. After an answer the next question rises into the same place.
   * On What matters, an answered care is carried down to its row (`send` here, `receive` on the
   * row, keyed by the care's id).
   */
  let {
    questions,
    lit = false,
    calm = false,
    onchange
  }: {
    questions: Care[];
    /** Wears the accent's line, where it is the thing the screen most wants answered. */
    lit?: boolean;
    /**
     * No filled button: where the screen's one filled button belongs to something else (Home,
     * whose list cards have theirs).
     */
    calm?: boolean;
    onchange: () => void | Promise<void>;
  } = $props();

  const q = $derived(questions[0]);
  let busy = $state(false);
  /** The id of the question whose "Not quite…" box is open. */
  let rewording = $state('');

  /** "Asking because you answered…": the evidence, joined to the lead-in without shouting. */
  const because = $derived.by(() => {
    const why = q?.evidence.join(' ') ?? '';
    return /^(You|Your|It|It's|The|No|All|Most|Half|Under|Over|About)\b/.test(why)
      ? why[0].toLowerCase() + why.slice(1)
      : why;
  });

  async function answer(a: 'yes' | 'most' | 'no' | 'skip') {
    if (!q || busy) return;
    busy = true;
    await answerCare(q, a, onchange);
    busy = false;
  }
</script>

{#if q}
  <article
    class="card px-4 py-3.5 {lit ? 'border-accent-line!' : ''}"
    aria-label="A question from Uuli"
    aria-busy={busy}
  >
    <!-- One cell, so the question leaving and the one arriving share a place. -->
    <div {@attach fromAction(smoothHeight)}>
      <div class="grid">
        {#key q.id}
          <div
            class="col-start-1 row-start-1 flex min-w-0 flex-col gap-2.5"
            in:fly={{ y: 8, duration: ms(240), delay: ms(120) }}
            out:send={{ key: q.id }}
          >
            <div class="flex flex-col gap-1">
              <h3 class="text-reading font-sans font-medium">{q.question ?? q.statement}</h3>
              {#if because}
                <p class="text-content-muted text-small">Asking because {because}</p>
              {/if}
            </div>
            {#if rewording === q.id}
              <SayIt
                value={q.statement}
                label="Say it in your own words"
                placeholder="Say it in your own words"
                primary={!calm}
                focus
                onsave={(t) => rewordCare(q, t, onchange)}
                oncancel={() => (rewording = '')}
              />
            {:else}
              <div class="flex flex-wrap items-center gap-x-2 gap-y-1.5">
                <Button
                  size="sm"
                  variant={calm ? 'secondary' : 'primary'}
                  disabled={busy}
                  onclick={() => answer('yes')}
                >
                  Yes
                </Button>
                {#if q.area === 'time'}
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={busy}
                    onclick={() => answer('most')}
                  >
                    Most days
                  </Button>
                {/if}
                <Button size="sm" variant="secondary" disabled={busy} onclick={() => answer('no')}>
                  No
                </Button>
                <span class="ms-auto flex items-center">
                  <Button
                    size="sm"
                    variant="quiet"
                    disabled={busy}
                    title="Say it in your own words"
                    onclick={() => (rewording = q.id)}
                  >
                    Not quite…
                  </Button>
                  <Button
                    size="sm"
                    variant="quiet"
                    disabled={busy}
                    title={q.skips >= 1
                      ? 'Uuli will ask again in a month'
                      : 'Uuli will ask again tomorrow'}
                    onclick={() => answer('skip')}
                  >
                    Skip
                  </Button>
                </span>
              </div>
            {/if}
          </div>
        {/key}
      </div>
    </div>
  </article>
{/if}
